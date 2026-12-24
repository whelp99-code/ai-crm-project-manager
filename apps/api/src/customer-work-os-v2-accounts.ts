import { randomUUID } from "node:crypto";
import { z } from "zod";
import { normalizeAccountName } from "@ai-crm/domain/customer-work-os-core";
import { CustomerWorkOsV2Error, type V2Actor } from "@ai-crm/domain/customer-work-os-v2";
import { v2Hash, type V2PgQueryable } from "./customer-work-os-v2-runtime-core.js";
import { assertV2ActorCanCommand } from "./customer-work-os-v2-runtime-commands.js";
import { PgCwosV2StateStore } from "./customer-work-os-v2-runtime-store.js";

const command = "account.create";
const DOMAIN_REF = "mail-domain://";
// Anyone can hold an address here, so the domain never identifies one company.
const SHARED_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "naver.com", "daum.net", "hanmail.net", "kakao.com", "nate.com",
  "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "yahoo.co.kr", "icloud.com", "me.com",
]);

export const accountCreateSchema = z.object({
  name: z.string().trim().min(1).max(200).refine(value => !/\p{Cc}/u.test(value)),
  kinds: z.array(z.enum(["customer", "partner", "vendor", "manufacturer", "outsourcer", "other"])).min(1)
    .refine(value => new Set(value).size === value.length),
  mailDomain: z.string().trim().toLowerCase().max(253)
    .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/)
    .refine(value => !SHARED_MAIL_DOMAINS.has(value)).optional(),
}).strict();
type AccountInput = z.infer<typeof accountCreateSchema>;

export interface RegisteredAccount {
  readonly id: string;
  readonly name: string;
  readonly kinds: readonly string[];
  readonly status: string;
  readonly mailDomain: string | null;
}

export async function listAccounts(db: V2PgQueryable, workspaceId: string): Promise<RegisteredAccount[]> {
  const { rows } = await db.query<Omit<RegisteredAccount, "mailDomain"> & { sourceRef: string | null }>(
    `SELECT id, name, kinds, status, source_ref AS "sourceRef" FROM cwos_accounts account
      WHERE workspace_id=$1::uuid AND to_jsonb(account)->>'archived_at' IS NULL ORDER BY name`, [workspaceId]);
  return rows.map(({ sourceRef, ...account }) => ({ ...account,
    mailDomain: sourceRef?.startsWith(DOMAIN_REF) ? sourceRef.slice(DOMAIN_REF.length) : null }));
}

/** The approved file wins; otherwise use the account the owner registered with this sender domain. */
export async function accountForSenderDomain(
  db: V2PgQueryable, workspaceId: string, senderDomain: string, approvedAccountId: string | undefined,
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    // to_jsonb: databases built from the migrations alone have no archived_at column.
    `SELECT id FROM cwos_accounts account WHERE workspace_id=$1::uuid
        AND CASE WHEN $2::text IS NULL THEN source_ref=$3 ELSE id=$2 END
        AND to_jsonb(account)->>'archived_at' IS NULL`,
    [workspaceId, approvedAccountId ?? null, DOMAIN_REF + senderDomain]);
  if (rows.length === 1 && rows[0]) return rows[0].id;
  throw approvedAccountId
    ? new CustomerWorkOsV2Error("ACCOUNT_NOT_FOUND", "account is not available in this workspace")
    : new CustomerWorkOsV2Error("MAIL_SENDER_DOMAIN_NOT_ADMITTED", "sender domain has no approved account");
}

/** Mail may join a project on its own only when the CRM already lists the linked account as a party of that project. */
export async function assertEngagementParty(
  db: V2PgQueryable, workspaceId: string, engagementId: string, accountId: string,
): Promise<void> {
  const { rows } = await db.query<{ party: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM cwos_engagement_parties party
        WHERE party.workspace_id=$1::uuid AND party.engagement_id=engagement.id AND party.account_id=$3
          AND to_jsonb(party)->>'archived_at' IS NULL) AS party
       FROM cwos_engagements engagement WHERE workspace_id=$1::uuid AND id=$2
        AND to_jsonb(engagement)->>'archived_at' IS NULL`, [workspaceId, engagementId, accountId]);
  if (!rows[0]) throw new CustomerWorkOsV2Error("ENGAGEMENT_NOT_FOUND", "engagement is not available in this workspace");
  if (!rows[0].party) throw new CustomerWorkOsV2Error("ENGAGEMENT_PARTY_MISMATCH", "linked account is not a party of this engagement");
}

/** Call inside one workspace-scoped transaction: the account and its audit event commit together. */
export async function createAccount(db: V2PgQueryable, actor: V2Actor, key: string, input: AccountInput) {
  const { workspaceId, principalId } = actor;
  const requestHash = v2Hash({ actor, command, input });
  // Take the runtime's lock before loading the snapshot, including on concurrent retries.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [workspaceId]);
  const store = new PgCwosV2StateStore({
    query: db.query.bind(db),
    withWorkspaceScope: async (scope, fn) => {
      if (scope !== workspaceId) throw new CustomerWorkOsV2Error("CROSS_WORKSPACE", "invalid account scope");
      return fn(db);
    },
  });
  const current = await store.load(workspaceId);
  if (!current) throw new CustomerWorkOsV2Error("BOOTSTRAP_REQUIRED", "operator membership required");
  assertV2ActorCanCommand(current.state, actor, command, input);
  const resultFor = (id: string): RegisteredAccount => ({
    id, name: input.name, kinds: input.kinds, status: "active", mailDomain: input.mailDomain ?? null,
  });
  const [prior] = (await db.query<{ operation_id: string; request_hash: string; result_hash: string }>(
    `SELECT operation_id,request_hash,result_hash FROM cwos_v2_audit_events
      WHERE workspace_id=$1 AND idempotency_key=$2`, [workspaceId, key],
  )).rows;
  if (prior) {
    if (prior.request_hash !== requestHash) {
      throw new CustomerWorkOsV2Error("IDEMPOTENCY_CONFLICT", "key already used for another request");
    }
    // The operation id is the account id, so replay survives the runtime's 500-result window.
    const result = resultFor(prior.operation_id);
    if (v2Hash(result) !== prior.result_hash) throw new CustomerWorkOsV2Error("AUDIT_CHAIN_MISMATCH", "result mismatch");
    return result;
  }
  if (input.mailDomain && (await listAccounts(db, workspaceId)).some(item => item.mailDomain === input.mailDomain)) {
    throw new CustomerWorkOsV2Error("MAIL_DOMAIN_ALREADY_REGISTERED", "sender domain already belongs to an account");
  }
  const result = resultFor(`account-${randomUUID()}`);
  const inserted = await db.query(`INSERT INTO cwos_accounts(id,workspace_id,name,normalized_name,kinds,status,version,source_ref)
    VALUES ($1,$2::uuid,$3,$4,$5::jsonb,$6,1,$7) ON CONFLICT (workspace_id, normalized_name) DO NOTHING`,
  [result.id, workspaceId, result.name, normalizeAccountName(result.name), JSON.stringify(result.kinds), result.status,
    input.mailDomain ? DOMAIN_REF + input.mailDomain : null]);
  if (inserted.rowCount !== 1) throw new CustomerWorkOsV2Error("ACCOUNT_ALREADY_EXISTS", "account name already exists");
  const createdAt = new Date().toISOString();
  await store.compareAndSwap(workspaceId, current.version, {
    ...current, updatedAt: createdAt, updatedByPrincipalId: principalId,
    idempotency: [...current.idempotency, { key, requestHash, statusCode: 201, result, createdAt }].slice(-500),
  }, {
    workspaceId, operationId: result.id, principalId, command, idempotencyKey: key, requestHash,
    beforeStateHash: current.stateHash, afterStateHash: current.stateHash, resultHash: v2Hash(result), createdAt,
  });
  return result;
}

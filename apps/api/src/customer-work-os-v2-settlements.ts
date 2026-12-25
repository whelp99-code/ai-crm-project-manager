import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CustomerWorkOsV2Error, type V2Actor } from "@ai-crm/domain/customer-work-os-v2";
import { v2Hash, type V2PgQueryable } from "./customer-work-os-v2-runtime-core.js";
import { assertV2ActorCanCommand } from "./customer-work-os-v2-runtime-commands.js";
import { PgCwosV2StateStore } from "./customer-work-os-v2-runtime-store.js";

const text = z.string().trim().min(1).max(1000).refine(value => !value.includes("\0"));
const expectedRevision = z.number().int().positive();
export const receiptSchema = z.object({
  expectedRevision,
  amountKrw: z.union([z.number().int().positive().transform(String), z.string().regex(/^[1-9]\d{0,18}$/)]),
  settledOn: z.string().date().refine(value => !value.startsWith("0000")),
  bankReference: text,
  evidence: text,
}).strict();

export const undoSchema = z.object({ expectedRevision, settlementId: text, reason: text }).strict();
type Input = z.infer<typeof receiptSchema> | z.infer<typeof undoSchema>;

interface FinancialItem {
  readonly id: string;
  readonly direction: "IN" | "OUT";
  readonly lifecycle: string;
  readonly revision: number;
  readonly grossAmountKrw: string;
  readonly settledAmountKrw: string;
  readonly accountName: string;
  readonly engagementName: string | null;
  readonly settlements: readonly {
    readonly id: string;
    readonly amountKrw: string;
    readonly settledOn: string;
    readonly bankReference: string;
    readonly evidence: string;
    readonly reversalOfSettlementId: string | null;
  }[];
}

export async function financialItem(db: V2PgQueryable, workspaceId: string, id: string): Promise<FinancialItem> {
  const { rows } = await db.query<FinancialItem>(`
    SELECT f.id, f.direction, f.lifecycle, f.revision, f.gross_amount_krw::text AS "grossAmountKrw",
           a.name AS "accountName", e.name AS "engagementName",
           coalesce(s.total,0)::text AS "settledAmountKrw", coalesce(s.entries,'[]'::jsonb) AS settlements
      FROM cwos_financial_items f
      JOIN cwos_accounts a ON a.workspace_id=f.workspace_id AND a.id=f.account_id
      LEFT JOIN cwos_engagements e ON e.workspace_id=f.workspace_id AND e.id=f.engagement_id
      CROSS JOIN LATERAL (
        SELECT sum(CASE WHEN reversal_of_settlement_id IS NULL THEN amount_krw ELSE -amount_krw END) AS total,
               jsonb_agg(jsonb_build_object('id',id,'amountKrw',amount_krw::text,'settledOn',settled_at,
                 'bankReference',account_or_card,'evidence',evidence_ref,'reversalOfSettlementId',reversal_of_settlement_id)
                 ORDER BY created_at,id) AS entries
          FROM cwos_settlements WHERE workspace_id=f.workspace_id AND financial_item_id=f.id
      ) s
     WHERE f.workspace_id=$1 AND f.id=$2`, [workspaceId, id]);
  if (!rows[0]) throw new CustomerWorkOsV2Error("FINANCIAL_ITEM_NOT_FOUND", "financial item unavailable");
  return rows[0];
}

async function reversal(db: V2PgQueryable, workspaceId: string, item: FinancialItem, input: z.infer<typeof undoSchema>) {
  const [latest] = (await db.query<{ id: string }>(`
    SELECT s.id FROM cwos_settlements s
      JOIN cwos_v2_audit_events a ON a.workspace_id=s.workspace_id AND a.operation_id=s.id
     WHERE s.workspace_id=$1 AND s.financial_item_id=$2 AND a.command='financial.settle'
       AND s.reversal_of_settlement_id IS NULL AND NOT EXISTS (
         SELECT 1 FROM cwos_settlements r WHERE r.workspace_id=s.workspace_id AND r.reversal_of_settlement_id=s.id
       )
     ORDER BY a.sequence DESC LIMIT 1`, [workspaceId, item.id])).rows;
  const original = item.settlements.find(entry => entry.id === input.settlementId);
  const [, lifecycle, after] = input.settlementId.split(":");
  if (!original || latest?.id !== original.id || !lifecycle || after !== item.lifecycle
    || !["BILLED", "OVERDUE", "PARTIAL"].includes(lifecycle)
    || (BigInt(item.settledAmountKrw) > BigInt(original.amountKrw)) !== (lifecycle === "PARTIAL")) {
    throw new CustomerWorkOsV2Error("INVALID_REVERSAL", "undo the latest active receipt on this item");
  }
  return { lifecycle, amountKrw: original.amountKrw, bankReference: original.bankReference,
    settledOn: original.settledOn, evidence: input.reason, reversal: original.id };
}

function receipt(item: FinancialItem, input: z.infer<typeof receiptSchema>) {
  if (!["BILLED", "PARTIAL", "OVERDUE"].includes(item.lifecycle)) {
    throw new CustomerWorkOsV2Error("NOT_BILLED", "an open billed receivable is required");
  }
  if (item.lifecycle === "PARTIAL" && BigInt(item.settledAmountKrw) <= 0n) {
    throw new CustomerWorkOsV2Error("PARTIAL_BALANCE_UNKNOWN", "record the prior received amount before settling an imported partial receivable");
  }
  const total = BigInt(item.settledAmountKrw) + BigInt(input.amountKrw);
  const gross = BigInt(item.grossAmountKrw);
  if (total > gross) throw new CustomerWorkOsV2Error("AMOUNT_EXCEEDS_OPEN", "amount exceeds open receivable");
  return { ...input, lifecycle: total === gross ? "SETTLED" : "PARTIAL", reversal: null };
}

// The immutable operation id doubles as the settlement id. Preserve the transition
// for exact undo and replay even after the runtime's 500-result window rolls off.
function resultFor(settlementId: string, revision: number) {
  const lifecycle = settlementId.split(":")[2];
  if (!lifecycle) throw new CustomerWorkOsV2Error("INVALID_STATE", "missing settlement transition");
  return { settlementId, revision, lifecycle };
}

export async function recordSettlement(
  db: V2PgQueryable, actor: V2Actor, id: string, key: string, input: Input,
) {
  const { workspaceId, principalId } = actor;
  const command = "reason" in input ? "financial.settle.undo" : "financial.settle";
  const requestHash = v2Hash({ actor, command, id, input });
  // Take the runtime's lock before loading the snapshot, including on concurrent retries.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [workspaceId]);
  const store = new PgCwosV2StateStore({
    query: db.query.bind(db),
    withWorkspaceScope: async (scope, fn) => {
      if (scope !== workspaceId) throw new CustomerWorkOsV2Error("CROSS_WORKSPACE", "invalid settlement scope");
      return fn(db);
    },
  });
  const current = await store.load(workspaceId);
  if (!current) throw new CustomerWorkOsV2Error("BOOTSTRAP_REQUIRED", "operator membership required");
  assertV2ActorCanCommand(current.state, actor, command, input);
  const [prior] = (await db.query<{ operation_id: string; request_hash: string; result_hash: string }>(
    `SELECT operation_id,request_hash,result_hash FROM cwos_v2_audit_events
      WHERE workspace_id=$1 AND idempotency_key=$2`, [workspaceId, key],
  )).rows;
  const revision = input.expectedRevision + 1;
  if (prior) {
    if (prior.request_hash !== requestHash) {
      throw new CustomerWorkOsV2Error("IDEMPOTENCY_CONFLICT", "key already used for another request");
    }
    const result = resultFor(prior.operation_id, revision);
    if (v2Hash(result) !== prior.result_hash) throw new CustomerWorkOsV2Error("AUDIT_CHAIN_MISMATCH", "result mismatch");
    return result;
  }
  await db.query("SELECT id FROM cwos_financial_items WHERE workspace_id=$1 AND id=$2 FOR UPDATE", [workspaceId, id]);
  const item = await financialItem(db, workspaceId, id);
  if (item.revision !== input.expectedRevision) {
    throw new CustomerWorkOsV2Error("CONCURRENT_MODIFICATION", "financial item revision changed");
  }
  if (item.direction !== "IN") throw new CustomerWorkOsV2Error("NOT_RECEIVABLE", "incoming items only");
  const row = "reason" in input ? await reversal(db, workspaceId, item, input) : receipt(item, input);
  const operationId = `receipt:${item.lifecycle}:${row.lifecycle}:${randomUUID()}`;
  const result = resultFor(operationId, revision);
  await db.query(`INSERT INTO cwos_settlements
    (id,workspace_id,financial_item_id,direction,amount_krw,settled_at,account_or_card,evidence_ref,reversal_of_settlement_id)
    VALUES ($1,$2,$3,'IN',$4,$5,$6,$7,$8)`,
  [operationId, workspaceId, id, row.amountKrw, row.settledOn, row.bankReference, row.evidence, row.reversal]);
  const updated = await db.query(`UPDATE cwos_financial_items SET lifecycle=$3, revision=revision+1, updated_at=now()
    WHERE workspace_id=$1 AND id=$2 AND revision=$4`, [workspaceId, id, row.lifecycle, item.revision]);
  if (updated.rowCount !== 1) throw new CustomerWorkOsV2Error("CONCURRENT_MODIFICATION", "financial item changed");
  const createdAt = new Date().toISOString();
  const entry = { key, requestHash, statusCode: 200, result, createdAt };
  await store.compareAndSwap(workspaceId, current.version, {
    ...current, updatedAt: createdAt, updatedByPrincipalId: principalId,
    idempotency: [...current.idempotency, entry].slice(-500),
  }, {
    workspaceId, operationId, principalId, command, idempotencyKey: key, requestHash,
    beforeStateHash: current.stateHash, afterStateHash: current.stateHash, resultHash: v2Hash(result), createdAt,
  });
  return result;
}

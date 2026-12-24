import { CustomerWorkOsV2Error, type V2Actor } from "@ai-crm/domain/customer-work-os-v2";
import { v2Hash, type V2PgQueryable } from "./customer-work-os-v2-runtime-core.js";
import { assertV2ActorCanCommand } from "./customer-work-os-v2-runtime-commands.js";
import { PgCwosV2StateStore } from "./customer-work-os-v2-runtime-store.js";

export interface OwnerChange<Result> {
  readonly command: string;
  readonly input: unknown;
  readonly statusCode: 200 | 201;
  /** Unique per change. A replay rebuilds its result from the stored id, past the runtime's 500-result window. */
  readonly operationId: string;
  readonly resultFor: (operationId: string) => Result;
  readonly apply: () => Promise<void>;
}

/** Call inside one workspace-scoped transaction: the rows and their audit event commit together. */
export async function commitOwnerChange<Result>(
  db: V2PgQueryable, actor: V2Actor, key: string, change: OwnerChange<Result>,
): Promise<Result> {
  const { workspaceId, principalId } = actor;
  const { command, input, operationId } = change;
  const requestHash = v2Hash({ actor, command, input });
  // Take the runtime's lock before loading the snapshot, including on concurrent retries.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [workspaceId]);
  const store = new PgCwosV2StateStore({
    query: db.query.bind(db),
    withWorkspaceScope: async (scope, fn) => {
      if (scope !== workspaceId) throw new CustomerWorkOsV2Error("CROSS_WORKSPACE", "invalid owner change scope");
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
  if (prior) {
    if (prior.request_hash !== requestHash) {
      throw new CustomerWorkOsV2Error("IDEMPOTENCY_CONFLICT", "key already used for another request");
    }
    const result = change.resultFor(prior.operation_id);
    if (v2Hash(result) !== prior.result_hash) throw new CustomerWorkOsV2Error("AUDIT_CHAIN_MISMATCH", "result mismatch");
    return result;
  }
  await change.apply();
  const result = change.resultFor(operationId);
  const createdAt = new Date().toISOString();
  await store.compareAndSwap(workspaceId, current.version, {
    ...current, updatedAt: createdAt, updatedByPrincipalId: principalId,
    idempotency: [...current.idempotency,
      { key, requestHash, statusCode: change.statusCode, result, createdAt }].slice(-500),
  }, {
    workspaceId, operationId, principalId, command, idempotencyKey: key, requestHash,
    beforeStateHash: current.stateHash, afterStateHash: current.stateHash, resultHash: v2Hash(result), createdAt,
  });
  return result;
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { OperatorStepUpService } from "../src/operator-step-up.js";
import { operatorPasswordHash, operatorTotpCode } from "../src/operator-auth-crypto.js";
import type { OperatorAuthRecord, OperatorAuthStore } from "../src/operator-auth-store.js";

const socket = process.env.SETTLEMENT_TEST_SOCKET;
const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

function enrollment(password: string): OperatorAuthStore {
  let record: OperatorAuthRecord = {
    generation: 1, enrolled: true, totpPending: false, passwordHash: operatorPasswordHash(password), totpSecret: secret,
  };
  return { read: () => structuredClone(record), write: next => { record = structuredClone(next); } };
}

describe.skipIf(process.env.LIVE_PG_TEST !== "1" || !socket)("owner settlement on disposable PostgreSQL", () => {
  it("checks operator authority and commits one audited receipt per key over HTTP", async () => {
    assert(socket && /^\/tmp\/crm95\.[a-zA-Z0-9]+$/.test(socket));
    assert(!process.env.ADMIN_DATABASE_URL && !process.env.MODEL_GATEWAY_DATABASE_URL);
    const database = "crm_settlement_scratch";
    const db = new Pool({ host: socket, port: 56952, database, user: "postgres" });
    const databaseUrl = `postgresql://ai_crm_runtime_api@localhost:56952/${database}?host=${encodeURIComponent(socket)}`;
    const workspaceId = randomUUID();
    const principalId = "test-owner";
    const password = randomUUID();
    const viewerPassword = randomUUID();
    let now = 59_000;
    const auth = new OperatorStepUpService({
      workspaceId, principalId, now: () => now, sessionSecret: randomUUID(), cookieSecure: false,
      store: enrollment(password), viewer: { principalId: "viewer", store: enrollment(viewerPassword) },
    });
    const config = { authApiKey: randomUUID(), databaseUrl, adminDatabaseUrl: databaseUrl.replace("ai_crm_runtime_api@", "postgres@"),
      pgNotify: false, customerWorkOsV2Profile: "production" } as const;
    const app = createApp({ ...config, customerWorkOsV2OperatorStepUp: auth,
      customerWorkOsV2ActorBinding: { workspaceId, principalId, kind: "human", stepUpVerified: false } });
    const service = createApp({ ...config, customerWorkOsV2MachineBinding: { workspaceId, principalId: "bot", kind: "service" } });
    const headers = { "x-api-key": config.authApiKey, "x-workspace-id": workspaceId,
      "x-principal-id": principalId, "x-principal-kind": "human" };
    const item = `/financial-items/${workspaceId}`;
    const settle = `${item}/settle`;
    const undo = `${settle}/undo`;
    const body = { expectedRevision: 1, amountKrw: 1000, settledOn: "2026-12-22", bankReference: "fixture", evidence: "test-ref" };
    try {
      const check = await db.query("SELECT current_database() AS name");
      assert.equal(check.rows[0].name, database);
      await db.query("INSERT INTO workspaces(id,name) VALUES($1,'settlement scratch')", [workspaceId]);
      await db.query(`INSERT INTO cwos_accounts(id,workspace_id,name,normalized_name,kinds,status)
        VALUES($1::text,$1::uuid,'Customer','customer','["customer"]','active')`, [workspaceId]);
      await db.query(`INSERT INTO cwos_engagements(id,workspace_id,project_key,name,engagement_type,stage,health,owner_principal_id)
        VALUES($1::text,$1::uuid,'TEST','Project','delivery','COLLECTION','normal',$2)`, [workspaceId, principalId]);
      await db.query(`INSERT INTO cwos_financial_items(id,workspace_id,account_id,engagement_id,direction,category,lifecycle,
          net_amount_krw,vat_amount_krw,gross_amount_krw,expected_date)
        SELECT $1::text||suffix,$1::uuid,$1::text,$1::text,direction,'contract_revenue',stage,1000,0,1000,current_date
          FROM (VALUES ('','IN','BILLED'),('-planned','IN','PLANNED'),('-out','OUT','INCURRED'),
            ('-late','IN','OVERDUE'),('-imported-partial','IN','PARTIAL')) AS fixture(suffix,direction,stage)`, [workspaceId]);
      const root = "/api/cwos/v2";
      const base = await app.listen({ host: "127.0.0.1", port: 0 });
      const machine = await service.listen({ host: "127.0.0.1", port: 0 });
      console.log(database, base, machine);
      async function login(value: string) {
        const response = await fetch(base + root + "/operator-step-up", {
          method: "POST", headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ password: value, totp: operatorTotpCode(secret, Math.floor(now / 30_000)) }),
        });
        expect(response.status).toBe(200);
        const cookie = response.headers.get("set-cookie")?.split(";")[0];
        const data: unknown = await response.json();
        assert(cookie && data && typeof data === "object" && "csrf" in data && typeof data.csrf === "string");
        return { cookie, "x-csrf-token": data.csrf };
      }
      const owner = await login(password);
      const viewer = await login(viewerPassword);
      async function call(path: string, key: string, payload: unknown, status: number,
        proof: Record<string, string> = owner, host = base) {
        const method = payload === undefined ? "GET" : "POST";
        const response = await fetch(host + root + path, { method,
          headers: { ...headers, ...proof, ...(key ? { "idempotency-key": key } : {}),
            ...(payload === undefined ? {} : { "content-type": "application/json" }) },
          ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        });
        const data: unknown = await response.json();
        assert(data && typeof data === "object");
        console.log(method, root + path, key, JSON.stringify(payload), "=>", response.status, JSON.stringify(data));
        expect(response.status).toBe(status);
        return data;
      }
      await call("/commands", "register", { expectedVersion: 0, command: "identity.registerPrincipal",
        payload: { id: principalId, kind: "human", displayName: "Owner", active: true } }, 200);
      await call("/commands", "membership", { expectedVersion: 1, command: "identity.addMembership",
        payload: { id: "member", principalId } }, 200);
      const mail = await call("/mail-candidate-review", "", undefined, 200);
      for (const path of [settle, undo, "/mail-candidate-review"]) {
        expect(await call(path, "no-session", body, 403, {})).toMatchObject({ error: "STEP_UP_REQUIRED" });
        expect(await call(path, "viewer", body, 403, viewer)).toMatchObject({ error: "VIEWER_WRITE_FORBIDDEN" });
        expect(await call(path, "service", body, 403, { "x-principal-kind": "service", "x-principal-id": "bot" }, machine))
          .toMatchObject({ error: "STEP_UP_REQUIRED" });
        expect(await call(path, "csrf", body, 403, { cookie: owner.cookie })).toMatchObject({ error: "OPERATOR_CSRF" });
      }
      expect(await call(item, "", undefined, 200)).toMatchObject({ accountName: "Customer", engagementName: "Project",
        grossAmountKrw: "1000", settledAmountKrw: "0", revision: 1, direction: "IN", lifecycle: "BILLED", settlements: [] });
      await call(settle, "", body, 400);
      await call(settle, "invalid", { ...body, amountKrw: 0 }, 400);
      await call(settle, "bad-date", { ...body, settledOn: "2026-02-30" }, 400);
      await call(settle, "large", { ...body, amountKrw: 1001 }, 400);
      await call(`${item}-planned/settle`, "planned", body, 400);
      await call(`${item}-out/settle`, "out", body, 400);
      for (const amountKrw of [300, 1000]) {
        expect(await call(`${item}-imported-partial/settle`, `unknown-prior-${amountKrw}`,
          { ...body, amountKrw }, 400)).toMatchObject({ error: "PARTIAL_BALANCE_UNKNOWN" });
      }
      expect(await call(`${item}-imported-partial`, "", undefined, 200))
        .toMatchObject({ revision: 1, lifecycle: "PARTIAL", settlements: [] });
      await call(settle, "stale", { ...body, expectedRevision: 2 }, 409);
      async function counts(n: number) {
        const result = await db.query(`SELECT
          (SELECT count(*)::int FROM cwos_settlements WHERE workspace_id=$1) AS settlements,
          (SELECT count(*)::int FROM cwos_v2_audit_events WHERE workspace_id=$1 AND command LIKE 'financial.%') AS audits`, [workspaceId]);
        console.log("SQL", result.rows[0]);
        expect(result.rows[0]).toEqual({ settlements: n, audits: n });
      }
      await counts(0);
      // Reject only this scratch request at the audit insert, after the normalized writes.
      const failureKey = `reject-${workspaceId}`;
      const constraint = `scratch_${workspaceId.replaceAll("-", "")}`;
      await db.query(`ALTER TABLE cwos_v2_audit_events ADD CONSTRAINT ${constraint} CHECK (idempotency_key <> '${failureKey}')`);
      try {
        await call(settle, failureKey, body, 500);
        await counts(0);
        expect(await call(item, "", undefined, 200)).toMatchObject({ revision: 1, lifecycle: "BILLED" });
      } finally {
        await db.query(`ALTER TABLE cwos_v2_audit_events DROP CONSTRAINT ${constraint}`);
      }
      const full = await call(settle, "received", body, 200);
      expect(full).toMatchObject({ lifecycle: "SETTLED", revision: 2 });
      await counts(1);
      expect(await call(settle, "received", body, 200)).toEqual(full);
      await counts(1);
      expect(await call(settle, "received", { ...body, evidence: "changed" }, 409)).toMatchObject({ error: "IDEMPOTENCY_CONFLICT" });
      assert("settlementId" in full);
      const correction = { expectedRevision: 2, settlementId: full.settlementId, reason: "wrong match" };
      const reversed = await call(undo, "reverse", correction, 200);
      expect(reversed).toMatchObject({ lifecycle: "BILLED", revision: 3 });
      expect(await call(undo, "reverse", correction, 200)).toEqual(reversed);
      await call(undo, "twice", { ...correction, expectedRevision: 3 }, 400);
      expect(await call(item, "", undefined, 200)).toMatchObject({ settledAmountKrw: "0",
        settlements: [{ id: full.settlementId }, { reversalOfSettlementId: full.settlementId, evidence: "wrong match" }] });
      const part = { ...body, expectedRevision: 3, amountKrw: 300 };
      const pair = await Promise.all([call(settle, "part", part, 200), call(settle, "part", part, 200)]);
      expect(pair[0]).toEqual(pair[1]);
      expect(pair[0]).toMatchObject({ lifecycle: "PARTIAL", revision: 4 });
      await counts(3);
      await call(settle, "over-open", { ...body, expectedRevision: 4, amountKrw: 701 }, 400);
      const rest = await call(settle, "balance", { ...body, expectedRevision: 4, amountKrw: 700 }, 200);
      assert("settlementId" in rest);
      expect(await call(undo, "undo-balance", { ...correction, expectedRevision: 5, settlementId: rest.settlementId }, 200))
        .toMatchObject({ lifecycle: "PARTIAL", revision: 6 });
      expect(await call(item, "", undefined, 200)).toMatchObject({ settledAmountKrw: "300" });
      const late = await call(`${item}-late/settle`, "late", body, 200);
      assert("settlementId" in late);
      expect(await call(`${item}-late/settle/undo`, "undo-late", { ...correction, settlementId: late.settlementId }, 200))
        .toMatchObject({ lifecycle: "OVERDUE" });
      await counts(7);
      expect(await call("/mail-candidate-review", "", undefined, 200)).toMatchObject({ ...mail, runtimeVersion: 9 });
      now += 300_001;
      for (const path of [settle, undo, "/mail-candidate-review"]) {
        expect(await call(path, "expired", body, 401)).toMatchObject({ error: "OPERATOR_PROOF_EXPIRED" });
      }
    } finally {
      await Promise.all([app.close(), service.close(), db.end()]);
      expect(app.server.listening || service.server.listening).toBe(false);
      console.log("HTTP servers closed");
    }
  }, 30_000);
});

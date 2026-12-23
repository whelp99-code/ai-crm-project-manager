import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { createStandaloneCustomerWorkOsV2App } from "../src/customer-work-os-v2-routes.js";
import { registerOperatorSession } from "../src/operator-session-routes.js";
import { OperatorStepUpService } from "../src/operator-step-up.js";
import { operatorPasswordHash } from "../src/operator-auth-crypto.js";
import type { OperatorAuthRecord } from "../src/operator-auth-store.js";

function store(password: string) {
  let record: OperatorAuthRecord = { generation: 1, enrolled: true, totpPending: false,
    passwordHash: operatorPasswordHash(password), totpSecret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" };
  return { read: () => structuredClone(record), write: (next: OperatorAuthRecord) => { record = next; } };
}

const dsn = process.env.ACCOUNT_TEST_DATABASE_URL;
describe.skipIf(process.env.LIVE_PG_TEST !== "1" || !dsn)("owner account HTTP registration", () => {
  it("commits once with audit, rejects conflicts, rolls back and resolves the next candidate", async () => {
    const schema = "registration_" + randomUUID().replaceAll("-", "");
    const url = new URL(dsn!);
    url.searchParams.set("options", "-c search_path=" + schema);
    const databaseUrl = url.href;
    const db = new Pool({ connectionString: databaseUrl });
    const workspaceId = "11111111-2222-4333-8444-555555555555";
    const principalId = "owner-test";
    const operatorStepUp = new OperatorStepUpService({ workspaceId, principalId, sessionSecret: randomUUID(),
      store: store("test-owner-password"), viewer: { principalId: "viewer-test", store: store("test-viewer-password") },
      now: () => 59000, cookieSecure: false });
    const app = createStandaloneCustomerWorkOsV2App({ databaseUrl, operatorStepUp,
      actorBinding: { workspaceId, principalId, kind: "human", stepUpVerified: false } });
    registerOperatorSession(app, operatorStepUp);
    const writer = createStandaloneCustomerWorkOsV2App({ databaseUrl, mailCandidateWriter: true,
      mailSenderAccounts: new Map([["existing.test", "existing"]]),
      actorBinding: { workspaceId, principalId: "writer", kind: "service", stepUpVerified: false } });
    await db.query("CREATE SCHEMA " + schema);
    try {
      const migration = (name: string) => readFileSync(new URL("../../../packages/persistence/migrations/" + name + ".sql", import.meta.url), "utf8");
      await db.query(`CREATE TABLE workspaces(id uuid PRIMARY KEY);
        INSERT INTO workspaces VALUES ('${workspaceId}');
        CREATE TABLE schema_migrations(id text);
        INSERT INTO schema_migrations VALUES ('0019_customer_work_os_v2_runtime');
        ${migration("0012_customer_work_os").split("CREATE TABLE cwos_contacts")[0]}
        ALTER TABLE cwos_accounts ADD COLUMN source_ref text;
        ${migration("0019_customer_work_os_v2_runtime").split("ALTER TABLE")[0]} COMMIT;`);
      const base = await app.listen({ port: 0, host: "127.0.0.1" }) + "/api/cwos/v2/";
      const mail = await writer.listen({ port: 0, host: "127.0.0.1" }) + "/api/cwos/v2/";
      const identity = { "x-workspace-id": workspaceId, "x-principal-id": principalId, "x-principal-kind": "human" };
      const service = { ...identity, "x-principal-id": "writer", "x-principal-kind": "service" };
      const post = (path: string, payload: unknown, headers: Record<string,string>, key: string = randomUUID()) =>
        fetch(path, { method: "POST", headers: { ...headers, "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify(payload) });
      async function login(password: string) {
        const response = await post(base + "operator-step-up", { password, totp: "287082" }, identity);
        expect(response.status).toBe(200);
        return { ...identity, cookie: response.headers.get("set-cookie")!.split(";")[0]!, "x-csrf-token": z.object({ csrf: z.string() }).parse(await response.json()).csrf };
      }
      const owner = await login("test-owner-password");
      const viewer = await login("test-viewer-password");
      let expectedVersion = 0;
      for (const [command, payload] of [
        ["identity.registerPrincipal", { id: principalId, kind: "human", displayName: "Owner", active: true }],
        ["identity.addMembership", { id: "member", principalId }],
        ["identity.registerPrincipal", { id: "writer", kind: "service", displayName: "Writer", active: true }],
        ["identity.addMembership", { id: "writer-member", principalId: "writer" }],
      ]) {
        expect((await post(base + "commands", { command, payload, expectedVersion: expectedVersion++ }, owner)).status).toBe(200);
      }
      const endpoint = base + "owner-accounts";
      const account = { name: "New Company", domain: "NEW.test" };
      for (const headers of [identity, viewer, { ...identity, cookie: owner.cookie }]) {
        expect([401,403]).toContain((await post(endpoint, account, headers)).status);
      }
      expect((await fetch(endpoint, { headers: viewer })).status).toBe(403);
      expect((await post(mail + "owner-accounts", account, service)).status).toBe(403);
      for (const invalid of [{ name: " " }, { domain: "-bad.test" }, { domain: "a@b.com" }, { id: "spoof" }]) {
        expect((await post(endpoint, { ...account, ...invalid }, owner)).status).toBe(400);
      }
      const create = () => post(endpoint, account, owner, "register");
      const [first, replay] = await Promise.all([create(), create()]);
      expect(first.status).toBe(200);
      expect(replay.status).toBe(200);
      const body = z.object({ account: z.object({ id: z.string(), name: z.string(), domain: z.literal("new.test") }) }).parse(await first.json());
      expect(await replay.json()).toEqual(body);
      expect(await (await fetch(endpoint, { headers: owner })).json()).toEqual({ accounts: [body.account] });
      for (const duplicate of [{ domain: "other.test", name: "new  company" }, { name: "Other", domain: "new.test" }]) {
        expect((await post(endpoint, duplicate, owner)).status).toBe(409);
      }
      await db.query("ALTER TABLE cwos_v2_audit_events ADD CHECK (command <> 'account.register') NOT VALID");
      expect((await post(endpoint, { name: "Rollback", domain: "rollback.test" }, owner)).status).toBe(500);
      expect((await db.query("SELECT * FROM cwos_accounts")).rowCount).toBe(1);
      expect((await db.query("SELECT * FROM cwos_v2_audit_events WHERE command='account.register'")).rowCount).toBe(1);
      const created = await post(mail + "mail-candidates", { expectedVersion: 5, provider: "OUTLOOK", mailbox: "in@example.test",
        sourceLocator: "one", providerEventId: "one", subject: "Test", bodyDigest: "a".repeat(64) }, service);
      const candidateId = z.object({ candidate: z.object({ id: z.string() }) }).parse(await created.json()).candidate.id;
      const link = (senderDomain: string) => post(mail + "mail-candidates/auto-link", { expectedVersion: 6, candidateId, senderDomain }, service);
      expect((await link("unknown.test")).status).toBe(403);
      expect(await (await link("new.test")).json()).toMatchObject({ review: { accountId: body.account.id, outcome: "LINKED" } });
    } finally {
      await app.close();
      await writer.close();
      await db.query("DROP SCHEMA " + schema + " CASCADE");
      await db.end();
    }
  }, 20000);
});

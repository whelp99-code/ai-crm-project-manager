import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { operatorPasswordHash, operatorTotpCode } from "../src/operator-auth-crypto.js";
import type { OperatorAuthRecord, OperatorAuthStore } from "../src/operator-auth-store.js";
import { OperatorStepUpService } from "../src/operator-step-up.js";

const url = process.env.DATABASE_URL;
const totpSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const workspaceId = randomUUID();
const principalId = "account-owner";
const writerId = "account-writer";
const apiKey = randomUUID() + randomUUID();
const loginEmail = "owner@example.test";
const path = "/api/cwos/v2/accounts";
type Json = Record<string, unknown>;

function enrollment(password: string): OperatorAuthStore {
  let record: OperatorAuthRecord = {
    generation: 1, enrolled: true, totpPending: false, passwordHash: operatorPasswordHash(password), totpSecret,
  };
  return { read: () => structuredClone(record), write: next => { record = structuredClone(next); } };
}

describe.skipIf(process.env.LIVE_PG_TEST !== "1" || !url)("owner account registration on PostgreSQL", () => {
  let admin: Pool;
  let owner: Record<string, string>;
  let viewer: Record<string, string>;
  let human: ReturnType<typeof createApp>;
  let writer: ReturnType<typeof createApp>;
  let humanOrigin: string;
  let writerOrigin: string;
  const now = 59_000;

  async function call(origin: string, route: string, proof: Record<string, string>, key?: string, body?: unknown) {
    const service = origin === writerOrigin;
    const response = await fetch(origin + route, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-api-key": apiKey, "x-workspace-id": workspaceId, "x-principal-id": service ? writerId : principalId,
        "x-principal-kind": service ? "service" : "human", ...proof, ...(key ? { "idempotency-key": key } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as Json, cookie: response.headers.get("set-cookie") };
  }
  const register = (key: string, body: unknown, proof = owner) => call(humanOrigin, path, proof, key, body);
  const command = async (name: string, payload: { readonly id: string } & Json) => {
    const { body } = await call(humanOrigin, "/api/cwos/v2/state", owner);
    const result = await call(humanOrigin, "/api/cwos/v2/commands", owner, name + payload.id,
      { expectedVersion: body.version ?? 0, command: name, payload });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
  };
  const stored = async () => (await admin.query(
    `SELECT (SELECT count(*)::int FROM cwos_accounts WHERE workspace_id=$1) AS accounts,
            (SELECT count(*)::int FROM cwos_v2_audit_events WHERE workspace_id=$1) AS audits,
            (SELECT version::int FROM cwos_v2_runtime_snapshots WHERE workspace_id=$1) AS version`, [workspaceId])).rows[0];

  beforeAll(async () => {
    assert(url);
    admin = new Pool({ connectionString: url });
    await admin.query("INSERT INTO workspaces(id,name) VALUES($1,'account registration test')", [workspaceId]);
    await admin.query("GRANT SELECT ON schema_migrations TO ai_crm_runtime_api");
    // Run as the deployed least-privilege role, so row security and grants are exercised.
    const scoped = new URL(url);
    scoped.searchParams.set("options", "-c role=ai_crm_runtime_api");
    const config = { authApiKey: apiKey, databaseUrl: scoped.toString(), adminDatabaseUrl: url, pgNotify: false,
      customerWorkOsV2Profile: "production" } as const;
    const password = randomUUID();
    const viewerPassword = randomUUID();
    const stepUp = new OperatorStepUpService({ workspaceId, principalId, loginEmail, now: () => now,
      sessionSecret: randomUUID(), cookieSecure: false, store: enrollment(password),
      viewer: { principalId: "account-viewer", store: enrollment(viewerPassword) } });
    human = createApp({ ...config, customerWorkOsV2OperatorStepUp: stepUp,
      customerWorkOsV2ActorBinding: { workspaceId, principalId, kind: "human", stepUpVerified: false } });
    writer = createApp({ ...config, customerWorkOsV2MachineBinding: { workspaceId, principalId: writerId, kind: "service",
      mailCandidateCreateOnly: true, mailSenderAccounts: new Map([["approved.test", "not-in-this-workspace"]]) } });
    humanOrigin = await human.listen({ host: "127.0.0.1", port: 0 });
    writerOrigin = await writer.listen({ host: "127.0.0.1", port: 0 });
    const login = async (credentials: Json) => {
      const result = await call(humanOrigin, "/api/cwos/v2/operator-step-up", {}, undefined, credentials);
      expect(result.status).toBe(200);
      const cookie = result.cookie?.split(";")[0];
      assert(cookie && typeof result.body.csrf === "string");
      return { cookie, "x-csrf-token": result.body.csrf };
    };
    owner = await login({ email: loginEmail, password });
    viewer = await login({ password: viewerPassword, totp: operatorTotpCode(totpSecret, Math.floor(now / 30_000)) });
    await command("identity.registerPrincipal", { id: principalId, kind: "human", displayName: "Owner", active: true });
    await command("identity.addMembership", { id: "owner-member", principalId });
    await command("identity.registerPrincipal", { id: writerId, kind: "service", displayName: "Writer", active: true });
    await command("identity.addMembership", { id: "writer-member", principalId: writerId });
  });
  afterAll(async () => { await human?.close(); await writer?.close(); await admin?.end(); });

  it("registers once, audits it and replays the same key", async () => {
    const before = await stored();
    const input = { name: "Acme  Korea", kinds: ["customer", "partner"], mailDomain: "ACME.test" };
    const first = await register("create", input);
    expect(first).toMatchObject({ status: 201, body: { account: { name: "Acme  Korea", kinds: ["customer", "partner"],
      status: "active", mailDomain: "acme.test" } } });
    expect((await register("create", input)).body).toEqual(first.body);
    expect(await register("create", { ...input, name: "Other" })).toMatchObject({ status: 409, body: { error: "IDEMPOTENCY_CONFLICT" } });
    expect(await stored()).toEqual({ accounts: before.accounts + 1, audits: before.audits + 1, version: before.version + 1 });
    const { rows } = await admin.query(`SELECT a.normalized_name, a.source_ref, e.command, e.principal_id FROM cwos_accounts a
      JOIN cwos_v2_audit_events e ON e.workspace_id=a.workspace_id AND e.operation_id=a.id WHERE a.workspace_id=$1`, [workspaceId]);
    expect(rows).toEqual([{ normalized_name: "acme korea", source_ref: "mail-domain://acme.test",
      command: "account.create", principal_id: principalId }]);
    expect((await call(humanOrigin, path, viewer)).body).toEqual({ accounts: [first.body.account] });
  });

  it("refuses duplicates and invalid input without writing", async () => {
    const before = await stored();
    const valid = { name: "New", kinds: ["vendor"] };
    for (const [key, body, status, error] of [
      ["dup-name", { ...valid, name: " acme korea " }, 409, "ACCOUNT_ALREADY_EXISTS"],
      ["dup-domain", { ...valid, mailDomain: "acme.test" }, 409, "MAIL_DOMAIN_ALREADY_REGISTERED"],
      ["blank", { ...valid, name: "  " }, 400, "INVALID_INPUT"],
      ["no-kind", { ...valid, kinds: [] }, 400, "INVALID_INPUT"],
      ["bad-kind", { ...valid, kinds: ["owner"] }, 400, "INVALID_INPUT"],
      ["bad-domain", { ...valid, mailDomain: "https://acme.test/x" }, 400, "INVALID_INPUT"],
      ["shared-domain", { ...valid, mailDomain: "Gmail.com" }, 400, "INVALID_INPUT"],
      ["extra", { ...valid, id: "chosen" }, 400, "INVALID_INPUT"],
      ["", valid, 400, "INVALID_HEADER"],
    ] as const) {
      expect(await register(key, body), key).toMatchObject({ status, body: { error } });
    }
    expect(await stored()).toEqual(before);
  });

  it("denies a missing session, viewer, foreign CSRF and the service writer", async () => {
    const before = await stored();
    const body = { name: "Denied", kinds: ["customer"] };
    expect(await register("none", body, {})).toMatchObject({ status: 403, body: { error: "STEP_UP_REQUIRED" } });
    expect(await register("viewer", body, viewer)).toMatchObject({ status: 403, body: { error: "VIEWER_WRITE_FORBIDDEN" } });
    expect(await register("csrf", body, { cookie: owner.cookie ?? "" })).toMatchObject({ status: 403, body: { error: "OPERATOR_CSRF" } });
    expect(await call(writerOrigin, path, {}, "writer", body)).toMatchObject({ status: 403, body: { error: "MAIL_CANDIDATE_CREATE_ONLY" } });
    expect(await call(humanOrigin, "/api/cwos/v2/commands", owner, "generic", { expectedVersion: before.version,
      command: "account.create", payload: body })).toMatchObject({ status: 400 });
    expect(await stored()).toEqual(before);
  });

  it("serializes concurrent requests and rolls the account back when its audit fails", async () => {
    const before = await stored();
    const race = await Promise.all(["race-1", "race-2", "race-3"].map(key => register(key, { name: "Race", kinds: ["customer"] })));
    expect(race.map(result => result.status).sort()).toEqual([201, 409, 409]);
    const retries = await Promise.all([1, 2, 3].map(() => register("same", { name: "Same", kinds: ["customer"] })));
    expect(retries.map(result => result.status)).toEqual([201, 201, 201]);
    expect(new Set(retries.map(result => JSON.stringify(result.body))).size).toBe(1);
    const after = await stored();
    expect(after).toEqual({ accounts: before.accounts + 2, audits: before.audits + 2, version: before.version + 2 });
    await admin.query(`CREATE FUNCTION reject_account_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.idempotency_key='audit-fails' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$`);
    await admin.query("CREATE TRIGGER reject_account_audit BEFORE INSERT ON cwos_v2_audit_events FOR EACH ROW EXECUTE FUNCTION reject_account_audit()");
    try {
      expect((await register("audit-fails", { name: "Rolled back", kinds: ["customer"] })).status).toBe(500);
    } finally {
      await admin.query("DROP TRIGGER reject_account_audit ON cwos_v2_audit_events");
      await admin.query("DROP FUNCTION reject_account_audit()");
    }
    expect(await stored()).toEqual(after);
  });

  it("links mail from a registered domain without a restart and refuses unknown domains or stale approvals", async () => {
    const candidate = async (index: number) => {
      const { version } = await stored();
      const result = await call(writerOrigin, "/api/cwos/v2/mail-candidates", {}, `candidate-${index}`, {
        expectedVersion: version, provider: "OUTLOOK", mailbox: "mail@example.test", sourceLocator: `message-${index}`,
        providerEventId: `message-${index}`, subject: "Proposal", bodyDigest: "a".repeat(64) });
      expect(result.status).toBe(201);
      return (result.body.candidate as { id: string }).id;
    };
    const link = async (candidateId: string, senderDomain: string) => call(writerOrigin, "/api/cwos/v2/mail-candidates/auto-link", {},
      randomUUID(), { expectedVersion: (await stored()).version, candidateId, senderDomain });
    const first = await candidate(1);
    expect(await link(first, "later.test")).toMatchObject({ status: 403, body: { error: "MAIL_SENDER_DOMAIN_NOT_ADMITTED" } });
    const created = await register("later", { name: "Later", kinds: ["vendor"], mailDomain: "later.test" });
    const account = created.body.account as { id: string };
    expect(await link(first, "later.test")).toMatchObject({ status: 200,
      body: { review: { outcome: "LINKED", accountId: account.id, reason: "SENDER_DOMAIN:later.test" } } });
    const second = await candidate(2);
    // The approved file stays authoritative: a stale entry fails instead of falling back.
    await register("approved", { name: "Approved", kinds: ["vendor"], mailDomain: "approved.test" });
    expect(await link(second, "approved.test")).toMatchObject({ status: 404, body: { error: "ACCOUNT_NOT_FOUND" } });
  });
});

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
const principalId = "project-owner";
const apiKey = randomUUID() + randomUUID();
const path = "/api/cwos/v2/projects";
type Json = Record<string, unknown>;

function enrollment(password: string): OperatorAuthStore {
  let record: OperatorAuthRecord = {
    generation: 1, enrolled: true, totpPending: false, passwordHash: operatorPasswordHash(password), totpSecret,
  };
  return { read: () => structuredClone(record), write: next => { record = structuredClone(next); } };
}

describe.skipIf(process.env.LIVE_PG_TEST !== "1" || !url)("owner project changes on PostgreSQL", () => {
  let admin: Pool;
  let app: ReturnType<typeof createApp>;
  let origin: string;
  let owner: Record<string, string>;
  let viewer: Record<string, string>;
  let customerId: string;
  let partnerId: string;
  let now = 59_000;

  async function call(route: string, proof: Record<string, string>, key?: string, body?: unknown) {
    const response = await fetch(origin + route, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-api-key": apiKey, "x-workspace-id": workspaceId, "x-principal-id": principalId, "x-principal-kind": "human",
        ...proof, ...(key ? { "idempotency-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as Json, cookie: response.headers.get("set-cookie") };
  }
  const change = (body: Json, key: string = randomUUID(), proof = owner) => call(path, proof, key, body);
  const read = async (id: string) => {
    const { status, body } = await call(path, owner);
    expect(status, JSON.stringify(body)).toBe(200);
    const project = (body.projects as Json[]).find(item => item.id === id);
    assert(project);
    return project as Json & { version: number; todos: Json[]; log: Json[] };
  };
  const audits = async () => (await admin.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM cwos_v2_audit_events WHERE workspace_id=$1", [workspaceId])).rows[0]?.n;
  const fields = { name: "Example site HCI", stage: "PROPOSAL", nextAction: "Send quote", holder: "us", dueOn: "2030-01-05", note: "First note" };
  const create = async (extra: Json = {}) => {
    const result = await change({ action: "create", customerId, viaId: partnerId, ...fields, ...extra });
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    return (result.body.project as { id: string }).id;
  };

  beforeAll(async () => {
    assert(url);
    admin = new Pool({ connectionString: url });
    await admin.query("INSERT INTO workspaces(id,name) VALUES($1,'project change test')", [workspaceId]);
    await admin.query("GRANT SELECT ON schema_migrations TO ai_crm_runtime_api");
    // Run as the deployed least-privilege role, so row security and grants are exercised.
    const scoped = new URL(url);
    scoped.searchParams.set("options", "-c role=ai_crm_runtime_api");
    const password = randomUUID();
    const viewerPassword = randomUUID();
    app = createApp({ authApiKey: apiKey, databaseUrl: scoped.toString(), adminDatabaseUrl: url, pgNotify: false,
      customerWorkOsV2Profile: "production",
      customerWorkOsV2OperatorStepUp: new OperatorStepUpService({ workspaceId, principalId, loginEmail: "owner@example.test",
        now: () => now, sessionSecret: randomUUID(), cookieSecure: false, store: enrollment(password),
        viewer: { principalId: "project-viewer", store: enrollment(viewerPassword) } }),
      customerWorkOsV2ActorBinding: { workspaceId, principalId, kind: "human", stepUpVerified: false } });
    origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const login = async (credentials: Json) => {
      const result = await call("/api/cwos/v2/operator-step-up", {}, undefined, credentials);
      expect(result.status).toBe(200);
      const cookie = result.cookie?.split(";")[0];
      assert(cookie && typeof result.body.csrf === "string");
      return { cookie, "x-csrf-token": result.body.csrf };
    };
    owner = await login({ email: "owner@example.test", password });
    viewer = await login({ password: viewerPassword, totp: operatorTotpCode(totpSecret, Math.floor(now / 30_000)) });
    for (const [version, command, payload] of [
      [0, "identity.registerPrincipal", { id: principalId, kind: "human", displayName: "Owner", active: true }],
      [1, "identity.addMembership", { id: "owner-member", principalId }],
    ] as const) {
      const result = await call("/api/cwos/v2/commands", owner, command, { expectedVersion: version, command, payload });
      expect(result.status, JSON.stringify(result.body)).toBe(200);
    }
    const account = async (name: string, kind: string) => {
      const result = await call("/api/cwos/v2/accounts", owner, randomUUID(), { name, kinds: [kind] });
      expect(result.status, JSON.stringify(result.body)).toBe(201);
      return (result.body.account as { id: string }).id;
    };
    customerId = await account("Example customer", "customer");
    partnerId = await account("Example partner", "partner");
  }, 60_000);

  afterAll(async () => { await app?.close(); await admin?.end(); });

  it("creates a project once and reads every field back", async () => {
    const key = randomUUID();
    const body = { action: "create", customerId, viaId: partnerId, ...fields };
    const first = await change(body, key);
    const count = await audits();
    const again = await change(body, key);
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.body).toEqual(first.body);
    expect(await audits()).toBe(count);
    const project = await read((first.body.project as { id: string }).id);
    expect(project).toMatchObject({ name: fields.name, stage: "PROPOSAL", note: "First note", version: 1, unsure: false, netKrw: null });
    expect(project.parties).toEqual([{ id: customerId, name: "Example customer", role: "customer" },
      { id: partnerId, name: "Example partner", role: "partner" }]);
    expect(project.todos).toMatchObject([{ text: "Send quote", holder: "us", dueOn: "2030-01-05", mail: null }]);
    expect((await change({ ...body, name: "Other" }, key)).body.error).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("keeps the old name, records the stage change and rejects a stale edit without writing", async () => {
    const id = await create();
    const update = { action: "update", id, expectedVersion: 1, ...fields, name: "Renamed site HCI", stage: "LOST", holder: "customer", note: null };
    expect((await change(update)).status).toBe(200);
    const project = await read(id);
    expect(project).toMatchObject({ name: "Renamed site HCI", stage: "LOST", note: null, version: 2, previousNames: [fields.name] });
    expect(project.log).toMatchObject([{ text: "단계 변경: 제안 → 실패", progress: true }]);
    expect(project.todos).toMatchObject([{ holder: "customer" }]);
    const count = await audits();
    const stale = await change({ ...update, name: "Stale" });
    expect([stale.status, stale.body.error]).toEqual([409, "CONCURRENT_MODIFICATION"]);
    expect((await read(id)).name).toBe("Renamed site HCI");
    expect(await audits()).toBe(count);
  });

  it("lets only one of two simultaneous edits win", async () => {
    const id = await create();
    const edit = (name: string) => change({ action: "update", id, expectedVersion: 1, ...fields, name });
    const results = await Promise.all([edit("Left"), edit("Right")]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    expect((await read(id)).version).toBe(2);
  });

  it("finishes a to-do once, and clearing the next action finishes it too", async () => {
    const id = await create();
    const [todo] = (await read(id)).todos;
    const done = { action: "complete-todo", id, todoId: todo?.id, version: todo?.version };
    expect((await change(done)).status).toBe(200);
    expect((await change(done)).body.error).toBe("TODO_NOT_FOUND");
    expect((await read(id)).todos).toEqual([]);
    const other = await create();
    expect((await change({ action: "update", id: other, expectedVersion: 1, ...fields, nextAction: null, dueOn: null })).status).toBe(200);
    expect((await read(other)).todos).toEqual([]);
  });

  it.each([["replaced", { nextAction: "Order hardware" }], ["handed over", { holder: "partner" }], ["moved", { dueOn: "2030-02-05" }]])(
    "does not finish a next action that was %s after the page was opened", async (_, edit) => {
      const id = await create();
      const [seen] = (await read(id)).todos;
      expect((await change({ action: "update", id, expectedVersion: 1, ...fields, ...edit })).status).toBe(200);
      expect((await change({ action: "complete-todo", id, todoId: seen?.id, version: seen?.version })).body.error).toBe("TODO_NOT_FOUND");
      const [now] = (await read(id)).todos;
      expect(now?.id).toBe(seen?.id);
      expect((await change({ action: "complete-todo", id, todoId: now?.id, version: now?.version })).status).toBe(200);
    });

  it("rejects an edit opened before a to-do was finished instead of bringing the to-do back", async () => {
    const id = await create();
    const [todo] = (await read(id)).todos;
    expect((await change({ action: "complete-todo", id, todoId: todo?.id, version: todo?.version })).status).toBe(200);
    const stale = await change({ action: "update", id, expectedVersion: 1, ...fields, note: "Stale" });
    expect([stale.status, stale.body.error]).toEqual([409, "CONCURRENT_MODIFICATION"]);
    expect(await read(id)).toMatchObject({ version: 2, todos: [], note: "First note" });
  });

  it("finishes every open to-do when the next action is cleared", async () => {
    const id = await create();
    await admin.query(`INSERT INTO cwos_commitments(id,workspace_id,engagement_id,owner_principal_id,description,status,priority,financial_impact,approval_required,version)
      VALUES ($1,$2,$3,'other','Second to-do','WAITING',10,false,false,1)`, [randomUUID(), workspaceId, id]);
    expect((await read(id)).todos).toHaveLength(2);
    expect((await change({ action: "update", id, expectedVersion: 1, ...fields, nextAction: null, dueOn: null })).status).toBe(200);
    expect((await read(id)).todos).toEqual([]);
  });

  it.each([["ACCEPTANCE", "DELIVERY"], ["DISCOVERY", "INQUIRY"], ["CANCELLED", "LOST"]])(
    "keeps the stored %s stage when another field is edited", async (stored, shown) => {
      const id = await create();
      await admin.query("UPDATE cwos_engagements SET stage=$3, terminal_reason='Recorded reason' WHERE workspace_id=$1 AND id=$2", [workspaceId, id, stored]);
      expect((await change({ action: "update", id, expectedVersion: 1, ...fields, stage: shown, note: "Only the note" })).status).toBe(200);
      expect(await read(id)).toMatchObject({ stage: stored, note: "Only the note", log: [] });
    });

  it("shows what is still owed after part payments, and the latest record of a day first", async () => {
    const id = await create();
    const item = randomUUID();
    await admin.query(`INSERT INTO cwos_financial_items(id,workspace_id,engagement_id,account_id,direction,category,lifecycle,net_amount_krw,vat_amount_krw,gross_amount_krw,expected_date,revision)
      VALUES ($1,$2,$3,$4,'IN','contract_revenue','PARTIAL',1000000,100000,1100000,'2030-02-01',1)`, [item, workspaceId, id, customerId]);
    const settle = (settlement: string, amount: number, reversal: string | null) => admin.query(
      `INSERT INTO cwos_settlements(id,workspace_id,financial_item_id,direction,amount_krw,settled_at,account_or_card,evidence_ref,reversal_of_settlement_id)
       VALUES ($1,$2,$3,'IN',$4,'2030-01-01','test','test',$5)`, [settlement, workspaceId, item, amount, reversal]);
    const reversed = randomUUID();
    await settle(randomUUID(), 600000, null);
    await settle(reversed, 200000, null);
    await settle(randomUUID(), 200000, reversed);
    for (const [at, marker, summary] of [["2030-01-01T09:00:00+09:00", "project-progress", "Morning"], ["2030-01-01T17:00:00+09:00", null, "Evening"]]) {
      await admin.query(`INSERT INTO cwos_activities(id,workspace_id,engagement_id,activity_type,occurred_at,summary,evidence_ref,human_reviewed)
        VALUES ($1,$2,$3,'email_in',$4,$5,$6,true)`, [randomUUID(), workspaceId, id, at, summary, marker]);
    }
    const project = await read(id);
    expect([project.netKrw, project.receivableKrw]).toEqual(["1000000", "500000"]);
    expect(project.log.map(entry => entry.text)).toEqual(["Evening", "Morning"]);
  });

  it("keeps the hold reason and the to-do's own status and owner when only the note is edited", async () => {
    const id = await create();
    await admin.query("UPDATE cwos_engagements SET stage='ON_HOLD', terminal_reason='Waiting for budget' WHERE workspace_id=$1 AND id=$2", [workspaceId, id]);
    await admin.query("UPDATE cwos_commitments SET status='IN_PROGRESS', owner_principal_id='colleague' WHERE workspace_id=$1 AND engagement_id=$2", [workspaceId, id]);
    expect((await change({ action: "update", id, expectedVersion: 1, ...fields, holder: "us", stage: "ON_HOLD", note: "Only the note" })).status).toBe(200);
    const stored = async () => (await admin.query(`SELECT e.terminal_reason, c.status, c.owner_principal_id FROM cwos_engagements e
      JOIN cwos_commitments c ON c.engagement_id=e.id WHERE e.workspace_id=$1 AND e.id=$2`, [workspaceId, id])).rows;
    expect(await stored()).toEqual([{ terminal_reason: "Waiting for budget", status: "IN_PROGRESS", owner_principal_id: "colleague" }]);
    expect((await change({ action: "update", id, expectedVersion: 2, ...fields, holder: "customer", stage: "PROPOSAL" })).status).toBe(200);
    expect(await stored()).toEqual([{ terminal_reason: null, status: "WAITING", owner_principal_id: "party:customer" }]);
  });

  it("refuses viewers, unknown accounts and unknown projects", async () => {
    const count = await audits();
    expect((await change({ action: "create", customerId, viaId: null, ...fields }, randomUUID(), viewer)).body.error).toBe("VIEWER_WRITE_FORBIDDEN");
    expect((await change({ action: "create", customerId: "missing", viaId: null, ...fields })).status).toBe(404);
    expect((await change({ action: "update", id: "missing", expectedVersion: 1, ...fields })).status).toBe(404);
    expect((await change({ action: "create", customerId, viaId: null, ...fields, name: " " })).status).toBe(400);
    expect(await audits()).toBe(count);
  });

  it("keeps project edits open for eight hours but asks for a new login on other writes after five minutes", async () => {
    const id = await create();
    const started = now;
    try {
      now = started + 5 * 60_000;
      const command = await call("/api/cwos/v2/commands", owner, randomUUID(), { expectedVersion: 0, command: "identity.addTeam", payload: {} });
      expect([command.status, command.body.error]).toEqual([401, "OPERATOR_PROOF_EXPIRED"]);
      now = started + 8 * 60 * 60_000 - 1;
      expect((await change({ action: "update", id, expectedVersion: 1, ...fields, name: "Late edit" })).status).toBe(200);
      now = started + 8 * 60 * 60_000;
      expect((await change({ action: "update", id, expectedVersion: 2, ...fields })).body.error).toBe("OPERATOR_PROOF_EXPIRED");
    } finally { now = started; }
  });

  describe("quotes", () => {
    const line = { group: "", option: false, category: "Sangfor", model: "HCISUS-1Y", description: "Upgrade", quantity: 3, listPrice: null, unitPrice: 1_100_005, note: "" };
    const draft = { basedOnId: null, title: "Example HCI renewal", date: "2030-01-05", recipient: "Example partner", validity: "4 weeks", terms: "Separate", remarks: "",
      supplier: { registration: "000-00-00000", name: "Example supplier", address: "Example street 1", contact: "Example person" },
      lines: [line, { ...line, model: "Included part", quantity: 0, unitPrice: null }, { ...line, option: true, model: "Quarterly check", quantity: 4, unitPrice: 800_000 }] };
    const save = (body: Json, key: string = randomUUID(), proof = owner) => call("/api/cwos/v2/quotes", proof, key, body);
    const quotesOf = async (projectId: string) => {
      const { status, body } = await call("/api/cwos/v2/quotes", owner);
      expect(status, JSON.stringify(body)).toBe(200);
      return (body.quotes as Json[]).filter(item => item.projectId === projectId);
    };
    const idOf = (result: { body: Json }) => (result.body.quote as { id: string }).id;

    it("totals only the required lines, saves once per key and keeps every version", async () => {
      const projectId = await create();
      const before = await audits();
      const key = randomUUID();
      const body = { projectId, previousId: null, ...draft };
      const [first, second] = await Promise.all([save(body, key), save(body, key)]);
      expect([first.status, second.status, idOf(first) === idOf(second)]).toEqual([201, 201, true]);
      expect(await audits()).toBe((before ?? 0) + 1);
      const next = await save({ ...body, previousId: idOf(first), basedOnId: idOf(first), lines: [{ ...line, unitPrice: 1_000_000 }] });
      expect(next.status, JSON.stringify(next.body)).toBe(201);
      const rows = await quotesOf(projectId);
      expect(rows.map(row => [row.versionLabel, row.status, row.previousId]).toSorted()).toEqual([["v1", "SUPERSEDED", null], ["v2", "DRAFT", idOf(first)]]);
      expect(rows.find(row => row.versionLabel === "v1")?.quote).toMatchObject({ supplyKrw: 3_300_015, vatKrw: 330_002, grossKrw: 3_630_017,
        lines: [{ amount: 3_300_015 }, { amount: null }, { amount: 3_200_000 }] });
      expect(rows.find(row => row.versionLabel === "v2")).toMatchObject({ basedOnId: idOf(first), quote: { supplyKrw: 3_000_000, vatKrw: 300_000 } });
    });

    it("refuses a line too large for an exact total", async () => {
      const projectId = await create();
      const large = await save({ projectId, previousId: null, ...draft, lines: [{ ...line, quantity: 2, unitPrice: 500_000_000_001 }] });
      expect([large.status, large.body.error]).toEqual([400, "INVALID_INPUT"]);
      expect((await save({ projectId, previousId: null, ...draft, lines: [{ ...line, quantity: 2, unitPrice: 500_000_000_000 }] })).status).toBe(201);
    });

    it("starts a quote from the same customer's project only", async () => {
      const source = await create({ name: "Source job" });
      const basedOnId = idOf(await save({ projectId: source, previousId: null, ...draft }));
      const same = await save({ projectId: await create({ name: "Next job" }), previousId: null, ...draft, basedOnId });
      expect(same.status, JSON.stringify(same.body)).toBe(201);
      const other = await create({ name: "Other customer job", customerId: partnerId, viaId: null });
      expect((await save({ projectId: other, previousId: null, ...draft, basedOnId })).body.error).toBe("QUOTE_NOT_FOUND");
      await admin.query(`INSERT INTO cwos_engagement_parties(id,workspace_id,engagement_id,account_id,role,is_primary,commercial_responsibility,delivery_responsibility)
        VALUES($1,$2::uuid,$3,$4,'customer',false,false,false)`, [`party-${randomUUID()}`, workspaceId, other, customerId]);
      expect((await save({ projectId: other, previousId: null, ...draft, basedOnId })).body.error).toBe("QUOTE_NOT_FOUND");
      expect(await quotesOf(other)).toHaveLength(0);
    });

    it("keeps a draft editable, with its source, after the source project moves to another customer", async () => {
      const source = await create({ name: "Moved source job" });
      const basedOnId = idOf(await save({ projectId: source, previousId: null, ...draft }));
      const projectId = await create({ name: "Kept job" });
      const previousId = idOf(await save({ projectId, previousId: null, ...draft, basedOnId }));
      const moved = await admin.query(`UPDATE cwos_engagement_parties SET account_id=$3 WHERE workspace_id=$1::uuid AND engagement_id=$2 AND role='customer'`,
        [workspaceId, source, partnerId]);
      expect(moved.rowCount).toBe(1);
      const edited = await save({ projectId, previousId, ...draft, basedOnId });
      expect(edited.status, JSON.stringify(edited.body)).toBe(201);
      const kept = await admin.query<{ source: string }>("SELECT metadata->>'basedOnId' AS source FROM cwos_artifacts WHERE workspace_id=$1::uuid AND id=$2",
        [workspaceId, idOf(edited)]);
      expect(kept.rows[0]?.source).toBe(basedOnId);
    });

    it("refuses an edit of an older version, a repeated title, another project's quote and a viewer", async () => {
      const projectId = await create();
      const body = { projectId, previousId: null, ...draft };
      const first = idOf(await save(body));
      const edits = await Promise.all(["one", "two"].map(remarks => save({ ...body, previousId: first, remarks })));
      expect(edits.map(result => result.status).toSorted()).toEqual([201, 409]);
      expect(edits.find(result => result.status === 409)?.body.error).toBe("CONCURRENT_MODIFICATION");
      expect((await save(body)).body.error).toBe("QUOTE_TITLE_EXISTS");
      expect((await save({ ...body, projectId: await create(), previousId: first })).status).toBe(404);
      expect((await save({ ...body, title: "Viewer" }, randomUUID(), viewer)).body.error).toBe("VIEWER_WRITE_FORBIDDEN");
      expect((await save({ ...body, title: "No lines", lines: [] })).body.error).toBe("INVALID_INPUT");
      expect(await quotesOf(projectId)).toHaveLength(2);
    });
  });
});

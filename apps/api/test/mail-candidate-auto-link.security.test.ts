import { describe, expect, it } from "vitest";
import type { V2Actor } from "@ai-crm/domain/customer-work-os-v2";
import { createApp } from "../src/app.js";
import { CustomerWorkOsV2RuntimeManager, InMemoryCwosV2StateStore, type V2PgQueryable } from "../src/customer-work-os-v2-runtime.js";

const workspaceId = "11111111-2222-4333-8444-555555555555";
const principalId = "auto-link-writer";
const key = "auto-link-writer-key-0123456789abcdef";
const owner: V2Actor = { workspaceId, principalId: "auto-link-owner", kind: "human", stepUpVerified: true };
const url = "/api/cwos/v2/mail-candidates/auto-link";
const headers = (idempotencyKey: string) => ({ "x-api-key": key, "x-workspace-id": workspaceId, "x-principal-id": principalId,
  "x-principal-kind": "service", "idempotency-key": idempotencyKey, "content-type": "application/json" });

async function fixture(senderAccounts?: ReadonlyMap<string, string>) {
  const store = new InMemoryCwosV2StateStore();
  const runtime = new CustomerWorkOsV2RuntimeManager(store, () => "2026-12-20T00:00:00.000Z");
  for (const [command, input] of [
    ["identity.registerPrincipal", { id: owner.principalId, kind: "human", displayName: "Owner", active: true }],
    ["identity.addMembership", { id: "owner-member", principalId: owner.principalId }],
    ["identity.registerPrincipal", { id: principalId, kind: "service", displayName: "Writer", active: true }],
    ["identity.addMembership", { id: "writer-member", principalId }],
  ] as const) {
    const current = await runtime.read(workspaceId);
    await runtime.command({ workspaceId, actor: owner, expectedVersion: current.version, idempotencyKey: command + input.id, command, payload: input });
  }
  const pool: V2PgQueryable = {
    async query<T>() { return { rows: [] as T[], rowCount: 0 }; },
    async withWorkspaceScope<T>(_scope: string, fn: (db: V2PgQueryable) => Promise<T>) {
      return fn({ async query<R>(_sql: string, values?: readonly unknown[]) {
        const rows = values?.[1] === "acct-acme" ? [{ id: "acct-acme" }] : [];
        return { rows: rows as R[], rowCount: rows.length };
      } });
    },
  };
  const app = createApp({ authApiKey: key, customerWorkOsV2Profile: "test", customerWorkOsV2Store: store,
    customerWorkOsV2NormalizedProjectionPool: pool,
    customerWorkOsV2MachineBinding: { workspaceId, principalId, kind: "service", mailCandidateCreateOnly: true,
      ...(senderAccounts ? { mailSenderAccounts: senderAccounts } : {}) } });
  await app.ready();
  const created = await app.inject({ method: "POST", url: "/api/cwos/v2/mail-candidates", headers: headers("create"), payload: {
    expectedVersion: 4, provider: "OUTLOOK", mailbox: "mail@example.test", sourceLocator: "message-1", providerEventId: "message-1",
    subject: "Proposal", bodyDigest: "a".repeat(64) } });
  return { app, runtime, candidateId: created.json<{ candidate: { id: string } }>().candidate.id };
}

describe("Mail candidate auto-link", () => {
  const admitted = new Map([["acme.test", "acct-acme"], ["gone.test", "acct-archived"]]);

  it("links with the approved account, replays the same request, and refuses a second link", async () => {
    const f = await fixture(admitted);
    try {
      const payload = { expectedVersion: 5, candidateId: f.candidateId, senderDomain: "ACME.test" };
      const first = await f.app.inject({ method: "POST", url, headers: headers("link"), payload });
      expect(first.statusCode).toBe(200);
      expect(first.json()).toMatchObject({ runtimeVersion: 6, review: { outcome: "LINKED", accountId: "acct-acme",
        reason: "SENDER_DOMAIN:acme.test", reviewedByPrincipalId: principalId } });
      expect((await f.app.inject({ method: "POST", url, headers: headers("link"), payload })).statusCode).toBe(200);
      const again = await f.app.inject({ method: "POST", url, headers: headers("link-2"), payload: { ...payload, expectedVersion: 6 } });
      expect(again.json()).toMatchObject({ error: "MAIL_CANDIDATE_ALREADY_REVIEWED" });
      const state = (await f.runtime.read(workspaceId)).state.inbox;
      expect(state.mailCandidateReviews).toHaveLength(1);
      expect(state.mailWorkLinks).toEqual([]);
    } finally { await f.app.close(); }
  });

  it.each([
    ["an unapproved domain", { senderDomain: "other.test" }, 403, "MAIL_SENDER_DOMAIN_NOT_ADMITTED"],
    ["an account the workspace no longer has", { senderDomain: "gone.test" }, 404, "ACCOUNT_NOT_FOUND"],
    ["an account chosen by the caller", { senderDomain: "acme.test", accountId: "acct-other" }, 400, "INVALID_INPUT"],
  ] as const)("refuses %s without writing", async (_name, extra, statusCode, error) => {
    const f = await fixture(admitted);
    try {
      const before = await f.runtime.read(workspaceId);
      const response = await f.app.inject({ method: "POST", url, headers: headers("deny"), payload: { expectedVersion: 5, candidateId: f.candidateId, ...extra } });
      expect(response.statusCode).toBe(statusCode);
      expect(response.json()).toMatchObject({ error });
      expect(await f.runtime.read(workspaceId)).toEqual(before);
    } finally { await f.app.close(); }
  });

  it("stays closed for a writer without an approved list", async () => {
    const f = await fixture();
    try {
      const response = await f.app.inject({ method: "POST", url, headers: headers("closed"), payload: { expectedVersion: 5, candidateId: f.candidateId, senderDomain: "acme.test" } });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: "MAIL_CANDIDATE_CREATE_ONLY" });
    } finally { await f.app.close(); }
  });

  it("is not reachable through the generic command route", async () => {
    const store = new InMemoryCwosV2StateStore();
    const app = createApp({ authApiKey: key, customerWorkOsV2Profile: "test", customerWorkOsV2Store: store,
      customerWorkOsV2MachineBinding: { workspaceId, principalId, kind: "service" } });
    await app.ready();
    try {
      const response = await app.inject({ method: "POST", url: "/api/cwos/v2/commands", headers: headers("generic"),
        payload: { command: "mail.candidate.autoLink", expectedVersion: 0, payload: { candidateId: "x", accountId: "acct-acme" } } });
      expect(response.json()).toMatchObject({ error: "TRUSTED_REVIEW_ROUTE_REQUIRED" });
    } finally { await app.close(); }
  });
});

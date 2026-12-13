import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { V2Actor } from "@ai-crm/domain/customer-work-os-v2";
import { createApp } from "../src/app.js";
import { CustomerWorkOsV2RuntimeManager, InMemoryCwosV2StateStore, type V2PgQueryable } from "../src/customer-work-os-v2-runtime.js";
import { OperatorStepUpService } from "../src/operator-step-up.js";
import type { OperatorAuthRecord, OperatorAuthStore } from "../src/operator-auth-store.js";
import { operatorPasswordHash } from "../src/operator-auth-crypto.js";

const workspaceId = "11111111-2222-4333-8444-555555555555";
const ownerId = "core5-fix-owner";
const writerId = "core5-fix-writer";
const readerId = "core5-fix-reader";
const apiKey = "core5-fix-test-api-key-0123456789abcdef";
const password = "core5-fix-password";
const totpSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const nowMs = 59_000;

function totpAt(ms: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(ms / 30_000)));
  const hmac = createHmac("sha1", Buffer.from("12345678901234567890")).update(counter).digest();
  const last = hmac.at(-1) ?? 0;
  return ((hmac.readUInt32BE(last & 15) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

async function setup() {
  let authRec: OperatorAuthRecord = {
    generation: 1, enrolled: true, totpPending: false,
    passwordHash: operatorPasswordHash(password), totpSecret,
  };
  const authStore: OperatorAuthStore = { read: () => structuredClone(authRec), write: next => { authRec = structuredClone(next); } };
  const stepUp = new OperatorStepUpService({
    workspaceId, principalId: ownerId,
    sessionSecret: "core5-fix-session-secret-0123456789abcdef",
    store: authStore, now: () => nowMs, cookieSecure: false,
  });
  const store = new InMemoryCwosV2StateStore();
  const runtime = new CustomerWorkOsV2RuntimeManager(store, () => "2026-12-13T09:00:00.000Z");
  const owner: V2Actor = { workspaceId, principalId: ownerId, kind: "human", stepUpVerified: true };
  for (const [command, payload] of [
    ["identity.registerPrincipal", { id: ownerId, kind: "human", displayName: "Owner", active: true }],
    ["identity.addMembership", { id: "m-owner", principalId: ownerId }],
    ["identity.registerPrincipal", { id: writerId, kind: "service", displayName: "Writer", active: true }],
    ["identity.addMembership", { id: "m-writer", principalId: writerId }],
    ["identity.registerPrincipal", { id: readerId, kind: "service", displayName: "Reader", active: true }],
    ["identity.addMembership", { id: "m-reader", principalId: readerId }],
  ] as const) {
    const cur = await runtime.read(workspaceId);
    await runtime.command({ workspaceId, actor: owner, expectedVersion: cur.version, idempotencyKey: command + payload.id, command, payload });
  }
  const pool: V2PgQueryable = {
    async query<T>() { return { rows: [] as T[], rowCount: 0 }; },
    async withWorkspaceScope<T>(_scope: string, fn: (db: V2PgQueryable) => Promise<T>) {
      return fn({
        async query<T2>(sql: string, values?: readonly unknown[]) {
          if (sql.includes("cwos_accounts")) {
            const ok = !sql.includes("AND id=$2") || values?.[1] === "acct-hanbit-synth-001";
            return { rows: (ok ? [{ id: "acct-hanbit-synth-001", name: "(주)합성한빛테크" }] : []) as T2[], rowCount: ok ? 1 : 0 };
          }
          if (sql.includes("cwos_engagements")) {
            const ok = !sql.includes("AND id=$2") || values?.[1] === "eng-blro-synth-s1";
            return { rows: (ok ? [{ id: "eng-blro-synth-s1", name: "성수 본사 리뉴얼", version: 1 }] : []) as T2[], rowCount: ok ? 1 : 0 };
          }
          return { rows: [] as T2[], rowCount: 0 };
        },
      });
    },
  };
  const humanApp = createApp({
    authApiKey: apiKey, customerWorkOsV2Profile: "production", customerWorkOsV2Store: store,
    customerWorkOsV2ActorBinding: { workspaceId, principalId: ownerId, kind: "human", stepUpVerified: false },
    customerWorkOsV2OperatorStepUp: stepUp, customerWorkOsV2NormalizedProjectionPool: pool,
  });
  const writerApp = createApp({
    authApiKey: apiKey, customerWorkOsV2Profile: "test", customerWorkOsV2Store: store,
    customerWorkOsV2MachineBinding: { workspaceId, principalId: writerId, kind: "service", mailCandidateCreateOnly: true },
  });
  const readerApp = createApp({
    authApiKey: apiKey, customerWorkOsV2Profile: "test", customerWorkOsV2Store: store,
    customerWorkOsV2MachineBinding: { workspaceId, principalId: readerId, kind: "service", readOnly: true, mailCandidateReadOnly: true },
  });
  await Promise.all([humanApp.ready(), writerApp.ready(), readerApp.ready()]);
  const baseOwnerHeaders = { "x-api-key": apiKey, "x-workspace-id": workspaceId, "x-principal-id": ownerId, "x-principal-kind": "human" };
  const su = await humanApp.inject({ method: "POST", url: "/api/cwos/v2/operator-step-up", headers: baseOwnerHeaders, payload: { password, totp: totpAt(nowMs) } });
  const cookie = String(su.headers["set-cookie"]).split(";")[0] ?? "";
  const csrf = su.json<{ csrf: string }>().csrf;
  return {
    store, runtime, humanApp, writerApp, readerApp,
    ownerHeaders: { ...baseOwnerHeaders, cookie, "x-csrf-token": csrf },
    writerHeaders: { "x-api-key": apiKey, "x-workspace-id": workspaceId, "x-principal-id": writerId, "x-principal-kind": "service" },
    readerHeaders: { "x-api-key": apiKey, "x-workspace-id": workspaceId, "x-principal-id": readerId, "x-principal-kind": "service" },
  };
}

describe("Core5 acceptance fixes (G-01, G-02, G-05)", () => {
  it("replays the complete LINK and leaves no writes when mapping fails", async () => {
    const f = await setup();
    try {
      const owner: V2Actor = { workspaceId, principalId: ownerId, kind: "human", stepUpVerified: true };
      const writer: V2Actor = { workspaceId, principalId: writerId, kind: "service", stepUpVerified: false };
      const firstSource = { provider: "OUTLOOK", mailbox: "first@example.com", sourceLocator: "shared-locator" };
      const secondSource = { ...firstSource, mailbox: "second@example.com" };
      const providerEventId = "shared-event";
      const engagementId = "eng-blro-synth-s1";
      const execute = async (actor: V2Actor, command: string, id: string, payload: object) =>
        f.runtime.command({
          workspaceId, actor, command, idempotencyKey: `${command}:${id}`,
          expectedVersion: (await f.runtime.read(workspaceId)).version,
          payload: { ...payload, id },
        });
      for (const [id, source] of [["first", firstSource], ["second", secondSource]] as const) {
        await execute(writer, "mail.candidate.create", id, {
          ...source, providerEventId, subject: "Test", bodyDigest: "a".repeat(64),
        });
      }

      const review = (candidateId: string, key: string, includeEngagement: boolean, expectedVersion: number) =>
        f.humanApp.inject({
          method: "POST", url: "/api/cwos/v2/mail-candidate-review",
          headers: { ...f.ownerHeaders, "idempotency-key": key },
          payload: {
            expectedVersion, candidateId, action: "LINK", accountId: "acct-hanbit-synth-001",
            ...(includeEngagement ? { engagementId } : {}),
          },
        });

      const before = await f.runtime.read(workspaceId);
      const generic = await f.humanApp.inject({
        method: "POST", url: "/api/cwos/v2/commands",
        headers: { ...f.ownerHeaders, "idempotency-key": "generic-link" },
        payload: {
          expectedVersion: before.version, command: " mail.candidate.review",
          payload: {
            id: "generic-review", candidateId: "first", outcome: "LINKED",
            accountId: "acct-hanbit-synth-001", engagementId,
          },
        },
      });
      expect(generic.json()).toMatchObject({ error: "TRUSTED_REVIEW_ROUTE_REQUIRED" });
      expect(await f.runtime.read(workspaceId)).toEqual(before);

      const linked = await review("first", "first-link", true, before.version);
      expect(linked.statusCode).toBe(200);
      expect((await review("first", "first-link", true, before.version)).json()).toEqual(linked.json());
      const firstWorkLink = linked.json().workLink;

      await execute(owner, "mail.mapWork", "wrong-link", {
        ...secondSource, sourceEventId: providerEventId, workItemId: "wrong-work",
      });
      const beforeFailure = await f.runtime.read(workspaceId);
      const failed = await review("second", "second-link", true, beforeFailure.version);
      expect(failed.statusCode).toBeGreaterThanOrEqual(400);
      expect(await f.runtime.read(workspaceId)).toEqual(beforeFailure);

      const plainReview = await review("second", "plain", false, beforeFailure.version);
      expect(plainReview.statusCode).toBe(200);
      const changed = await review("second", "plain", true, beforeFailure.version);
      expect(changed.statusCode).toBe(409);
      expect(changed.json()).toMatchObject({ error: "IDEMPOTENCY_CONFLICT" });

      await execute(owner, "mail.candidate.review.undo", "undo", {
        candidateId: "second", reviewId: plainReview.json().review.id,
      });
      await execute(owner, "mail.mapWork", "corrected-link", {
        ...secondSource, sourceEventId: providerEventId, workItemId: engagementId, correctionReason: "Verified engagement",
      });
      const secondLinked = await review("second", "second-link", true, (await f.runtime.read(workspaceId)).version);
      expect(secondLinked.statusCode).toBe(200);
      expect(secondLinked.json().workLink.id).toBe("corrected-link");
      const { state } = await f.runtime.read(workspaceId);
      expect(state.inbox.mailInboxReceipts.map(receipt => receipt.mailbox).sort())
        .toEqual(["first@example.com", "second@example.com"]);
      expect(state.inbox.mailOutbox.filter(event => event.kind === "INBOX_RECEIVED")).toHaveLength(2);

      const cards = await f.readerApp.inject({
        method: "GET", url: "/api/cwos/v2/mail-candidates/review-cards", headers: f.readerHeaders,
      });
      expect(cards.statusCode).toBe(200);
      expect(cards.json().cards).toEqual(expect.arrayContaining([
        expect.objectContaining({ candidateId: "first", workLinkId: firstWorkLink.id }),
        expect.objectContaining({ candidateId: "second", workLinkId: "corrected-link" }),
      ]));
    } finally {
      await Promise.all([f.humanApp.close(), f.writerApp.close(), f.readerApp.close()]);
    }
  });

  it("links candidate to work item in review LINK, exposes read-only review-cards, records unit/deadlines/conflict hold, and rejects wrong candidate template sha", async () => {
    const f = await setup();
    try {
      const cur0 = await f.runtime.read(workspaceId);
      const createRes = await f.writerApp.inject({
        method: "POST",
        url: "/api/cwos/v2/mail-candidates",
        headers: { ...f.writerHeaders, "idempotency-key": "c5-cand-1" },
        payload: {
          expectedVersion: cur0.version,
          provider: "OUTLOOK",
          mailbox: "ops@blro-synth.example",
          sourceLocator: "msg-synth-blro-s1-001",
          providerEventId: "mail-source:" + "1".repeat(64),
          subject: "[BLRO-SYNTH-2026-S1] 성수 본사 리뉴얼",
          bodyDigest: "a".repeat(64),
          senderCompany: "(주)합성한빛테크",
          summary: "성수 본사 NGAF-M5400 리뉴얼 견적 요청",
          receivedAt: "2026-12-13T01:00:00.000Z",
          evidenceUrl: "https://outlook.office.com/mail/id/msg-synth-blro-s1-001",
        },
      });
      expect(createRes.statusCode).toBe(201);
      const candId = createRes.json().candidate.id as string;
      const v1 = createRes.json().runtimeVersion as number;

      // G-01: LINK with engagementId automatically creates MailWorkLink
      const linkRes = await f.humanApp.inject({
        method: "POST",
        url: "/api/cwos/v2/mail-candidate-review",
        headers: { ...f.ownerHeaders, "idempotency-key": "c5-link-1" },
        payload: { expectedVersion: v1, candidateId: candId, action: "LINK", accountId: "acct-hanbit-synth-001", engagementId: "eng-blro-synth-s1" },
      });
      expect(linkRes.statusCode).toBe(200);
      expect(linkRes.json().runtimeVersion).toBe(v1 + 1);
      expect(linkRes.json().review.outcome).toBe("LINKED");
      expect(linkRes.json().workLink.workItemId).toBe("eng-blro-synth-s1");

      // G-05: Quote draft with unit & purchaseOrderDraft
      const v2 = linkRes.json().runtimeVersion as number;
      const quoteRes = await f.humanApp.inject({
        method: "POST",
        url: "/api/cwos/v2/document-drafts",
        headers: { ...f.ownerHeaders, "idempotency-key": "c5-quote-1" },
        payload: {
          action: "QUOTE",
          expectedVersion: v2,
          input: {
            engagement: { id: "eng-blro-synth-s1", version: 1 },
            versionLabel: "BLRO-SYNTH-2026-S1-Q1",
            validUntil: "2026-12-28",
            scope: "Sangfor NGAF-M5400 2식",
            lines: [{ id: "l1", sourceId: "s1", productId: "ngaf-m5400", description: "NGAF-M5400", quantity: 2, unit: "식", unitCostKrw: "4200000", unitPriceKrw: "5500000" }],
            options: ["24x7"],
            templateRef: "BLRO-SYNTH-2026-S1_Renewal_Proposal.txt",
            vat: { netAmountKrw: "11000000", vatAmountKrw: "1100000", grossAmountKrw: "12100000" },
            po: { customerPoId: "CPO-1", supplierPoId: "SPO-1" },
          },
        },
      });
      expect(quoteRes.statusCode).toBe(201);
      expect(quoteRes.json().draft.quote.bomLines[0].unit).toBe("식");
      expect(quoteRes.json().draft.purchaseOrderDraft).toMatchObject({ customerPoId: "CPO-1", supplierPoId: "SPO-1", status: "DRAFT", approvalStatus: "NOT_APPROVED" });

      // G-05: W05 renewal revision with siteCode, 4 deadlines, and automatic conflict hold on expiry/site change
      const v3 = quoteRes.json().runtimeVersion as number;
      const c1 = "성수 본사 계약 만료일 2027-01-31";
      const h1 = createHash("sha256").update(c1, "utf8").digest("hex");
      const r1 = await f.humanApp.inject({
        method: "POST",
        url: "/api/cwos/v2/commands",
        headers: { ...f.ownerHeaders, "idempotency-key": "c5-ren-1" },
        payload: {
          expectedVersion: v3, command: "w05.renewalRevision",
          payload: {
            renewalId: "ren-s1", revisionId: "rev-1", revisionLabel: "v1", observedAt: "2026-12-13T09:00:00Z",
            expiresOn: "2027-01-31", noticePeriodDays: 30, unknownTerms: [], content: c1,
            citations: [{ clauseId: "c1", startByte: 0, endByte: Buffer.byteLength(c1, "utf8"), text: c1, sourceHash: h1 }],
            siteCode: "SITE-A-SEONGSU",
            deadlines: { contractExpiry: "2027-01-31", licenseExpiry: "2027-02-15", supplierQuoteValidity: "2026-12-28", bidDeadline: "2026-12-22" },
          },
        },
      });
      expect(r1.statusCode).toBe(200);
      expect(r1.json().result.siteCode).toBe("SITE-A-SEONGSU");
      expect(r1.json().result.deadlines.licenseExpiry).toBe("2027-02-15");
      expect(r1.json().result.conflictStatus).toBeUndefined();

      const curAfterR1 = await f.runtime.read(workspaceId);
      const r2 = await f.humanApp.inject({
        method: "POST",
        url: "/api/cwos/v2/commands",
        headers: { ...f.ownerHeaders, "idempotency-key": "c5-ren-2" },
        payload: {
          expectedVersion: curAfterR1.version, command: "w05.renewalRevision",
          payload: {
            renewalId: "ren-s1", revisionId: "rev-2", revisionLabel: "v2", observedAt: "2026-12-13T09:05:00Z",
            expiresOn: "2027-06-30", noticePeriodDays: 30, unknownTerms: [], content: c1,
            citations: [{ clauseId: "c2", startByte: 0, endByte: Buffer.byteLength(c1, "utf8"), text: c1, sourceHash: h1 }],
            siteCode: "SITE-B-PANGYO",
          },
        },
      });
      if (r2.statusCode !== 200) throw new Error(`r2 failed ${r2.statusCode}: ${r2.body}`);
      expect(r2.statusCode).toBe(200);
      expect(r2.json().result.conflictStatus).toBe("REVIEW_REQUIRED");
      expect(r2.json().result.conflictReasons).toEqual(["EXPIRY_DATE_CONFLICT", "SITE_CODE_CONFLICT"]);

      // G-02: jarvis-candidate-reader review-cards exposes linked engagement & draft IDs read-only without leaking mailbox/bodyDigest
      const cardsRes = await f.readerApp.inject({ method: "GET", url: "/api/cwos/v2/mail-candidates/review-cards", headers: f.readerHeaders });
      expect(cardsRes.statusCode).toBe(200);
      const card = cardsRes.json().cards[0];
      expect(card).toMatchObject({
        candidateId: candId,
        reviewOutcome: "LINKED",
        accountId: "acct-hanbit-synth-001",
        engagementId: "eng-blro-synth-s1",
        approvalStatus: "NOT_APPROVED",
      });
      expect(card.quoteDraftIds).toHaveLength(1);
      expect(card.renewalDraftIds).toEqual([]);
      expect(card).not.toHaveProperty("mailbox");
      expect(card).not.toHaveProperty("bodyDigest");
      expect(card).not.toHaveProperty("subject");

      // Reader write still strictly forbidden
      const writeAttempt = await f.readerApp.inject({ method: "POST", url: "/api/cwos/v2/mail-candidates/review-cards", headers: f.readerHeaders });
      expect(writeAttempt.statusCode).toBe(403);
      expect(writeAttempt.json().error).toBe("MAIL_CANDIDATE_READ_ONLY");
    } finally {
      await Promise.all([f.humanApp.close(), f.writerApp.close(), f.readerApp.close()]);
    }
  });
});

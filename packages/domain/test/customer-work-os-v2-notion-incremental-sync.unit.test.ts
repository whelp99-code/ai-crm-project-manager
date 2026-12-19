import { describe, expect, it } from "vitest";
import {
  decideIncrementalApply,
  diffNotionSync,
  notionSyncFieldEqual,
  type NotionSyncEntity,
  type NotionSyncLiveEntity,
  type NotionSyncSettlement,
} from "../src/customer-work-os-v2/index.js";

const pageId = "3e933ddb-7425-8160-9e87-f498bf9b3957";

function finance(fields: Record<string, unknown>, live: Partial<NotionSyncLiveEntity> = {}): NotionSyncLiveEntity {
  return {
    kind: "financial_item",
    id: "financial-1",
    notionPageId: pageId,
    pageId,
    fields,
    hasSettlement: false,
    ...live,
  };
}

function settlement(amountKrw: string): NotionSyncSettlement {
  return {
    id: "settlement-1",
    financialItemId: "financial-1",
    notionPageId: pageId,
    direction: "OUT",
    amountKrw,
    settledAt: "2026-08-13",
  };
}

const baseFields = {
  net_amount_krw: "100",
  vat_amount_krw: "10",
  gross_amount_krw: "110",
  direction: "OUT",
  account_id: "account-1",
  category: "support",
  lifecycle: "EXPECTED",
};

describe("v2 notion incremental sync", () => {
  it("holds an unsettled money change and keeps the non-money field", () => {
    const desired: NotionSyncEntity = finance({ ...baseFields, gross_amount_krw: "220", category: "fee" });
    const diff = diffNotionSync({
      desired: [desired],
      live: [finance(baseFields)],
      snapshotPageIds: new Set([pageId]),
    });
    expect(diff.holds).toEqual([{ notionPageId: pageId, kind: "financial_item", reason: "AMOUNT_OR_DIRECTION" }]);
    expect(diff.updates.map((row) => row.fields)).toEqual([{ category: "fee" }]);
    expect(diff.deletes).toEqual([]);
    expect(diff.settlementInserts).toEqual([]);
  });

  it("holds a settled money change the same way", () => {
    const diff = diffNotionSync({
      desired: [finance({ ...baseFields, net_amount_krw: "200" })],
      live: [finance(baseFields, { hasSettlement: true })],
      snapshotPageIds: new Set([pageId]),
    });
    expect(diff.updates).toEqual([]);
    expect(diff.holds.map((hold) => hold.reason)).toEqual(["AMOUNT_OR_DIRECTION"]);
  });

  it("holds money when settlement is absent rather than false", () => {
    const live = finance(baseFields);
    const { hasSettlement: _ignored, ...withoutFlag } = live;
    const diff = diffNotionSync({
      desired: [finance({ ...baseFields, vat_amount_krw: "20" })],
      live: [withoutFlag],
      snapshotPageIds: new Set([pageId]),
    });
    expect(diff.updates).toEqual([]);
    expect(diff.holds).toHaveLength(1);
  });

  it("does not insert a settlement for a held money change", () => {
    const diff = diffNotionSync({
      desired: [finance({ ...baseFields, gross_amount_krw: "220" })],
      live: [finance(baseFields)],
      snapshotPageIds: new Set([pageId]),
      desiredSettlements: [settlement("220")],
    });
    expect(diff.settlementInserts).toEqual([]);
    expect(diff.settlementUpdates).toEqual([]);
    expect(diff.holds.some((hold) => hold.reason === "AMOUNT_OR_DIRECTION")).toBe(true);
  });

  it("soft-archives a missing row and never deletes it", () => {
    const diff = diffNotionSync({
      desired: [],
      live: [finance(baseFields)],
      snapshotPageIds: new Set(),
    });
    expect(diff.archives).toEqual([{
      kind: "financial_item",
      id: "financial-1",
      notionPageId: pageId,
      pageId,
      fields: { archived_at: "now", lifecycle: "CANCELLED" },
    }]);
    expect(diff.deletes).toEqual([]);
  });

  it("holds archive of a settled financial row", () => {
    const diff = diffNotionSync({
      desired: [],
      live: [finance({ ...baseFields, lifecycle: "SETTLED" }, { hasSettlement: true })],
      snapshotPageIds: new Set(),
      liveSettlementFinancialItemIds: new Set(["financial-1"]),
    });
    expect(diff.archives).toEqual([]);
    expect(diff.holds.map((hold) => hold.reason)).toEqual(["SETTLED_ARCHIVE"]);
  });

  it("holds a settlement that disappeared from the snapshot", () => {
    const diff = diffNotionSync({
      desired: [finance(baseFields)],
      live: [finance(baseFields)],
      snapshotPageIds: new Set([pageId]),
      desiredSettlements: [],
      liveSettlements: [settlement("110")],
    });
    expect(diff.holds).toEqual([{ notionPageId: pageId, kind: "settlement", reason: "SETTLEMENT_CHANGED" }]);
    expect(diff.updates).toEqual([]);
  });

  it("does not compare settlements when the snapshot carries none", () => {
    const diff = diffNotionSync({
      desired: [finance(baseFields)],
      live: [finance(baseFields)],
      snapshotPageIds: new Set([pageId]),
      liveSettlements: [settlement("110")],
    });
    expect(diff.holds).toEqual([]);
  });

  it("holds a partially settled row against archive and lifecycle change", () => {
    const partial = finance({ ...baseFields, lifecycle: "PARTIAL" });
    const archived = diffNotionSync({ desired: [], live: [partial], snapshotPageIds: new Set() });
    expect(archived.archives).toEqual([]);
    expect(archived.holds.map((hold) => hold.reason)).toEqual(["SETTLED_ARCHIVE"]);

    const changed = diffNotionSync({
      desired: [finance({ ...baseFields, lifecycle: "BILLED" })],
      live: [partial],
      snapshotPageIds: new Set([pageId]),
    });
    expect(changed.updates).toEqual([]);
    expect(changed.holds.map((hold) => hold.reason)).toEqual(["SETTLEMENT_CHANGED"]);
  });

  it("holds a done commitment when the evidence flag is omitted", () => {
    const done: NotionSyncLiveEntity = {
      kind: "commitment",
      id: "commitment-1",
      notionPageId: pageId,
      pageId,
      fields: { description: "send quote", status: "DONE" },
    };
    const changed = diffNotionSync({
      desired: [{ ...done, fields: { description: "send quote", status: "OPEN" } }],
      live: [done],
      snapshotPageIds: new Set([pageId]),
    });
    expect(changed.updates).toEqual([]);
    expect(changed.holds.map((hold) => hold.reason)).toEqual(["COMMITMENT_DONE"]);

    const archived = diffNotionSync({ desired: [], live: [done], snapshotPageIds: new Set() });
    expect(archived.archives).toEqual([]);
    expect(archived.holds.map((hold) => hold.reason)).toEqual(["COMMITMENT_DONE"]);
  });

  it("matches a calendar date with the driver's local-midnight Date", () => {
    expect(notionSyncFieldEqual("2026-08-13", new Date(2026, 7, 13))).toBe(true);
    expect(notionSyncFieldEqual(new Date(2026, 7, 13), "2026-08-13")).toBe(true);
    expect(notionSyncFieldEqual("2026-08-13", new Date("2026-08-13T00:00:00.000Z"))).toBe(true);
    expect(notionSyncFieldEqual("2026-08-13", new Date(2026, 7, 14))).toBe(false);
    expect(notionSyncFieldEqual("2026-08-13", new Date(2026, 7, 13, 15, 30))).toBe(false);
  });

  it("writes nothing when the plan hash was already applied", () => {
    const diff = diffNotionSync({
      desired: [finance({ ...baseFields, category: "fee" })],
      live: [finance(baseFields)],
      snapshotPageIds: new Set([pageId]),
      planHash: "abc",
      appliedPlanHash: "abc",
    });
    expect(diff).toEqual({
      inserts: [], updates: [], archives: [], holds: [],
      settlementInserts: [], settlementUpdates: [], deletes: [],
    });
  });

  it("refuses production apply and Notion writes", () => {
    expect(decideIncrementalApply({
      databaseName: "ai_crm",
      dryRun: false,
      notionWriteRequested: false,
      scratchApplyEnabled: true,
    })).toEqual({ kind: "refused", reason: "PRODUCTION_DATABASE" });
    expect(decideIncrementalApply({
      databaseName: "scratch",
      dryRun: false,
      notionWriteRequested: true,
      scratchApplyEnabled: true,
    })).toEqual({ kind: "refused", reason: "NOTION_WRITE" });
    expect(decideIncrementalApply({
      databaseName: "scratch",
      dryRun: true,
      notionWriteRequested: false,
      scratchApplyEnabled: false,
    })).toEqual({ kind: "dry-run" });
    expect(decideIncrementalApply({
      databaseName: "scratch",
      dryRun: false,
      notionWriteRequested: false,
      scratchApplyEnabled: false,
    })).toEqual({ kind: "refused", reason: "LIVE_APPLY_DISABLED" });
  });
});

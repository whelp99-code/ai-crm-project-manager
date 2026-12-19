// allow: SIZE_OK — one decision table for incremental sync holds; splitting it would duplicate the money policy
import { CustomerWorkOsV2Error } from "./shared.js";

export const PRODUCTION_DATABASE_NAME = "ai_crm";

export const NOTION_SYNC_KINDS = [
  "account",
  "engagement",
  "party",
  "activity",
  "commitment",
  "artifact",
  "financial_item",
] as const;
export type NotionSyncKind = (typeof NOTION_SYNC_KINDS)[number];

export const NOTION_SYNC_HOLD_REASONS = [
  "AMOUNT_OR_DIRECTION",
  "SETTLED_ARCHIVE",
  "SETTLEMENT_CHANGED",
  "COMMITMENT_DONE",
  "CORE5_DRIFT",
  "QUARANTINED",
  "KIND_CHANGED",
  "SCHEMA_REJECT",
  "MISSING_DATE",
] as const;
export type NotionSyncHoldReason = (typeof NOTION_SYNC_HOLD_REASONS)[number];

export interface NotionSyncEntity {
  readonly kind: NotionSyncKind;
  readonly id: string;
  readonly notionPageId: string;
  readonly pageId: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface NotionSyncLiveEntity extends NotionSyncEntity {
  readonly version?: number;
  readonly syncedVersion?: number | null;
  readonly archivedAt?: string | null;
  readonly hasSettlement?: boolean;
  readonly commitmentDoneWithEvidence?: boolean;
}

export interface NotionSyncSettlement {
  readonly id: string;
  readonly financialItemId: string;
  readonly notionPageId: string;
  readonly direction: string;
  readonly amountKrw: string;
  readonly settledAt: string;
}

export interface NotionSyncHold {
  readonly notionPageId: string;
  readonly kind: string;
  readonly reason: NotionSyncHoldReason;
}

export interface NotionSyncArchive {
  readonly kind: NotionSyncKind;
  readonly id: string;
  readonly notionPageId: string;
  readonly pageId: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface NotionSyncDiff {
  readonly inserts: readonly NotionSyncEntity[];
  readonly updates: readonly NotionSyncEntity[];
  readonly archives: readonly NotionSyncArchive[];
  readonly holds: readonly NotionSyncHold[];
  readonly settlementInserts: readonly NotionSyncSettlement[];
  readonly settlementUpdates: readonly never[];
  readonly deletes: readonly never[];
}

export type IncrementalApplyDecision =
  | { readonly kind: "dry-run" }
  | { readonly kind: "scratch-apply" }
  | { readonly kind: "refused"; readonly reason: "PRODUCTION_DATABASE" | "NOTION_WRITE" | "LIVE_APPLY_DISABLED" };

const MONEY_FIELDS = ["net_amount_krw", "vat_amount_krw", "gross_amount_krw", "direction", "account_id"] as const;
const SETTLED_LIFECYCLES: ReadonlySet<unknown> = new Set(["PARTIAL", "SETTLED"]);
const ENGAGEMENT_STAGES = new Set([
  "INQUIRY", "DISCOVERY", "PROPOSAL", "NEGOTIATION", "CONTRACTED", "DELIVERY", "ACCEPTANCE",
  "BILLING", "COLLECTION", "CLOSED", "ON_HOLD", "LOST", "CANCELLED",
]);
const ENGAGEMENT_TYPES = new Set([
  "inquiry", "opportunity", "consulting", "delivery", "support", "maintenance", "renewal", "internal",
]);
const PRIMARY_KINDS = new Set<NotionSyncKind>(["account", "engagement", "activity", "financial_item"]);

function assertNever(value: never): never {
  throw new CustomerWorkOsV2Error("INVALID_INPUT", `unhandled sync kind ${String(value)}`);
}

function updatable(kind: NotionSyncKind): readonly string[] {
  switch (kind) {
    case "account":
      return ["name", "normalized_name", "kinds", "status", "source_ref"];
    case "engagement":
      return ["name", "project_key", "engagement_type", "stage", "source_stage", "start_date", "target_date"];
    case "party":
      return ["role", "is_primary", "commercial_responsibility", "delivery_responsibility"];
    case "activity":
      return ["activity_type", "occurred_at", "summary", "engagement_id", "account_id"];
    case "commitment":
      return ["description", "due_at", "priority", "financial_impact", "status"];
    case "artifact":
      return ["title", "status", "storage_uri", "metadata"];
    case "financial_item":
      return [
        "net_amount_krw", "vat_amount_krw", "gross_amount_krw", "expected_date", "lifecycle",
        "category", "engagement_id", "account_id", "direction",
      ];
    default:
      return assertNever(kind);
  }
}

export function notionSyncFieldEqual(left: unknown, right: unknown): boolean {
  return normalizeField(left) === normalizeField(right) || sameCalendarDate(left, right) || sameCalendarDate(right, left);
}

// pg returns a DATE column as local midnight, which is a different instant from the UTC midnight of the same date outside UTC.
function sameCalendarDate(date: unknown, stored: unknown): boolean {
  if (typeof date !== "string" || !(stored instanceof Date)) return false;
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return parts !== null && new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])).getTime() === stored.getTime();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function canonicalJson(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function normalizeTimestamp(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "string") return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}T00:00:00.000Z`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

function normalizeField(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "bigint") return value.toString();
  const timestamp = normalizeTimestamp(value);
  if (timestamp) return timestamp;
  if (typeof value === "object") return canonicalJson(value);
  return String(value);
}

function changedFields(desired: NotionSyncEntity, live: NotionSyncLiveEntity): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const key of updatable(desired.kind)) {
    if (!(key in desired.fields)) continue;
    if (!notionSyncFieldEqual(desired.fields[key], live.fields[key])) next[key] = desired.fields[key];
  }
  return next;
}

function commitmentDone(live: NotionSyncLiveEntity): boolean {
  return live.commitmentDoneWithEvidence ?? (live.kind === "commitment" && live.fields.status === "DONE");
}

function schemaReject(entity: NotionSyncEntity): boolean {
  if (entity.kind !== "engagement") return false;
  const stage = entity.fields.stage;
  const type = entity.fields.engagement_type;
  if (stage !== undefined && !ENGAGEMENT_STAGES.has(String(stage))) return true;
  return type !== undefined && !ENGAGEMENT_TYPES.has(String(type));
}

function emptyDiff(): NotionSyncDiff {
  return { inserts: [], updates: [], archives: [], holds: [], settlementInserts: [], settlementUpdates: [], deletes: [] };
}

export interface NotionSyncDiffInput {
  readonly desired: readonly NotionSyncEntity[];
  readonly live: readonly NotionSyncLiveEntity[];
  readonly snapshotPageIds: ReadonlySet<string>;
  readonly quarantinedPageIds?: ReadonlySet<string>;
  readonly desiredSettlements?: readonly NotionSyncSettlement[];
  readonly liveSettlementFinancialItemIds?: ReadonlySet<string>;
  readonly liveSettlements?: readonly Omit<NotionSyncSettlement, "notionPageId">[];
  readonly appliedPlanHash?: string;
  readonly planHash?: string;
}

export function diffNotionSync(input: NotionSyncDiffInput): NotionSyncDiff {
  if (input.appliedPlanHash !== undefined && input.appliedPlanHash === input.planHash) return emptyDiff();
  const quarantined = input.quarantinedPageIds ?? new Set<string>();
  const liveById = new Map(input.live.map((row) => [`${row.kind}\u0000${row.id}`, row]));
  const inserts: NotionSyncEntity[] = [];
  const updates: NotionSyncEntity[] = [];
  const holds: NotionSyncHold[] = [];
  const desiredIds = new Set<string>();
  const settled = new Set(input.liveSettlementFinancialItemIds);
  const heldMoneyIds = new Set<string>();
  const liveSettlements = new Map<string, Array<Omit<NotionSyncSettlement, "notionPageId">>>();
  for (const settlement of input.liveSettlements ?? []) {
    settled.add(settlement.financialItemId);
    const rows = liveSettlements.get(settlement.financialItemId) ?? [];
    rows.push(settlement);
    liveSettlements.set(settlement.financialItemId, rows);
  }

  for (const row of input.desired) {
    desiredIds.add(`${row.kind}\u0000${row.id}`);
    if (quarantined.has(row.pageId)) {
      holds.push({ notionPageId: row.pageId, kind: row.kind, reason: "QUARANTINED" });
      continue;
    }
    const liveKind = PRIMARY_KINDS.has(row.kind)
      ? input.live.find((item) => PRIMARY_KINDS.has(item.kind) && item.pageId === row.pageId && item.kind !== row.kind)
      : undefined;
    if (liveKind) {
      holds.push({ notionPageId: row.pageId, kind: row.kind, reason: "KIND_CHANGED" });
      continue;
    }
    const live = liveById.get(`${row.kind}\u0000${row.id}`);
    if (!live) {
      if (schemaReject(row)) {
        holds.push({ notionPageId: row.pageId, kind: row.kind, reason: "SCHEMA_REJECT" });
        continue;
      }
      inserts.push(row);
      continue;
    }
    if (live.syncedVersion != null && (live.version ?? 0) > live.syncedVersion) {
      holds.push({ notionPageId: row.pageId, kind: row.kind, reason: "CORE5_DRIFT" });
      continue;
    }
    if (commitmentDone(live) && Object.keys(changedFields(row, live)).length > 0) {
      holds.push({ notionPageId: row.pageId, kind: row.kind, reason: "COMMITMENT_DONE" });
      continue;
    }
    if (schemaReject(row)) {
      holds.push({ notionPageId: row.pageId, kind: row.kind, reason: "SCHEMA_REJECT" });
      continue;
    }
    const changes = changedFields(row, live);
    if (row.kind === "financial_item") {
      const stopped = Object.keys(changes).filter((key) => (MONEY_FIELDS as readonly string[]).includes(key));
      if (stopped.length > 0) {
        holds.push({ notionPageId: row.pageId, kind: row.kind, reason: "AMOUNT_OR_DIRECTION" });
        heldMoneyIds.add(row.id);
        for (const key of stopped) delete changes[key];
      }
      const lifecycleChanging = "lifecycle" in changes;
      const settledSide = SETTLED_LIFECYCLES.has(row.fields.lifecycle) || SETTLED_LIFECYCLES.has(live.fields.lifecycle) || live.hasSettlement === true || settled.has(row.id);
      if (lifecycleChanging && settledSide) {
        holds.push({ notionPageId: row.pageId, kind: row.kind, reason: "SETTLEMENT_CHANGED" });
        delete changes.lifecycle;
      }
    }
    const rebound = live.notionPageId === row.notionPageId ? {} : { notion_page_id: row.notionPageId };
    const restored = live.archivedAt ? { archived_at: null } : {};
    const fields = { ...changes, ...rebound, ...restored };
    if (Object.keys(fields).length === 0) continue;
    updates.push({ ...row, fields });
  }

  const archives: NotionSyncArchive[] = [];
  for (const live of input.live) {
    if (!live.pageId || live.archivedAt) continue;
    if (desiredIds.has(`${live.kind}\u0000${live.id}`)) continue;
    if (quarantined.has(live.pageId)) {
      holds.push({ notionPageId: live.pageId, kind: live.kind, reason: "QUARANTINED" });
      continue;
    }
    if (input.snapshotPageIds.has(live.pageId)) continue;
    if (live.syncedVersion != null && (live.version ?? 0) > live.syncedVersion) {
      holds.push({ notionPageId: live.pageId, kind: live.kind, reason: "CORE5_DRIFT" });
      continue;
    }
    if (live.kind === "financial_item" && (live.hasSettlement === true || settled.has(live.id) || SETTLED_LIFECYCLES.has(live.fields.lifecycle))) {
      holds.push({ notionPageId: live.pageId, kind: live.kind, reason: "SETTLED_ARCHIVE" });
      continue;
    }
    if (commitmentDone(live)) {
      holds.push({ notionPageId: live.pageId, kind: live.kind, reason: "COMMITMENT_DONE" });
      continue;
    }
    const fields: Record<string, unknown> = { archived_at: "now" };
    if (live.kind === "account") fields.status = "inactive";
    if (live.kind === "commitment") fields.status = "CANCELLED";
    if (live.kind === "artifact") fields.status = "SUPERSEDED";
    if (live.kind === "financial_item") fields.lifecycle = "CANCELLED";
    archives.push({ kind: live.kind, id: live.id, notionPageId: live.notionPageId, pageId: live.pageId, fields });
  }

  const insertedFinancialIds = new Set(inserts.filter((row) => row.kind === "financial_item").map((row) => row.id));
  const settlementInserts: NotionSyncSettlement[] = [];
  for (const row of input.desiredSettlements ?? []) {
    if (heldMoneyIds.has(row.financialItemId)) continue;
    if (!insertedFinancialIds.has(row.financialItemId)) {
      const prior = liveSettlements.get(row.financialItemId);
      const matches = prior?.length === 1 && prior.some((item) =>
        item.direction === row.direction && notionSyncFieldEqual(item.amountKrw, row.amountKrw) &&
        notionSyncFieldEqual(item.settledAt, row.settledAt));
      const alreadyHeld = holds.some((hold) => hold.notionPageId === row.notionPageId);
      if (!alreadyHeld && !matches && (prior !== undefined || !settled.has(row.financialItemId)) &&
          liveById.has(`financial_item\u0000${row.financialItemId}`)) {
        holds.push({ notionPageId: row.notionPageId, kind: "settlement", reason: "SETTLEMENT_CHANGED" });
      }
      continue;
    }
    if (!row.settledAt) {
      holds.push({ notionPageId: row.notionPageId, kind: "settlement", reason: "MISSING_DATE" });
      continue;
    }
    settlementInserts.push(row);
  }

  if (input.desiredSettlements) {
    const stillSettled = new Set(input.desiredSettlements.map((row) => row.financialItemId));
    const heldPages = new Set(holds.map((hold) => hold.notionPageId));
    for (const row of input.desired) {
      const live = row.kind === "financial_item" ? liveById.get(`financial_item\u0000${row.id}`) : undefined;
      if (!live || stillSettled.has(row.id) || heldPages.has(row.pageId) || heldPages.has(row.notionPageId)) continue;
      if (live.hasSettlement === true || settled.has(row.id)) {
        holds.push({ notionPageId: row.notionPageId, kind: "settlement", reason: "SETTLEMENT_CHANGED" });
      }
    }
  }

  return { inserts, updates, archives, holds, settlementInserts, settlementUpdates: [], deletes: [] };
}

export function decideIncrementalApply(input: {
  readonly databaseName: string;
  readonly dryRun: boolean;
  readonly notionWriteRequested: boolean;
  readonly scratchApplyEnabled: boolean;
}): IncrementalApplyDecision {
  if (input.databaseName === PRODUCTION_DATABASE_NAME) {
    return { kind: "refused", reason: "PRODUCTION_DATABASE" };
  }
  if (input.notionWriteRequested) return { kind: "refused", reason: "NOTION_WRITE" };
  if (input.dryRun) return { kind: "dry-run" };
  if (!input.scratchApplyEnabled) return { kind: "refused", reason: "LIVE_APPLY_DISABLED" };
  return { kind: "scratch-apply" };
}

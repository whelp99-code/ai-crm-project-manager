/**
 * Last import from Notion before the Notion connection is retired.
 *
 * Usage: NOTION_IMPORT_DATABASE_URL=... tsx notion-final-import.mts <snapshot.json> <overrides.json> [--apply] [--approval <approval.json>]
 *
 * Without --apply it only reads. Writing to ai_crm needs an approval file whose plan hash and snapshot sha256
 * match this run. Never writes Notion and never prints the connection string.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import {
  diffNotionSync, NotionCwosImportPlanner, resolveNotionWorkspaceId,
  type NotionCwosSnapshot, type NotionOwnerOverrides,
} from "@ai-crm/imports";
import {
  bindExistingArtifactIds, bindExistingEngagementIds, buildNotionSyncDesired, loadLive, syncApprovedNotionPlan,
  type NotionSyncConnection, type NotionSyncProductionApproval,
} from "../src/customer-work-os-notion-sync.js";
import type { NotionPlanRecord } from "../src/customer-work-os-notion.js";
import { installPgDateStringParser } from "../src/pg-date-types.js";

const PRINCIPAL = "notion-final-import";
const RULES = { stage: true, unassignedFinance: true, accountActivity: true, nullExpectedDate: true, counterparty: true };
const STAGES: Record<string, string> = { "제안/견적": "PROPOSAL", "실패": "LOST" };
/** Rows whose own title says they are not projects stay in the archived snapshot only. */
const NOT_A_PROJECT = /^\[(삭제후보|비프로젝트)\]/;

const [snapshotPath, overridesPath] = process.argv.slice(2);
if (!snapshotPath || !overridesPath) throw new Error("usage: notion-final-import.mts <snapshot.json> <overrides.json> [--apply] [--approval <file>]");
const apply = process.argv.includes("--apply");
const approvalPath = process.argv.includes("--approval") ? process.argv[process.argv.indexOf("--approval") + 1] : undefined;
const connectionString = process.env.NOTION_IMPORT_DATABASE_URL;
if (!connectionString) throw new Error("NOTION_IMPORT_DATABASE_URL is required");

const snapshotBytes = readFileSync(snapshotPath);
const snapshotSha256 = `sha256:${createHash("sha256").update(snapshotBytes).digest("hex")}`;
const source = JSON.parse(snapshotBytes.toString("utf8")) as NotionCwosSnapshot;
const snapshot = { ...source, workspaceId: resolveNotionWorkspaceId(source.workspaceId).workspaceId };
const overrides = JSON.parse(readFileSync(overridesPath, "utf8")) as NotionOwnerOverrides;
const planner = new NotionCwosImportPlanner();

function projectText(sourceId: string, column: string): string {
  const value = snapshot.projects.find((row) => row.sourceId === sourceId)?.properties[column];
  return typeof value === "string" ? value.trim() : "";
}

/** Give projects without a key the planner's own LEGACY candidate. A blank stage becomes ON_HOLD, never an active stage. */
function keyMissingProjects(): { merged: NotionOwnerOverrides; keyed: string[]; left: string[] } {
  const merged = structuredClone(overrides);
  const keyed: string[] = [];
  const left: string[] = [];
  for (const row of planner.plan(snapshot, { rules: RULES, overrides }).quarantined) {
    if (!row.reasons.includes("MISSING_PROJECT_KEY")) continue;
    const name = projectText(row.sourceId, "프로젝트명(Title)");
    const projectKey = row.message.match(/candidate (LEGACY-\S+)$/)?.[1];
    if (!projectKey) throw new Error(`no candidate key for ${row.sourceId}`);
    if (NOT_A_PROJECT.test(name)) {
      left.push(name);
      continue;
    }
    const label = projectText(row.sourceId, "프로젝트 단계");
    const stage = label ? STAGES[label] : "ON_HOLD";
    if (!stage) throw new Error(`unmapped stage ${label} for ${name}`);
    merged.stages[row.sourceId] = { stage, engagementType: "opportunity", projectKey } as NotionOwnerOverrides["stages"][string];
    keyed.push(`${projectKey} ${stage} ${name}`);
  }
  return { merged, keyed, left };
}

const { merged, keyed, left } = keyMissingProjects();
const plan = planner.plan(snapshot, { rules: RULES, overrides: merged });
const record: NotionPlanRecord = {
  id: `notion-plan-${plan.planHash.slice(-8)}`,
  workspaceId: snapshot.workspaceId,
  snapshotId: snapshot.snapshotId,
  snapshotHash: snapshot.snapshotHash,
  planHash: plan.planHash,
  capturedAt: snapshot.capturedAt,
  plan,
  status: "APPROVED",
  createdByPrincipalId: PRINCIPAL,
  approvedByPrincipalId: PRINCIPAL,
  createdAt: snapshot.capturedAt,
  approvedAt: snapshot.capturedAt,
  version: 2,
};

installPgDateStringParser(pg);
const pool = new pg.Pool({ connectionString, max: 1, application_name: PRINCIPAL });

async function remaining(): Promise<{ inserts: string[]; updates: string[]; archives: number; holds: string[] }> {
  const connection = await pool.connect();
  try {
    await connection.query("BEGIN READ ONLY");
    await connection.query("SELECT set_config('app.workspace_id', $1, true)", [record.workspaceId]);
    const built = buildNotionSyncDesired(plan, PRINCIPAL);
    const { live, settled } = await loadLive(connection as unknown as NotionSyncConnection, record.workspaceId);
    const diff = diffNotionSync({
      desired: bindExistingArtifactIds(bindExistingEngagementIds(built.desired, live).desired, live),
      live,
      quarantinedPageIds: new Set(plan.quarantined.map((row) => row.sourceId)),
      snapshotPageIds: built.pageIds,
      desiredSettlements: built.settlements,
      liveSettlementFinancialItemIds: settled,
    });
    return {
      inserts: diff.inserts.map((row) => row.kind),
      updates: diff.updates.map((row) => `${row.kind}:${Object.keys(row.fields).sort().join(",")}`),
      archives: diff.archives.length,
      holds: [...built.holds, ...diff.holds].map((row) => `${row.kind}:${row.reason}`),
    };
  } finally {
    await connection.query("ROLLBACK").catch(() => undefined);
    connection.release();
  }
}

try {
  const before = await remaining();
  const approval = approvalPath ? JSON.parse(readFileSync(approvalPath, "utf8")) as NotionSyncProductionApproval : undefined;
  const report = apply
    ? await syncApprovedNotionPlan({ pool, record, principalId: PRINCIPAL, snapshotSha256, ...(approval ? { productionApproval: approval } : {}) })
    : null;
  const quarantine: Record<string, number> = {};
  for (const row of plan.quarantined) {
    const key = `${row.entity}:${row.reasons.join(",")}`;
    quarantine[key] = (quarantine[key] ?? 0) + 1;
  }
  console.log(JSON.stringify({
    planHash: plan.planHash, snapshotSha256, engagements: plan.engagements.length, financialItems: plan.financialItems.length,
    keyed, left, quarantine, before, report, after: apply ? await remaining() : null,
  }, null, 1));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted-url]").slice(0, 600));
  process.exitCode = 1;
} finally {
  await pool.end();
}

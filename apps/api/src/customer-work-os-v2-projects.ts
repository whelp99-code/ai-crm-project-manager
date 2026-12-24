import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CustomerWorkOsV2Error, type V2Actor } from "@ai-crm/domain/customer-work-os-v2";
import type { V2PgQueryable } from "./customer-work-os-v2-runtime-core.js";
import { DOMAIN_REF } from "./customer-work-os-v2-accounts.js";
import { commitOwnerChange } from "./customer-work-os-v2-owner-change.js";

const HOLDERS = ["us", "customer", "partner", "manufacturer"] as const;
const STAGES = ["INQUIRY", "PROPOSAL", "CONTRACTED", "DELIVERY", "BILLING", "CLOSED", "ON_HOLD", "LOST"] as const;
const STAGE_LABEL: Readonly<Record<string, string>> = {
  INQUIRY: "문의", DISCOVERY: "문의", PROPOSAL: "제안", NEGOTIATION: "제안", CONTRACTED: "계약", DELIVERY: "수행",
  ACCEPTANCE: "수행", BILLING: "청구", COLLECTION: "청구", CLOSED: "완료", ON_HOLD: "보류", LOST: "실패", CANCELLED: "실패",
};
/** Markers in cwos_activities.evidence_ref. Every other activity is shown as a record of the project. */
const NOTE = "project-note";
const PREVIOUS_NAME = "previous-name";
const PROGRESS = "project-progress";
const ALIAS = "account-alias";
// to_jsonb: databases built from the migrations alone have no archived_at column.
export const live = (row: string) => `to_jsonb(${row})->>'archived_at' IS NULL`;
const kstDate = (column: string) => `to_char(${column} AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD')`;
const OPEN_TODO = "status IN ('OPEN','IN_PROGRESS','WAITING')";
/** The first open to-do is the next action. The list and the edit must agree on it. */
const TODO_ORDER = "priority DESC, created_at DESC, id";
/** Someone outside the company holds the to-do. Everything else is shown as ours. */
const THEIRS = "c.status='WAITING' AND c.owner_principal_id LIKE 'party:%'";

const text = (max: number) => z.string().trim().min(1).max(max);
const projectFields = {
  name: text(200).refine(value => !/\p{Cc}/u.test(value)),
  stage: z.enum(STAGES),
  nextAction: text(500).nullable(),
  holder: z.enum(HOLDERS),
  dueOn: z.string().date().nullable(),
  note: text(4000).nullable(),
};
export const projectChangeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), customerId: text(200), viaId: text(200).nullable(), ...projectFields }).strict(),
  z.object({ action: z.literal("update"), id: text(200), expectedVersion: z.number().int().positive(), ...projectFields }).strict(),
  z.object({ action: z.literal("complete-todo"), id: text(200), todoId: text(200), version: z.number().int().positive() }).strict(),
]);
type ProjectChange = z.infer<typeof projectChangeSchema>;
type ProjectSave = Exclude<ProjectChange, { action: "complete-todo" }>;

export async function listProjects(db: V2PgQueryable, workspaceId: string) {
  const projects = (await db.query(
    `SELECT e.id, e.version, e.name, e.stage, e.engagement_type AS type, e.health <> 'normal' AS unsure,
       COALESCE((SELECT json_agg(json_build_object('id', a.id, 'name', a.name, 'role', p.role)
                   ORDER BY p.is_primary DESC, a.name)
          FROM cwos_engagement_parties p JOIN cwos_accounts a ON a.workspace_id=p.workspace_id AND a.id=p.account_id
         WHERE p.workspace_id=e.workspace_id AND p.engagement_id=e.id AND ${live("p")}), '[]') AS parties,
       COALESCE((SELECT json_agg(json_build_object('id', c.id, 'version', c.version, 'text', c.description,
                   'holder', CASE WHEN ${THEIRS}
                                  THEN substr(c.owner_principal_id, 7) ELSE 'us' END,
                   'dueOn', ${kstDate("c.due_at")},
                   'mail', CASE WHEN m.id IS NULL THEN NULL ELSE json_build_object('title', m.summary,
                             'on', ${kstDate("m.occurred_at")}, 'href', m.source_uri) END)
                   ORDER BY c.${TODO_ORDER.replaceAll(", ", ", c.")})
          FROM cwos_commitments c LEFT JOIN cwos_activities m ON m.workspace_id=c.workspace_id AND m.id=c.source_activity_id
         WHERE c.workspace_id=e.workspace_id AND c.engagement_id=e.id AND c.${OPEN_TODO} AND ${live("c")}), '[]') AS todos,
       COALESCE((SELECT json_agg(json_build_object('type', v.activity_type, 'at', v.occurred_at, 'on', ${kstDate("v.occurred_at")},
                   'text', v.summary, 'href', v.source_uri, 'progress', v.evidence_ref IS NOT DISTINCT FROM '${PROGRESS}')
                   ORDER BY v.occurred_at DESC, v.evidence_ref IS NOT DISTINCT FROM '${PROGRESS}' DESC, v.id)
          FROM cwos_activities v WHERE v.workspace_id=e.workspace_id AND v.engagement_id=e.id AND ${live("v")}
           AND v.evidence_ref IS DISTINCT FROM '${NOTE}' AND v.evidence_ref IS DISTINCT FROM '${PREVIOUS_NAME}'), '[]') AS log,
       (SELECT v.summary FROM cwos_activities v WHERE v.workspace_id=e.workspace_id AND v.engagement_id=e.id
           AND v.evidence_ref='${NOTE}' AND ${live("v")} LIMIT 1) AS note,
       COALESCE((SELECT json_agg(v.summary ORDER BY v.occurred_at DESC) FROM cwos_activities v
         WHERE v.workspace_id=e.workspace_id AND v.engagement_id=e.id AND v.evidence_ref='${PREVIOUS_NAME}'
           AND ${live("v")}), '[]') AS "previousNames",
       money.net AS "netKrw", COALESCE(money.receivable, '0') AS "receivableKrw", COALESCE(money.unbilled, '0') AS "unbilledKrw"
     FROM cwos_engagements e LEFT JOIN LATERAL (
       SELECT sum(f.net_amount_krw)::text AS net,
              sum(f.gross_amount_krw - paid.krw) FILTER (WHERE f.lifecycle IN ('BILLED','PARTIAL','OVERDUE'))::text AS receivable,
              sum(f.net_amount_krw) FILTER (WHERE f.lifecycle='CONFIRMED')::text AS unbilled
         FROM cwos_financial_items f CROSS JOIN LATERAL (
           SELECT COALESCE(sum(CASE WHEN s.reversal_of_settlement_id IS NULL THEN s.amount_krw ELSE -s.amount_krw END), 0) AS krw
             FROM cwos_settlements s WHERE s.workspace_id=f.workspace_id AND s.financial_item_id=f.id) paid
        WHERE f.workspace_id=e.workspace_id AND f.engagement_id=e.id
          AND f.direction='IN' AND f.lifecycle<>'CANCELLED' AND ${live("f")}) money ON true
    WHERE e.workspace_id=$1::uuid AND ${live("e")} ORDER BY e.name, e.id`, [workspaceId])).rows;
  const accounts = (await db.query(
    `SELECT a.id, a.name, a.kinds,
       CASE WHEN a.source_ref LIKE '${DOMAIN_REF}%' THEN substr(a.source_ref, ${DOMAIN_REF.length + 1}) END AS "mailDomain",
       COALESCE((SELECT json_agg(v.summary ORDER BY v.id) FROM cwos_activities v WHERE v.workspace_id=a.workspace_id
           AND v.account_id=a.id AND v.engagement_id IS NULL AND v.evidence_ref='${ALIAS}' AND ${live("v")}), '[]') AS aliases,
       COALESCE((SELECT json_agg(json_build_object('name', c.name, 'title', c.title, 'email', c.email, 'phone', c.phone)
           ORDER BY c.name, c.id) FROM cwos_contacts c WHERE c.workspace_id=a.workspace_id AND c.account_id=a.id), '[]') AS contacts
     FROM cwos_accounts a WHERE a.workspace_id=$1::uuid AND ${live("a")} ORDER BY a.name`, [workspaceId])).rows;
  return { projects, accounts };
}

async function addActivity(
  db: V2PgQueryable, workspaceId: string, projectId: string, type: "note" | "decision", marker: string, summary: string,
): Promise<void> {
  await db.query(`INSERT INTO cwos_activities(id,workspace_id,engagement_id,activity_type,occurred_at,summary,evidence_ref,human_reviewed)
    VALUES ($1,$2::uuid,$3,$4,now(),$5,$6,true)`, [`activity-${randomUUID()}`, workspaceId, projectId, type, summary, marker]);
}

async function saveNextAction(
  db: V2PgQueryable, actor: V2Actor, projectId: string, input: ProjectSave, evidence: string,
): Promise<void> {
  const { workspaceId, principalId } = actor;
  if (input.nextAction === null) {
    await db.query(`UPDATE cwos_commitments c SET status='DONE', completion_evidence_ref=$3, version=version+1, updated_at=now()
      WHERE workspace_id=$1::uuid AND engagement_id=$2 AND ${OPEN_TODO} AND ${live("c")}`, [workspaceId, projectId, evidence]);
    return;
  }
  const [current] = (await db.query<{ id: string }>(`SELECT id FROM cwos_commitments c WHERE workspace_id=$1::uuid
      AND engagement_id=$2 AND ${OPEN_TODO} AND ${live("c")} ORDER BY ${TODO_ORDER} LIMIT 1`,
  [workspaceId, projectId])).rows;
  const ours = input.holder === "us";
  const values = [current?.id ?? `commitment-${randomUUID()}`, workspaceId, input.nextAction, ours ? principalId : `party:${input.holder}`,
    input.dueOn && `${input.dueOn}T00:00:00+09:00`, ours ? "OPEN" : "WAITING"];
  if (current) {
    // A to-do that was ours and stays ours keeps its own owner and progress.
    const kept = `$6::text='OPEN' AND NOT (${THEIRS})`;
    await db.query(`UPDATE cwos_commitments c SET description=$3, due_at=$5::timestamptz,
      owner_principal_id=CASE WHEN ${kept} THEN c.owner_principal_id ELSE $4 END,
      status=CASE WHEN ${kept} THEN c.status ELSE $6::text END,
      source_activity_id=CASE WHEN description=$3 THEN source_activity_id END,
      version=version+1, updated_at=now() WHERE id=$1 AND workspace_id=$2::uuid`, values);
  } else {
    await db.query(`INSERT INTO cwos_commitments(id,workspace_id,description,owner_principal_id,due_at,status,engagement_id,
        priority,financial_impact,approval_required,version)
      VALUES ($1,$2::uuid,$3,$4,$5::timestamptz,$6,$7,50,false,false,1)`, [...values, projectId]);
  }
}

async function finishTodo(
  db: V2PgQueryable, workspaceId: string, projectId: string, todo: { readonly todoId: string; readonly version: number }, evidence: string,
): Promise<void> {
  // A new project version makes an edit form opened earlier fail, so it cannot write the finished to-do back.
  const project = await db.query(`UPDATE cwos_engagements e SET version=version+1, updated_at=now()
    WHERE workspace_id=$1::uuid AND id=$2 AND ${live("e")}`, [workspaceId, projectId]);
  if (project.rowCount !== 1) throw new CustomerWorkOsV2Error("ENGAGEMENT_NOT_FOUND", "project is not available in this workspace");
  // An edit rewrites the next action in place: its text, holder or due date. Only the version the person saw may be finished.
  const done = await db.query(`UPDATE cwos_commitments c SET status='DONE', completion_evidence_ref=$4, version=version+1, updated_at=now()
    WHERE workspace_id=$1::uuid AND engagement_id=$2 AND id=$3 AND version=$5 AND ${OPEN_TODO} AND ${live("c")}`,
  [workspaceId, projectId, todo.todoId, evidence, todo.version]);
  if (done.rowCount !== 1) throw new CustomerWorkOsV2Error("TODO_NOT_FOUND", "open to-do is not available in this project");
}

async function insertProject(
  db: V2PgQueryable, actor: V2Actor, id: string, input: Extract<ProjectChange, { action: "create" }>,
): Promise<void> {
  const { workspaceId, principalId } = actor;
  if (input.customerId === input.viaId) throw new CustomerWorkOsV2Error("INVALID_INPUT", "customer and partner must differ");
  const accountIds = [input.customerId, ...(input.viaId ? [input.viaId] : [])];
  const { rows } = await db.query<{ id: string }>(`SELECT id FROM cwos_accounts a WHERE workspace_id=$1::uuid
    AND id=ANY($2::text[]) AND ${live("a")}`, [workspaceId, accountIds]);
  if (rows.length !== accountIds.length) throw new CustomerWorkOsV2Error("ACCOUNT_NOT_FOUND", "account is not available in this workspace");
  await db.query(`INSERT INTO cwos_engagements(id,workspace_id,project_key,name,engagement_type,stage,health,owner_principal_id,terminal_reason,version)
    VALUES ($1,$2::uuid,$1,$3,'opportunity',$4,'normal',$5,$6,1)`,
  [id, workspaceId, input.name, input.stage, principalId, input.stage === "LOST" ? "OWNER_MARKED" : null]);
  for (const [index, accountId] of accountIds.entries()) {
    await db.query(`INSERT INTO cwos_engagement_parties(id,workspace_id,engagement_id,account_id,role,is_primary,commercial_responsibility,delivery_responsibility)
      VALUES ($1,$2::uuid,$3,$4,$5,$6,false,false)`,
    [`party-${randomUUID()}`, workspaceId, id, accountId, index === 0 ? "customer" : "partner", index === 0]);
  }
}

async function updateProject(
  db: V2PgQueryable, workspaceId: string, input: Extract<ProjectChange, { action: "update" }>,
): Promise<void> {
  const [before] = (await db.query<{ name: string; stage: string; version: number }>(
    `SELECT name, stage, version FROM cwos_engagements e WHERE workspace_id=$1::uuid AND id=$2 AND ${live("e")} FOR UPDATE`,
    [workspaceId, input.id])).rows;
  if (!before) throw new CustomerWorkOsV2Error("ENGAGEMENT_NOT_FOUND", "project is not available in this workspace");
  if (before.version !== input.expectedVersion) {
    throw new CustomerWorkOsV2Error("CONCURRENT_MODIFICATION", "project changed after it was opened");
  }
  const [from, to] = [STAGE_LABEL[before.stage], STAGE_LABEL[input.stage]];
  // The screens show fewer stages than are stored. The same label means the owner left the stage alone.
  const stage = from === to ? before.stage : input.stage;
  // A person has now read the record, so the "needs checking" mark goes away.
  await db.query(`UPDATE cwos_engagements SET name=$3, stage=$4, health='normal', version=version+1, updated_at=now(),
      terminal_reason=CASE WHEN $4 IN ('LOST','CANCELLED') THEN COALESCE(terminal_reason,'OWNER_MARKED')
                           WHEN stage=$4 THEN terminal_reason END
    WHERE workspace_id=$1::uuid AND id=$2`, [workspaceId, input.id, input.name, stage]);
  if (before.name !== input.name) await addActivity(db, workspaceId, input.id, "note", PREVIOUS_NAME, before.name);
  if (from !== to) await addActivity(db, workspaceId, input.id, "decision", PROGRESS, `단계 변경: ${from} → ${to}`);
}

async function saveNote(db: V2PgQueryable, workspaceId: string, projectId: string, note: string | null): Promise<void> {
  const [before] = (await db.query<{ summary: string }>(`SELECT summary FROM cwos_activities v WHERE workspace_id=$1::uuid
    AND engagement_id=$2 AND evidence_ref='${NOTE}' AND ${live("v")}`, [workspaceId, projectId])).rows;
  if ((before?.summary ?? null) === note) return;
  await db.query(`DELETE FROM cwos_activities v WHERE workspace_id=$1::uuid AND engagement_id=$2 AND evidence_ref='${NOTE}' AND ${live("v")}`,
    [workspaceId, projectId]);
  if (note !== null) await addActivity(db, workspaceId, projectId, "note", NOTE, note);
}

/** Call inside one workspace-scoped transaction. Touches CRM project rows only: no invoice, payment or ledger. */
export function changeProject(db: V2PgQueryable, actor: V2Actor, key: string, input: ProjectChange): Promise<{ id: string }> {
  const creating = input.action === "create";
  const operationId = `${creating ? "engagement" : "project-change"}-${randomUUID()}`;
  const evidence = `owner-change:${operationId}`;
  return commitOwnerChange(db, actor, key, {
    command: `project.${input.action}`, input, statusCode: creating ? 201 : 200, operationId,
    resultFor: stored => ({ id: creating ? stored : input.id }),
    apply: async () => {
      if (input.action === "complete-todo") return finishTodo(db, actor.workspaceId, input.id, input, evidence);
      const id = creating ? operationId : input.id;
      if (input.action === "create") await insertProject(db, actor, id, input);
      else await updateProject(db, actor.workspaceId, input);
      await saveNextAction(db, actor, id, input, evidence);
      await saveNote(db, actor.workspaceId, id, input.note);
    },
  });
}

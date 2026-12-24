import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CustomerWorkOsV2Error, type V2Actor } from "@ai-crm/domain/customer-work-os-v2";
import type { V2PgQueryable } from "./customer-work-os-v2-runtime-core.js";
import { commitOwnerChange } from "./customer-work-os-v2-owner-change.js";
import { live } from "./customer-work-os-v2-projects.js";

const text = (max: number) => z.string().trim().max(max);
const MAX_WON = 1_000_000_000_000;
const won = z.number().int().min(-MAX_WON).max(MAX_WON);
const lineSchema = z.object({
  group: text(100), option: z.boolean(), category: text(200), model: text(200), description: text(4000),
  quantity: z.number().int().min(0).max(1_000_000), listPrice: won.nullable(), unitPrice: won.nullable(), note: text(1000),
}).strict().refine(line => line.model !== "" || line.description !== "" || line.category !== "")
  // Keeps every total an exact whole number.
  .refine(line => Math.abs(line.quantity * (line.unitPrice ?? 0)) <= MAX_WON);
export const quoteSaveSchema = z.object({
  projectId: text(200).min(1), previousId: text(200).min(1).nullable(), basedOnId: text(200).min(1).nullable(),
  title: text(200).min(1).refine(value => !/\p{Cc}/u.test(value)), date: z.string().date(), recipient: text(200).min(1),
  validity: text(200).min(1), terms: text(200).min(1), remarks: text(4000),
  supplier: z.object({ registration: text(50), name: text(100).min(1), address: text(300), contact: text(300) }).strict(),
  lines: z.array(lineSchema).min(1).max(100),
}).strict();
type QuoteSave = z.infer<typeof quoteSaveSchema>;

/** As on the company form, an optional line is printed but never totalled, and a part without a price is included in another line. */
export function quoteTotals(lines: readonly { readonly option: boolean; readonly quantity: number; readonly unitPrice: number | null }[]) {
  const supplyKrw = lines.filter(line => !line.option).reduce((sum, line) => sum + line.quantity * (line.unitPrice ?? 0), 0);
  const vatKrw = Math.round(supplyKrw / 10);
  return { supplyKrw, vatKrw, grossKrw: supplyKrw + vatKrw };
}

/** Every version stays readable. "current" is the newest version of its title. */
export async function listQuotes(db: V2PgQueryable, workspaceId: string) {
  const { rows } = await db.query(
    `SELECT a.id, a.engagement_id AS "projectId", a.title, a.version_label AS "versionLabel", a.status,
       a.supersedes_artifact_id AS "previousId", a.metadata->'quote' AS quote, a.metadata->>'basedOnId' AS "basedOnId",
       CASE WHEN a.storage_uri LIKE 'https://%' THEN a.storage_uri END AS "sourceHref", a.metadata->>'sourceName' AS "sourceName"
     FROM cwos_artifacts a WHERE a.workspace_id=$1::uuid AND a.artifact_type='customer_quote' AND a.metadata ? 'quote' AND ${live("a")}
     ORDER BY a.metadata->'quote'->>'date' DESC, a.created_at DESC, a.id`, [workspaceId]);
  return rows;
}

/** The customer the project screens show: the primary one first, then by name. */
const customerOf = (projectId: "$2" | "$3") => `(SELECT p.account_id FROM cwos_engagement_parties p
  JOIN cwos_accounts a ON a.workspace_id=p.workspace_id AND a.id=p.account_id
  WHERE p.workspace_id=$1::uuid AND p.engagement_id=${projectId} AND p.role='customer' AND ${live("p")} ORDER BY p.is_primary DESC, a.name LIMIT 1)`;

/** Call inside one workspace-scoped transaction. Saves a draft: nothing is sent, invoiced or posted. */
export function saveQuote(db: V2PgQueryable, actor: V2Actor, key: string, input: QuoteSave): Promise<{ id: string }> {
  const { workspaceId } = actor;
  const operationId = `quote-${randomUUID()}`;
  const find = async (id: string) => (await db.query<{ projectId: string; title: string; status: string; label: string; basedOnId: string | null; next: string | null }>(
    `SELECT a.engagement_id AS "projectId", a.title, a.status, a.version_label AS label, a.metadata->>'basedOnId' AS "basedOnId",
       (SELECT n.id FROM cwos_artifacts n WHERE n.workspace_id=a.workspace_id AND n.supersedes_artifact_id=a.id AND ${live("n")} LIMIT 1) AS next
     FROM cwos_artifacts a WHERE a.workspace_id=$1::uuid AND a.id=$2 AND a.artifact_type='customer_quote' AND a.metadata ? 'quote'
       AND ${live("a")} FOR UPDATE`, [workspaceId, id])).rows[0];
  return commitOwnerChange(db, actor, key, {
    command: "quote.save", input, statusCode: 201, operationId, resultFor: id => ({ id }),
    apply: async () => {
      const { projectId, previousId, basedOnId, title, ...quote } = input;
      const project = await db.query(`SELECT 1 FROM cwos_engagements e WHERE workspace_id=$1::uuid AND id=$2 AND ${live("e")}`, [workspaceId, projectId]);
      if (project.rowCount !== 1) throw new CustomerWorkOsV2Error("ENGAGEMENT_NOT_FOUND", "project is not available in this workspace");
      let label = "v1";
      let checked: string | null = null;
      if (previousId) {
        const previous = await find(previousId);
        if (!previous || previous.projectId !== projectId) throw new CustomerWorkOsV2Error("QUOTE_NOT_FOUND", "quote is not available in this project");
        if (previous.next) throw new CustomerWorkOsV2Error("CONCURRENT_MODIFICATION", "quote changed after it was opened");
        if (previous.status !== "DRAFT") throw new CustomerWorkOsV2Error("QUOTE_NOT_EDITABLE", "only a draft can be edited");
        if (previous.title !== title) throw new CustomerWorkOsV2Error("INVALID_INPUT", "a new version keeps its title");
        label = `v${Number(previous.label.slice(1)) + 1}`;
        await db.query(`UPDATE cwos_artifacts SET status='SUPERSEDED', version=version+1, updated_at=now() WHERE workspace_id=$1::uuid AND id=$2`,
          [workspaceId, previousId]);
        checked = previous.basedOnId;
      }
      if (basedOnId && basedOnId !== checked) {
        const base = await find(basedOnId);
        const related = base && (base.projectId === projectId || (await db.query(`SELECT 1 WHERE ${customerOf("$2")} = ${customerOf("$3")}`,
          [workspaceId, projectId, base.projectId])).rowCount === 1);
        if (!related) throw new CustomerWorkOsV2Error("QUOTE_NOT_FOUND", "source quote is not available for this customer");
      }
      const lines = quote.lines.map(line => ({ ...line, amount: line.unitPrice === null ? null : line.quantity * line.unitPrice }));
      const saved = await db.query(`INSERT INTO cwos_artifacts(id,workspace_id,engagement_id,artifact_type,title,version_label,status,storage_uri,
          supersedes_artifact_id,effective_date,metadata,version)
        VALUES ($1,$2::uuid,$3,'customer_quote',$4,$5,'DRAFT',$6,$7,$8::date,$9::jsonb,1)
        ON CONFLICT (workspace_id, engagement_id, artifact_type, title, version_label) DO NOTHING`,
      [operationId, workspaceId, projectId, title, label, `crm-quote://${operationId}`, previousId, quote.date,
        JSON.stringify({ quote: { ...quote, lines, ...quoteTotals(lines) }, basedOnId })]);
      if (saved.rowCount !== 1) throw new CustomerWorkOsV2Error("QUOTE_TITLE_EXISTS", "this project already has a quote with this title");
    },
  });
}

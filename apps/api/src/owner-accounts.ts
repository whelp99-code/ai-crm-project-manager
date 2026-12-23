import { z } from "zod";
import { CustomerWorkOsV2Error } from "@ai-crm/domain/customer-work-os-v2";
import { v2Hash, type V2PgQueryable } from "./customer-work-os-v2-runtime-core.js";

export const registration = z.object({
  name: z.string().trim().min(1).max(160).regex(/^[^\p{Cc}]+$/u).transform(name => name.replace(/\s+/gu, " ")),
  domain: z.string().trim().toLowerCase().max(253)
    .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/),
}).strict();

// Bind provenance to the workspace and domain. The primary key serializes duplicate domains.
export function registeredId(workspaceId: string, domain: string) {
  return "owner-account-" + v2Hash({ workspaceId, domain });
}

export async function insertAccount(db: V2PgQueryable, workspaceId: string, result: unknown) {
  const { name, domain, id } = registration.extend({ id: z.string() }).parse(result);
  if (id !== registeredId(workspaceId, domain)) throw new Error("Invalid registration identity");
  const inserted = await db.query(
    `INSERT INTO cwos_accounts (id, workspace_id, name, normalized_name, kinds, status, source_ref)
     VALUES ($1,$2,$3,$4,'["customer"]','active',$5) ON CONFLICT DO NOTHING RETURNING id`,
    [id, workspaceId, name, name.toLocaleLowerCase("ko-KR"), "owner-mail:" + domain]);
  if (!inserted.rows.length) throw new CustomerWorkOsV2Error("ACCOUNT_CONFLICT", "name or domain already registered");
}

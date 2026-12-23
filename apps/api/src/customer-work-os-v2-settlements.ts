import { CustomerWorkOsV2Error } from "@ai-crm/domain/customer-work-os-v2";
import type { V2PgQueryable } from "./customer-work-os-v2-runtime-core.js";

interface FinancialItem {
  readonly id: string;
  readonly direction: "IN" | "OUT";
  readonly lifecycle: string;
  readonly revision: number;
  readonly grossAmountKrw: string;
  readonly settledAmountKrw: string;
  readonly accountName: string;
  readonly engagementName: string | null;
  readonly settlements: readonly {
    readonly id: string;
    readonly amountKrw: string;
    readonly settledOn: string;
    readonly bankReference: string;
    readonly evidence: string;
    readonly reversalOfSettlementId: string | null;
  }[];
}

export async function financialItem(db: V2PgQueryable, workspaceId: string, id: string): Promise<FinancialItem> {
  const { rows } = await db.query<FinancialItem>(`
    SELECT f.id, f.direction, f.lifecycle, f.revision, f.gross_amount_krw::text AS "grossAmountKrw",
           a.name AS "accountName", e.name AS "engagementName",
           coalesce(s.total,0)::text AS "settledAmountKrw", coalesce(s.entries,'[]'::jsonb) AS settlements
      FROM cwos_financial_items f
      JOIN cwos_accounts a ON a.workspace_id=f.workspace_id AND a.id=f.account_id
      LEFT JOIN cwos_engagements e ON e.workspace_id=f.workspace_id AND e.id=f.engagement_id
      CROSS JOIN LATERAL (
        SELECT sum(CASE WHEN reversal_of_settlement_id IS NULL THEN amount_krw ELSE -amount_krw END) AS total,
               jsonb_agg(jsonb_build_object('id',id,'amountKrw',amount_krw::text,'settledOn',settled_at,
                 'bankReference',account_or_card,'evidence',evidence_ref,'reversalOfSettlementId',reversal_of_settlement_id)
                 ORDER BY created_at,id) AS entries
          FROM cwos_settlements WHERE workspace_id=f.workspace_id AND financial_item_id=f.id
      ) s
     WHERE f.workspace_id=$1 AND f.id=$2`, [workspaceId, id]);
  if (!rows[0]) throw new CustomerWorkOsV2Error("FINANCIAL_ITEM_NOT_FOUND", "financial item unavailable");
  return rows[0];
}

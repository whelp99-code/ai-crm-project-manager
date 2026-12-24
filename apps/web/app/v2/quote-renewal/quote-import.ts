export interface QuoteLine {
  id: string;
  productId: string;
  description: string;
  quantity: number;
  unitPriceKrw: string;
  unitCostKrw: string;
  unit?: string;
  vendorAccountId?: string;
}

export interface QuoteSource {
  templateRef: string;
  sourceLineIds: readonly string[];
  quote: { bomLines: readonly QuoteLine[]; engagementId?: string; scope?: string; validUntil?: string };
  vat: { netAmountKrw: string; vatAmountKrw: string; grossAmountKrw: string };
  options?: readonly string[];
  po?: { customerPoId: string; supplierPoId: string };
}

export const headings = ["종목", "모델번호", "내역", "수량", "소비자단가", "공급단가", "공급합계"];
const cell = (value: unknown) => String(value ?? "").trim();
function integer(value: unknown, row: number) {
  const raw = cell(value);
  if ((typeof value === "number" && !Number.isSafeInteger(value)) || !/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw)) {
    throw new Error(`${row}행 수량 또는 금액이 정수가 아니거나 비어 있습니다.`);
  }
  return BigInt(raw.replaceAll(",", ""));
}

export function parseQuote(rows: readonly (readonly unknown[])[], templateRef: string): QuoteSource {
  const start = rows.findIndex(row => headings.every((name, i) => cell(row[i]).replace(/\s/g, "") === name));
  if (start < 0) throw new Error("베를로 견적서 품목 머리글이 없습니다.");
  const lines: QuoteLine[] = [];
  const sourceLineIds: string[] = [];
  let total = 0n;
  for (let i = start + 1; i < rows.length; i++) {
    const row = rows[i]!;
    if (cell(row[2]).replace(/\s/g, "") === "공급가" && cell(row[0]) === "제안가") {
      const tax = rows[i + 1], gross = rows[i + 2];
      if (!lines.length || cell(tax?.[2]) !== "부가세" || cell(gross?.[2]).replace(/\s/g, "") !== "부가세포함") {
        throw new Error("품목 또는 제안가 요약이 누락되었습니다.");
      }
      const vat = integer(tax?.[6], i + 2);
      if (integer(row[6], i + 1) !== total || integer(gross?.[6], i + 3) !== total + vat) {
        throw new Error("품목 합계와 제안가 또는 부가세 포함 금액이 다릅니다.");
      }
      return { templateRef, sourceLineIds, quote: { bomLines: lines },
        vat: { netAmountKrw: String(total), vatAmountKrw: String(vat), grossAmountKrw: String(total + vat) } };
    }
    if (!row.slice(1, 7).some(value => cell(value))) continue;
    const quantity = integer(row[3], i + 1);
    const price = integer(row[5], i + 1);
    if (!cell(row[2]) || quantity < 1n || quantity > 1000000n || lines.length >= 100) {
      throw new Error(`${i + 1}행 내역 또는 수량 오류 (최대 100품목)`);
    }
    if (price * quantity !== integer(row[6], i + 1)) throw new Error(`${i + 1}행 공급합계가 수량 × 공급단가와 다릅니다.`);
    total += price * quantity;
    sourceLineIds.push(`${templateRef}#${i + 1}`);
    lines.push({ id: `line-${lines.length}`, productId: cell(row[1]), description: cell(row[2]),
      quantity: Number(quantity), unitPriceKrw: String(price), unitCostKrw: "" });
  }
  throw new Error("제안가 합계가 없습니다.");
}

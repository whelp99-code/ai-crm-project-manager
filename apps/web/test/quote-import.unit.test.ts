import { expect, it } from "vitest";
import { headings, parseQuote } from "../app/v2/quote-renewal/quote-import.js";

const rows = [
  headings, ["서버"], ["장비", "A", "서버", 2, 999, "1,000", 2000],
  ["", "B", "설치", 1, null, 100, 100],
  ["제안가", null, "공급가 ", null, null, null, 2100],
  [null, null, "부가세 ", null, null, null, 210],
  [null, null, "부가세 포함", null, null, null, 2310],
];

it("reconciles supply prices without treating retail prices as costs", () => {
  const draft = parseQuote(rows, "sample");
  expect(draft.vat).toEqual({ netAmountKrw: "2100", vatAmountKrw: "210", grossAmountKrw: "2310" });
  expect(draft.quote.bomLines[0]).toMatchObject({ unitCostKrw: "", unitPriceKrw: "1000" });
  expect(draft.sourceLineIds).toEqual(["sample#3", "sample#4"]);
});

it.each([2, 4, 5, 6])("rejects a mismatch at row index %i", index => {
  const changed = structuredClone(rows);
  changed[index]![6] = 1;
  expect(() => parseQuote(changed, "sample")).toThrow(/합계/);
});

it("rejects missing headers and missing summaries", () => {
  expect(() => parseQuote([], "sample")).toThrow(/머리글/);
  expect(() => parseQuote(rows.slice(0, 4), "sample")).toThrow(/제안가/);
});

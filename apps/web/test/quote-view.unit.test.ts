import { describe, expect, it } from "vitest";
import type { Project } from "../app/lib/project-view";
import { type Quote, freeTitle, isRenewal, leftOut, newlyCounted, quotesFor, sameCustomer, wonDigits } from "../app/lib/quote-view";
import { suggestAccount } from "../app/v2/mail-candidate-review/review-client";

const project = (id: string, name: string, customer?: string): Project => ({
  id, version: 1, name, stage: "PROPOSAL", type: "renewal", unsure: false, todos: [], log: [], note: null, previousNames: [],
  parties: customer ? [{ id: customer, name: customer, role: "customer" }] : [], netKrw: null, receivableKrw: "0", unbilledKrw: "0",
});
const quote = (projectId: string, date = "2030-01-05"): Quote => ({
  id: `quote-${projectId}`, projectId, title: "Example", versionLabel: "v1", status: "REVIEW", previousId: null, basedOnId: null, sourceHref: null, sourceName: null,
  quote: { date, recipient: "Example", validity: "4 weeks", terms: "Separate", remarks: "", lines: [], supplyKrw: 0, vatKrw: 0, grossKrw: 0,
    supplier: { registration: "", name: "Example", address: "", contact: "" } },
});

describe("quote starting points", () => {
  it("never offers another customer's quote, even for a project of the same name", () => {
    const projects = [project("now", "HCI renewal (2031)", "a"), project("before", "HCI renewal", "a"), project("side", "Firewall", "a"),
      project("other", "HCI renewal", "b"), project("unknown", "HCI renewal")];
    const quotes = projects.slice(1).map(({ id }) => quote(id));
    expect(quotesFor(projects[0]!, projects, quotes).map(item => [item.quote.projectId, item.close])).toEqual([["before", true], ["side", false]]);
    expect(quotesFor(projects[4]!, projects, quotes).map(item => item.quote.projectId)).toEqual(["unknown"]);
    expect(projects.map(other => sameCustomer(projects[0]!, other))).toEqual([true, true, true, false, false]);
  });

  it("counts a project as a renewal by its type or its name", () => {
    expect([{ type: "renewal", name: "Example" }, { type: "opportunity", name: "Example 라이선스 갱신 (2031)" }, { type: "opportunity", name: "Example" }]
      .map(isRenewal)).toEqual([true, true, false]);
  });

  it("gives a second quote its own title and leaves dated past quotes out of the count", () => {
    const own = [{ title: "Renewal", versionLabel: "v1" }, { title: "Renewal", versionLabel: "v2" }, { title: "Renewal 2안", versionLabel: "v1" }];
    expect(freeTitle("Renewal", own)).toBe("Renewal 3안");
    expect(freeTitle("Renewal", [{ title: "Renewal", versionLabel: "2030-01-05" }])).toBe("Renewal");
  });

  it("marks a priced line that an imported quote left out of its total", () => {
    const line = { group: "", option: false, category: "", model: "M", description: "", quantity: 2, listPrice: null, unitPrice: 100, note: "" };
    expect([{ ...line, amount: null }, { ...line, amount: 200 }, line, { ...line, unitPrice: null, amount: null }, { ...line, option: true, amount: null }, { ...line, quantity: 0, amount: null }]
      .map(leftOut)).toEqual([true, false, false, false, false, false]);
  });

  it("names the lines a new quote counts although the past one left them out, wherever they stand now", () => {
    const line = (model: string, unitPrice: number | null, extra = {}) => ({ group: "", option: false, category: "", model, description: "", quantity: 1, listPrice: null, unitPrice, note: "", ...extra });
    const past = [line("First", 10, { amount: 10 }), line("Left out", 500, { amount: null }), line("Last", 20, { amount: 20 })];
    const named = (after: ReturnType<typeof line>[]) => newlyCounted(past, after).map(({ model, unitPrice }) => [model, unitPrice]);
    expect(named([line("Left out", 400, { amount: 400 }), line("Last", 20, { amount: 20 })])).toEqual([["Left out", 400]]);
    expect(named([line("First", 10), line("Left out", null), line("Last", 20)])).toEqual([]);
    expect(named([line("First", 10), line("Last", 20)])).toEqual([]);
    expect(named([line("Left out", 500, { option: true })])).toEqual([]);
  });

  it.each([["12-", "12"], ["-5,000", "-5000"], ["1-2-3원", "123"], ["1.5", "1.5"], ["", ""]])("reads the typed price %s as %s", (typed, digits) => {
    expect(wonDigits(typed)).toBe(digits);
  });
});

it("suggests an account by a whole name only", () => {
  const known = [{ id: "a", name: "Example", aliases: ["Sample Works"] }, { id: "b", name: "Other", aliases: [] }];
  expect([suggestAccount("(주)Example", known), suggestAccount("sample works", known), suggestAccount("Works", known)]).toEqual(["a", "a", ""]);
});

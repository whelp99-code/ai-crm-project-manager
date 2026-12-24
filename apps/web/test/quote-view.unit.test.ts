import { describe, expect, it } from "vitest";
import type { Project } from "../app/lib/project-view";
import { type Quote, freeTitle, isRenewal, leftOut, quotesFor, sameCustomer, wholeNumber } from "../app/lib/quote-view";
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

  it.each([["1500", 1500], ["1,500", 1500], [" ₩5,000 원 ", 5000], ["-5,000", -5000], ["0", 0], ["1,000,000,000,000", 1_000_000_000_000]])("reads %j as %i", (typed, number) => {
    expect(wholeNumber(typed)).toBe(number);
  });

  it.each(["", "1.5", "1,5", "1,50,000", "1e3", "12-", "1-2-3원", "1 500", "- 5", "1000000000001", "9".repeat(309)])("refuses %j instead of reading another number", typed => {
    expect(wholeNumber(typed)).toBeNull();
  });
});

it("suggests an account by a whole name only", () => {
  const known = [{ id: "a", name: "Example", aliases: ["Sample Works"] }, { id: "b", name: "Other", aliases: [] }];
  expect([suggestAccount("(주)Example", known), suggestAccount("sample works", known), suggestAccount("Works", known)]).toEqual(["a", "a", ""]);
});

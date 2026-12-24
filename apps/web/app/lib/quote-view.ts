import { type Project, customerOf } from "./project-view";

export interface QuoteLine {
  readonly group: string; readonly option: boolean; readonly category: string; readonly model: string; readonly description: string;
  readonly quantity: number; readonly listPrice: number | null; readonly unitPrice: number | null; readonly note: string;
  /** As printed on an imported quote. A draft in the form has none yet. */
  readonly amount?: number | null;
}
export interface Supplier { readonly registration: string; readonly name: string; readonly address: string; readonly contact: string }
export interface QuoteBody {
  readonly date: string; readonly recipient: string; readonly validity: string; readonly terms: string; readonly remarks: string;
  readonly supplier: Supplier; readonly lines: readonly QuoteLine[];
  readonly supplyKrw: number; readonly vatKrw: number; readonly grossKrw: number;
}
export interface Quote {
  readonly id: string; readonly projectId: string; readonly title: string; readonly versionLabel: string; readonly status: string;
  readonly previousId: string | null; readonly basedOnId: string | null; readonly quote: QuoteBody;
  readonly sourceHref: string | null; readonly sourceName: string | null;
}

export const isDraft = (quote: Quote) => quote.status === "DRAFT";
/** A saved edit leaves the older version behind; lists show only the newest one. */
export const isCurrent = (quote: Quote) => quote.status !== "SUPERSEDED";
/** Projects made on the CRM screens carry no renewal type, so the name counts as well. */
export const isRenewal = (project: Pick<Project, "type" | "name">) => project.type === "renewal" || project.name.includes("갱신");
export const quotePath = (quote: Pick<Quote, "id">) => `/quotes/${encodeURIComponent(quote.id)}`;
export const newQuotePath = (projectId: string, fromId?: string) =>
  `/quotes/new?${new URLSearchParams({ project: projectId, ...(fromId ? { from: fromId } : {}) })}`;
export const amountOf = (line: QuoteLine) => line.unitPrice === null ? null : line.quantity * line.unitPrice;
/** Some imported quotes print a price without an amount and leave the line out of their total. */
export const leftOut = (line: QuoteLine) => !line.option && line.amount === null && Boolean(amountOf(line));

/** The same rule as the API: optional lines are not totalled, a part without a price is included in another line. */
export function quoteTotals(lines: readonly QuoteLine[]) {
  const supplyKrw = lines.filter(line => !line.option).reduce((sum, line) => sum + (amountOf(line) ?? 0), 0);
  const vatKrw = Math.round(supplyKrw / 10);
  return { supplyKrw, vatKrw, grossKrw: supplyKrw + vatKrw };
}
export const krw = (amount: number) => `${amount.toLocaleString("ko-KR")}원`;
export const signedKrw = (amount: number) => amount === 0 ? "차이 없음" : `${krw(Math.abs(amount))} ${amount > 0 ? "많음" : "적음"}`;

const stem = (name: string) => name.replace(/\s*\(20\d\d\)$/, "");
const words = (project: Project) => new Set(stem(project.name).split(/[\s·]+/).filter(word => word !== customerOf(project)?.name));
/** 0 is the same work, this year or an earlier one. Then the customer's other projects, the more words in common the nearer. */
function distance(project: Project, other: Project): number {
  if (other.id === project.id) return 0;
  const customer = customerOf(project)?.id;
  if (!customer || customerOf(other)?.id !== customer) return Infinity;
  if (stem(other.name) === stem(project.name)) return 0;
  const own = words(project);
  return 1 / (1 + [...words(other)].filter(word => own.has(word)).length);
}
export const sameCustomer = (project: Project, other: Project) => Number.isFinite(distance(project, other));
/** Quotes to start from, nearest work first and newest first within it. `close` marks the ones worth suggesting unasked. */
export function quotesFor(project: Project, projects: readonly Project[], quotes: readonly Quote[]) {
  const far = new Map(projects.map(other => [other.id, distance(project, other)]));
  return quotes.filter(quote => isCurrent(quote) && Number.isFinite(far.get(quote.projectId) ?? Infinity))
    .map(quote => ({ quote, far: far.get(quote.projectId)!, close: far.get(quote.projectId)! < .5 }))
    .toSorted((a, b) => a.far - b.far || b.quote.quote.date.localeCompare(a.quote.quote.date));
}

/** A saved title starts again at v1, so a second quote for the project needs its own title. */
export function freeTitle(name: string, own: readonly Pick<Quote, "title" | "versionLabel">[]): string {
  const taken = new Set(own.filter(quote => /^v\d+$/.test(quote.versionLabel)).map(quote => quote.title));
  let title = name;
  for (let next = 2; taken.has(title); next += 1) title = `${name} ${next}안`;
  return title;
}

/** Keeps what can be part of a number. Only a leading minus is a sign. A decimal point stays, so the form refuses 1.5 instead of reading 15. */
export const wonDigits = (value: string) => value.replace(/[^\d.-]/g, "").replace(/(?!^)-/g, "");

const lineName = (line: QuoteLine) => line.model || line.category || line.description.slice(0, 30);
/** Lines the past quote left out of its total and this one counts. Found by name, because a saved draft keeps no link to the lines it came from. */
export const newlyCounted = (before: readonly QuoteLine[], after: readonly QuoteLine[]) => before.filter(leftOut).flatMap(old => {
  const same = after.filter(line => !line.option && lineName(line) === lineName(old));
  const line = same.find(other => other.description === old.description) ?? (same.length === 1 ? same[0] : undefined);
  return line && amountOf(line) ? [line] : [];
});
/** What a person would want pointed out before sending: added, removed, repriced and requantified lines. */
export function changesFrom(before: readonly QuoteLine[], after: readonly QuoteLine[]): string[] {
  const left = [...before];
  const changes = after.flatMap(line => {
    const index = left.findIndex(old => lineName(old) === lineName(line) && old.option === line.option);
    if (index < 0) return [`${lineName(line)}: 새로 넣음`];
    const [old] = left.splice(index, 1);
    return [
      ...(old!.quantity !== line.quantity ? [`${lineName(line)}: 수량 ${old!.quantity} → ${line.quantity}`] : []),
      ...(old!.unitPrice !== line.unitPrice ? [`${lineName(line)}: 단가 ${old!.unitPrice?.toLocaleString("ko-KR") ?? "없음"} → ${line.unitPrice?.toLocaleString("ko-KR") ?? "없음"}`] : []),
    ];
  });
  return [...changes, ...left.map(line => `${lineName(line)}: 뺌`)];
}

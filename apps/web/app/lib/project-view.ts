export type Holder = "us" | "customer" | "partner" | "manufacturer";
export interface Party { readonly id: string; readonly name: string; readonly role: string }
export interface Todo {
  readonly id: string; readonly version: number; readonly text: string; readonly holder: Holder; readonly dueOn: string | null;
  readonly mail: { readonly title: string; readonly on: string; readonly href: string | null } | null;
}
export interface LogEntry {
  readonly type: string; readonly at: string; readonly on: string; readonly text: string; readonly href: string | null; readonly progress: boolean;
}
export interface Project {
  readonly id: string; readonly version: number; readonly name: string; readonly stage: string; readonly type: string;
  readonly unsure: boolean; readonly parties: readonly Party[]; readonly todos: readonly Todo[]; readonly log: readonly LogEntry[];
  readonly note: string | null; readonly previousNames: readonly string[];
  readonly netKrw: string | null; readonly receivableKrw: string; readonly unbilledKrw: string;
}
export interface Contact { readonly name: string; readonly title: string | null; readonly email: string | null; readonly phone: string | null }
export interface Account {
  readonly id: string; readonly name: string; readonly kinds: readonly string[];
  readonly mailDomain: string | null; readonly aliases: readonly string[]; readonly contacts: readonly Contact[];
}
export interface ProjectBook { readonly projects: readonly Project[]; readonly accounts: readonly Account[] }

export const STEPS = ["문의", "제안", "계약", "수행", "청구", "완료"] as const;
/** Billing first: the closer a project is to money, the higher it is listed. */
export const LIVE_STAGES = ["청구", "수행", "계약", "제안", "문의"] as const;
export const GROUPS = { live: "진행 중", hold: "보류", done: "끝난 일" } as const;
export type Group = keyof typeof GROUPS;
export const HOLDER_LABEL: Readonly<Record<Holder, string>> = { us: "우리", customer: "고객", partner: "파트너", manufacturer: "제조사" };
export const STAGE_OPTIONS = [["INQUIRY", "문의"], ["PROPOSAL", "제안"], ["CONTRACTED", "계약"], ["DELIVERY", "수행"],
  ["BILLING", "청구"], ["CLOSED", "완료"], ["ON_HOLD", "보류"], ["LOST", "실패"]] as const;
const STAGE_LABEL: Readonly<Record<string, string>> = { ...Object.fromEntries(STAGE_OPTIONS),
  DISCOVERY: "문의", NEGOTIATION: "제안", ACCEPTANCE: "수행", COLLECTION: "청구", CANCELLED: "실패" };
const QUIET_DAYS = 30;

export const stageOf = (project: Project) => STAGE_LABEL[project.stage] ?? project.stage;
export function groupOf(project: Project): Group {
  const stage = stageOf(project);
  return stage === "보류" ? "hold" : stage === "완료" || stage === "실패" ? "done" : "live";
}
export const customerOf = (project: Project) => project.parties.find(party => party.role === "customer");
export const viaOf = (project: Project) => project.parties
  .filter(party => party.role !== "customer" && party.role !== "vendor" && party.role !== "manufacturer").map(party => party.name);
export const nextOf = (project: Project) => project.todos[0];
/** Support tickets and internal records share the table but are not sales projects. */
export const isProject = (project: Project) => project.type !== "support" && project.type !== "internal";
export const projectPath = (project: Project) => `/projects/${encodeURIComponent(project.id)}`;
export const ROLE_LABEL = { customer: "고객", partner: "파트너", vendor: "공급사", manufacturer: "제조사", outsourcer: "외주", other: "기타" } as const;
export type Role = keyof typeof ROLE_LABEL;
export const ROLES = Object.keys(ROLE_LABEL) as Role[];
export const rolesOf = (account: Pick<Account, "kinds">) => ROLES.filter(role => account.kinds.includes(role));
/** Company names compare without the legal form and spaces. */
export const plainName = (value: string) => value.toLowerCase().replace(/주식회사|\(주\)|㈜|\s/g, "");
export const customerPath = (accountId: string) => `/customers/${encodeURIComponent(accountId)}`;

export const todayKst = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
export function shortDate(date: string, today: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return `${date.slice(0, 4) === today.slice(0, 4) ? "" : `${year}. `}${month}/${day}`;
}
export const won = (amount: string | bigint) => `${BigInt(amount).toLocaleString("ko-KR")}원`;
export const total = (projects: readonly Project[], field: "receivableKrw" | "unbilledKrw") =>
  projects.reduce((sum, project) => sum + BigInt(project[field]), 0n);
export function quietDays(project: Project, today: string): number | null {
  const last = project.log[0];
  const days = last && groupOf(project) === "live" ? daysBetween(last.on, today) : 0;
  return days > QUIET_DAYS ? days : null;
}
export function byUrgency(a: Project, b: Project): number {
  return (nextOf(a)?.dueOn ?? "9999").localeCompare(nextOf(b)?.dueOn ?? "9999")
    || (b.log[0]?.on ?? "").localeCompare(a.log[0]?.on ?? "") || a.name.localeCompare(b.name, "ko");
}
export const webLink = (href: string | null) => href?.startsWith("https://") ? href : undefined;

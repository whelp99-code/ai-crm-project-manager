import type { Metadata } from "next";
import { loadProjectBook } from "../lib/project-book";
import { ROLES, customerOf, groupOf, isProject, rolesOf, todayKst, total } from "../lib/project-view";
import { LoadFailed } from "../project-parts";
import { AccountList } from "./account-list";

export const metadata: Metadata = { title: "거래처 | 베를로 CRM" };

export default async function AccountsPage({ searchParams }: Readonly<{ searchParams: Promise<{ q?: string; role?: string }> }>) {
  const [loaded, { q, role }] = await Promise.all([loadProjectBook(), searchParams]);
  if (!loaded.ok) return <LoadFailed />;
  const projects = loaded.book.projects.filter(isProject);
  const accounts = loaded.book.accounts.map(account => {
    const own = projects.filter(project => project.parties.some(party => party.id === account.id));
    return { id: account.id, name: account.name, roles: rolesOf(account), mailDomain: account.mailDomain,
      find: [account.name, ...account.aliases, account.mailDomain ?? "", ...account.contacts.flatMap(({ name, email }) => [name, email ?? ""])],
      live: own.filter(project => groupOf(project) === "live").length, count: own.length,
      receivable: String(total(own.filter(project => customerOf(project)?.id === account.id), "receivableKrw")),
      last: own.map(project => project.log[0]?.on ?? "").toSorted().at(-1) ?? "" };
  }).toSorted((a, b) => b.live - a.live || b.last.localeCompare(a.last) || a.name.localeCompare(b.name, "ko"));
  return <AccountList accounts={accounts} today={todayKst()} canEdit={loaded.canEdit}
    initial={{ find: q ?? "", role: ROLES.find(item => item === role) ?? "" }} />;
}

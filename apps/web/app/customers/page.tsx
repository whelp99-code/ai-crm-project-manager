import type { Metadata } from "next";
import { loadProjectBook } from "../lib/project-book";
import { customerOf, groupOf, isProject, todayKst, total } from "../lib/project-view";
import { LoadFailed } from "../project-parts";
import { CustomerList } from "./customer-list";

export const metadata: Metadata = { title: "고객사 | 베를로 CRM" };

export default async function CustomersPage() {
  const loaded = await loadProjectBook();
  if (!loaded.ok) return <LoadFailed />;
  const projects = loaded.book.projects.filter(isProject);
  const customers = loaded.book.accounts.flatMap(({ id, name, aliases }) => {
    const own = projects.filter(project => customerOf(project)?.id === id);
    return own.length === 0 ? [] : [{ id, name, aliases, count: own.length,
      live: own.filter(project => groupOf(project) === "live").length, receivable: String(total(own, "receivableKrw")),
      last: own.map(project => project.log[0]?.on ?? "").toSorted().at(-1) ?? "" }];
  }).toSorted((a, b) => b.live - a.live || b.last.localeCompare(a.last));
  return <CustomerList customers={customers} today={todayKst()} />;
}

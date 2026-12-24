import type { Metadata } from "next";
import { loadProjectBook } from "../lib/project-book";
import { isProject, todayKst } from "../lib/project-view";
import { LoadFailed } from "../project-parts";
import { ProjectList } from "./project-list";

export const metadata: Metadata = { title: "프로젝트 | 베를로 CRM" };

export default async function ProjectsPage() {
  const loaded = await loadProjectBook();
  if (!loaded.ok) return <LoadFailed />;
  return <ProjectList projects={loaded.book.projects.filter(isProject)} today={todayKst()} canEdit={loaded.canEdit}
    aliases={Object.fromEntries(loaded.book.accounts.map(account => [account.id, account.aliases]))} />;
}

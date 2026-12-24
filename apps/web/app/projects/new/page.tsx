import { notFound } from "next/navigation";
import { loadProjectBook } from "../../lib/project-book";
import { Back, LoadFailed } from "../../project-parts";
import { ProjectForm } from "../project-form";

export default async function NewProjectPage() {
  const loaded = await loadProjectBook();
  if (!loaded.ok) return <LoadFailed />;
  if (!loaded.canEdit) notFound();
  return <><Back href="/projects">프로젝트 목록</Back><div className="head"><h1>새 프로젝트</h1></div>
    <ProjectForm accounts={loaded.book.accounts} projects={loaded.book.projects} /></>;
}

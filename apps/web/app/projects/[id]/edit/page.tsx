import { notFound } from "next/navigation";
import { loadProjectBook } from "../../../lib/project-book";
import { Back, LoadFailed } from "../../../project-parts";
import { projectPath } from "../../../lib/project-view";
import { ProjectForm } from "../../project-form";

export default async function EditProjectPage({ params }: Readonly<{ params: Promise<{ id: string }> }>) {
  const loaded = await loadProjectBook();
  if (!loaded.ok) return <LoadFailed />;
  const id = decodeURIComponent((await params).id);
  const project = loaded.book.projects.find(item => item.id === id);
  if (!project || !loaded.canEdit) notFound();
  return <><Back href={projectPath(project)}>프로젝트로 돌아가기</Back><div className="head"><h1>프로젝트 고치기</h1></div>
    <ProjectForm key={project.version} project={project} /></>;
}

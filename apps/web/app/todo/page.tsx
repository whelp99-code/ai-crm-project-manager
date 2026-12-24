import type { Metadata } from "next";
import Link from "next/link";
import { loadProjectBook } from "../lib/project-book";
import { type Project, type Todo, byUrgency, customerOf, groupOf, isProject, nextOf, projectPath, shortDate, todayKst, webLink } from "../lib/project-view";
import { FinishTodo } from "../finish-todo";
import { DueDate, LoadFailed } from "../project-parts";

export const metadata: Metadata = { title: "할 일 | 베를로 CRM" };

export default async function TodoPage() {
  const loaded = await loadProjectBook();
  if (!loaded.ok) return <LoadFailed />;
  const today = todayKst();
  const { projects } = loaded.book;
  const replies = projects.flatMap(project => project.todos.filter(todo => todo.mail && todo.holder === "us").map(todo => ({ project, todo })))
    .toSorted((a, b) => (a.todo.dueOn ?? "9999").localeCompare(b.todo.dueOn ?? "9999") || (b.todo.mail?.on ?? "").localeCompare(a.todo.mail?.on ?? ""));
  const ours = projects.filter(isProject).filter(project => groupOf(project) === "live").toSorted(byUrgency)
    .flatMap(project => { const todo = nextOf(project); return todo?.holder === "us" && !todo.mail ? [{ project, todo }] : []; });
  const support = projects.filter(project => project.type === "support" && groupOf(project) === "live").toSorted(byUrgency);
  const row = ({ project, todo }: { readonly project: Project; readonly todo: Todo }) => {
    const mail = todo.mail && webLink(todo.mail.href);
    return <li className="row action" key={todo.id}><span><strong>{todo.text}</strong>
      <Link className="small" href={projectPath(project)}>{project.name}</Link>
      {todo.mail && <span className="small block">{shortDate(todo.mail.on, today)} 받음
        {mail && <> · <a href={mail} target="_blank" rel="noreferrer">메일 열기</a></>}</span>}
      {todo.dueOn && <span className="block"><DueDate date={todo.dueOn} today={today} /></span>}</span>
      {loaded.canEdit && <FinishTodo projectId={project.id} todoId={todo.id} />}</li>;
  };
  const sections = [
    { title: "답장 확인", hint: "메일에 답장이 없던 문의입니다. 전화나 메신저로 답했으면 처리 완료를 눌러 주세요.", items: replies.map(row) },
    { title: "날짜가 정해진 일", hint: "", items: ours.filter(item => item.todo.dueOn).map(row) },
    { title: "우리가 할 일", hint: "", items: ours.filter(item => !item.todo.dueOn).map(row) },
    { title: "기술지원", hint: "프로젝트와 따로 관리하는 문의", items: support.map(project => <li key={project.id}><Link className="row action" href={projectPath(project)}>
      <span><strong>{project.name}</strong><span className="small">{customerOf(project)?.name ?? "고객 확인 필요"}</span></span>
      <span className="cell">{nextOf(project)?.text ?? "남은 일 없음"}</span></Link></li>) },
  ].filter(section => section.items.length > 0);
  return <><div className="head"><h1>할 일</h1></div>
    {sections.length === 0 && <p className="card small">지금 우리가 할 일이 없습니다.</p>}
    {sections.map(section => <section className="group" key={section.title}><header><h2>{section.title}</h2>
      <span className="small"><span className="num">{section.items.length}건</span>{section.hint && ` · ${section.hint}`}</span></header>
      <ul className="rows">{section.items}</ul></section>)}</>;
}

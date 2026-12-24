import Link from "next/link";
import { type LogEntry, type Project, type Todo, HOLDER_LABEL, daysBetween, quietDays, shortDate, webLink } from "./lib/project-view";

const LOG_LABEL: Readonly<Record<string, string>> = { email_in: "메일 받음", email_out: "메일 보냄", finance: "계산서·입출금",
  call: "통화", meeting: "회의", visit: "방문", message: "메시지", document: "문서", decision: "진행", note: "메모" };

export function LoadFailed() {
  return <section className="card" role="alert"><h1>자료를 불러오지 못했습니다</h1>
    <p className="small">CRM 서버와 연결되지 않았습니다. 잠시 뒤 새로고침해 주세요. 저장된 내용은 바뀌지 않았습니다.</p></section>;
}
export function DueDate({ date, today }: { readonly date: string; readonly today: string }) {
  const left = daysBetween(today, date);
  return <span className={left <= 7 ? "num warn" : "num"}>
    {shortDate(date, today)} ({left < 0 ? `${-left}일 지남` : left === 0 ? "오늘" : `${left}일 남음`})</span>;
}
export function LastEvent({ project, today }: { readonly project: Project; readonly today: string }) {
  const last = project.log[0];
  const quiet = quietDays(project, today);
  if (!last) return <>확인된 기록 없음</>;
  return <><span className="num">{shortDate(last.on, today)}</span> {last.text}
    {quiet !== null && <span className="small warn block">{quiet}일째 새 기록 없음</span>}</>;
}
export function NextAction({ todo, today }: { readonly todo: Todo | undefined; readonly today: string }) {
  if (!todo) return <span className="small">남은 일 없음</span>;
  return <><span className="turn">{HOLDER_LABEL[todo.holder]} 차례</span><span>{todo.text}</span>
    {todo.dueOn && <span className="block"><DueDate date={todo.dueOn} today={today} /></span>}</>;
}
export function Log({ entries, today }: { readonly entries: readonly LogEntry[]; readonly today: string }) {
  if (!entries.length) return <p className="small">메일, 계산서, 입금에서 확인된 기록이 없습니다.</p>;
  return <ol className="log">{entries.map((entry, index) => {
    const href = webLink(entry.href);
    return <li key={index}><span className="small num">{shortDate(entry.on, today)} <span className="block">{LOG_LABEL[entry.type] ?? "기록"}</span></span>
      <span>{href ? <a href={href} target="_blank" rel="noreferrer">{entry.text}</a> : entry.text}</span></li>;
  })}</ol>;
}
export function Back({ href, children }: { readonly href: string; readonly children: string }) {
  return <Link className="back" href={href}>{children}</Link>;
}

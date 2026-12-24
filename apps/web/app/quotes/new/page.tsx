import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { loadQuotes } from "../../lib/project-book";
import { customerOf, groupOf, isProject, shortDate, todayKst } from "../../lib/project-view";
import { freeTitle, krw, newQuotePath, quotePath, quotesFor, sameCustomer } from "../../lib/quote-view";
import { Back, LoadFailed } from "../../project-parts";
import { QuoteEditor } from "../quote-editor";
import { ProjectPicker } from "./project-picker";

export const metadata: Metadata = { title: "새 견적 | 베를로 CRM" };

export default async function NewQuotePage({ searchParams }: Readonly<{ searchParams: Promise<{ project?: string; from?: string }> }>) {
  const [loaded, { project: projectId, from }] = await Promise.all([loadQuotes(), searchParams]);
  if (!loaded.ok) return <LoadFailed />;
  if (!loaded.canEdit) notFound();
  const projects = loaded.book.projects.filter(isProject);
  if (!projectId) {
    return <><Back href="/quotes">견적 목록</Back><div className="head"><h1>새 견적</h1></div>
      <ProjectPicker projects={projects.toSorted((a, b) => Number(groupOf(a) !== "live") - Number(groupOf(b) !== "live") || a.name.localeCompare(b.name, "ko"))
        .map(project => ({ id: project.id, name: project.name, customer: customerOf(project)?.name ?? "고객 확인 필요" }))} /></>;
  }
  const project = projects.find(item => item.id === projectId);
  if (!project) notFound();
  const today = todayKst();
  if (!from) {
    const choices = quotesFor(project, projects, loaded.quotes).map(item => item.quote);
    return <><Back href="/quotes">견적 목록</Back><div className="head"><div><h1>어느 견적에서 시작할까요</h1><p className="small">{project.name}</p></div></div>
      <ul className="rows">{choices.map(quote => <li key={quote.id} className="row pick">
        <span><strong>{quote.title}</strong><span className="small">{shortDate(quote.quote.date, today)} · {quote.quote.recipient}</span></span>
        <span className="cell small">{[...new Set(quote.quote.lines.map(line => line.model || line.category))].filter(Boolean).slice(0, 4).join(", ")}</span>
        <span className="cell money num">{krw(quote.quote.supplyKrw)}</span>
        <span className="actions"><Link className="btn" href={quotePath(quote)}>보기</Link>
          <Link className="btn primary" href={newQuotePath(project.id, quote.id)}>불러오기</Link></span></li>)}
        <li className="row pick"><span><strong>빈 견적</strong><span className="small">{choices.length ? "품목을 직접 적습니다" : "이 고객사의 지난 견적이 없어 직접 적습니다"}</span></span>
          <span /><span /><span className="actions"><Link className="btn" href={newQuotePath(project.id, "blank")}>직접 쓰기</Link></span></li></ul></>;
  }
  const base = from === "blank" ? undefined : loaded.quotes.find(quote => quote.id === from
    && projects.some(other => other.id === quote.projectId && sameCustomer(project, other)));
  if (from !== "blank" && !base) notFound();
  const supplier = (base ?? loaded.quotes[0])?.quote.supplier ?? { registration: "", name: "", address: "", contact: "" };
  return <><Back href={newQuotePath(project.id)}>다른 견적에서 시작</Back>
    <div className="head"><div><h1>새 견적</h1><p className="small">{project.name}{base && ` · ${shortDate(base.quote.date, today)} 견적을 불러옴`}</p></div></div>
    <QuoteEditor projectId={project.id} title={freeTitle(project.name, loaded.quotes.filter(quote => quote.projectId === project.id))} base={base} supplier={supplier} today={today} /></>;
}

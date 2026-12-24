"use client";

import Link from "next/link";
import { useState } from "react";
import { type Todo, shortDate } from "../lib/project-view";
import { krw, newQuotePath, quotePath } from "../lib/quote-view";
import { NextAction } from "../project-parts";

interface QuoteRow {
  readonly id: string; readonly title: string; readonly project: string; readonly customer: string; readonly date: string; readonly recipient: string;
  readonly supplyKrw: number; readonly draft: boolean; readonly version: string; readonly models: readonly string[];
}
interface Renewal {
  readonly id: string; readonly name: string; readonly customer: string; readonly next: Todo | undefined; readonly draftId: string | null;
  readonly last: { readonly title: string; readonly date: string; readonly supplyKrw: number } | null;
}
const VIEWS = { renewals: "갱신할 것", drafts: "작성 중", past: "지난 견적" } as const;
type View = keyof typeof VIEWS;

export function QuoteList({ quotes, renewals, today, canEdit }: {
  readonly quotes: readonly QuoteRow[]; readonly renewals: readonly Renewal[]; readonly today: string; readonly canEdit: boolean;
}) {
  const [find, setFind] = useState("");
  const query = find.trim().toLowerCase();
  const count = { renewals: renewals.length, drafts: quotes.filter(quote => quote.draft).length, past: quotes.filter(quote => !quote.draft).length };
  const [view, setView] = useState<View>(() => (Object.keys(VIEWS) as View[]).find(key => count[key] > 0) ?? "renewals");
  const list = quotes.filter(quote => query ? [quote.title, quote.project, quote.customer, quote.recipient, ...quote.models]
    .some(value => value.toLowerCase().includes(query)) : quote.draft === (view === "drafts"));
  return <><div className="head"><h1>견적</h1>{canEdit && <Link className="btn" href="/quotes/new">새 견적</Link>}</div>
    <div className="tools"><input className="search" type="search" aria-label="견적 찾기" placeholder="고객사, 프로젝트, 수신, 모델번호"
        value={find} onChange={event => setFind(event.target.value)} />
      {query ? <p className="small" role="status">전체 견적에서 {list.length}건 찾음</p>
        : <div className="seg" role="group" aria-label="보기 범위">{(Object.keys(VIEWS) as View[]).map(key =>
          <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>{VIEWS[key]} {count[key]}</button>)}</div>}</div>
    {!query && view === "renewals" ? renewals.length === 0 ? <p className="card small">갱신 견적을 낼 프로젝트가 없습니다.</p>
      : <ul className="rows">{renewals.map(project => <li key={project.id} className="row renewal">
        <span><strong>{project.name}</strong><span className="small">{project.customer}</span></span>
        <span className="cell"><NextAction todo={project.next} today={today} /></span>
        <span className="cell">{project.last ? <><span className="small block">마지막 견적 {shortDate(project.last.date, today)}</span>
          <span className="num">{krw(project.last.supplyKrw)}</span></> : <span className="small">비슷한 지난 견적 없음</span>}</span>
        {project.draftId ? <Link className="btn" href={quotePath({ id: project.draftId })}>작성 중인 견적</Link>
          : canEdit && <Link className="btn" href={newQuotePath(project.id)}>견적 만들기</Link>}</li>)}</ul>
      : list.length === 0 ? <p className="card small">{query ? "찾는 견적이 없습니다. 고객사나 모델번호로도 찾을 수 있습니다."
        : view === "drafts" ? "작성 중인 견적이 없습니다. 갱신할 것이나 지난 견적에서 시작할 수 있습니다." : "지난 견적이 없습니다."}</p>
      : <><div className="row four cols" aria-hidden="true"><span>견적</span><span>수신</span><span>견적일</span><span>공급가</span></div>
        <ul className="rows">{list.map(quote => <li key={quote.id}><Link className="row four" href={quotePath(quote)}>
          <span><strong>{quote.title}</strong><span className="small">{quote.customer}{quote.models.length > 0 && ` · ${quote.models.slice(0, 3).join(", ")}`}</span></span>
          <span className="cell"><span className="label">수신: </span>{quote.recipient}</span>
          <span className="cell num">{shortDate(quote.date, today)}{quote.draft && <span className="small block">작성 중 · {quote.version}</span>}</span>
          <span className="cell money num"><span className="label">공급가 </span>{krw(quote.supplyKrw)}</span></Link></li>)}</ul></>}</>;
}

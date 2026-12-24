import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { loadQuotes } from "../../lib/project-book";
import { projectPath, shortDate, todayKst, webLink } from "../../lib/project-view";
import { isCurrent, isDraft, krw, newQuotePath, quotePath, signedKrw } from "../../lib/quote-view";
import { Back, LoadFailed } from "../../project-parts";
import { PrintButton } from "../print-button";
import { QuoteSheet } from "../quote-sheet";

export const metadata: Metadata = { title: "견적서 | 베를로 CRM" };

export default async function QuotePage({ params }: Readonly<{ params: Promise<{ id: string }> }>) {
  const loaded = await loadQuotes();
  if (!loaded.ok) return <LoadFailed />;
  const id = decodeURIComponent((await params).id);
  const quote = loaded.quotes.find(item => item.id === id);
  if (!quote) notFound();
  const today = todayKst();
  const project = loaded.book.projects.find(item => item.id === quote.projectId);
  const base = loaded.quotes.find(item => item.id === quote.basedOnId);
  const newer = loaded.quotes.find(item => item.previousId === quote.id);
  const versions = loaded.quotes.filter(item => item.projectId === quote.projectId && item.title === quote.title && item.id !== quote.id);
  const source = webLink(quote.sourceHref);
  return <><div className="no-print"><Back href="/quotes">견적 목록</Back>
    <div className="head"><div><h1>{quote.title}</h1><p className="small">{project && <Link href={projectPath(project)}>{project.name}</Link>} · {isDraft(quote) ? `작성 중 ${quote.versionLabel}`
      : isCurrent(quote) ? "지난 견적" : `이전 버전 ${quote.versionLabel}`}</p></div>
      <div className="actions">{loaded.canEdit && isDraft(quote) && <Link className="btn" href={`${quotePath(quote)}/edit`}>고치기</Link>}
        {loaded.canEdit && project && <Link className="btn" href={newQuotePath(project.id, quote.id)}>이 견적으로 새로 만들기</Link>}<PrintButton /></div></div>
    {newer && <p className="card notice">더 새로운 버전이 있습니다. <Link href={quotePath(newer)}>{newer.versionLabel} 열기</Link></p>}
    <ul className="small quote-facts">{base && <li>불러온 견적: <Link href={quotePath(base)}>{shortDate(base.quote.date, today)} {base.title}</Link>, 공급가 {signedKrw(quote.quote.supplyKrw - base.quote.supplyKrw)}</li>}
      {source && <li>원본 파일: <a href={source} target="_blank" rel="noreferrer">{quote.sourceName ?? "열기"}</a></li>}
      {versions.length > 0 && <li>같은 제목의 견적: {versions.map((item, index) => <span key={item.id}>{index > 0 && ", "}<Link href={quotePath(item)}>{item.versionLabel}</Link> {krw(item.quote.supplyKrw)}</span>)}</li>}</ul></div>
    <QuoteSheet quote={quote.quote} /></>;
}

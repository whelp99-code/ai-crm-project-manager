import { notFound } from "next/navigation";
import { loadQuotes } from "../../../lib/project-book";
import { todayKst } from "../../../lib/project-view";
import { isDraft, quotePath } from "../../../lib/quote-view";
import { Back, LoadFailed } from "../../../project-parts";
import { QuoteEditor } from "../../quote-editor";

export default async function EditQuotePage({ params }: Readonly<{ params: Promise<{ id: string }> }>) {
  const loaded = await loadQuotes();
  if (!loaded.ok) return <LoadFailed />;
  const id = decodeURIComponent((await params).id);
  const quote = loaded.quotes.find(item => item.id === id);
  if (!quote || !isDraft(quote) || !loaded.canEdit) notFound();
  return <><Back href={quotePath(quote)}>견적서로 돌아가기</Back><div className="head"><div><h1>견적 고치기</h1><p className="small">{quote.title}</p></div></div>
    <QuoteEditor projectId={quote.projectId} title={quote.title} previous={quote} base={loaded.quotes.find(item => item.id === quote.basedOnId)}
      supplier={quote.quote.supplier} today={todayKst()} /></>;
}

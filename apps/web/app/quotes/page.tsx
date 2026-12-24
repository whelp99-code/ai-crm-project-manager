import type { Metadata } from "next";
import { loadQuotes } from "../lib/project-book";
import { byUrgency, customerOf, groupOf, isProject, nextOf, stageOf, todayKst } from "../lib/project-view";
import { isCurrent, isDraft, isRenewal, quotesFor } from "../lib/quote-view";
import { LoadFailed } from "../project-parts";
import { QuoteList } from "./quote-list";

export const metadata: Metadata = { title: "견적 | 베를로 CRM" };

export default async function QuotesPage() {
  const loaded = await loadQuotes();
  if (!loaded.ok) return <LoadFailed />;
  const projects = loaded.book.projects.filter(isProject);
  const byId = new Map(projects.map(project => [project.id, project]));
  const quotes = loaded.quotes.filter(isCurrent).map(quote => {
    const project = byId.get(quote.projectId);
    return { id: quote.id, title: quote.title, project: project?.name ?? "프로젝트 확인 필요", customer: project ? customerOf(project)?.name ?? "" : "",
      date: quote.quote.date, recipient: quote.quote.recipient, supplyKrw: quote.quote.supplyKrw, draft: isDraft(quote), version: quote.versionLabel,
      models: [...new Set(quote.quote.lines.map(line => line.model).filter(Boolean))] };
  });
  const renewals = projects.filter(project => isRenewal(project) && groupOf(project) === "live" && ["문의", "제안"].includes(stageOf(project)))
    .toSorted(byUrgency).map(project => {
      const drafted = loaded.quotes.find(quote => quote.projectId === project.id && isDraft(quote));
      const last = quotesFor(project, projects, loaded.quotes).find(item => item.close)?.quote;
      return { id: project.id, name: project.name, customer: customerOf(project)?.name ?? "고객 확인 필요", next: nextOf(project),
        draftId: drafted?.id ?? null, last: last ? { title: last.title, date: last.quote.date, supplyKrw: last.quote.supplyKrw } : null };
    });
  return <QuoteList quotes={quotes} renewals={renewals} today={todayKst()} canEdit={loaded.canEdit} />;
}

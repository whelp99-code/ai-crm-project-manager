import Link from "next/link";
import { notFound } from "next/navigation";
import { loadQuotes } from "../../lib/project-book";
import { isCurrent, isDraft, krw, newQuotePath, quotePath } from "../../lib/quote-view";
import { STEPS, HOLDER_LABEL, customerOf, customerPath, nextOf, projectPath, shortDate, stageOf, todayKst, viaOf, webLink, won } from "../../lib/project-view";
import { Back, DueDate, LastEvent, LoadFailed, Log } from "../../project-parts";
import { FinishTodo } from "../../finish-todo";

export default async function ProjectPage({ params }: Readonly<{ params: Promise<{ id: string }> }>) {
  const loaded = await loadQuotes();
  if (!loaded.ok) return <LoadFailed />;
  const id = decodeURIComponent((await params).id);
  const project = loaded.book.projects.find(item => item.id === id);
  if (!project) notFound();
  const today = todayKst();
  const stage = stageOf(project);
  const at = STEPS.findIndex(step => step === stage);
  const customer = customerOf(project);
  // An archived account keeps its name here but has no customer page.
  const listed = loaded.book.accounts.some(account => account.id === customer?.id);
  const via = viaOf(project);
  const next = nextOf(project);
  const others = project.todos.slice(1);
  const quotes = loaded.quotes.filter(quote => quote.projectId === project.id && isCurrent(quote));
  const mail = next?.mail && webLink(next.mail.href);
  const partyIds = new Set(project.parties.map(party => party.id));
  const people = loaded.book.accounts.filter(account => partyIds.has(account.id))
    .flatMap(account => account.contacts.map(contact => ({ ...contact, company: account.name })));
  return <>
    <Back href="/projects">프로젝트 목록</Back>
    <div className="head"><div><h1>{project.name}</h1><p className="small">
      {customer && listed ? <Link href={customerPath(customer.id)}>{customer.name}</Link> : customer?.name ?? "고객 확인 필요"}{via.length > 0 && ` · ${via.join(", ")} 경유`}</p></div>
      {loaded.canEdit && <Link className="btn" href={`${projectPath(project)}/edit`}>고치기</Link>}</div>
    <div className="flow">
      <section className="card" aria-label="진행 상황">{at < 0 ? <p className="next">{stage}</p>
        : <ol className="steps">{STEPS.map((step, index) => <li key={step} className={index < at ? "past" : index === at ? "now" : ""}
            aria-current={index === at ? "step" : undefined}>{step}</li>)}</ol>}</section>
      <div className="two"><div className="flow">
        <section className="card"><h2>다음 할 일</h2>{next ? <><p className="next">{next.text}</p>
          <p className="small">{HOLDER_LABEL[next.holder]} 차례 · {next.dueOn ? <DueDate date={next.dueOn} today={today} /> : "정해진 기한 없음"}
            {mail && <> · <a href={mail} target="_blank" rel="noreferrer">받은 메일 열기</a></>}</p>
          {loaded.canEdit && <FinishTodo key={next.id} projectId={project.id} todoId={next.id} />}</> : <p className="small">남은 일이 없습니다.</p>}</section>
        {others.length > 0 && <section className="card"><h2>그 밖의 일</h2><ul className="log">{others.map(todo => <li key={todo.id} className="wide">
          <span>{todo.text}{todo.dueOn && <span className="block"><DueDate date={todo.dueOn} today={today} /></span>}</span>
          {loaded.canEdit && <FinishTodo projectId={project.id} todoId={todo.id} />}</li>)}</ul></section>}
        <section className="card"><h2>견적</h2>{quotes.length === 0 ? <p className="small">이 프로젝트에 넣은 견적이 없습니다.</p>
          : <ul className="log">{quotes.slice(0, 5).map(quote => <li key={quote.id} className="wide"><Link href={quotePath(quote)}>{shortDate(quote.quote.date, today)} {quote.quote.recipient}{isDraft(quote) && <> · <span className="nowrap">작성 중</span></>}</Link>
            <span className="num">{krw(quote.quote.supplyKrw)}</span></li>)}</ul>}
          {quotes.length > 5 && <p className="small">그 밖에 {quotes.length - 5}건은 견적 화면에서 볼 수 있습니다.</p>}
          {loaded.canEdit && <Link className="btn" href={newQuotePath(project.id)}>견적 만들기</Link>}</section>
        <section className="card"><h2>확인한 기록</h2><Log entries={project.log} today={today} /></section></div>
      <div className="flow">
        <section className="card"><h2>요약</h2><dl className="facts">
          <dt>마지막 일</dt><dd><LastEvent project={project} today={today} /></dd>
          <dt>금액</dt><dd className="num">{project.netKrw ? `${won(project.netKrw)} (부가세 별도)` : "확인 필요"}</dd>
          {project.receivableKrw !== "0" && <><dt>받을 돈</dt><dd className="num">{won(project.receivableKrw)} (부가세 포함)</dd></>}
          {project.unbilledKrw !== "0" && <><dt>계산서 미발행</dt><dd className="num warn">{won(project.unbilledKrw)} (부가세 별도)</dd></>}
          {project.previousNames.length > 0 && <><dt>예전 이름</dt><dd>{project.previousNames.join(", ")}</dd></>}
          {project.unsure && <><dt>확실한 정도</dt><dd>일부는 확인이 필요합니다. 맞게 고쳐 저장하면 이 표시가 사라집니다.</dd></>}
          {project.note && <><dt>메모</dt><dd className="note">{project.note}</dd></>}</dl></section>
        {people.length > 0 && <section className="card"><h2>담당자</h2><ul className="log">{people.map((person, index) => <li key={index} className="wide">
          <span>{person.name}{person.title && ` ${person.title}`}<span className="small block">{person.company}</span></span>
          <span className="small">{person.email}{person.phone && <span className="block num">{person.phone}</span>}</span></li>)}</ul></section>}
      </div></div></div></>;
}

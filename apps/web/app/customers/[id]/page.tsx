import Link from "next/link";
import { notFound } from "next/navigation";
import { loadProjectBook } from "../../lib/project-book";
import { ROLE_LABEL, byUrgency, customerOf, isProject, projectPath, rolesOf, stageOf, todayKst, viaOf, won } from "../../lib/project-view";
import { Back, LastEvent, LoadFailed, Log } from "../../project-parts";

const ORDER = ["청구", "수행", "계약", "제안", "문의", "보류", "완료", "실패"];

export default async function CustomerPage({ params }: Readonly<{ params: Promise<{ id: string }> }>) {
  const loaded = await loadProjectBook();
  if (!loaded.ok) return <LoadFailed />;
  const id = decodeURIComponent((await params).id);
  const account = loaded.book.accounts.find(item => item.id === id);
  if (!account) notFound();
  const today = todayKst();
  const projects = loaded.book.projects.filter(isProject).filter(project => project.parties.some(party => party.id === id))
    .toSorted((a, b) => ORDER.indexOf(stageOf(a)) - ORDER.indexOf(stageOf(b)) || byUrgency(a, b));
  const via = [...new Set(projects.filter(project => customerOf(project)?.id === id).flatMap(viaOf))];
  const about = [rolesOf(account).map(role => ROLE_LABEL[role]).join(", "), account.mailDomain].filter(Boolean).join(" · ");
  const recent = projects.flatMap(project => project.log).toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 12);
  return <><Back href="/customers">거래처 목록</Back>
    <div className="head"><div><h1>{account.name}</h1>{about && <p className="small">{about}</p>}
      {account.aliases.length > 0 && <p className="small">다른 이름: {account.aliases.join(", ")}</p>}{via.length > 0 && <p className="small">거쳐 가는 회사: {via.join(", ")}</p>}</div></div>
    <div className="flow">
      {projects.length === 0 ? <p className="card small">이 거래처가 들어간 프로젝트가 없습니다.</p> : <ul className="rows">{projects.map(project =>
        <li key={project.id}><Link className="row customer" href={projectPath(project)}><span><strong>{project.name}</strong>{customerOf(project)?.id !== id && <span className="small">고객: {customerOf(project)?.name ?? "확인 필요"}</span>}</span>
          <span className="cell">{stageOf(project)}</span><span className="cell"><LastEvent project={project} today={today} /></span>
          <span className="cell money num">{project.receivableKrw !== "0" && customerOf(project)?.id === id && <><span className="small">받을 돈 </span>
            <span className="block">{won(project.receivableKrw)}</span></>}</span></Link></li>)}</ul>}
      <div className="two"><section className="card"><h2>최근 기록</h2><Log entries={recent} today={today} /></section>
        <section className="card"><h2>담당자</h2>{account.contacts.length === 0 ? <p className="small">등록된 담당자가 없습니다.</p>
          : <ul className="log">{account.contacts.map((contact, index) => <li key={index} className="wide"><span>{contact.name}
            {contact.title && <span className="small block">{contact.title}</span>}</span>
            <span className="small">{contact.email}{contact.phone && <span className="block num">{contact.phone}</span>}</span></li>)}</ul>}</section></div></div></>;
}

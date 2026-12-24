"use client";

import Link from "next/link";
import { useState } from "react";
import { newQuotePath } from "../../lib/quote-view";

export function ProjectPicker({ projects }: { readonly projects: readonly { readonly id: string; readonly name: string; readonly customer: string }[] }) {
  const [find, setFind] = useState("");
  const query = find.trim().toLowerCase();
  const list = projects.filter(project => `${project.name} ${project.customer}`.toLowerCase().includes(query));
  return <><p className="lead">견적을 낼 프로젝트를 고르세요. 다음 화면에서 지난 견적을 불러옵니다.</p>
    <div className="tools"><input className="search" type="search" aria-label="프로젝트 찾기" placeholder="프로젝트, 고객사"
      value={find} onChange={event => setFind(event.target.value)} /></div>
    {list.length === 0 ? <p className="card small">찾는 프로젝트가 없습니다. <Link href="/projects/new">새 프로젝트</Link>를 먼저 만들어 주세요.</p>
      : <ul className="rows">{list.slice(0, 30).map(project => <li key={project.id}><Link className="row" href={newQuotePath(project.id)}>
        <span><strong>{project.name}</strong><span className="small">{project.customer}</span></span></Link></li>)}</ul>}
    {list.length > 30 && <p className="small count">{list.length - 30}건이 더 있습니다. 이름을 적어 좁혀 주세요.</p>}</>;
}

"use client";

import Link from "next/link";
import { useState } from "react";
import { customerPath, shortDate, won } from "../lib/project-view";

interface Customer {
  readonly id: string; readonly name: string; readonly aliases: readonly string[]; readonly count: number;
  readonly live: number; readonly receivable: string; readonly last: string;
}

export function CustomerList({ customers, today }: { readonly customers: readonly Customer[]; readonly today: string }) {
  const [find, setFind] = useState("");
  const query = find.trim().toLowerCase();
  const list = customers.filter(customer => [customer.name, ...customer.aliases].some(name => name.toLowerCase().includes(query)));
  return <><div className="head"><h1>고객사</h1></div>
    <div className="tools"><input className="search" type="search" aria-label="고객사 찾기" placeholder="고객사 이름"
      value={find} onChange={event => setFind(event.target.value)} /></div>
    {list.length === 0 ? <p className="card small">{query ? "찾는 고객사가 없습니다." : "프로젝트가 있는 고객사가 없습니다."}</p>
      : <ul className="rows">{list.map(customer => <li key={customer.id}><Link className="row three" href={customerPath(customer.id)}>
        <span><strong>{customer.name}</strong><span className="small">프로젝트 {customer.count}건</span></span>
        <span className="cell">{customer.live ? `진행 중 ${customer.live}건` : <span className="small">진행 중인 일 없음</span>}
          {customer.last && <span className="small num block">마지막 기록 {shortDate(customer.last, today)}</span>}</span>
        <span className="cell money num">{customer.receivable !== "0" && <><span className="small">받을 돈 </span>
          <span className="block">{won(customer.receivable)}</span></>}</span></Link></li>)}</ul>}</>;
}

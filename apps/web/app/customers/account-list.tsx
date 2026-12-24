"use client";

import Link from "next/link";
import { useState } from "react";
import { type Role, ROLES, ROLE_LABEL, customerPath, shortDate, won } from "../lib/project-view";

interface AccountRow {
  readonly id: string; readonly name: string; readonly roles: readonly Role[]; readonly mailDomain: string | null;
  readonly find: readonly string[]; readonly live: number; readonly count: number;
  readonly receivable: string; readonly last: string;
}

export function AccountList({ accounts, today, canEdit, initial }: {
  readonly accounts: readonly AccountRow[]; readonly today: string; readonly canEdit: boolean;
  readonly initial: { readonly find: string; readonly role: Role | "" };
}) {
  const [{ find, role }, setView] = useState(initial);
  const query = find.trim().toLowerCase();
  const found = accounts.filter(account => account.find.some(value => value.toLowerCase().includes(query)));
  const otherName = (account: AccountRow) => query && !account.name.toLowerCase().includes(query)
    ? account.find.find(value => value !== account.mailDomain && value.toLowerCase().includes(query)) : undefined;
  const list = found.filter(account => !role || account.roles.includes(role));
  /** The address keeps the search, so going back from an account returns to the same list. */
  const show = (next: typeof initial) => {
    setView(next);
    const params = new URLSearchParams([["q", next.find.trim()], ["role", next.role]].filter(([, value]) => value) as [string, string][]);
    window.history.replaceState(null, "", `/customers${params.size ? `?${params}` : ""}`);
  };
  return <><div className="head"><h1>거래처</h1>{canEdit && <Link className="btn" href="/customers/new">거래처 등록</Link>}</div>
    <div className="tools">
      <input className="search" type="search" aria-label="거래처 찾기" placeholder="이름, 다른 이름, 메일 도메인, 담당자"
        value={find} onChange={event => show({ find: event.target.value, role })} />
      <div className="seg wrap" role="group" aria-label="역할로 보기">
        <button type="button" aria-pressed={!role} onClick={() => show({ find, role: "" })}>전체 {found.length}</button>
        {ROLES.filter(item => accounts.some(account => account.roles.includes(item))).map(item =>
          <button key={item} type="button" aria-pressed={role === item} onClick={() => show({ find, role: item })}>
            {ROLE_LABEL[item]} {found.filter(account => account.roles.includes(item)).length}</button>)}</div></div>
    {query && <p className="small count" role="status">{list.length}곳 찾음</p>}
    {list.length === 0 ? <p className="card small">찾는 거래처가 없습니다. 다른 이름, 메일 도메인, 담당자 이름으로도 찾을 수 있습니다.</p>
      : <><div className="row accounts cols" aria-hidden="true"><span>거래처</span><span>역할과 메일</span><span>프로젝트</span><span>받을 돈</span></div>
        <ul className="rows">{list.map(account => <li key={account.id}><Link className="row accounts" href={customerPath(account.id)}>
          <span><strong>{account.name}</strong>{otherName(account) && <span className="small">{otherName(account)}</span>}</span>
          <span className="cell">{account.roles.map(item => ROLE_LABEL[item]).join(", ") || "역할 확인 필요"}
            {account.mailDomain && <span className="small block">{account.mailDomain}</span>}</span>
          <span className="cell">{account.live ? `진행 중 ${account.live}건` : <span className="small">{account.count ? `끝난 일 ${account.count}건` : "프로젝트 없음"}</span>}
            {account.last && <span className="small num block">마지막 기록 {shortDate(account.last, today)}</span>}</span>
          <span className="cell money num">{account.receivable !== "0" && <><span className="label">받을 돈 </span>{won(account.receivable)}</>}</span></Link></li>)}</ul></>}</>;
}

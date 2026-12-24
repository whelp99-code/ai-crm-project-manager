"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { type Account, type Role, ROLES, ROLE_LABEL, customerPath } from "../../lib/project-view";
import { sendChange } from "../../project-client";

type Known = Pick<Account, "id" | "name" | "aliases">;
interface Draft { readonly id: string; readonly name: string; readonly mailDomain: string; readonly memo: string }
const REFUSED = { INVALID_INPUT: "이름과 역할, 메일 도메인을 확인해 주세요. gmail.com 같은 공용 메일 도메인은 등록할 수 없습니다." };
const draft = (name = "", mailDomain = "", memo = ""): Draft => ({ id: crypto.randomUUID(), name, mailDomain, memo });

/** Prefill from "#account=name|domain|memo". A fragment never reaches a server or its access log. */
function linkedDrafts(hash: string): Draft[] {
  return new URLSearchParams(hash.replace(/^#/, "")).getAll("account").slice(0, 50).map(entry => {
    const [name, mailDomain, memo] = entry.split("|");
    return draft(name, mailDomain, memo);
  });
}
const plain = (value: string) => value.toLowerCase().replace(/주식회사|\(주\)|㈜|\s/g, "");

function AccountForm({ item, accounts, saved }: {
  readonly item: Draft; readonly accounts: readonly Known[]; readonly saved: (id: string, name: string) => void;
}) {
  const [name, setName] = useState(item.name);
  const [roles, setRoles] = useState<readonly Role[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sent = useRef({ body: "", key: "" });
  const typed = plain(name);
  const similar = typed.length < 2 ? [] : accounts.filter(account => [account.name, ...account.aliases]
    .some(known => plain(known).includes(typed) || typed.includes(plain(known)))).slice(0, 5);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!roles.length) { setError("역할을 하나 이상 골라 주세요."); return; }
    const mailDomain = String(new FormData(event.currentTarget).get("domain") ?? "").trim();
    const change = { name: name.trim(), kinds: roles, ...(mailDomain ? { mailDomain } : {}) };
    const body = JSON.stringify(change);
    if (sent.current.body !== body) sent.current = { body, key: crypto.randomUUID() };
    setBusy(true); setError("");
    try { saved(await sendChange("accounts", change, sent.current.key, REFUSED), change.name); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "등록하지 못했습니다."); setBusy(false); }
  }
  return <form className="card form" aria-label={`${name.trim() || "새 거래처"} 등록`} onSubmit={submit}>
    {item.memo && <p className="small">메모: {item.memo}</p>}
    <div className="field"><label htmlFor={`name-${item.id}`}>거래처 이름</label>
      <input id={`name-${item.id}`} required maxLength={200} value={name} onChange={event => setName(event.target.value)} />
      {similar.length > 0 && <p className="small">이미 등록된 비슷한 이름: {similar.map((account, index) =>
        <span key={account.id}>{index > 0 && ", "}<Link href={customerPath(account.id)}>{account.name}</Link></span>)}</p>}</div>
    <fieldset className="choices"><legend>역할 (하나 이상)</legend>{ROLES.map(role => <label key={role}>
      <input type="checkbox" checked={roles.includes(role)} onChange={event =>
        setRoles(event.target.checked ? [...roles, role] : roles.filter(value => value !== role))} />{ROLE_LABEL[role]}</label>)}</fieldset>
    <div className="field"><label htmlFor={`domain-${item.id}`}>메일 도메인 (선택)</label>
      <input id={`domain-${item.id}`} name="domain" maxLength={253} inputMode="url" autoCapitalize="none" spellCheck={false}
        placeholder="example.co.kr" defaultValue={item.mailDomain} />
      <p className="small">등록하면 이 도메인에서 온 메일이 다음부터 이 거래처에 연결됩니다.</p></div>
    {error && <p className="warn" role="alert">{error}</p>}
    <div className="actions"><button className="btn primary" disabled={busy}>{busy ? "등록 중" : "등록"}</button>
      <Link className="btn" href="/customers">취소</Link></div></form>;
}

export function AccountForms({ accounts }: { readonly accounts: readonly Known[] }) {
  const router = useRouter();
  const [drafts, setDrafts] = useState<readonly Draft[]>([]);
  const [done, setDone] = useState<readonly { readonly id: string; readonly name: string }[]>([]);
  useEffect(() => { const linked = linkedDrafts(window.location.hash); setDrafts(linked.length ? linked : [draft()]); }, []);
  return <div className="flow">
    <div role="status">{done.length > 0 && <p className="card">등록했습니다: {done.map((account, index) =>
      <span key={account.id}>{index > 0 && ", "}<Link href={customerPath(account.id)}>{account.name}</Link></span>)}</p>}</div>
    {drafts.map(item => <AccountForm key={item.id} item={item} accounts={accounts} saved={(id, name) => {
      setDone(current => [...current, { id, name }]);
      setDrafts(current => { const rest = current.filter(other => other.id !== item.id); return rest.length ? rest : [draft()]; });
      router.refresh();
    }} />)}</div>;
}

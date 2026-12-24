"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { type Account, plainName, shortDate, todayKst, webLink } from "../../lib/project-view";
import { postChange } from "../../project-client";

type Known = Pick<Account, "id" | "name" | "aliases">;
interface Review {
  readonly id: string; readonly outcome: "LINKED" | "NEW_ACCOUNT_CANDIDATE" | "DISCARDED" | "UNDONE";
  readonly accountId: string | null; readonly companyName: string | null; readonly reason: string | null;
}
export interface Mail {
  readonly id: string; readonly senderCompany: string | null; readonly summary: string; readonly receivedAt: string | null;
  readonly createdAt: string; readonly evidenceUrl: string | null; readonly review: Review | null;
}
interface Queue { readonly runtimeVersion: number; readonly accounts: readonly { readonly id: string; readonly name: string }[]; readonly candidates: readonly Mail[] }
type Decision = { readonly action: "LINK"; readonly accountId: string } | { readonly action: "NEW_ACCOUNT"; readonly companyName: string }
  | { readonly action: "DISCARD"; readonly reason: Reason } | { readonly action: "UNDO"; readonly reviewId: string };

const REASONS = { NOT_RELEVANT: "업무와 무관", DUPLICATE: "중복 메일", SPAM: "스팸", OTHER: "기타" } as const;
type Reason = keyof typeof REASONS;
const isReason = (value: string): value is Reason => value in REASONS;
const VIEWS = { waiting: "확인할 것", linked: "연결됨", other: "그 밖에" } as const;
type View = keyof typeof VIEWS;
const PAGE = 30;
const LOAD_FAILED = "메일 목록을 불러오지 못했습니다. 잠시 뒤 다시 불러와 주세요.";

const reviewed = (mail: Mail) => mail.review && mail.review.outcome !== "UNDONE" ? mail.review : null;
const viewOf = (mail: Mail): View => { const review = reviewed(mail); return !review ? "waiting" : review.outcome === "LINKED" ? "linked" : "other"; };
const dayOf = (mail: Mail) => new Date(mail.receivedAt ?? mail.createdAt).toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });

/** Suggests an account only when exactly one has this company name or another name of it. A person still confirms. */
export function suggestAccount(company: string | null, known: readonly Known[]): string {
  const wanted = plainName(company ?? "");
  if (!wanted) return "";
  const found = known.filter(account => [account.name, ...account.aliases].some(name => plainName(name) === wanted));
  return found.length === 1 ? found[0]!.id : "";
}

interface Draft { readonly choice: string; readonly company: string }

export function MailRow({ mail, accounts, draft, change, canEdit, busy, today, decide }: {
  readonly mail: Mail; readonly accounts: Queue["accounts"]; readonly draft: Draft; readonly change: (draft: Draft) => void; readonly canEdit: boolean;
  readonly busy: boolean; readonly today: string; readonly decide: (mail: Mail, decision: Decision) => void;
}) {
  const { choice, company } = draft;
  const review = reviewed(mail);
  const link = webLink(mail.evidenceUrl);
  const decision: Decision | null = isReason(choice) ? { action: "DISCARD", reason: choice }
    : choice === "NEW" ? company.trim() ? { action: "NEW_ACCOUNT", companyName: company.trim() } : null
    : choice ? { action: "LINK", accountId: choice } : null;
  return <li className="row mail" id={`mail-${mail.id}`}><span><strong>{link ? <a href={link} target="_blank" rel="noreferrer">{mail.summary}</a> : mail.summary}</strong>
      <span className="small">{mail.senderCompany ?? "보낸 회사 모름"} · {mail.receivedAt ? shortDate(dayOf(mail), today) : "받은 날짜 없음"}{!link && " · 원본 링크 없음"}</span></span>
    {review ? <>
      <span className="cell">{review.outcome === "LINKED" ? accounts.find(account => account.id === review.accountId)?.name ?? "거래처 확인 필요"
        : review.outcome === "NEW_ACCOUNT_CANDIDATE" ? <>새 거래처로 기록: {review.companyName} <Link href={`/customers/new#account=${encodeURIComponent(review.companyName ?? "")}`}>등록하기</Link></>
        : `버림: ${review.reason && isReason(review.reason) ? REASONS[review.reason] : "사유 없음"}`}
        {review.reason?.startsWith("SENDER_DOMAIN:") && <span className="small block">메일 도메인으로 자동 연결</span>}</span>
      {canEdit && <button type="button" className="btn" disabled={busy} onClick={() => decide(mail, { action: "UNDO", reviewId: review.id })}>되돌리기</button>}</>
    : canEdit && <><div className="field"><select aria-label={`처리할 방법: ${mail.summary}`} value={choice} onChange={event => change({ choice: event.target.value, company })}>
        <option value="">고르기</option>
        <optgroup label="거래처에 연결">{accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</optgroup>
        <optgroup label="새 거래처"><option value="NEW">새 거래처로 기록</option></optgroup>
        <optgroup label="버리기">{Object.entries(REASONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</optgroup></select>
        {choice === "NEW" && <input aria-label="새 거래처 이름" maxLength={200} value={company} onChange={event => change({ choice, company: event.target.value })} />}</div>
      <button type="button" className="btn" disabled={busy || !decision} onClick={() => { if (decision) decide(mail, decision); }}>확정</button></>}</li>;
}

async function fetchQueue(): Promise<Queue> {
  const response = await fetch("/api/cwos/v2/mail-candidate-review", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(LOAD_FAILED);
  return await response.json() as Queue;
}

export function MailReview({ canEdit, known }: { readonly canEdit: boolean; readonly known: readonly Known[] }) {
  const [data, setData] = useState<Queue | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<View>("waiting");
  const [find, setFind] = useState("");
  const [limit, setLimit] = useState(PAGE);
  /** Kept here, so a search, a tab or new mail that hides a row does not drop what was chosen in it. */
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const load = useCallback(async () => { setData(await fetchQueue()); }, []);
  useEffect(() => { load().catch(() => setError(LOAD_FAILED)); }, [load]);
  if (!data) return <><div className="head"><h1>메일 검토</h1></div>{error
    ? <div className="card"><p className="warn" role="alert">{error}</p><button type="button" className="btn" onClick={() => {
      setError(""); load().catch(() => setError(LOAD_FAILED)); }}>다시 불러오기</button></div>
    : <p className="small" role="status">메일 목록을 불러오는 중입니다.</p>}</>;

  /** New mail moves the version all day. If this mail itself is untouched, the same decision is sent once more on the new version. */
  const decide = async (mail: Mail, decision: Decision) => {
    setBusy(true); setError("");
    const send = (version: number) => postChange("mail-candidate-review", { expectedVersion: version, candidateId: mail.id, ...decision }, crypto.randomUUID(),
      { CONCURRENT_MODIFICATION: "이 메일이 다른 곳에서 먼저 처리되었습니다. 바뀐 내용을 확인해 주세요." });
    try {
      let sent = await send(data.runtimeVersion);
      if (!sent.ok && sent.code === "CONCURRENT_MODIFICATION") {
        const fresh = await fetchQueue();
        setData(fresh);
        if (fresh.candidates.find(item => item.id === mail.id)?.review?.id === mail.review?.id) sent = await send(fresh.runtimeVersion);
      }
      if (!sent.ok) setError(sent.message);
      await load();
    } catch { setError(LOAD_FAILED); }
    finally { setBusy(false); }
  };

  const names = new Map(data.accounts.map(account => [account.id, account.name]));
  const query = find.trim().toLowerCase();
  const matches = data.candidates.filter(mail => [mail.summary, mail.senderCompany ?? "", names.get(reviewed(mail)?.accountId ?? "") ?? ""]
    .some(value => value.toLowerCase().includes(query)));
  const list = matches.filter(mail => viewOf(mail) === view).toSorted((a, b) => (b.receivedAt ?? b.createdAt).localeCompare(a.receivedAt ?? a.createdAt));
  const today = todayKst();
  return <><div className="head"><div><h1>메일 검토</h1><p className="small">어느 거래처의 메일인지 정합니다. 메일을 보내거나 지우지 않습니다.</p></div></div>
    <div className="tools" inert={busy}><input className="search" type="search" aria-label="메일 찾기" placeholder="메일 내용, 보낸 회사, 거래처" value={find}
        onChange={event => { setFind(event.target.value); setLimit(PAGE); }} />
      <div className="seg" role="group" aria-label="보기 범위">{(Object.keys(VIEWS) as View[]).map(key => <button key={key} type="button" aria-pressed={view === key}
        onClick={() => { setView(key); setLimit(PAGE); }}>{VIEWS[key]} {matches.filter(mail => viewOf(mail) === key).length}</button>)}</div></div>
    {error && <p className="card notice warn" role="alert">{error}</p>}
    {view === "waiting" && canEdit && list.length > 0 && <p className="small count">보낸 회사와 이름이 같은 거래처가 하나뿐이면 미리 골라 둡니다. 맞는지 보고 확정해 주세요.</p>}
    {list.length === 0 ? <p className="card small">{query ? "찾는 메일이 없습니다." : view === "waiting" ? "확인할 메일이 없습니다." : "해당하는 메일이 없습니다."}</p>
      : <ul className="rows" inert={busy}>{list.slice(0, limit).map(mail => {
        const key = `${mail.id}-${mail.review?.id ?? ""}`;
        return <MailRow key={key} mail={mail} accounts={data.accounts} canEdit={canEdit} busy={busy} today={today}
          draft={drafts[key] ?? { choice: suggestAccount(mail.senderCompany, known), company: mail.senderCompany ?? "" }}
          change={draft => setDrafts(current => ({ ...current, [key]: draft }))} decide={(item, decision) => { void decide(item, decision); }} />;
      })}</ul>}
    {list.length > limit && <button type="button" className="btn more-rows" onClick={() => setLimit(limit + PAGE)}>{Math.min(PAGE, list.length - limit)}건 더 보기 (남은 {list.length - limit}건)</button>}</>;
}

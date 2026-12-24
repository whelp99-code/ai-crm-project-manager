"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import review from "../mail-candidate-review/review.module.css";
import styles from "./accounts.module.css";

const roles = { customer: "고객", partner: "파트너", vendor: "공급사", manufacturer: "제조사",
  outsourcer: "외주", other: "기타" } as const;
type Role = keyof typeof roles;
const isRole = (value: string): value is Role => Object.hasOwn(roles, value);
const roleKeys = Object.keys(roles).filter(isRole);

interface Account {
  readonly id: string;
  readonly name: string;
  readonly kinds: readonly string[];
  readonly mailDomain: string | null;
}
interface Draft {
  /** Identifies the panel while its input, and therefore its request key, changes. */
  readonly id: string;
  /** Sent as the idempotency key: retrying unchanged input can never register twice. */
  readonly key: string;
  readonly name: string;
  readonly mailDomain: string;
  readonly kinds: readonly Role[];
  readonly memo: string;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function accountList(value: unknown): value is { readonly accounts: readonly Account[] } {
  return object(value) && Array.isArray(value.accounts) && value.accounts.every(item => object(item)
    && typeof item.id === "string" && typeof item.name === "string" && Array.isArray(item.kinds)
    && item.kinds.every(kind => typeof kind === "string")
    && (item.mailDomain === null || typeof item.mailDomain === "string"));
}
const draft = (name = "", mailDomain = "", memo = ""): Draft =>
  ({ id: crypto.randomUUID(), key: crypto.randomUUID(), name, mailDomain, kinds: [], memo });

/** Prefill from "#account=name|domain|memo". A fragment never reaches a server or its access log. */
function linkedDrafts(hash: string): Draft[] {
  return new URLSearchParams(hash.replace(/^#/, "")).getAll("account").slice(0, 50).map(entry => {
    const [name, mailDomain, memo] = entry.split("|");
    return draft(name, mailDomain, memo);
  });
}
const failures: Readonly<Record<string, string>> = {
  ACCOUNT_ALREADY_EXISTS: "같은 이름의 거래처가 이미 있습니다. 거래처 조회에서 확인해 주세요.",
  MAIL_DOMAIN_ALREADY_REGISTERED: "이 메일 도메인은 다른 거래처에 등록되어 있습니다.",
  INVALID_INPUT: "이름과 역할, 메일 도메인을 확인해 주세요. gmail.com 같은 공용 메일 도메인은 등록할 수 없습니다.",
};

async function readJson(url: string, init?: RequestInit): Promise<{ readonly status: number; readonly body: unknown }> {
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000), ...init });
  const body: unknown = await response.json();
  return { status: response.status, body };
}

function AccountForm({ item, error, disabled, change, register }: {
  readonly item: Draft;
  readonly error: string | undefined;
  readonly disabled: boolean;
  readonly change: (next: Partial<Draft>) => void;
  readonly register: () => void;
}) {
  const heading = item.name.trim() || "새 거래처";
  return (
    <form className="panel" aria-label={`${heading} 등록`} onSubmit={event => { event.preventDefault(); register(); }}>
      <h2>{heading}</h2>
      {item.memo && <p className="meta">대표 메모: {item.memo}</p>}
      <div className={styles.fields}>
        <div className={review.field}>
          <label htmlFor={`name-${item.id}`}>거래처 이름</label>
          <input id={`name-${item.id}`} required maxLength={200} value={item.name} disabled={disabled}
            onChange={event => change({ name: event.target.value })} />
        </div>
        <div className={review.field}>
          <label htmlFor={`domain-${item.id}`}>메일 도메인 (선택)</label>
          <input id={`domain-${item.id}`} maxLength={253} inputMode="url" autoCapitalize="none" spellCheck={false}
            placeholder="example.co.kr" value={item.mailDomain} disabled={disabled}
            onChange={event => change({ mailDomain: event.target.value })} />
        </div>
      </div>
      <fieldset className={styles.roles} disabled={disabled}>
        <legend>역할 (하나 이상)</legend>
        <div>{roleKeys.map(kind => <label key={kind}>
          <input type="checkbox" checked={item.kinds.includes(kind)} onChange={event => change({
            kinds: event.target.checked ? [...item.kinds, kind] : item.kinds.filter(value => value !== kind) })} />
          {roles[kind]}</label>)}</div>
      </fieldset>
      {error && <p className={review.error} role="alert">{error}</p>}
      <button type="submit" className={review.primary}
        disabled={disabled || !item.name.trim() || item.kinds.length === 0}>등록</button>
    </form>
  );
}

export function AccountClient({ role, listing = false }: { listing?: boolean; readonly role: "owner" | "viewer" }) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [accounts, setAccounts] = useState<readonly Account[] | null>(null);
  const [drafts, setDrafts] = useState<readonly Draft[]>([]);
  const [csrf, setCsrf] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [error, setError] = useState("");
  const [refused, setRefused] = useState<{ readonly id: string; readonly text: string } | null>(null);
  const [done, setDone] = useState("");
  const [working, setWorking] = useState(false);
  const load = useCallback(async () => {
    const { status, body } = await readJson("/api/cwos/v2/accounts");
    if (status !== 200 || !accountList(body)) throw new Error("거래처 목록을 불러오지 못했습니다. 다시 로그인하거나 새로고침해 주세요.");
    setAccounts(body.accounts);
  }, []);
  useEffect(() => {
    const linked = linkedDrafts(window.location.hash);
    setDrafts(linked.length ? linked : [draft()]);
    const connect = async () => {
      const { status, body } = await readJson("/api/self-entry");
      if (status !== 200 || !object(body) || typeof body.csrf !== "string" || typeof body.expiresAt !== "string") {
        throw new Error("현재 로그인 세션을 확인하지 못했습니다. 다시 로그인해 주세요.");
      }
      setCsrf(body.csrf); setExpiresAt(body.expiresAt);
      if (listing) await load();
    };
    void connect().catch((failure: unknown) => setError(failure instanceof Error ? failure.message : "연결 실패"));
  }, [load, listing]);
  const register = async (item: Draft) => {
    setWorking(true); setRefused(null); setDone("");
    try {
      const { status, body } = await readJson("/api/cwos/v2/accounts", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrf, "idempotency-key": item.key },
        body: JSON.stringify({ name: item.name.trim(), kinds: item.kinds,
          ...(item.mailDomain.trim() ? { mailDomain: item.mailDomain.trim() } : {}) }),
      });
      if (status === 401 || status === 403) throw new Error("owner 세션이 만료되었거나 권한이 없습니다. 다시 로그인해 주세요.");
      if (status !== 201) {
        const code = object(body) && typeof body.error === "string" ? body.error : "";
        throw new Error(failures[code] ?? "거래처를 등록하지 못했습니다. 같은 내용으로 다시 눌러도 두 번 등록되지 않습니다.");
      }
      setDrafts(current => {
        const rest = current.filter(other => other.id !== item.id);
        return rest.length ? rest : [draft()];
      });
      setDone(`${item.name.trim()} 등록을 마쳤습니다.${item.mailDomain.trim()
        ? " 이 도메인의 메일은 다음 자동 연결부터 이 거래처에 연결됩니다." : ""}`);
    } catch (failure) { setRefused({ id: item.id, text: failure instanceof Error ? failure.message : "등록 실패" }); }
    finally { setWorking(false); }
  };
  const needle = query.trim().normalize().toLowerCase();
  const matches = accounts?.filter(account => (!kind || account.kinds.includes(kind)) &&
    [account.name, account.mailDomain ?? ""].some(value => value.normalize().toLowerCase().includes(needle)));
  return (
    <div className={review.review}>
      <header><p className="meta">OWNER · ACCOUNTS</p><h1>{listing ? "거래처 조회" : "거래처 등록"}</h1>
        <Link href={listing ? "/v2/accounts" : "/v2/accounts/list"}>{listing ? "거래처 등록" : "거래처 조회"}</Link>
        {!listing && <>
        <p className="lead">새 거래처와 회사 메일 도메인을 등록하세요. 메일 발송이나 외부 쓰기는 하지 않습니다.</p>
        {expiresAt && <p className="meta">세션 만료 {new Date(expiresAt).toLocaleString("ko-KR")}</p>}</>}</header>
      {error && <p className={review.error} role="alert">{error}</p>}
      <div aria-live="polite">{done && <p className={styles.done}>{done}</p>}</div>
      <div className="stack">
        {!listing && role === "owner" && drafts.map(item => <AccountForm key={item.id} item={item}
          error={refused?.id === item.id ? refused.text : undefined}
          disabled={working || !csrf} register={() => void register(item)}
          change={next => setDrafts(current => current.map(other => other.id === item.id
            ? { ...other, ...next, key: crypto.randomUUID() } : other))} />)}
        {listing && <section className="panel" aria-labelledby="registered-title">
          <h2 id="registered-title">등록된 거래처{matches ? ` ${matches.length}곳` : ""}</h2>
          <div className={styles.fields}>
            <label className="field">이름 또는 메일 도메인<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
            <label className="field">역할<select value={kind} onChange={event => setKind(event.target.value)}>
              <option value="">전체 역할</option>
              {roleKeys.map(key => <option key={key} value={key}>{roles[key]}</option>)}
            </select></label>
          </div>
          {!accounts && !error && <p role="status">거래처 목록을 불러오는 중입니다.</p>}
          {accounts?.length === 0 && <p className="meta">아직 등록된 거래처가 없습니다.</p>}
          {matches?.length === 0 && !!accounts?.length && <p role="status">검색 결과가 없습니다.</p>}
          {!!matches?.length && <ul className={styles.registered}>{matches.map(account => <li key={account.id}>
            <strong>{account.name}</strong>
            <span>{account.kinds.map(kind => isRole(kind) ? roles[kind] : kind).join(", ")}</span>
            {account.mailDomain && <span className="meta">{account.mailDomain}</span>}</li>)}</ul>}
        </section>}
      </div>
    </div>
  );
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { type Quote, type QuoteLine, type Supplier, MAX_WON, amountOf, changesFrom, krw, leftOut, quotePath, quoteTotals, signedKrw, wholeNumber } from "../lib/quote-view";
import { LineInput } from "../line-input";
import { sendChange, useChangeKey } from "../project-client";

interface Row extends Omit<QuoteLine, "quantity" | "unitPrice"> { readonly key: string; readonly quantity: string; readonly unitPrice: string }
const rowOf = (line: QuoteLine, key: string): Row => ({ ...line, key, quantity: String(line.quantity), unitPrice: line.unitPrice === null ? "" : String(line.unitPrice) });
const lineOf = ({ key: _key, quantity, unitPrice, ...line }: Row): QuoteLine => ({ group: line.group, option: line.option, category: line.category, model: line.model.trim(),
  description: line.description.trim(), listPrice: line.listPrice, note: line.note, quantity: wholeNumber(quantity) ?? 0, unitPrice: unitPrice.trim() === "" ? null : wholeNumber(unitPrice) ?? 0 });
const blank = (key: string, option = false): Row => rowOf({ group: option ? "Options" : "", option, category: "", model: "", description: "", quantity: 1, listPrice: null, unitPrice: null, note: "" }, key);

const countOk = (row: Row) => { const count = wholeNumber(row.quantity); return count !== null && count >= 0 && count <= 1_000_000; };
const priceOk = (row: Row) => {
  if (row.unitPrice.trim() === "") return true;
  const price = wholeNumber(row.unitPrice);
  return price !== null && (!countOk(row) || Math.abs(price * wholeNumber(row.quantity)!) <= MAX_WON);
};
const readable = (row: Row) => countOk(row) && priceOk(row);

/** Holds exactly what was typed. Rewriting it, even with commas, moves the caret and makes the next key land in another place. */
function NumberInput({ id, value, onChange, hint, refused, required = false, placeholder }: {
  readonly id: string; readonly value: string; readonly onChange: (value: string) => void; readonly hint: string;
  readonly refused: boolean; readonly required?: boolean; readonly placeholder?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.setCustomValidity(refused ? hint : ""); }, [refused, hint]);
  return <input ref={input} id={id} className="num" inputMode="numeric" required={required} placeholder={placeholder} title={hint} aria-invalid={refused || undefined}
    value={value} onChange={event => onChange(event.target.value)} />;
}

/** `previous` edits a draft into its next version. `base` only fills the form of a new quote. */
export function QuoteEditor({ projectId, title, base, previous, supplier, today }: {
  readonly projectId: string; readonly title: string; readonly base?: Quote | undefined; readonly previous?: Quote | undefined;
  readonly supplier: Supplier; readonly today: string;
}) {
  const router = useRouter();
  const from = previous ?? base;
  const [rows, setRows] = useState<readonly Row[]>(() => from ? from.quote.lines.map((line, index) => rowOf(line, `${index}`)) : [blank("0")]);
  const nextKey = useRef(rows.length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const keyFor = useChangeKey();
  const lines = rows.map(lineOf);
  const totals = quoteTotals(lines);
  const ready = rows.every(readable);
  const full = rows.length >= 100;
  const total = (amount: number) => ready ? krw(amount) : "확인 필요";
  const changes = base ? changesFrom(base.quote.lines, lines) : [];
  const omitted = base?.quote.lines.filter(leftOut) ?? [];
  const set = (key: string, next: Partial<Row>) => setRows(rows.map(row => row.key === key ? { ...row, ...next } : row));
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !ready) return;
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) ?? "").trim();
    const change = { projectId, previousId: previous?.id ?? null, basedOnId: previous ? previous.basedOnId : base?.id ?? null,
      title: previous?.title ?? value("title"), date: value("date"), recipient: value("recipient"), validity: value("validity"), terms: value("terms"),
      remarks: value("remarks"), supplier: { registration: value("registration"), name: value("supplierName"), address: value("supplierAddress"), contact: value("contact") }, lines };
    setBusy(true); setError("");
    try {
      const id = await sendChange("quotes", change, keyFor(change), {
        INVALID_INPUT: "빈 칸을 확인해 주세요. 품목마다 모델번호나 내역이 있어야 합니다.",
        CONCURRENT_MODIFICATION: "이 견적이 다른 곳에서 먼저 바뀌었습니다. 적은 내용은 그대로 두었으니, 새 창에서 새 버전을 확인해 주세요." });
      router.push(quotePath({ id }));
      router.refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "저장하지 못했습니다."); setBusy(false); }
  }
  const lineRow = (row: Row, index: number) => {
    const name = row.model || row.category || `${index + 1}번째 품목`;
    const price = wholeNumber(row.unitPrice);
    return <li key={row.key} className="line">
      <div className="field"><label htmlFor={`model-${row.key}`}>모델번호</label><input id={`model-${row.key}`} value={row.model} maxLength={200} onChange={event => set(row.key, { model: event.target.value })} /></div>
      <div className="field"><label htmlFor={`count-${row.key}`}>수량</label><NumberInput id={`count-${row.key}`} required hint="수량을 0에서 1,000,000까지 소수점 없이 적어 주세요." refused={row.quantity !== "" && !countOk(row)} value={row.quantity} onChange={quantity => set(row.key, { quantity })} /></div>
      <div className="field"><label htmlFor={`price-${row.key}`}>단가{Math.abs(price ?? 0) >= 1000 && <span className="num" aria-hidden="true"> {price!.toLocaleString("ko-KR")}</span>}</label><NumberInput id={`price-${row.key}`} placeholder="포함" hint="금액을 소수점 없이 숫자로 적거나 비워 두세요. 비우면 포함으로 표시합니다. 한 품목의 금액은 1조 원까지입니다." refused={!priceOk(row)} value={row.unitPrice} onChange={unitPrice => set(row.key, { unitPrice })} /></div>
      <p className="line-amount num"><span className="small">금액</span>{!readable(row) ? "확인 필요" : lines[index]!.unitPrice === null ? "포함" : krw(lines[index]!.quantity * lines[index]!.unitPrice!)}</p>
      <button type="button" className="btn" aria-label={`${name} 빼기`} disabled={rows.length === 1} onClick={() => setRows(rows.filter(other => other.key !== row.key))}>빼기</button>
      <div className="field line-text"><label htmlFor={`text-${row.key}`}>내역</label><textarea id={`text-${row.key}`} rows={1} value={row.description} maxLength={4000} onChange={event => set(row.key, { description: event.target.value })} /></div></li>;
  };
  const section = (option: boolean) => rows.flatMap((row, index) => row.option !== option ? [] : [
    ...(row.group && !option && rows.slice(0, index).findLast(other => !other.option)?.group !== row.group ? [<li key={`${row.key}-group`} className="line-group">{row.group}</li>] : []), lineRow(row, index)]);
  return <form className="quote-form" onSubmit={submit} inert={busy}>
    <div className="flow">
      <section className="card"><h2>받는 곳과 조건</h2><div className="flow tight">
        {!previous && <div className="field"><label htmlFor="title">견적 제목</label><LineInput id="title" required maxLength={200} defaultValue={title} /></div>}
        <div className="pair"><div className="field"><label htmlFor="recipient">수신</label><input id="recipient" name="recipient" required maxLength={200} defaultValue={from?.quote.recipient} placeholder="회사 이름과 담당자" /></div>
          <div className="field"><label htmlFor="date">견적일</label><input id="date" name="date" type="date" required defaultValue={previous?.quote.date ?? today} /></div></div>
        <div className="pair"><div className="field"><label htmlFor="validity">유효기간</label><input id="validity" name="validity" required maxLength={200} defaultValue={from?.quote.validity ?? "견적일로부터 4주"} /></div>
          <div className="field"><label htmlFor="terms">결제 조건</label><input id="terms" name="terms" required maxLength={200} defaultValue={from?.quote.terms ?? "별도 협의"} /></div></div>
        <div className="field"><label htmlFor="remarks">비고 (선택)</label><textarea id="remarks" name="remarks" rows={2} maxLength={4000} defaultValue={from?.quote.remarks} /></div>
        <details open={!supplier.name} onInvalidCapture={event => { event.currentTarget.open = true; }}><summary>우리 회사 정보</summary><div className="flow tight">
          <div className="pair"><div className="field"><label htmlFor="supplierName">상호</label><input id="supplierName" name="supplierName" required maxLength={100} defaultValue={supplier.name} /></div>
            <div className="field"><label htmlFor="registration">사업자번호</label><input id="registration" name="registration" required maxLength={50} defaultValue={supplier.registration} /></div></div>
          <div className="field"><label htmlFor="supplierAddress">사업장 주소</label><input id="supplierAddress" name="supplierAddress" required maxLength={300} defaultValue={supplier.address} /></div>
          <div className="field"><label htmlFor="contact">발신</label><input id="contact" name="contact" required maxLength={300} defaultValue={supplier.contact} /></div></div></details></div></section>
      <section className="card"><h2>품목</h2><ul className="lines">{section(false)}</ul>
        <button type="button" className="btn" disabled={full} onClick={() => setRows([...rows, blank(`${nextKey.current++}`)])}>품목 넣기</button></section>
      <section className="card"><h2>옵션</h2><p className="small">견적서에 보이지만 합계에는 넣지 않습니다.{full && " 품목과 옵션은 합해서 100줄까지입니다."}</p><ul className="lines">{section(true)}</ul>
        <button type="button" className="btn" disabled={full} onClick={() => setRows([...rows, blank(`${nextKey.current++}`, true)])}>옵션 넣기</button></section></div>
    <aside className="totals"><div className="card"><h2>합계</h2><dl className="facts"><dt>공급가</dt><dd className="num">{total(totals.supplyKrw)}</dd><dt>부가세</dt><dd className="num">{total(totals.vatKrw)}</dd>
      <dt>부가세 포함</dt><dd className="num"><strong>{total(totals.grossKrw)}</strong></dd></dl>
      {base && <><h2>지난 견적과 비교</h2>{ready && <p className="num">공급가 {signedKrw(totals.supplyKrw - base.quote.supplyKrw)}</p>}
        {omitted.length > 0 && <p className="small warn">지난 견적이 합계에 넣지 않은 품목: {omitted.map(line => `${line.model || line.description} ${krw(amountOf(line)!)}`).join(", ")}. 이 견적에서는 단가를 적은 품목이 모두 합계에 들어갑니다. 단가를 비운 품목과 옵션은 들어가지 않습니다.</p>}
        <ul className="small changes">{ready && changes.slice(0, 12).map((change, index) => <li key={index}>{change}</li>)}{ready && changes.length > 12 && <li>그 밖에 {changes.length - 12}건</li>}</ul></>}</div>
      <div className="save">{error && <p className="warn" role="alert">{error}</p>}
      <div className="actions"><p className="save-total num"><span className="small">부가세 포함</span> <strong>{total(totals.grossKrw)}</strong></p><button className="btn primary" disabled={busy}>{busy ? "저장 중" : "저장"}</button>
        <Link className="btn" href={previous ? quotePath(previous) : "/quotes"}>취소</Link></div></div></aside></form>;
}

import { Fragment } from "react";
import { type QuoteBody, amountOf, krw, leftOut } from "../lib/quote-view";

/** The company quote form. It is what gets printed, so it carries nothing that belongs to the CRM. */
export function QuoteSheet({ quote }: { readonly quote: QuoteBody }) {
  const rows = [...quote.lines.filter(line => !line.option), ...quote.lines.filter(line => line.option)];
  const priced = rows.some(line => line.listPrice !== null);
  const width = priced ? 7 : 6;
  return <article className="sheet" aria-label="견적서"><p className="sheet-company">BLRO Co., LTD.</p><h2>견적서</h2><p className="sheet-date">{quote.date}</p>
    <div className="sheet-top"><div><p><strong>수신: {quote.recipient}</strong></p><p><strong>발신: {quote.supplier.contact}</strong></p>
        <p>1. 귀사의 일익 번창하심을 기원합니다.</p><p>2. 요청하신 견적을 송부하오니, 문의사항이 있으시면 언제든지 연락주시기 바랍니다.</p></div>
      <table><tbody><tr><th rowSpan={3} className="sheet-side">공급자</th><th>사업자번호</th><td>{quote.supplier.registration}</td></tr>
        <tr><th>상호</th><td>{quote.supplier.name}</td></tr><tr><th>사업장주소</th><td>{quote.supplier.address}</td></tr>
        <tr><th colSpan={2}>견적유효기간</th><td>{quote.validity}</td></tr><tr><th colSpan={2}>결제 조건</th><td>{quote.terms}</td></tr></tbody></table></div>
    <p className="sheet-total">총 공급가: <strong className="num">₩{krw(quote.supplyKrw)}</strong> (부가세 별도)</p>
    <section className="sheet-remarks"><h3>Remarks</h3><p>{quote.remarks}</p></section>
    <p className="sheet-unit">단위: 원</p>
    <div className="sheet-lines"><table><thead><tr><th>종목</th><th>모델번호</th><th>내역</th><th className="num">수량</th>{priced && <th className="num">소비자단가</th>}<th className="num">공급단가</th><th className="num">공급합계</th></tr></thead>
      <tbody>{rows.map((line, index) => {
        const before = rows[index - 1];
        const heading = line.option && !before?.option ? "옵션 (합계에 넣지 않음)" : !line.option && line.group && before?.group !== line.group ? line.group : "";
        const amount = amountOf(line);
        return <Fragment key={index}>{heading && <tr className="sheet-group"><th colSpan={width} scope="colgroup">{heading}</th></tr>}
          <tr><td>{line.category !== before?.category || heading ? line.category : ""}</td><td>{line.model}</td><td className="note">{line.description}{line.note && ` (${line.note})`}</td>
            <td className="num" data-label="수량">{line.quantity.toLocaleString("ko-KR")}</td>{priced && <td className="num" data-label="소비자단가">{line.listPrice?.toLocaleString("ko-KR")}</td>}
            <td className="num" data-label="단가">{line.unitPrice?.toLocaleString("ko-KR") ?? "포함"}</td><td className="num" data-label="합계">{leftOut(line) ? "합계 제외" : amount?.toLocaleString("ko-KR") ?? "포함"}</td></tr></Fragment>;
      })}</tbody>
      <tfoot><tr><th rowSpan={3} colSpan={2}>제안가</th><th colSpan={width - 3}>공급가</th><td className="num">{quote.supplyKrw.toLocaleString("ko-KR")}</td></tr>
        <tr><th colSpan={width - 3}>부가세</th><td className="num">{quote.vatKrw.toLocaleString("ko-KR")}</td></tr>
        <tr><th colSpan={width - 3}>부가세 포함</th><td className="num">{quote.grossKrw.toLocaleString("ko-KR")}</td></tr></tfoot></table></div></article>;
}

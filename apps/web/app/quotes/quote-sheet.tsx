import { Fragment } from "react";
import { type QuoteBody, amountOf, krw } from "../lib/quote-view";

/** The company quote form. It is what gets printed, so it carries nothing that belongs to the CRM. */
export function QuoteSheet({ quote }: { readonly quote: QuoteBody }) {
  const [year, month, day] = quote.date.split("-").map(Number);
  const rows = [...quote.lines.filter(line => !line.option), ...quote.lines.filter(line => line.option)];
  const priced = rows.some(line => line.listPrice !== null);
  const width = priced ? 7 : 6;
  return <article className="sheet" aria-label="견적서"><h2>견적서</h2><p className="sheet-date">{year}년 {month}월 {day}일</p>
    <div className="sheet-top"><dl><dt>수신</dt><dd>{quote.recipient}</dd><dt>발신</dt><dd>{quote.supplier.contact}</dd>
      <dt>유효기간</dt><dd>{quote.validity}</dd><dt>결제 조건</dt><dd>{quote.terms}</dd></dl>
      <dl><dt>사업자번호</dt><dd>{quote.supplier.registration}</dd><dt>상호</dt><dd>{quote.supplier.name}</dd><dt>주소</dt><dd>{quote.supplier.address}</dd></dl></div>
    <p>귀사의 일익 번창하심을 기원합니다. 요청하신 견적을 보내드리니, 문의 사항이 있으면 언제든지 연락해 주시기 바랍니다.</p>
    <p className="sheet-total">총 공급가 <strong className="num">{krw(quote.supplyKrw)}</strong> (부가세 별도)</p>
    {quote.remarks && <p className="sheet-remarks">{quote.remarks}</p>}
    <div className="sheet-scroll"><table><thead><tr><th>종목</th><th>모델번호</th><th>내역</th><th className="num">수량</th>{priced && <th className="num">소비자단가</th>}<th className="num">공급단가</th><th className="num">공급합계</th></tr></thead>
      <tbody>{rows.map((line, index) => {
        const before = rows[index - 1];
        const heading = line.option && !before?.option ? "옵션 (합계에 넣지 않음)" : !line.option && line.group && before?.group !== line.group ? line.group : "";
        const amount = amountOf(line);
        return <Fragment key={index}>{heading && <tr className="sheet-group"><th colSpan={width} scope="colgroup">{heading}</th></tr>}
          <tr><td>{line.category !== before?.category || heading ? line.category : ""}</td><td>{line.model}</td><td className="note">{line.description}{line.note && ` (${line.note})`}</td>
            <td className="num">{line.quantity.toLocaleString("ko-KR")}</td>{priced && <td className="num">{line.listPrice?.toLocaleString("ko-KR")}</td>}
            <td className="num">{line.unitPrice?.toLocaleString("ko-KR") ?? "포함"}</td><td className="num">{amount?.toLocaleString("ko-KR")}</td></tr></Fragment>;
      })}</tbody>
      <tfoot><tr><th colSpan={width - 1}>공급가</th><td className="num">{quote.supplyKrw.toLocaleString("ko-KR")}</td></tr>
        <tr><th colSpan={width - 1}>부가세</th><td className="num">{quote.vatKrw.toLocaleString("ko-KR")}</td></tr>
        <tr><th colSpan={width - 1}>부가세 포함</th><td className="num"><strong>{quote.grossKrw.toLocaleString("ko-KR")}</strong></td></tr></tfoot></table></div></article>;
}

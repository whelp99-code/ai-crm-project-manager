import { headings, type QuoteSource } from "./quote-import";
import styles from "./draft.module.css";

const amount = (value: string) => BigInt(value).toLocaleString("ko-KR");

export function QuotePrint({ draft, recipient }: { draft: QuoteSource; recipient: string }) {
  return <section className={styles.print}>
    <p>BLRO Co., LTD.</p><h1>견 적 서 · 미승인 초안</h1>
    <table><tbody>
      <tr><th>수신</th><td>{recipient}</td><th>공급자</th><td>㈜베를로</td></tr>
      <tr><th>발신</th><td>㈜베를로</td><th>사업자번호</th><td>420-87-02727</td></tr>
      <tr><th>견적유효기간</th><td>{draft.quote.validUntil}</td><th>사업장주소</th><td>서울특별시 서초구 서초대로77길 39, 8층 118호</td></tr>
      <tr><th>총 공급가</th><td>{amount(draft.vat.netAmountKrw)} 원</td><th>결제 조건</th><td>별도 협의</td></tr>
    </tbody></table>
    <p>{draft.quote.scope}</p><p>단위 · 원</p>
    <table><thead><tr>{headings.map(name => <th key={name}>{name}</th>)}</tr></thead>
      <tbody>{draft.quote.bomLines.map(item => <tr key={item.id}>
        <td></td><td>{item.productId}</td><td>{item.description}</td><td>{item.quantity}</td><td></td>
        <td>{amount(item.unitPriceKrw)}</td><td>{amount(String(BigInt(item.unitPriceKrw) * BigInt(item.quantity)))}</td>
      </tr>)}
      <tr><th rowSpan={3}>제안가</th><th colSpan={5}>공급가</th><td>{amount(draft.vat.netAmountKrw)}</td></tr>
      <tr><th colSpan={5}>부가세</th><td>{amount(draft.vat.vatAmountKrw)}</td></tr>
      <tr><th colSpan={5}>부가세 포함</th><td>{amount(draft.vat.grossAmountKrw)}</td></tr>
      </tbody></table>
    {draft.options?.map((option, i) => <p key={i}>{option}</p>)}
  </section>;
}

import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "사용 설명서 | 베를로 CRM" };

export default function GuidePage() {
  return <article className="guide">
    <h1>사용 설명서</h1>
    <section><h2>프로젝트 찾기</h2>
      <p><Link href="/projects">프로젝트</Link> 화면은 돈을 받을 단계부터 보여 줍니다. 찾기 칸에는 고객사의 다른 이름이나 예전 프로젝트 이름을 적어도 됩니다. 찾기는 보류와 끝난 일까지 모두 살펴봅니다.</p></section>
    <section><h2>단계의 뜻</h2><dl className="facts">
      <dt>문의</dt><dd>요청을 받았고 견적을 내기 전입니다.</dd>
      <dt>제안</dt><dd>견적이나 제안을 보냈고 발주를 기다립니다.</dd>
      <dt>계약</dt><dd>고객이 발주했습니다.</dd>
      <dt>수행</dt><dd>납품, 설치, 지원을 하고 있습니다.</dd>
      <dt>청구</dt><dd>계산서를 발행할 차례이거나 입금을 기다립니다.</dd>
      <dt>완료</dt><dd>납품과 입금이 모두 끝났습니다. 다음 해 갱신은 새 프로젝트로 만듭니다.</dd>
      <dt>보류</dt><dd>지금은 진행하지 않지만 다시 할 수 있습니다.</dd>
      <dt>실패</dt><dd>수주하지 못했거나 발주가 취소됐습니다.</dd></dl></section>
    <section><h2>고치기</h2>
      <p>프로젝트를 열고 고치기를 누르면 이름, 단계, 다음 할 일, 누구 차례인지, 기한, 메모를 바꿀 수 있습니다. 이름을 바꿔도 예전 이름으로 계속 찾을 수 있고, 단계를 바꾸면 기록에 남습니다.</p>
      <p>할 일이 끝나면 처리함을 누르세요. 다음에 할 일이 또 있으면 고치기에서 새로 적습니다.</p></section>
    <section><h2>새로 만들기</h2>
      <p>프로젝트 화면의 새 프로젝트에서 만듭니다. 고객사가 목록에 없으면 <Link href="/v2/accounts">거래처 등록</Link>에서 먼저 등록합니다.</p></section>
    <section><h2>거래처 찾기</h2>
      <p>더보기에서 <Link href="/v2/accounts/list">거래처</Link>를 열고 이름이나 메일 도메인을 검색하세요. 역할을 함께 선택해 결과를 좁힐 수 있습니다.</p></section>
    <section><h2>지난 견적 사용하기</h2>
      <p><Link href="/v2/quote-renewal">견적·재계약</Link>에서 저장된 견적을 선택하거나 베를로 양식의 엑셀 파일을 여세요. 시트마다 수량과 공급단가, 합계를 확인합니다. 오류 목록은 화면을 나가면 사라집니다.</p>
      <p>프로젝트와 매입 단가를 확인하고 새 버전 이름으로 저장하세요. 재계약은 기존 계약을 연결한 뒤 저장된 견적에서 품목과 공급가를 가져올 수 있습니다. 인쇄본에는 매입 단가가 나오지 않습니다.</p></section>
    <section><h2>금액 보는 법</h2>
      <p>받을 돈은 계산서를 발행했지만 입금이 확인되지 않은 금액이고 부가세를 포함합니다. 계산서 미발행은 납품을 마쳤는데 계산서를 확인하지 못한 금액입니다. 이 화면에서는 계산서를 발행하거나 돈을 보낼 수 없습니다.</p></section>
    <section><h2>로그인</h2>
      <p>한 번 로그인하면 8시간 동안 유지됩니다. 다른 기기에서 로그인하면 먼저 쓰던 기기는 로그아웃됩니다. 승인이나 돈과 관련된 처리는 로그인한 지 5분이 지나면 다시 로그인해야 합니다.</p></section>
    <section><h2>예전 화면</h2>
      <p>메뉴에서 뺀 예전 화면은 여기에서 열 수 있습니다: <Link href="/work">작업실</Link>, <Link href="/approvals">승인</Link>, <Link href="/monitor">모니터</Link>.</p></section>
  </article>;
}

import Link from "next/link";

export default function NotFound() {
  return <><div className="head"><h1>찾는 화면이 없습니다</h1></div>
    <p className="card">주소가 바뀌었거나 이 계정으로 열 수 없는 화면입니다. <Link href="/projects">프로젝트 목록</Link>에서 다시 찾아 주세요.</p></>;
}

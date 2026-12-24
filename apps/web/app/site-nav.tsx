"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const MAIN = [["/projects", "프로젝트"], ["/todo", "할 일"], ["/customers", "고객사"]] as const;
const MORE = [["/v2/mail-candidate-review", "메일 검토"], ["/v2/accounts/list", "거래처"], ["/v2/quote-renewal", "견적·재계약"], ["/guide", "사용 설명서"]] as const;

export function SiteNav() {
  const path = usePathname();
  if (path.startsWith("/login")) return null;
  const link = ([href, label]: readonly [string, string]) => <Link key={href} href={href}
    aria-current={path === href || path.startsWith(`${href}/`) ? "page" : undefined}>{label}</Link>;
  return <div className="side"><p className="brand">베를로 CRM</p>
    <nav aria-label="주 메뉴">{MAIN.map(link)}</nav><details open={MORE.some(([href]) => path.startsWith(href))}><summary>더보기</summary><nav className="more" aria-label="그 밖의 메뉴">{MORE.map(link)}</nav></details></div>;
}

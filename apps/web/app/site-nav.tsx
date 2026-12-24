"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";

const MAIN = [["/projects", "프로젝트"], ["/todo", "할 일"], ["/quotes", "견적"], ["/customers", "거래처"]] as const;
const MORE = [["/v2/mail-candidate-review", "메일 검토"], ["/guide", "사용 설명서"]] as const;

/** On a narrow screen this menu and the save bar lie over the page. After Tab, moves the page just enough to show the control and its label between them. */
function clearOfBars({ key, target }: KeyboardEvent) {
  if (key !== "Tab" || !(target instanceof HTMLElement) || !target.closest("main") || target.closest(".save") || !window.matchMedia("(max-width: 900px)").matches) return;
  const control = target.getBoundingClientRect();
  const label = target.closest(".field")?.querySelector("label")?.getBoundingClientRect();
  const top = Math.min(control.top, label?.top ?? control.top) - (document.querySelector(".side")?.getBoundingClientRect().bottom ?? 0);
  const below = control.bottom - (document.querySelector(".save")?.getBoundingClientRect().top ?? window.innerHeight);
  if (top < 0) window.scrollBy(0, top - 8);
  else if (below > 0) window.scrollBy(0, Math.min(below + 8, top));
}

export function SiteNav() {
  const path = usePathname();
  useEffect(() => {
    document.addEventListener("keyup", clearOfBars);
    return () => document.removeEventListener("keyup", clearOfBars);
  }, []);
  if (path.startsWith("/login")) return null;
  const link = ([href, label]: readonly [string, string]) => <Link key={href} href={href}
    aria-current={path === href || path.startsWith(`${href}/`) ? "page" : undefined}>{label}</Link>;
  return <div className="side"><p className="brand">베를로 CRM</p>
    <nav aria-label="주 메뉴">{MAIN.map(link)}</nav><nav className="more" aria-label="그 밖의 메뉴">{MORE.map(link)}</nav></div>;
}

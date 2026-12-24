import type { Metadata } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import "./crm.css";
import { SiteNav } from "./site-nav";

export const metadata: Metadata = {
  title: "베를로 CRM",
  description: "프로젝트 진행, 할 일, 견적, 거래처를 관리하는 화면",
};

const pretendard = localFont({ src: "./fonts/PretendardVariable.woff2", weight: "45 920", display: "swap",
  fallback: ["Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", "sans-serif"] });

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="ko">
      <body className={pretendard.className}>
        <div className="shell">
          <SiteNav />
          <main>{children}</main>
        </div>
      </body>
    </html>
  );
}

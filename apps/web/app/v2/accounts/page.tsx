import type { Metadata } from "next";
import { cookies } from "next/headers";
import { selfEntryRole } from "../../self-entry-server";
import { AccountClient } from "./account-client";

export const metadata: Metadata = {
  title: "거래처 등록 | CRM",
  description: "Owner 세션으로 새 거래처와 메일 도메인을 등록합니다.",
};

export default async function AccountPage() {
  return <AccountClient role={await selfEntryRole((await cookies()).toString())} />;
}

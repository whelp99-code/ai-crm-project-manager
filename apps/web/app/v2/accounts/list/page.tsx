import { cookies } from "next/headers";
import { selfEntryRole } from "../../../self-entry-server";
import { AccountClient } from "../account-client";

export const metadata = { title: "거래처 조회 | CRM" };

export default async function AccountListPage() {
  return <AccountClient listing role={await selfEntryRole((await cookies()).toString())} />;
}

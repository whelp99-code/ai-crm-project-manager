import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { loadProjectBook } from "../../lib/project-book";
import { Back, LoadFailed } from "../../project-parts";
import { AccountForms } from "./account-forms";

export const metadata: Metadata = { title: "거래처 등록 | 베를로 CRM" };

export default async function NewAccountPage() {
  const loaded = await loadProjectBook();
  if (!loaded.ok) return <LoadFailed />;
  if (!loaded.canEdit) notFound();
  return <><Back href="/customers">거래처 목록</Back><div className="head"><h1>거래처 등록</h1></div>
    <AccountForms accounts={loaded.book.accounts.map(({ id, name, aliases }) => ({ id, name, aliases }))} /></>;
}

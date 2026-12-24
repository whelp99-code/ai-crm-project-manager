import type { Metadata } from "next";
import { cookies } from "next/headers";
import { loadProjectBook } from "../../lib/project-book";
import { selfEntryRole } from "../../self-entry-server";
import { MailReview } from "./review-client";

export const metadata: Metadata = { title: "메일 검토 | 베를로 CRM" };

export default async function MailReviewPage() {
  const [role, loaded] = await Promise.all([cookies().then(jar => selfEntryRole(jar.toString())), loadProjectBook()]);
  return <MailReview canEdit={role === "owner"}
    known={loaded.ok ? loaded.book.accounts.map(({ id, name, aliases }) => ({ id, name, aliases })) : []} />;
}

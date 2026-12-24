"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { sendProjectChange } from "./project-client";

export function FinishTodo({ projectId, todoId }: { readonly projectId: string; readonly todoId: string }) {
  const router = useRouter();
  const [key] = useState(() => crypto.randomUUID());
  const [error, setError] = useState("");
  const [busy, start] = useTransition();
  const finish = () => start(async () => {
    setError("");
    try { await sendProjectChange({ action: "complete-todo", id: projectId, todoId }, key); router.refresh(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "처리하지 못했습니다."); }
  });
  return <span className="finish"><button type="button" className="btn" disabled={busy} onClick={finish}>{busy ? "저장 중" : "처리함"}</button>
    {error && <span className="small warn" role="alert">{error}</span>}</span>;
}

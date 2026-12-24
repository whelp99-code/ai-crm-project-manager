"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { Todo } from "./lib/project-view";
import { sendChange, useChangeKey } from "./project-client";

export function FinishTodo({ projectId, todo }: { readonly projectId: string; readonly todo: Pick<Todo, "id" | "version"> }) {
  const router = useRouter();
  const keyFor = useChangeKey();
  const [error, setError] = useState("");
  const [busy, start] = useTransition();
  const finish = () => start(async () => {
    setError("");
    const change = { action: "complete-todo", id: projectId, todoId: todo.id, version: todo.version };
    try { await sendChange("projects", change, keyFor(change)); router.refresh(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "처리하지 못했습니다."); }
  });
  return <span className="finish"><button type="button" className="btn" disabled={busy} onClick={finish}>{busy ? "저장 중" : "처리 완료"}</button>
    {error && <span className="small warn" role="alert">{error}</span>}</span>;
}

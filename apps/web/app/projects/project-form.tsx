"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { type Account, type Project, HOLDER_LABEL, STAGE_OPTIONS, nextOf, projectPath, stageOf } from "../lib/project-view";
import { LineInput } from "../line-input";
import { sendChange, useChangeKey } from "../project-client";

const plain = (name: string) => name.replace(/\s+/g, "").toLowerCase();

/** `project` is edited. `accounts` and `projects` are for a new one: what to choose from, and what already has the typed name. */
export function ProjectForm({ project, accounts, projects = [] }: {
  readonly project?: Project; readonly accounts?: readonly Account[]; readonly projects?: readonly Project[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const same = projects.filter(other => plain(other.name) === plain(name)).slice(0, 5);
  const keyFor = useChangeKey();
  const next = project && nextOf(project);
  const stage = project ? STAGE_OPTIONS.find(([, label]) => label === stageOf(project))?.[0] : "INQUIRY";
  const cancel = project ? projectPath(project) : "/projects";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) ?? "").trim() || null;
    const change = {
      ...(project ? { action: "update", id: project.id, expectedVersion: project.version }
        : { action: "create", customerId: value("customer"), viaId: value("via") }),
      name: value("name"), stage: value("stage"), nextAction: value("next"), holder: value("holder"),
      dueOn: value("next") ? value("due") : null, note: value("note"),
    };
    // Without a next action there is nothing to hold these two, so say it instead of dropping them.
    const chosen = (name: string, before: string | null | undefined, plain: string | null) => value(name) !== plain && value(name) !== (before ?? plain);
    if (!change.nextAction && (chosen("due", next?.dueOn, null) || chosen("holder", next?.holder, "us"))) {
      setError("기한이나 누구 차례를 남기려면 다음 할 일을 적어 주세요.");
      return;
    }
    setBusy(true); setError("");
    try {
      const id = await sendChange("projects", change, keyFor(change));
      router.push(`/projects/${encodeURIComponent(id)}`);
      router.refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "저장하지 못했습니다.");
      setBusy(false);
    }
  }
  return <form className="card form" onSubmit={submit} inert={busy}
    onInput={event => { if (event.target instanceof HTMLTextAreaElement && event.target.id === "name") setName(event.target.value); }}>
    <div className="field"><label htmlFor="name">프로젝트 이름</label>
      <LineInput id="name" required maxLength={200} defaultValue={project?.name} placeholder="고객사, 제품, 업무 순서로" />
      {same.length > 0 && <p className="small warn" role="status">같은 이름의 프로젝트가 이미 있습니다: {same.map((other, index) =>
        <span key={other.id}>{index > 0 && ", "}<Link href={projectPath(other)}>{other.name}</Link></span>)}</p>}</div>
    {accounts && <div className="pair">
      <div className="field"><label htmlFor="customer">고객사</label><select id="customer" name="customer" required defaultValue="">
        <option value="" disabled>고르기</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select>
        <p className="small">목록에 없으면 <Link href="/customers/new">거래처를 먼저 등록</Link>해 주세요.</p></div>
      <div className="field"><label htmlFor="via">거쳐 가는 회사 (선택)</label><select id="via" name="via" defaultValue="">
        <option value="">직접 거래</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select></div></div>}
    <div className="pair">
      <div className="field"><label htmlFor="stage">단계</label><select id="stage" name="stage" defaultValue={stage}>
        {STAGE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div>
      <div className="field"><label htmlFor="holder">누구 차례</label><select id="holder" name="holder" defaultValue={next?.holder ?? "us"}>
        {Object.entries(HOLDER_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div></div>
    <div className="field"><label htmlFor="next">다음 할 일</label><LineInput id="next" maxLength={500} defaultValue={next?.text} />
      <p className="small">비워 두고 저장하면 남은 일이 없는 것으로 표시합니다.</p></div>
    <div className="field"><label htmlFor="due">기한 (선택)</label><input id="due" name="due" type="date" defaultValue={next?.dueOn ?? ""} /></div>
    <div className="field"><label htmlFor="note">메모</label><textarea id="note" name="note" rows={4} maxLength={4000} defaultValue={project?.note ?? ""} /></div>
    {error && <p className="warn" role="alert">{error}</p>}
    <div className="actions"><button className="btn primary" disabled={busy}>{busy ? "저장 중" : "저장"}</button>
      <Link className="btn" href={cancel}>취소</Link></div></form>;
}

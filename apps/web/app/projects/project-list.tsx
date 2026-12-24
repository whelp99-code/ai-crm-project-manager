"use client";

import Link from "next/link";
import { useState } from "react";
import {
  type Group, type Project, GROUPS, HOLDER_LABEL, LIVE_STAGES, byUrgency, customerOf, groupOf, nextOf, projectPath,
  shortDate, stageOf, total, viaOf, won,
} from "../lib/project-view";
import { LastEvent, NextAction } from "../project-parts";

function Money({ project }: { readonly project: Project }) {
  const [label, amount] = project.receivableKrw !== "0" ? ["받을 돈", project.receivableKrw]
    : project.unbilledKrw !== "0" ? ["계산서 미발행", project.unbilledKrw] : ["부가세 별도", project.netKrw];
  if (!amount) return <span className="small">금액 확인 필요</span>;
  return <><span className={label === "계산서 미발행" ? "small warn" : "small"}>{label} </span><span className="block">{won(amount)}</span></>;
}

function ProjectRow({ project, today }: { readonly project: Project; readonly today: string }) {
  const via = viaOf(project);
  return <li><Link className="row four" href={projectPath(project)}>
    <span><strong>{project.name}</strong><span className="small">{customerOf(project)?.name ?? "고객 확인 필요"}
      {via.length > 0 && ` · ${via.join(", ")} 경유`}</span></span>
    <span className="cell"><span className="label">마지막 일: </span><LastEvent project={project} today={today} /></span>
    <span className="cell"><NextAction todo={nextOf(project)} today={today} /></span>
    <span className="cell money num"><Money project={project} /></span></Link></li>;
}

export function ProjectList({ projects, aliases, today, canEdit }: {
  readonly projects: readonly Project[]; readonly aliases: Readonly<Record<string, readonly string[]>>;
  readonly today: string; readonly canEdit: boolean;
}) {
  const [group, setGroup] = useState<Group>("live");
  const [board, setBoard] = useState(false);
  const [only, setOnly] = useState<(typeof LIVE_STAGES)[number] | "">("");
  const [find, setFind] = useState("");
  const query = find.trim().toLowerCase();
  const matches = (project: Project) => [project.name, ...project.previousNames, ...project.parties.flatMap(party =>
    [party.name, ...(aliases[party.id] ?? [])])].some(value => value.toLowerCase().includes(query));
  // A search looks everywhere: nobody knows in advance which group a finished job sits in.
  const list = projects.filter(project => query ? matches(project) : groupOf(project) === group).toSorted(byUrgency);
  const stages = query ? [...LIVE_STAGES, "보류", "완료", "실패"] : group === "live" ? LIVE_STAGES.filter(stage => !only || stage === only)
    : group === "hold" ? ["보류"] : ["완료", "실패"];
  const showBoard = board && !query && group === "live";
  return <>
    <div className="head"><h1>프로젝트</h1>{canEdit && <Link className="btn" href="/projects/new">새 프로젝트</Link>}</div>
    <div className="tools">
      <input className="search" type="search" aria-label="프로젝트 찾기" placeholder="프로젝트, 고객사, 예전 이름"
        value={find} onChange={event => setFind(event.target.value)} />
      {query ? <p className="small" role="status">전체 프로젝트에서 {list.length}건 찾음</p> : <>
        <div className="seg" role="group" aria-label="보기 범위">{(Object.keys(GROUPS) as Group[]).map(key =>
          <button key={key} type="button" aria-pressed={group === key} onClick={() => setGroup(key)}>
            {GROUPS[key]} {projects.filter(project => groupOf(project) === key).length}</button>)}</div>
        {group === "live" && <div className="seg wide-only" role="group" aria-label="보기 방식">
          <button type="button" aria-pressed={!board} onClick={() => setBoard(false)}>목록</button>
          <button type="button" aria-pressed={board} onClick={() => setBoard(true)}>진행판</button></div>}</>}
    </div>
    {!query && group === "live" && !board && <div className="seg wrap stages" role="group" aria-label="단계로 보기">
      <button type="button" aria-pressed={!only} onClick={() => setOnly("")}>모든 단계</button>
      {LIVE_STAGES.map(stage => <button key={stage} type="button" aria-pressed={only === stage} onClick={() => setOnly(stage)}>
        {stage} {list.filter(project => stageOf(project) === stage).length}</button>)}</div>}
    {list.length === 0 && <p className="card small">{query
      ? "찾는 프로젝트가 없습니다. 고객사나 예전 이름으로도 찾을 수 있습니다." : "이 범위에는 프로젝트가 없습니다."}</p>}
    {showBoard ? <div className="kanban">{LIVE_STAGES.toReversed().map(stage => {
      const rows = list.filter(project => stageOf(project) === stage);
      return <section key={stage}><h2>{stage}<span className="small num">{rows.length}건</span></h2><ul>{rows.map(project => {
        const next = nextOf(project);
        return <li key={project.id}><Link className="tile" href={projectPath(project)}><strong>{project.name}</strong>
          <span className="small">{project.log[0] && `${shortDate(project.log[0].on, today)} · `}
            {next ? `${HOLDER_LABEL[next.holder]} 차례` : "남은 일 없음"}</span></Link></li>;
      })}</ul></section>;
    })}</div> : stages.map(stage => {
      const rows = list.filter(project => stageOf(project) === stage);
      const [receivable, unbilled] = [total(rows, "receivableKrw"), total(rows, "unbilledKrw")];
      return rows.length > 0 && <section className="group" key={stage}>
        <header><h2>{stage}</h2><span className="small num">{rows.length}건{receivable > 0n && ` · 받을 돈 ${won(receivable)}`}
          {unbilled > 0n && ` · 계산서 미발행 ${won(unbilled)}`}</span></header>
        <div className="row four cols" aria-hidden="true"><span>프로젝트와 고객사</span><span>마지막으로 확인된 일</span><span>다음 할 일</span><span>금액</span></div>
        <ul className="rows">{rows.map(project => <ProjectRow key={project.id} project={project} today={today} />)}</ul></section>;
    })}</>;
}

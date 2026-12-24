"use client";

import { useRef } from "react";

const REFUSED: Readonly<Record<string, string>> = {
  CONCURRENT_MODIFICATION: "이 프로젝트가 다른 곳에서 먼저 바뀌었습니다. 적은 내용은 그대로 두었으니, 새 창에서 바뀐 내용을 확인한 뒤 새로고침해 다시 고쳐 주세요.",
  TODO_NOT_FOUND: "이미 처리되었거나 내용이 바뀐 일입니다. 새로고침해 주세요.",
  ACCOUNT_NOT_FOUND: "선택한 회사를 찾을 수 없습니다. 새로고침한 뒤 다시 골라 주세요.",
  ENGAGEMENT_NOT_FOUND: "프로젝트를 찾을 수 없습니다. 목록에서 다시 열어 주세요.",
  INVALID_INPUT: "입력한 내용을 확인해 주세요. 고객사와 거쳐 가는 회사는 서로 달라야 합니다.",
  QUOTE_TITLE_EXISTS: "이 프로젝트에 같은 제목의 견적이 있습니다. 제목을 바꿔 주세요.",
  QUOTE_NOT_EDITABLE: "작성 중인 견적만 고칠 수 있습니다. 이 견적으로 새 견적을 만들어 주세요.",
  ACCOUNT_ALREADY_EXISTS: "같은 이름의 거래처가 이미 있습니다.",
  MAIL_DOMAIN_ALREADY_REGISTERED: "이 메일 도메인은 다른 거래처에 등록되어 있습니다.",
  VIEWER_WRITE_FORBIDDEN: "조회 전용 계정은 고칠 수 없습니다.",
};
const LOGIN_ENDED = "로그인이 끝났습니다. 새 창에서 로그인한 뒤 다시 눌러 주세요. 적은 내용은 그대로 있습니다.";
const UNAVAILABLE = "서버에 연결하지 못해 저장하지 않았습니다. 잠시 뒤 다시 눌러 주세요. 적은 내용은 그대로 있습니다.";
const UNKNOWN = "저장됐는지 확인하지 못했습니다. 같은 내용으로 다시 눌러도 두 번 저장되지 않습니다.";

function errorCode(body: unknown): string {
  return body !== null && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : "";
}

const SAVED_AS = { projects: "project", accounts: "account", quotes: "quote" } as const;

export type Sent = { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly code: string; readonly message: string };

/** The key makes a retry of the same change safe. A refusal carries a message for the person. */
export async function postChange(
  resource: string, change: object, key: string, refused: Readonly<Record<string, string>> = {},
): Promise<Sent> {
  let response: Response;
  let body: unknown;
  try {
    const session = await fetch("/api/self-entry", { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (session.status >= 500) return { ok: false, code: "UNAVAILABLE", message: UNAVAILABLE };
    if (session.status !== 200) return { ok: false, code: "LOGIN_ENDED", message: LOGIN_ENDED };
    const { csrf }: { csrf: string } = await session.json();
    response = await fetch(`/api/cwos/v2/${resource}`, {
      method: "POST", cache: "no-store", signal: AbortSignal.timeout(15_000), body: JSON.stringify(change),
      headers: { "content-type": "application/json", "x-csrf-token": csrf, "idempotency-key": key },
    });
    body = await response.json();
  } catch { return { ok: false, code: "UNKNOWN", message: UNKNOWN }; }
  if (response.ok) return { ok: true, body };
  const code = errorCode(body);
  return { ok: false, code, message: { ...REFUSED, ...refused }[code]
    ?? (response.status === 401 || response.status === 403 ? LOGIN_ENDED : UNKNOWN) };
}

/** One key per content. Sending the same change again is safe, also when another one was tried in between. */
export function useChangeKey(): (change: object) => string {
  const keys = useRef(new Map<string, string>());
  return change => {
    const body = JSON.stringify(change);
    const key = keys.current.get(body) ?? crypto.randomUUID();
    keys.current.set(body, key);
    return key;
  };
}

/** Returns the saved id, or throws the message for the person. */
export async function sendChange(
  resource: keyof typeof SAVED_AS, change: object, key: string, refused?: Readonly<Record<string, string>>,
): Promise<string> {
  const sent = await postChange(resource, change, key, refused);
  if (!sent.ok) throw new Error(sent.message);
  const saved = SAVED_AS[resource];
  if (sent.body === null || typeof sent.body !== "object" || !(saved in sent.body)) throw new Error(UNKNOWN);
  return (sent.body as Record<string, { id: string }>)[saved]!.id;
}

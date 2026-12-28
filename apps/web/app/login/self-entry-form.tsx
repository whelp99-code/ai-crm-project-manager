"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import styles from "./self-entry-form.module.css";

const REASON = {
  expired: "로그인이 끝났습니다. 다시 로그인하세요.",
  unavailable: "서버에 연결하지 못했습니다. 잠시 뒤 보던 화면을 다시 열어 주세요.",
} as const;

function message(code: string, email = false): string {
  switch (code) {
    case "OPERATOR_RATE_LIMITED": return "잠시 후 다시 로그인하세요.";
    case "OPERATOR_TOTP_REPLAY": return "이미 사용한 코드입니다. 새로운 OTP로 다시 로그인하세요.";
    case "OPERATOR_PROOF_EXPIRED": return REASON.expired;
    case "CONFIGURATION_REQUIRED": return "인증 연결 설정을 확인해 주세요.";
    case "AUTHENTICATION_UNAVAILABLE": return "인증 서버에 연결할 수 없습니다. 다시 시도하세요.";
    case "PASSWORD_TOO_LONG": return "비밀번호는 UTF-8 기준 72바이트 이하로 입력하세요.";
    default: return email ? "이메일 또는 비밀번호를 확인해 주세요." : "비밀번호 또는 OTP가 올바르지 않습니다. 다시 입력하세요.";
  }
}

export function SelfEntryForm({ reason, emailLogin, next: destination }: Readonly<{ reason: keyof typeof REASON | undefined; emailLogin: boolean; next: string }>) {
  const [step, setStep] = useState<"email" | "password" | "otp">(emailLogin ? "email" : "password");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(reason ? REASON[reason] : "");
  const password = useRef("");
  const formRef = useRef<HTMLFormElement>(null);
  const nextFocus = useRef<"email" | "password" | "totp" | null>(null);
  const submitting = useRef(false);
  useEffect(() => {
    if (busy || !nextFocus.current) return;
    const input = formRef.current?.elements.namedItem(nextFocus.current);
    if (input instanceof HTMLInputElement) input.focus();
    nextFocus.current = null;
  }, [step, busy]);
  useEffect(() => () => { password.current = ""; }, []);

  function next(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const value = fields.get("password");
    if (busy || typeof value !== "string" || !value) return;
    if (new TextEncoder().encode(value).length > 72) {
      setError(message("PASSWORD_TOO_LONG"));
      return;
    }
    if (step === "email") {
      const email = fields.get("email");
      if (typeof email !== "string" || !email.trim()) return;
      const input = form.elements.namedItem("password");
      if (input instanceof HTMLInputElement) input.value = "";
      void submit({ email: email.trim(), password: value });
      return;
    }
    password.current = value;
    form.reset();
    setError("");
    nextFocus.current = "totp";
    setStep("otp");
  }
  function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const totp = new FormData(form).get("totp");
    if (typeof totp !== "string" || !/^\d{6}$/.test(totp) || !password.current || busy) return;
    void submit({ password: password.current, totp });
    password.current = "";
    form.reset();
  }
  async function submit(credentials: { password: string; email: string } | { password: string; totp: string }) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await fetch("/api/self-entry", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(credentials),
        redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000),
      });
      if (result.status === 200) {
        window.location.assign(destination);
        return;
      }
      const data: unknown = await result.json();
      const code = data !== null && typeof data === "object" && "error" in data
        && typeof data.error === "string" ? data.error : "AUTHENTICATION_FAILED";
      const retry = Number(result.headers.get("retry-after"));
      const hint = retry > 0 && retry <= 30 ? ` ${retry}초 후 다시 시도하세요.` : "";
      setError(message(code, step === "email") + hint);
    } catch { setError(message("AUTHENTICATION_UNAVAILABLE")); }
    submitting.current = false;
    nextFocus.current = "password";
    setBusy(false);
    if (step === "otp") setStep("password");
  }
  function changeMethod(target: "email" | "password") {
    password.current = "";
    nextFocus.current = target;
    setError("");
    setStep(target);
  }
  return (
    <section className={`panel ${styles.card}`} aria-label="로그인 정보">
      {step !== "email" && <>
        <h2>{step === "password" ? "비밀번호 입력" : "OTP 입력"}</h2>
        <p className={styles.steps}>{step === "password" ? "1 / 2 · 비밀번호" : "2 / 2 · 일회용 인증 코드"}</p>
      </>}
      {error ? <p role="alert" className={styles.notice}>{error}</p> : null}
      {step !== "otp" ? (
        <form ref={formRef} key={step} method="post" className={styles.form} onSubmit={next}>
          {step === "email" && <label className={styles.label}>아이디(이메일)
            <input className={styles.input} name="email" type="email" autoComplete="username"
              autoCapitalize="none" required maxLength={254} disabled={busy} />
          </label>}
          <label className={styles.label}>비밀번호
            <input className={styles.input} name="password" type="password" autoComplete="current-password"
              required maxLength={72} disabled={busy} />
          </label>
          <button className={styles.primary} type="submit" disabled={busy}>
            {step === "password" ? "다음: OTP 입력" : busy ? "로그인 중" : "로그인"}
          </button>
          {emailLogin && <button className={styles.secondary} type="button" disabled={busy}
            onClick={() => changeMethod(step === "email" ? "password" : "email")}>
            {step === "email" ? "OTP로 로그인" : "이메일로 로그인"}
          </button>}
        </form>
      ) : (
        <form ref={formRef} method="post" className={styles.form} onSubmit={confirm}>
          <label className={styles.label}>일회용 인증 코드 (OTP)
            <input className={styles.input} name="totp" type="password" autoComplete="one-time-code"
              inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required disabled={busy} />
          </label>
          <button className={styles.primary} type="submit" disabled={busy}>{busy ? "본인 확인 중" : "CRM 들어가기"}</button>
          <button className={styles.secondary} type="button" onClick={() => changeMethod("password")} disabled={busy}>비밀번호 다시 입력</button>
        </form>
      )}
      <p className={styles.hint}>입력값은 브라우저 저장소에 남기지 않습니다.</p>
      {busy ? <p role="status">본인 확인 중입니다.</p> : null}
    </section>
  );
}

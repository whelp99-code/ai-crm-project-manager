import { useEffect, useState } from "react";
import styles from "./review.module.css";

const endpoint = "/api/cwos/v2/owner-accounts";
type Account = { id: string; name: string; domain: string | null };

export function AccountRegistration({ csrf, refresh }: { csrf: string; refresh: () => Promise<void> }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(endpoint, { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const body: { accounts: Account[] } = await response.json();
      setAccounts(previous => [...previous, ...body.accounts.filter(item => !previous.some(row => row.id === item.id))]);
    }).catch(() => { if (!controller.signal.aborted) setMessage("거래처 목록을 불러오지 못했습니다."); });
    return () => controller.abort();
  }, []);
  return <section className="panel">
    <h2>새 거래처 등록</h2>
    <p>등록한 도메인에서 온 메일은 다음 자동 연결부터 이 거래처로 분류됩니다. 기존 승인 목록이 우선합니다.</p>
    <form className={styles.registration} onSubmit={async event => {
      event.preventDefault();
      const form = event.currentTarget;
      setSaving(true);
      setMessage("");
      try {
        const response = await fetch(endpoint, {
          method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(form))),
          headers: { "content-type": "application/json", "x-csrf-token": csrf, "idempotency-key": crypto.randomUUID() },
          signal: AbortSignal.timeout(10000),
        });
        const body: { account: Account; error?: string } = await response.json();
        if (!response.ok) {
          setMessage(body.error === "ACCOUNT_CONFLICT" ? "이미 등록된 이름 또는 도메인입니다."
            : response.status === 400 ? "거래처명과 메일 도메인 형식을 확인하세요." : "세션과 목록을 새로고침하고 다시 시도하세요.");
          return;
        }
        form.reset();
        setAccounts(previous => [body.account, ...previous.filter(row => row.id !== body.account.id)]);
        setMessage(body.account.name + " 등록 완료");
        await refresh().catch(() => setMessage("등록했습니다. 후보 목록을 새로고침하세요."));
      } catch { setMessage("등록 결과를 확인할 수 없습니다. 목록을 새로고침하세요."); }
      finally { setSaving(false); }
    }}>
      <label>거래처명<input name="name" maxLength={160} required /></label>
      <label>메일 도메인<input name="domain" placeholder="example.com" maxLength={253} required /></label>
      <button disabled={saving}>거래처 등록</button>
    </form>
    <p role="status">{message}</p>
    <details><summary>거래처 목록 ({accounts.length})</summary>
      <ul>{accounts.map(item => <li key={item.id}>{item.name} {item.domain}</li>)}</ul>
    </details>
  </section>;
}

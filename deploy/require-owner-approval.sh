#!/usr/bin/env bash
# Verify explicit owner approval from the configured Slack decision channel before deployment actions.
set -euo pipefail

parse_deploy_flags() {
  dry=0
  mode=apply
  approval_ts=
  recommendation_ts=
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --dry-run) dry=1; mode=dry; shift ;;
      --rollback) dry=0; mode=rollback; shift ;;
      --stage) mode=stage; shift ;;
      --owner-approval-ts)
        [[ $# -ge 2 && -n ${2:-} ]] || { echo OWNER_APPROVAL_TS_REQUIRED >&2; exit 2; }
        approval_ts=$2
        shift 2
        ;;
      --recommendation-ts)
        [[ $# -ge 2 && -n ${2:-} ]] || { echo OWNER_APPROVAL_RECOMMENDATION_REQUIRED >&2; exit 2; }
        recommendation_ts=$2
        shift 2
        ;;
      *)
        echo "usage: --dry-run | --stage | --owner-approval-ts TS [--recommendation-ts TS]" >&2
        exit 2
        ;;
    esac
  done
}

require_owner_approval() {
  [[ ${dry:-0} == 1 ]] && return 0
  [[ -n ${approval_ts:-} ]] || { echo OWNER_APPROVAL_TS_REQUIRED >&2; exit 2; }
  [[ $approval_ts =~ ^[0-9]+\.[0-9]+$ ]] || { echo OWNER_APPROVAL_TS_INVALID >&2; exit 2; }
  if [[ -n ${recommendation_ts:-} && ! $recommendation_ts =~ ^[0-9]+\.[0-9]+$ ]]; then
    echo OWNER_APPROVAL_TS_INVALID >&2
    exit 2
  fi
  [[ ${decision_number:-} =~ ^[0-9]+$ ]] || { echo OWNER_APPROVAL_NUMBER_INVALID >&2; exit 2; }

  local cfg=${CRM_OWNER_APPROVAL_CONFIG:-${HOME}/.config/core5/owner-approval.json}
  [[ -f $cfg && -r $cfg ]] || { echo OWNER_APPROVAL_CONFIG_MISSING >&2; exit 2; }
  local record=${DEPLOY_APPROVAL_RECORD:-${CRM_STATE_ROOT:-$HOME/.local/share/core5}/approval-record.jsonl}
  local caller_name
  caller_name=$(basename -- "$0")

  python3 - "$cfg" "$approval_ts" "$decision_number" "${recommendation_ts:-}" "$record" "$caller_name" <<'PY'
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
import json, re, subprocess, sys, urllib.parse
from pathlib import Path

cfg_path, wanted, number, rec_ts, record_path, script_name = sys.argv[1:7]

def fail(code):
    sys.stderr.write(f"{code}\n")
    raise SystemExit(2)

def parse_ts(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]+\.[0-9]+", value):
        return None
    try:
        return Decimal(value)
    except InvalidOperation:
        return None

def succeed(text="", rec=""):
    target = Path(record_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        target.parent.chmod(0o700)
    except OSError:
        pass
    checked = datetime.now(timezone(timedelta(hours=9))).isoformat(timespec="seconds")
    line = json.dumps({"ts": wanted, "text": text, "script": script_name, "number": number,
      "recommendation_ts": rec, "checked_at": checked}, ensure_ascii=False)
    with target.open("a", encoding="utf-8") as handle:
        handle.write(line + "\n")
    sys.stdout.write(f"owner approval {wanted} recorded\n")
    raise SystemExit(0)

try:
    cfg = json.loads(Path(cfg_path).read_text(encoding="utf-8"))
except Exception:
    fail("OWNER_APPROVAL_CONFIG_INVALID")
if not isinstance(cfg, dict):
    fail("OWNER_APPROVAL_CONFIG_INVALID")

owner = cfg.get("owner_id")
decision_channel = cfg.get("decision_channel")
dori = cfg.get("dori_id") or ""
token_file = cfg.get("bot_token_file") or ""
allowed = cfg.get("allowed_decisions")
if not all(isinstance(v, str) and v.strip() for v in (owner, decision_channel)):
    fail("OWNER_APPROVAL_CONFIG_INVALID")
if isinstance(allowed, list) and number not in [str(x) for x in allowed]:
    fail("OWNER_APPROVAL_NUMBER_INVALID")

sep = r"(?:번)?[ \t\-.:,)]*"
NEG_RE = re.compile(
    r"(?:보류|되돌|취소|거부|거절|반대|중단|금지|불가|(?:미|비)(?:승인|반영|개발|적용|진행)|대기|철회|제외|빼고|말[고아]|마세|마라|"
    r"하지\s*(?:마|않)|않(?:[는은도아]|습)|못\s*(?:해|함|하)|(?<![가-힣])안\s*(?:해|됨|돼|함|하|되|좋)|아니|[?？])"
)
NON_CONSENT_RE = re.compile(r"(?:요청|필요|예정|검토|여부|제안|부탁|문의|논의|질문|확인[ \t]*(?:전|중|후|요)|반영[ \t]*전|승인[ \t]*전)")

CONSENT_SUFFIX = r"(?:[ \t]*(?:하(?:세요|십시오)|합(?:니다)|해[ \t]*(?:줘|주(?:세요|십시오)?|요)?|완료|됨|[Oo][Kk]))?"

def is_bot(msg):
    return not isinstance(msg, dict) or bool(msg.get("bot_id") or msg.get("app_id") or msg.get("bot_profile")) or msg.get("subtype") == "bot_message"

def is_affirmative(segment, verbs):
    if NON_CONSENT_RE.search(segment):
        return False
    v_pat = "|".join(verbs)
    aff = (
        rf"(?<![가-힣])(?:{v_pat})"
        rf"(?:[ \t]*진행)?{CONSENT_SUFFIX}"
        rf"(?=$|[ \t]*[.,!;)*`\"\]]|[ \t]+(?:추천대로|배포|진행|$))"
    )
    return re.search(aff, segment) is not None

def phrase_code(text, verbs):
    body = str(text or "")
    n = re.escape(number)
    left_pat = re.compile(rf"(?:^|[,;\n])([^0-9\n,;]*?)(?<![0-9]){n}(?![0-9])")
    for m in left_pat.finditer(body):
        if NEG_RE.search(m.group(1)):
            return "OWNER_APPROVAL_HELD"
    num_tok = r"[0-9]+(?:번)?(?:만|은|는|도)?"
    group_pat = re.compile(
        rf"(?<![0-9])({num_tok}(?:(?:[ \t]*[,·/&]+[ \t]*|[ \t]+){num_tok})*){sep}([^\n,;]*?)(?=(?:[,;\n]|(?<![0-9])[0-9]+{sep})|$)"
    )
    segments = [
        m.group(2)
        for m in group_pat.finditer(body)
        if number in re.findall(r"(?<![0-9])[0-9]+(?![0-9])", m.group(1))
    ]
    if not segments:
        return "OWNER_APPROVAL_HELD" if NEG_RE.search(body) and re.search(rf"(?<![0-9]){n}(?![0-9])", body) else "OWNER_APPROVAL_PHRASE"
    if any(NEG_RE.search(seg) for seg in segments):
        return "OWNER_APPROVAL_HELD"
    for line in body.splitlines():
        if re.search(rf"(?<![0-9]){n}(?![0-9])", line) and not re.search(rf"(?<![0-9])(?!{n}(?![0-9]))[0-9]+", line):
            if NEG_RE.search(line):
                return "OWNER_APPROVAL_HELD"
    return "" if any(is_affirmative(seg, verbs) for seg in segments) else "OWNER_APPROVAL_PHRASE"

def table_recommendation(text):
    for line in str(text or "").splitlines():
        s = line.strip()
        if not s.startswith("|"):
            continue
        cells = [p.strip() for p in s.strip("|").split("|")]
        if len(cells) >= 2 and cells[0] == number:
            return cells[-1]
    return None

def listed_code(text, verbs):
    cell = table_recommendation(text)
    if cell is None:
        return phrase_code(text, verbs)
    if NEG_RE.search(cell):
        return "OWNER_APPROVAL_HELD"
    return "" if is_affirmative(cell, verbs + ("만들기",)) else "OWNER_APPROVAL_PHRASE"

def lookup_slack(secret, ts):
    for method in ("conversations.history", "conversations.replies"):
        params = {"channel": decision_channel, "latest": ts, "oldest": ts, "inclusive": "true", "limit": "1"}
        if method == "conversations.replies":
            params["ts"] = ts
        url = f"https://slack.com/api/{method}?{urllib.parse.urlencode(params)}"
        proc = subprocess.run(
            ["curl", "-fsS", "-K", "-", url],
            input=f'header = "Authorization: Bearer {secret}"\n',
            text=True, capture_output=True, timeout=15,
        )
        if proc.returncode != 0:
            fail("OWNER_APPROVAL_SLACK_FAILED")
        body = json.loads(proc.stdout)
        if not isinstance(body, dict) or body.get("ok") is not True:
            if method == "conversations.replies" and isinstance(body, dict) and body.get("error") == "thread_not_found":
                continue
            fail("OWNER_APPROVAL_SLACK_FAILED")
        for msg in body.get("messages", []):
            if isinstance(msg, dict) and msg.get("ts") == ts:
                return msg
    return None

def decide(approval, ch, rec_msg=None, rec_ch=""):
    if ch != decision_channel:
        fail("OWNER_APPROVAL_WRONG_CHANNEL")
    if is_bot(approval):
        fail("OWNER_APPROVAL_BOT")
    if approval.get("user") != owner or approval.get("ts") != wanted:
        fail("OWNER_APPROVAL_NOT_OWNER")
    text = approval.get("text") or ""
    direct = phrase_code(text, ("반영", "승인", "유지"))
    if direct == "OWNER_APPROVAL_HELD":
        fail(direct)
    one_line = (str(text).splitlines()[0].strip() if text else "")[:200]
    if direct == "":
        succeed(one_line)
    compact = re.sub(r"\s+", "", str(text))
    blanket_ok = re.search(
        rf"(?<![가-힣])모두[ \t]+(?:진행|승인|반영){CONSENT_SUFFIX}"
        r"(?=$|[ \t]*[.,!;)*`\"\n])",
        str(text),
    ) is not None
    delegated_ok = compact in ("승인", "반영", "추천대로") or re.search(
        rf"(?<![가-힣])추천대로(?:[ \t]+(?:진행|반영|승인|유지|배포))?{CONSENT_SUFFIX}"
        r"(?=$|[ \t]*[.,!;)*`\"\n])",
        str(text),
    ) is not None
    if NEG_RE.search(str(text)) and (blanket_ok or delegated_ok or "모두" in str(text) or "추천대로" in compact or compact in ("승인", "반영")):
        fail("OWNER_APPROVAL_HELD")
    if NON_CONSENT_RE.search(str(text)):
        fail("OWNER_APPROVAL_PHRASE")
    if not blanket_ok and not delegated_ok:
        fail("OWNER_APPROVAL_PHRASE")
    blanket = blanket_ok
    mentioned_nums = re.findall(r"(?<![A-Za-z0-9_.:])[0-9]+(?![0-9.])", str(text))
    if mentioned_nums:
        n_esc = re.escape(number)
        num_tok = r"[0-9]+(?:번)?(?:만|은|는|도)?"
        scoped_pat = rf"(?<![0-9]){n_esc}(?![0-9])(?:번)?(?:만|은|는|도)?(?:[ \t,·/&]+{num_tok})*[ \t\-.:,)]*(?:추천대로|모두[ \t]+(?:진행|승인|반영)|(?:반영|승인|유지)(?:해|합|하|진행|완료|됨|$))"
        if number not in mentioned_nums or re.search(scoped_pat, str(text)) is None:
            fail("OWNER_APPROVAL_PHRASE")
    if not rec_ts:
        fail("OWNER_APPROVAL_RECOMMENDATION_REQUIRED")
    if rec_msg is None:
        fail("OWNER_APPROVAL_NOT_FOUND")
    if rec_ch != decision_channel:
        fail("OWNER_APPROVAL_WRONG_CHANNEL")
    if not dori or rec_msg.get("user") != dori or rec_msg.get("ts") != rec_ts:
        fail("OWNER_APPROVAL_BOT" if is_bot(rec_msg) else "OWNER_APPROVAL_RECOMMENDATION_AUTHOR")
    app_ts_val, rec_ts_val = parse_ts(wanted), parse_ts(rec_ts)
    if app_ts_val is None or rec_ts_val is None or rec_ts_val >= app_ts_val:
        fail("OWNER_APPROVAL_RECOMMENDATION_ORDER")
    edited_raw = rec_msg.get("edited")
    if edited_raw is not None:
        edited_ts = parse_ts(edited_raw.get("ts") if isinstance(edited_raw, dict) else None)
        if edited_ts is None or edited_ts >= app_ts_val:
            fail("OWNER_APPROVAL_RECOMMENDATION_EDITED")
    app_thread = approval.get("thread_ts")
    rec_thread = rec_msg.get("thread_ts")
    if isinstance(app_thread, str) and app_thread:
        if rec_ts != app_thread and rec_thread != app_thread:
            fail("OWNER_APPROVAL_RECOMMENDATION_THREAD")
    elif isinstance(rec_thread, str) and rec_thread and rec_thread != rec_ts:
        fail("OWNER_APPROVAL_RECOMMENDATION_THREAD")
    res = listed_code(rec_msg.get("text"), ("반영", "개발", "유지", "머지") if blanket else ("반영", "승인", "유지", "머지"))
    if res:
        fail(res)
    succeed(one_line, rec_ts)

try:
    if not isinstance(token_file, str) or not token_file.strip():
        fail("OWNER_APPROVAL_SLACK_FAILED")
    secret = Path(token_file).read_text(encoding="utf-8").strip()
    if not secret or any(ch in secret for ch in ("\r", "\n", '"', "\\")):
        fail("OWNER_APPROVAL_SLACK_FAILED")
    app = lookup_slack(secret, wanted)
    rec = lookup_slack(secret, rec_ts) if rec_ts else None
except SystemExit:
    raise
except Exception:
    fail("OWNER_APPROVAL_SLACK_FAILED")
if app is None:
    fail("OWNER_APPROVAL_NOT_FOUND")
decide(app, decision_channel, rec, decision_channel if rec is not None else "")
PY
}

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

  python3 - "$cfg" "$approval_ts" "$decision_number" "${recommendation_ts:-}" "${DEPLOY_SLACK_FIXTURE:-}" "$record" "$caller_name" <<'PY'
from datetime import datetime, timedelta, timezone
import json, re, sys, urllib.parse, urllib.request
from pathlib import Path

cfg_path, wanted, number, rec_ts, fixture, record_path, script_name = sys.argv[1:8]

def fail(code):
    sys.stderr.write(f"{code}\n")
    raise SystemExit(2)

def succeed(text="", rec=""):
    target = Path(record_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    os_chmod_dir = target.parent
    try:
        os_chmod_dir.chmod(0o700)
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

def is_bot(msg):
    return not isinstance(msg, dict) or bool(msg.get("bot_id") or msg.get("app_id") or msg.get("bot_profile")) or msg.get("subtype") == "bot_message"

def phrase_code(text, verbs):
    body = str(text or "")
    n = re.escape(number)
    if re.search(rf"(?<![0-9]){n}{sep}(?:보류|되돌)", body) or re.search(rf"(?<![0-9]){n}{sep}(?:{'|'.join(verbs)})[^\n0-9]{{0,12}}(?:보류|되돌)", body):
        return "OWNER_APPROVAL_HELD"
    return "" if re.search(rf"(?<![0-9]){n}{sep}(?:{'|'.join(verbs)})", body) else "OWNER_APPROVAL_PHRASE"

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
    if "보류" in cell or "되돌" in cell:
        return "OWNER_APPROVAL_HELD"
    return "" if any(v in cell for v in verbs + ("만들기",)) else "OWNER_APPROVAL_PHRASE"

def lookup_slack(secret, ts):
    for method in ("conversations.history", "conversations.replies"):
        params = {"channel": decision_channel, "latest": ts, "oldest": ts, "inclusive": "true", "limit": "1"}
        if method == "conversations.replies":
            params["ts"] = ts
        req = urllib.request.Request(f"https://slack.com/api/{method}?{urllib.parse.urlencode(params)}", headers={"Authorization": f"Bearer {secret}"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            body = json.loads(resp.read().decode("utf-8"))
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
    blanket = re.search(r"모두[ \t]+(?:진행|승인|반영)", str(text)) is not None
    delegated = "추천대로" in compact or compact in ("승인", "반영")
    if not blanket and not delegated:
        fail("OWNER_APPROVAL_PHRASE")
    if not rec_ts:
        fail("OWNER_APPROVAL_RECOMMENDATION_REQUIRED")
    if rec_msg is None:
        fail("OWNER_APPROVAL_NOT_FOUND")
    if rec_ch != decision_channel:
        fail("OWNER_APPROVAL_WRONG_CHANNEL")
    if not dori or rec_msg.get("user") != dori or rec_msg.get("ts") != rec_ts:
        fail("OWNER_APPROVAL_BOT" if is_bot(rec_msg) else "OWNER_APPROVAL_RECOMMENDATION_AUTHOR")
    res = listed_code(rec_msg.get("text"), ("반영", "개발", "유지", "머지") if blanket else ("반영", "승인", "유지", "머지"))
    if res:
        fail(res)
    succeed(one_line, rec_ts)

if fixture:
    try:
        payload = json.loads(Path(fixture).read_text(encoding="utf-8"))
        if not isinstance(payload, dict) or payload.get("ok") is False or payload.get("error"):
            fail("OWNER_APPROVAL_SLACK_FAILED")
        msgs = payload.get("messages") if payload.get("messages") is not None else ([payload] if "user" in payload or "bot_id" in payload else None)
        if not isinstance(msgs, list):
            fail("OWNER_APPROVAL_SLACK_FAILED")
    except SystemExit:
        raise
    except Exception:
        fail("OWNER_APPROVAL_SLACK_FAILED")
    def find_msg(ts):
        m = [x for x in msgs if isinstance(x, dict) and x.get("ts") == ts]
        if not m:
            fail("OWNER_APPROVAL_NOT_FOUND")
        return m[0], (m[0].get("channel") if isinstance(m[0].get("channel"), str) and m[0].get("channel") else payload.get("channel", ""))
    app, ch = find_msg(wanted)
    rec, rch = find_msg(rec_ts) if rec_ts else (None, "")
    decide(app, ch, rec, rch)

try:
    if not token_file:
        fail("OWNER_APPROVAL_SLACK_FAILED")
    secret = Path(token_file).read_text(encoding="utf-8").strip()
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

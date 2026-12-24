import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync } from "node:fs";
import { configuration, saveState } from "./command.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const commands = fileURLToPath(new URL("./command.mjs", import.meta.url));
const hooks = fileURLToPath(new URL("./hooks.mjs", import.meta.url));
export const readText = path => readFileSync(path, "utf8");
export const readJson = path => JSON.parse(readText(path));
export const exists = existsSync;

export async function withDeployment(options, inspect) {
  const root = mkdtempSync(join(tmpdir(), "crm-deploy-test-"));
  const target = options.target ?? "1cf5388202c01ce6ddaf2796cbefc10c47e0e4bf";
  const node = options.deployNode ?? process.env.CRM_DEPLOY_TEST_NODE ?? process.execPath;
  const units = options.units ?? ["core5-api", "core5-web"];
  const release = join(root, "state", `app-${target.slice(0, 8)}`);
  const oldAuth = join(root, "legacy.json");
  let newAuth = join(root, "new owner.json");
  const appEnv = join(root, "app.env");
  const humanEnv = join(root, "human.env");
  const native = options.nativeLogin;
  const decision = options.decision ?? "93";
  const prior = "c4da6c0a92fd1dfea94238e888773a038fc8d8ad";
  const loginPolicy = join(root, "login-id.env");
  const dropins = units.map(unit => join(root, "units", `${unit}.service.d`,
    native ? "999-core5-release-align.conf" : unit === "core5-review-ui" ? "92-crm-release.conf" : "90-crm-release.conf"));
  const fixture = { ...options, target, units, release, oldAuth, newAuth, originalCwds: {}, apiDropin: dropins[0],
    dumpBytes: options.dumpBytes ?? 1024 * 1024 };
  const processes = [];
  let subscription;
  const terminate = pid => {
    try { process.kill(-pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
  };
  const launch = (executable, args, env) => {
    const child = spawn(executable, args, { cwd: root, detached: true, stdio: ["ignore", "pipe", "pipe"], env });
    processes.push(child);
    let stdout = "", stderr = "";
    child.stdout.on("data", data => { stdout += data; });
    child.stderr.on("data", data => { stderr += data; });
    const outcome = new Promise((accept, reject) => {
      const deadline = setTimeout(() => { terminate(child.pid); reject(new Error("deployment fixture deadline")); }, options.deadlineMs ?? 90_000);
      child.once("error", error => { clearTimeout(deadline); reject(error); });
      child.once("close", (code, signal) => { clearTimeout(deadline); accept({ code, signal, stdout, stderr }); });
    });
    return { child, outcome };
  };
  try {
    mkdirSync(join(root, "state"));
    mkdirSync(join(root, "bin"));
    mkdirSync(join(root, "source/apps/web/app"), { recursive: true });
    mkdirSync(join(root, "source/apps/api"), { recursive: true });
    writeFileSync(join(root, "source/apps/web/app/page.tsx"), "export const CRM_REVIEW_UI = true;\n");
    const databaseBinding = { DATABASE_URL: "postgresql://runtime_api:fixture-password@127.0.0.1:5432/fixture",
      ADMIN_DATABASE_URL: "postgresql://admin:fixture-backup-password@127.0.0.1/fixture",
      WORKSPACE_ID: "fixture-workspace", ...options.databaseBinding };
    writeFileSync(appEnv, Object.entries(databaseBinding).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join("\n")
      + "\nCRM_WEB_ORIGIN=https://old.invalid\n", { mode: 0o600 });
    writeFileSync(humanEnv, `CWOS_V2_OPERATOR_AUTH_STATE_PATH=${JSON.stringify(oldAuth)}\nCWOS_V2_OPERATOR_PRINCIPAL_ID=fixture\nCWOS_V2_OPERATOR_WORKSPACE_ID=fixture-workspace\n`, { mode: 0o600 });
    writeFileSync(newAuth, JSON.stringify({ enrolled: true, totpPending: false, passwordHash: "$2b$12$" + ".".repeat(53) }), { mode: 0o600 });
    writeFileSync(oldAuth, readText(newAuth), { mode: 0o600 });
    if (options.authAlias === "dotdot") {
      mkdirSync(join(root, "alias"));
      newAuth = `${root}/alias/../legacy.json`;
    } else if (options.authAlias === "symlink") {
      symlinkSync(root, join(root, "alias"));
      newAuth = join(root, "alias/legacy.json");
    } else if (options.authAlias === "hardlink") {
      newAuth = join(root, "alias.json");
      linkSync(oldAuth, newAuth);
    }
    fixture.newAuth = newAuth;
    if (native) writeFileSync(loginPolicy, "CWOS_V2_OPERATOR_LOGIN_EMAIL=owner@example.test\nCRM_EMAIL_LOGIN=1\n",
      { mode: options.publicPolicy ? 0o644 : 0o600 });
    if (options.publicPolicy) chmodSync(loginPolicy, 0o644);
    const originals = {};
    for (const [index, unit] of units.entries()) {
      mkdirSync(join(root, "units", `${unit}.service.d`), { recursive: true });
      const cwd = native ? join(root, `state/app-${prior.slice(0, 8)}/apps`, index ? "web" : "api")
        : unit === "core5-review-ui" ? join(root, "legacy-review")
        : join(root, "state/app-e91bb512/apps", index ? "web" : "api");
      mkdirSync(cwd, { recursive: true });
      fixture.originalCwds[unit] = cwd;
      writeFileSync(join(root, "units", `${unit}.service`),
        `[Service]\nWorkingDirectory=${cwd}\nEnvironmentFile=${appEnv}\nExecStart=${node} review-server.mjs\n`);
      if (native) {
        const inherited = join(root, `${unit}.env`);
        const old = index === 0
          ? `CWOS_V2_OPERATOR_AUTH_STATE_PATH=${JSON.stringify(newAuth)}\nCWOS_V2_VIEWER_PRINCIPAL_ID=viewer\nCWOS_V2_VIEWER_AUTH_STATE_PATH=/private/viewer`
          : `API_BASE_URL=http://127.0.0.1:4312\nOPERATOR_AUTH_API_BASE_URL=https://identity.invalid\nCRM_WEB_ORIGIN=https://${index === 1 ? "web" : "review"}.invalid`;
        writeFileSync(inherited, `${old}\n`, { mode: 0o600 });
        const exec = index === 2 ? `ExecStart=${node} ${cwd}/node_modules/next/dist/bin/next start -H 127.0.0.1 -p 4174\n` : "";
        originals[unit] = `[Service]\nWorkingDirectory=${cwd}\nEnvironment=CORE5_RELEASE_SHA=${prior}\n${exec}`;
        writeFileSync(join(root, "units", `${unit}.service.d/90-inherited.conf`),
          `[Service]\nEnvironmentFile=${humanEnv}\nEnvironmentFile=${inherited}\n`);
        writeFileSync(dropins[index], originals[unit], { mode: 0o600 });
      } else if (unit !== "core5-review-ui") {
        const environment = unit === "core5-web" && options.webEnvironment
          ? options.webEnvironment : "Environment=API_BASE_URL=http://127.0.0.1:4312\nEnvironment=OPERATOR_PRINCIPAL_ID=fixture";
        originals[unit] = `[Service]\nWorkingDirectory=${cwd}\nEnvironmentFile=${humanEnv}\n${environment}${options.noFinalNewline ? "" : "\n"}`;
        writeFileSync(dropins[index], originals[unit], { mode: 0o640 });
      }
      if (options.lateCwdUnit === unit) {
        writeFileSync(join(root, "units", `${unit}.service.d/99-old.conf`), `[Service]\nWorkingDirectory=${cwd}\n`);
      }
      if (options.lateExec && unit === "core5-review-ui") {
        writeFileSync(join(root, "units", `${unit}.service.d/99-old.conf`),
          `[Service]\nExecStart=\nExecStart=${node} review-server.mjs\n`);
      }
    }
    writeFileSync(join(root, "fixture.json"), JSON.stringify(fixture));
    const state = { generation: 0, reloads: 0, dbVersion: 0, units: {} };
    for (const [index, unit] of units.entries()) {
      const pid = 1000 + index;
      const environment = configuration(root, unit).environment;
      state.units[unit] = { pid, active: true, environment };
      mkdirSync(join(root, "proc", String(pid)), { recursive: true });
      writeFileSync(join(root, "proc", String(pid), "environ"),
        Object.entries(environment).map(([key, value]) => `${key}=${value}`).join("\0") + "\0");
      symlinkSync(fixture.originalCwds[unit], join(root, "proc", String(pid), "cwd"));
    }
    saveState(root, state);
    // systemctl show/is-active is on the rollback hot path. Starting Node for each call
    // took the identity rollback tests from 1.3s to 3.5s locally and past Vitest's 5s on CI.
    writeFileSync(join(root, "bin/systemctl"), `#!/bin/bash
node=${JSON.stringify(node)}
commands=${JSON.stringify(commands)}
if [[ "$CRM_TEST_ROOT" != ${JSON.stringify(root)} ]]; then
  exec "$node" "$commands" systemctl "$@"
fi
if [[ $# -eq 5 && "$1" == --user && "$2" == show && "$4" == --property=MainPID && "$5" == --value && "$3" =~ ^core5-(api|web|review-ui)$ ]]; then
  state=$(<"$CRM_TEST_ROOT/state.json")
  pattern='"'"$3"'":\\{("pid":([0-9]+),"active":(true|false)|"active":(true|false),"pid":([0-9]+))'
  if [[ "$state" =~ $pattern ]]; then
    contender=false
    [[ "$CRM_TEST_CONTENDER" == 1 ]] && contender=true
    printf %s systemctl > "$CRM_TEST_ROOT/child-$$"
    printf '{"name":"systemctl","args":["--user","show","%s","--property=MainPID","--value"],"contender":%s}' "$3" "$contender" > "$CRM_TEST_ROOT/event-$$.json"
    printf '%s\\n' "\${BASH_REMATCH[2]:-\${BASH_REMATCH[5]}}"
    exit 0
  fi
elif [[ $# -eq 5 && "$1" == --user && "$2" == show && "$3" =~ ^core5-(api|web|review-ui)$ && "$4" == --property=WorkingDirectory && "$5" == --value ]]; then
  unit="$3"
  cwd=""
  shopt -s nullglob
  files=("$CRM_TEST_ROOT/units/$unit.service" $(printf '%s\\n' "$CRM_TEST_ROOT/units/$unit.service.d/"*.conf | sort))
  shopt -u nullglob
  unsupported=0
  for file in "\${files[@]}"; do
    [[ -r "$file" ]] || { unsupported=1; break; }
    while IFS= read -r line || [[ -n "$line" ]]; do
      [[ "$line" == WorkingDirectory=* ]] || continue
      value="\${line#WorkingDirectory=}"
      if [[ "\${value:0:1}" == '"' && "\${value: -1}" == '"' ]]; then
        value="\${value:1:\${#value}-2}"
        [[ "$value" == *\\\\* || "$value" == *'"'* ]] && { unsupported=1; break; }
      elif [[ "$value" == *'"'* || "$value" == *' '* ]]; then
        unsupported=1
        break
      fi
      [[ "$value" == /* ]] || { unsupported=1; break; }
      cwd="$value"
    done < "$file"
    [[ "$unsupported" -eq 0 ]] || break
  done
  if [[ "$unsupported" -eq 0 && -n "$cwd" && \${#files[@]} -gt 0 ]]; then
    contender=false
    [[ "$CRM_TEST_CONTENDER" == 1 ]] && contender=true
    printf %s systemctl > "$CRM_TEST_ROOT/child-$$"
    printf '{"name":"systemctl","args":["--user","show","%s","--property=WorkingDirectory","--value"],"contender":%s}' "$unit" "$contender" > "$CRM_TEST_ROOT/event-$$.json"
    printf '%s\\n' "$cwd"
    exit 0
  fi
fi
if [[ $# -eq 4 && "$1" == --user && "$2" == is-active && "$3" == --quiet && "$4" =~ ^core5-(api|web|review-ui)$ ]]; then
  state=$(<"$CRM_TEST_ROOT/state.json")
  pattern='"'"$4"'":\\{("pid":[0-9]+,"active":(true|false)|"active":(true|false),"pid":[0-9]+)'
  if [[ "$state" =~ $pattern ]]; then
    contender=false
    [[ "$CRM_TEST_CONTENDER" == 1 ]] && contender=true
    printf %s systemctl > "$CRM_TEST_ROOT/child-$$"
    printf '{"name":"systemctl","args":["--user","is-active","--quiet","%s"],"contender":%s}' "$4" "$contender" > "$CRM_TEST_ROOT/event-$$.json"
    active="\${BASH_REMATCH[2]:-\${BASH_REMATCH[3]}}"
    [[ "$active" == true ]] && exit 0 || exit 3
  fi
fi
exec "$node" "$commands" systemctl "$@"
`, { mode: 0o755 });
    for (const name of ["git", "journalctl", "docker", "pnpm"]) {
      writeFileSync(join(root, "bin", name),
        `#!/bin/sh\nCRM_TEST_ROOT=${JSON.stringify(root)} CRM_TEST_TMPDIR=${JSON.stringify(tmpdir())} exec ${JSON.stringify(node)} ${JSON.stringify(commands)} ${name} "$@"\n`, { mode: 0o755 });
    }
    writeFileSync(join(root, "bin", "curl"), `#!/bin/bash
if [[ $# -gt 0 && "\${!#}" == https://slack.com/api/* ]]; then
  if [[ "$CRM_TEST_ROOT" != ${JSON.stringify(root)} ]]; then
    exit 1
  fi
  has_cfg=0
  for ((i = 1; i < $#; i++)); do
    j=$((i + 1))
    if [[ "\${!i}" == "-K" && "\${!j}" == "-" ]]; then
      has_cfg=1
      break
    fi
  done
  token=$(tr -d '\\r\\n' < "$CRM_TEST_ROOT/slack-bot-token" 2>/dev/null || true)
  stdin_cfg=$(cat)
  if [[ $has_cfg -ne 1 || -z "$token" || "$stdin_cfg" != *"Authorization: Bearer $token"* ]]; then
    printf '{"ok":false,"error":"invalid_auth"}\\n'
    exit 0
  fi
  cat "$CRM_TEST_ROOT/slack-fixture.json"
  exit 0
fi
CRM_TEST_ROOT=${JSON.stringify(root)} CRM_TEST_TMPDIR=${JSON.stringify(tmpdir())} exec ${JSON.stringify(node)} ${JSON.stringify(commands)} curl "$@"
`, { mode: 0o755 });
    const scripts = join(root, "deploy");
    mkdirSync(scripts);
    const stageScript = source => {
      const script = join(scripts, basename(source));
      copyFileSync(resolve(repo, source), script);
      return script;
    };
    const script = stageScript(options.script ?? "deploy/crm-deploy-master.sh");
    stageScript("deploy/require-owner-approval.sh");
    const contenderScript = options.contenderScript ? stageScript(options.contenderScript) : script;
    const approvalConfig = join(root, "owner-approval.json");
    const botTokenFile = join(root, "slack-bot-token");
    const slackFixture = join(root, "slack-fixture.json");
    const approvalRecord = join(root, "approval-record.jsonl");
    if (options.ownerApproval !== "missing") {
      if (options.ownerApproval !== "missingToken") {
        writeFileSync(botTokenFile, "xoxb-fixture-token\n", { mode: 0o600 });
      }
      writeFileSync(approvalConfig, JSON.stringify({
        owner_id: "UOWNERFIXTURE",
        dori_id: "UDORIFIXTURE",
        decision_channel: "CDECISIONFIX",
        ...(options.ownerApproval === "missingToken" ? {} : { bot_token_file: botTokenFile }),
        allowed_decisions: native ? ["93", decision] : ["12"],
      }), { mode: 0o600 });
      const delegatedMode = ["delegatedFutureRec", "delegatedEditedAfter", "delegatedWrongThread", "delegatedOtherScope", "delegatedTableNegated", "delegatedRequest", "blanketReview", "delegatedSameScope", "delegatedValid"].includes(options.ownerApproval);
      const approvalMessage = delegatedMode
        ? {
            ts: "1790000001.000100",
            user: "UOWNERFIXTURE",
            text: options.ownerApproval === "delegatedOtherScope" ? "13번만 추천대로 진행"
              : options.ownerApproval === "delegatedRequest" ? "추천대로 진행 요청"
                : options.ownerApproval === "blanketReview" ? "모두 진행 여부 검토"
                  : options.ownerApproval === "delegatedSameScope" ? "12, 13 추천대로 진행" : "추천대로 진행",
            ...(options.ownerApproval === "delegatedWrongThread" ? { thread_ts: "1790000000.000010" }
              : options.ownerApproval !== "delegatedFutureRec"
                ? { thread_ts: "1790000000.000100" } : {}),
          }
        : {
            ts: "1790000001.000100",
            user: options.ownerApproval === "wrongUser" ? "UOTHERUSER" : "UOWNERFIXTURE",
            text: options.ownerApproval === "denied" ? "12 보류"
              : options.ownerApproval === "negated" ? "12 승인하지 마세요"
                : options.ownerApproval === "approvalRequest" ? "12 승인 요청"
                : options.ownerApproval === "directGrouped" ? "12, 13 승인"
                  : options.ownerApproval === "directGroupedHeld" ? "12 보류, 13 승인"
                    : options.ownerApproval === "prefixedHold" ? "보류 12, 승인 13"
                  : options.ownerApproval === "wrongNumberPrefix" ? "123 승인" : native ? `CRM ${options.approvedDecision ?? decision}번 승인` : "12 반영",
          };
      const recommendationMessage = options.ownerApproval === "delegatedFutureRec"
        ? { ts: "1790000002.000100", user: "UDORIFIXTURE", text: "| 12 | 반영 |" }
        : options.ownerApproval === "delegatedEditedAfter"
          ? { ts: "1790000000.000100", user: "UDORIFIXTURE", text: "| 12 | 반영 |", edited: { user: "UDORIFIXTURE", ts: "1790000002.000100" } }
          : options.ownerApproval === "delegatedTableNegated"
            ? { ts: "1790000000.000100", user: "UDORIFIXTURE", text: "| 12 | 미반영 |" }
            : delegatedMode
              ? { ts: "1790000000.000100", user: "UDORIFIXTURE", text: "| 12 | 반영 |" }
              : null;
      writeFileSync(slackFixture, JSON.stringify({
        ok: true,
        channel: "CDECISIONFIX",
        messages: recommendationMessage ? [approvalMessage, recommendationMessage] : [approvalMessage],
      }), { mode: 0o600 });
    }
    const bypassedFixture = join(root, "bypass-fixture.json");
    if (options.ownerApproval === "fixtureEnvBypass") {
      writeFileSync(bypassedFixture, JSON.stringify({
        ok: true,
        channel: "CDECISIONFIX",
        messages: [{ ts: "1790000001.000100", user: "UOWNERFIXTURE", text: "12 반영" }],
      }), { mode: 0o600 });
      writeFileSync(slackFixture, JSON.stringify({
        ok: true,
        channel: "CDECISIONFIX",
        messages: [{ ts: "1790000001.000100", user: "UOWNERFIXTURE", text: "12 보류" }],
      }), { mode: 0o600 });
    }
    writeFileSync(join(root, "bin", "flock"), `#!/bin/sh
set -eu
if [ -s "$CRM_TEST_ROOT/approval-record.jsonl" ]; then
  printf '%s\\n' approval_verified_before_flock >> "$CRM_TEST_ROOT/approval-lock-events"
else
  printf '%s\\n' flock_without_approval >> "$CRM_TEST_ROOT/approval-lock-events"
fi
printf '%s\\n' flock >> "$CRM_TEST_ROOT/approval-lock-events"
test -z "\${CRM_TEST_STOP_AT_LOCK:-}" || exit 1
exec /usr/bin/flock "$@"
`, { mode: 0o755 });
    const humanBefore = readText(humanEnv), ownerBefore = readText(newAuth), oldBefore = readText(oldAuth);
    const recommendationTs = options.ownerApproval === "delegatedFutureRec"
      ? "1790000002.000100"
      : ["delegatedEditedAfter", "delegatedWrongThread", "delegatedOtherScope", "delegatedTableNegated", "delegatedRequest", "blanketReview", "delegatedSameScope", "delegatedValid"].includes(options.ownerApproval)
        ? "1790000000.000100"
        : "";
    const env = { HOME: root, PATH: `${root}/bin:/usr/bin:/bin`, NODE_OPTIONS: `--import=${hooks}`,
        CRM_TEST_ROOT: root, CRM_TEST_TMPDIR: tmpdir(), CRM_TARGET_SHA: target,
        CRM_OWNER_APPROVAL_CONFIG: approvalConfig,
        ...(options.ownerApproval === "fixtureEnvBypass" ? { DEPLOY_SLACK_FIXTURE: bypassedFixture } : {}),
        DEPLOY_APPROVAL_RECORD: approvalRecord,
        CRM_DECISION_NUMBER: native && !options.wrongDecision ? decision : "12",
        ...(native ? { CRM_LOGIN_ID_FILE: loginPolicy } : {}),
        ...(recommendationTs ? { CRM_OWNER_RECOMMENDATION_TS: recommendationTs } : {}),
        ...(options.ownerApproval === "missing"
          ? { CRM_DEPLOY_APPROVAL: "approved" }
          : { CRM_OWNER_APPROVAL_TS: "1790000001.000100" }),
        ...(options.stopAtLock ? { CRM_TEST_STOP_AT_LOCK: "1" } : {}),
        CRM_NODE_BIN: node, CRM_PNPM_BIN: join(root, "bin/pnpm"),
        CRM_REPO_ROOT: join(root, "source"), CRM_STATE_ROOT: join(root, "state"), CRM_UNIT_ROOT: join(root, "units"),
        CRM_PROC_ROOT: join(root, "proc"), CRM_LEGACY_REVIEW_ROOT: join(root, "legacy-review"),
        CRM_APP_ENV: appEnv, CRM_HUMAN_ENV: humanEnv,
        CWOS_V2_OPERATOR_AUTH_STATE_PATH: newAuth,
        CRM_WEB_ORIGIN: "https://web.invalid", CRM_REVIEW_WEB_ORIGIN: "https://review.invalid",
        OPERATOR_AUTH_API_BASE_URL: "https://identity.invalid",
        DATABASE_URL: "postgresql://fixture-parent@127.0.0.1/fixture",
        AUTH_API_KEY: "fixture-only-parent-key",
        ...(options.publicApiBase ? { NEXT_PUBLIC_API_BASE_URL: options.publicApiBase } : {}) };
    const held = options.contend ? new Promise(resolve => {
      subscription = watch(root, (_, file) => {
        if (file === "dump-held") { subscription.close(); resolve(); }
      });
    }) : null;
    const primary = launch("bash", [script], env);
    let contender, lockHeld;
    const lock = join(root, "units/.crm-deploy.lock");
    if (options.contend) {
      await Promise.race([held, primary.outcome.then(result => {
        throw new Error(`primary stopped before concurrency checkpoint: ${result.code} ${result.stderr}`);
      })]);
      lockHeld = (await launch("flock", ["--nonblock", lock, "true"], env).outcome).code === 1;
      try {
        contender = await launch("bash", [contenderScript],
          { ...env, CRM_TEST_CONTENDER: "1", CRM_TARGET_SHA: options.contenderTarget ?? target }).outcome;
      } finally { writeFileSync(join(root, "dump-release"), "continue"); }
    }
    const outcome = await primary.outcome;
    let retry;
    if (options.retryAfterFailure) {
      writeFileSync(join(root, "fixture.json"), JSON.stringify({ ...fixture, restoreNotCreated: false }));
      retry = await launch("bash", [script], env).outcome;
    }
    const lockReleased = options.contend
      ? (await launch("flock", ["--nonblock", lock, "true"], env).outcome).code === 0 : undefined;
    const events = readdirSync(root).filter(name => name.startsWith("event-")).map(name => readJson(join(root, name)));
    const usageFile = join(root, `usage-${primary.child.pid}.json`);
    const liveOwnedProcesses = readdirSync(root).filter(name => name.startsWith("child-")).filter(name => {
      try {
        const status = readText(`/proc/${Number(name.slice(6))}/stat`);
        return status.slice(status.lastIndexOf(")") + 2).split(" ")[0] !== "Z";
      } catch (error) { if (error.code !== "ENOENT") throw error; return false; }
    }).length;
    const expectedHash = createHash("sha256");
    const chunk = Buffer.alloc(64 * 1024, 0x61);
    for (let remaining = fixture.dumpBytes; remaining > 0; remaining -= chunk.length) {
      expectedHash.update(chunk.subarray(0, Math.min(remaining, chunk.length)));
    }
    const approvalLockLog = join(root, "approval-lock-events");
    const approvalLockEvents = existsSync(approvalLockLog) ? readText(approvalLockLog).trim().split("\n") : [];
    await inspect({ ...outcome, root, release, dropins, units, originals, events,
      approvalLockEvents, approvalRecorded: existsSync(approvalRecord), lockCreated: existsSync(lock),
      contender, retry, lockHeld, lockReleased, liveOwnedProcesses,
      oldAuth, newAuth, humanEnv, humanBefore, ownerBefore, oldBefore,
      childExits: readdirSync(root).filter(name => name.startsWith("exit-")).map(name => readJson(join(root, name))),
      state: readJson(join(root, "state.json")),
      usage: existsSync(usageFile) ? readJson(usageFile) : null,
      expectedHash: expectedHash.digest("hex"), configuration: unit => configuration(root, unit) });
  } finally {
    subscription?.close();
    for (const child of processes) if (child.pid) terminate(child.pid);
    for (const file of readdirSync(root).filter(name => name.startsWith("child-"))) {
      terminate(Number(file.slice(6)));
    }
    rmSync(root, { recursive: true, force: true });
  }
}

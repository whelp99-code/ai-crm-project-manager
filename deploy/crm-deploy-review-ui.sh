#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ ${1:-} == --help ]]; then
  printf '%s\n' 'Preparation artifact; no activation without separate operator approval.' \
    'Owner approval is verified via require-owner-approval.sh beside this script and ~/.config/core5/owner-approval.json.' \
    'Required: CRM_TARGET_SHA=<full40> CRM_OWNER_APPROVAL_TS=<slack-ts>' \
    'CRM_WEB_ORIGIN=https://<approved-origin> CRM_REVIEW_WEB_ORIGIN=https://<approved-review-origin>' \
    'OPERATOR_AUTH_API_BASE_URL=https://<approved-private-identity-origin>' \
    'CWOS_V2_OPERATOR_AUTH_STATE_PATH=<new owner-enrolled bcrypt state>' \
    'Native login release: CRM_LOGIN_ID_FILE=<private login policy> CRM_DECISION_NUMBER=<number the owner approved for this release>' \
    'Optional: CRM_OWNER_RECOMMENDATION_TS CRM_DECISION_NUMBER CRM_OWNER_APPROVAL_CONFIG CRM_REPO_ROOT CRM_STATE_ROOT CRM_UNIT_ROOT CRM_APP_ENV CRM_HUMAN_ENV' \
    'CRM_NODE_BIN CRM_PNPM_BIN CRM_BUILD_SLOT CRM_PG_IMAGE CRM_LEGACY_REVIEW_ROOT CRM_PROC_ROOT'
  exit 0
fi
[[ $# == 0 ]] || { printf '%s\n' 'CRM_ARGUMENTS_REJECTED' >&2; exit 64; }
if [[ ! ${CRM_TARGET_SHA:-} =~ ^[0-9a-f]{40}$ ]]; then
  printf '%s\n' 'CRM_DEPLOY_REFUSED_OR_FAILED stage=prerequisites reason=target_sha_required' >&2
  exit 1
fi
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
approval_verifier="$script_dir/require-owner-approval.sh"
if [[ ! -f $approval_verifier || ! -r $approval_verifier ]] || ! (
  unset CRM_DEPLOY_APPROVAL approval_ts recommendation_ts dry mode decision_number
  # shellcheck source=require-owner-approval.sh
  source "$approval_verifier"
  declare -F require_owner_approval >/dev/null 2>&1 || exit 2
  if declare -F parse_deploy_flags >/dev/null 2>&1; then
    flag_args=()
    [[ -n ${CRM_OWNER_APPROVAL_TS:-} ]] && flag_args+=(--owner-approval-ts "$CRM_OWNER_APPROVAL_TS")
    [[ -n ${CRM_OWNER_RECOMMENDATION_TS:-} ]] && flag_args+=(--recommendation-ts "$CRM_OWNER_RECOMMENDATION_TS")
    parse_deploy_flags ${flag_args[@]+"${flag_args[@]}"}
  fi
  decision_number=${CRM_DECISION_NUMBER:-12}
  # The standing decision 12 never covers a native login release: each one names its own approved decision.
  if [[ -n ${CRM_LOGIN_ID_FILE:-} && $decision_number == 12 ]]; then
    echo OWNER_APPROVAL_NUMBER_INVALID >&2
    exit 2
  fi
  require_owner_approval
); then
  printf '%s\n' 'CRM_DEPLOY_REFUSED_OR_FAILED stage=prerequisites reason=operator_approval_required' >&2
  exit 1
fi
NODE=${CRM_NODE_BIN:-$HOME/.nvm/versions/node/v22.23.2/bin/node}
if [[ ! -x $NODE ]]; then
  printf '%s\n' 'CRM_DEPLOY_REFUSED_OR_FAILED stage=prerequisites reason=node22_required' >&2
  exit 1
fi
node_version=$("$NODE" -p 'process.versions.node') || {
  printf '%s\n' 'CRM_DEPLOY_REFUSED_OR_FAILED stage=prerequisites reason=node22_required' >&2
  exit 1
}
[[ $node_version == 22.* ]] || {
  printf '%s\n' 'CRM_DEPLOY_REFUSED_OR_FAILED stage=prerequisites reason=node22_required' >&2
  exit 1
}
# Share the unit lock with crm-deploy-master.sh through rollback and cleanup.
lock_dir=${CRM_UNIT_ROOT:-$HOME/.config/systemd/user}
mkdir -p -- "$lock_dir"
exec 9>"$lock_dir/.crm-deploy.lock"
if ! flock --nonblock 9; then
  printf '%s\n' 'CRM_DEPLOY_REFUSED_OR_FAILED stage=prerequisites reason=deployment_in_progress' >&2
  exit 1
fi
export CRM_SCRIPT_REPO_DEFAULT=$(cd -- "$script_dir/.." && pwd)
exec "$NODE" --input-type=module - <<'NODE'
import { spawn } from "node:child_process";
import { constants, createReadStream } from "node:fs";
import { access, chmod, copyFile, lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join, dirname, basename } from "node:path";
import { parseEnv } from "node:util";

const target = process.env.CRM_TARGET_SHA;
const loginPolicy = process.env.CRM_LOGIN_ID_FILE;
const baseline = loginPolicy ? "e892d54c4c7e037bc2408d230a3f9708f4b84876" : "e91bb512a2783918fd0c8b84c9e91660df348d96";
const masterPin = "1cf5388202c01ce6ddaf2796cbefc10c47e0e4bf";
const home = process.env.HOME;
const root = process.env.CRM_STATE_ROOT || join(home, ".local/share/core5");
const repo = process.env.CRM_REPO_ROOT || process.env.CRM_SCRIPT_REPO_DEFAULT;
const units = process.env.CRM_UNIT_ROOT || join(home, ".config/systemd/user");
const node = process.env.CRM_NODE_BIN || join(home, ".nvm/versions/node/v22.23.2/bin/node");
const pnpm = process.env.CRM_PNPM_BIN || join(dirname(node), "pnpm");
const slot = process.env.CRM_BUILD_SLOT || "";
const appEnv = process.env.CRM_APP_ENV || join(home, ".config/core5/app.env");
const humanEnv = process.env.CRM_HUMAN_ENV || join(home, ".config/core5/crm/blro-human.env");
const procRoot = process.env.CRM_PROC_ROOT || "/proc";
const legacyReview = process.env.CRM_LEGACY_REVIEW_ROOT || join(home, "orca/projects/shipping-harness/ci/core5");
const release = join(root, `app-${target.slice(0, 8)}`);
const reviewEntry = join(release, "apps/web/node_modules/next/dist/bin/next");
const reviewCommand = [node, reviewEntry, "start", "-H", "127.0.0.1", "-p", "4174"];
const oldRelease = join(root, `app-${baseline.slice(0, 8)}`);
const overlay = "999-core5-release-align.conf";
const apiDropin = join(units, "core5-api.service.d", loginPolicy ? overlay : "90-crm-release.conf");
const webDropin = join(units, "core5-web.service.d", loginPolicy ? overlay : "90-crm-release.conf");
const reviewDropin = join(units, "core5-review-ui.service.d", loginPolicy ? overlay : "92-crm-release.conf");
const reviewMigrate = join(units, "core5-review-ui.service.d/91-migrate.conf");
const services = ["core5-api", "core5-web", "core5-review-ui"];
const snapshots = [
  { name: "api90", path: apiDropin, required: true },
  { name: "web90", path: webDropin, required: true },
  { name: "review92", path: reviewDropin, required: Boolean(loginPolicy) },
];
const releaseContracts = {
  target: { pages: ["http://127.0.0.1:4313/login", "http://127.0.0.1:4174/login"], nativeAuth: true },
  baseline: { pages: ["http://127.0.0.1:4313/"], nativeAuth: false },
};
const foreignOrigin = "https://crm-origin-rejected.invalid";
let changed = false, createdRelease = false, published = false, rollbackFailed = false;
let backupDir, scratch, startupTimer, migrateHash, previousReviewExecution, restoreContainer, stage = "prerequisites";
const watchers = [];
const previousEnvironment = new Map();
const databaseNames = ["DATABASE_URL", "ADMIN_DATABASE_URL", "WORKSPACE_ID", "CWOS_V2_OPERATOR_WORKSPACE_ID"];

// WorkingDirectory= takes an absolute path, not an ExecStart-style quoted argument.
function unitPath(path) {
  if (!/^\/[a-zA-Z0-9_./+-]+$/.test(path)) throw new Error("path_whitespace_rejected");
  return path;
}
let previousDatabase;
let interruptedSignal, rollingBack = false;
const children = new Map();
const terminationTimers = new Map();

function startChild(executable, args, options) {
  const child = spawn(executable, args, { ...options, detached: true });
  const closed = new Promise(resolve => child.once("close", resolve));
  const stopped = closed.then(async () => {
    const termination = terminationTimers.get(child);
    if (termination) {
      let groupExists = true;
      try { process.kill(-child.pid, 0); }
      catch (error) { if (error.code !== "ESRCH") throw error; groupExists = false; }
      if (groupExists) await termination.done;
      else clearTimeout(termination.timer);
      terminationTimers.delete(child);
    }
    children.delete(child);
  });
  children.set(child, stopped);
  return child;
}

function terminate(child) {
  if (!child.pid || terminationTimers.has(child)) return;
  try { process.kill(-child.pid, "SIGTERM"); }
  catch (error) { if (error.code !== "ESRCH") throw error; }
  let complete;
  const done = new Promise(resolve => { complete = resolve; });
  const timer = setTimeout(() => {
    try { process.kill(-child.pid, "SIGKILL"); }
    catch (error) { if (error.code !== "ESRCH") throw error; }
    complete();
  }, 5_000);
  terminationTimers.set(child, { timer, done });
}

function interrupt(signal) {
  if (rollingBack || published) return;
  interruptedSignal ??= signal;
  for (const child of children.keys()) terminate(child);
}
const onSigint = () => interrupt("SIGINT");
const onSigterm = () => interrupt("SIGTERM");
const onSighup = () => interrupt("SIGHUP");
process.on("SIGINT", onSigint);
process.on("SIGTERM", onSigterm);
process.on("SIGHUP", onSighup);

function checkInterrupted() {
  if (interruptedSignal && !rollingBack) throw new Error(`interrupted_${interruptedSignal}`);
}

async function stopChildren() {
  const closed = [...children.values()];
  for (const child of children.keys()) terminate(child);
  await Promise.all(closed);
}

async function command(label, executable, args, options = {}) {
  checkInterrupted();
  stage = label;
  const child = startChild(executable, args, {
    cwd: options.cwd, env: options.env || process.env,
    stdio: [options.inputFd ?? "ignore", options.outputFd ?? "pipe", "pipe"],
  });
  const output = [];
  child.stdout?.on("data", chunk => output.push(chunk));
  child.stderr.on("data", () => {});
  let failure;
  const code = await new Promise(resolve => {
    child.once("error", error => { failure = error; });
    child.once("close", resolve);
  });
  checkInterrupted();
  if (failure) throw failure;
  if (code !== 0) throw new Error(`${label}_exit_${code}`);
  return Buffer.concat(output);
}

async function privateText(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || (stat.mode & 0o077) || stat.uid !== process.getuid()) {
      throw new Error("private_file_required");
    }
    return await handle.readFile("utf8");
  } finally { await handle.close(); }
}

function httpsOrigin(value) {
  if (typeof value !== "string" || value.length === 0 || /[\r\n\0]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value && !url.username && !url.password;
  } catch { return false; }
}

async function httpResult(url, args = []) {
  const output = (await command("health", "curl", ["--silent", "--show-error", "--max-time", "10",
    "--write-out", "\n%{http_code}", ...args, url])).toString();
  const nl = output.lastIndexOf("\n");
  return { body: output.slice(0, nl), status: output.slice(nl + 1) };
}

function errorCode(body, status, expectedStatus, expectedError, reason) {
  if (status !== expectedStatus) throw new Error(reason);
  let parsed;
  try { parsed = JSON.parse(body); } catch { throw new Error(reason); }
  if (parsed.error !== expectedError) throw new Error(reason);
}

async function stopWatchers() {
  await Promise.all(watchers.map(async watcher => {
    const stopped = children.get(watcher);
    if (!stopped) return;
    terminate(watcher);
    await stopped;
  }));
}

async function writeDropin(path, data, mode) {
  const temporary = join(dirname(path), `.crm-dropin-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, data, { flag: "wx", mode: 0o600 });
    const file = await open(temporary, "r+");
    try { await file.chmod(mode); await file.sync(); }
    finally { await file.close(); }
    await rename(temporary, path);
    const directory = await open(dirname(path), "r");
    try { await directory.sync(); }
    finally { await directory.close(); }
  } finally { await rm(temporary, { force: true }); }
}

async function restoreSnapshot(item) {
  const meta = await readFile(join(backupDir, `${item.name}.meta`), "utf8");
  if (meta.startsWith("absent")) {
    await rm(item.path, { force: true });
    const directory = await open(dirname(item.path), "r");
    try { await directory.sync(); }
    finally { await directory.close(); }
    return;
  }
  const mode = Number.parseInt(meta, 8);
  await writeDropin(item.path, await readFile(join(backupDir, item.name)), mode);
}

async function requireActive(label) {
  for (const unit of services) {
    await command(`${label}_${unit.replaceAll("-", "_")}`, "systemctl", ["--user", "is-active", "--quiet", unit]);
  }
}

async function runtimeEnvironment(unit, names) {
  const pid = (await command(`runtime_pid_${unit.replaceAll("-", "_")}`, "systemctl",
    ["--user", "show", unit, "--property=MainPID", "--value"])).toString().trim();
  if (!/^[1-9]\d*$/.test(pid)) throw new Error("runtime_process_unavailable");
  const environment = new Map((await readFile(join(procRoot, pid, "environ"), "utf8")).split("\0")
    .filter(value => value.includes("=")).map(value => {
      const equal = value.indexOf("=");
      return [value.slice(0, equal), value.slice(equal + 1)];
    }));
  return Object.fromEntries(names.map(name => [name, environment.get(name)]));
}

async function verifyEnvironment(unit, expected) {
  const actual = await runtimeEnvironment(unit, Object.keys(expected));
  if (Object.entries(expected).some(([name, value]) => actual[name] !== value)) {
    throw new Error("runtime_environment_mismatch");
  }
}

async function verifyWorkingDirectory(unit, expected) {
  const configured = (await command("runtime_working_directory", "systemctl",
    ["--user", "show", unit, "--property=WorkingDirectory", "--value"])).toString().trim();
  const pid = (await command("runtime_pid", "systemctl",
    ["--user", "show", unit, "--property=MainPID", "--value"])).toString().trim();
  if (!/^[1-9]\d*$/.test(pid)) throw new Error("runtime_process_unavailable");
  if (configured !== expected || await realpath(join(procRoot, pid, "cwd")) !== await realpath(expected)) {
    throw new Error("runtime_working_directory_mismatch");
  }
}

async function requireHttpReady(contract) {
  for (const endpoint of ["http://127.0.0.1:4312/health", "http://127.0.0.1:4312/ready",
    ...contract.pages]) {
    if ((await httpResult(endpoint, ["--retry", "120", "--retry-connrefused",
      "--retry-delay", "1", "--retry-max-time", "120"])).status !== "200") throw new Error("health_not_200");
  }
}

function executionSpec(value) {
  const match = /^\{ path=(.*?) ; argv\[\]=(.*?) ; ignore_errors=/.exec(value.trim());
  if (!match) throw new Error("runtime_execution_mismatch");
  return `${match[1]}\n${match[2]}`;
}

async function verifyReviewExecution(expected) {
  const actual = (await command("runtime_review_exec", "systemctl",
    ["--user", "show", "core5-review-ui", "--property=ExecStart", "--value"])).toString();
  if (executionSpec(actual) !== expected) throw new Error("runtime_execution_mismatch");
}

async function verifyIdentity(origin) {
  for (const [path, expected] of [["/health", "ok"], ["/ready", "ready"]]) {
    const result = (await command("identity_probe", "curl", ["--disable", "--silent", "--show-error",
      "--proto", "=https", "--noproxy", "*", "--max-redirs", "0", "--connect-timeout", "5", "--max-time", "10",
      "--write-out", "\n%{http_code}", `${origin}${path}`])).toString();
    if (!result.endsWith("\n200")) throw new Error("identity_not_ready");
    let body;
    try { body = JSON.parse(result.slice(0, -4)); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; throw new Error("identity_not_ready"); }
    if (body?.status !== expected) throw new Error("identity_not_ready");
  }
}

function databaseIdentity(environment) {
  const profiles = Object.fromEntries(databaseNames.slice(0, 2).map(name => {
    let profile;
    try { profile = new URL(environment[name]?.trim()); }
    catch (error) { if (!(error instanceof TypeError)) throw error; throw new Error("database_profile_invalid"); }
    if (!["postgres:", "postgresql:"].includes(profile.protocol) || !profile.hostname
      || !profile.username || !profile.pathname.slice(1)
      || ["host", "hostaddr", "port", "dbname", "database", "user", "username", "service"]
        .some(key => profile.searchParams.has(key))) throw new Error("database_profile_invalid");
    return [name, { host: profile.hostname.toLowerCase(), port: profile.port || "5432",
      dbname: decodeURIComponent(profile.pathname.slice(1)), role: decodeURIComponent(profile.username) }];
  }));
  const api = profiles.DATABASE_URL, admin = profiles.ADMIN_DATABASE_URL;
  const workspace = environment.WORKSPACE_ID?.trim(), operatorWorkspace = environment.CWOS_V2_OPERATOR_WORKSPACE_ID?.trim();
  if (api.host !== admin.host || api.port !== admin.port || api.dbname !== admin.dbname
    || api.role === admin.role || !workspace || workspace !== operatorWorkspace) throw new Error("database_profile_invalid");
  return { ...profiles, WORKSPACE_ID: workspace, CWOS_V2_OPERATOR_WORKSPACE_ID: operatorWorkspace };
}

async function verifyRuntime(environments, directories, execution, contract, expectedDatabase) {
  await requireHttpReady(contract);
  if (loginPolicy) {
    const health = await httpResult("http://127.0.0.1:4312/health");
    if (health.status !== "200" || JSON.parse(health.body).releaseSha !== environments[0].CORE5_RELEASE_SHA) {
      throw new Error("runtime_environment_mismatch");
    }
    for (const page of contract.pages) {
      const login = await httpResult(page);
      if (login.status !== "200" || !login.body.includes('name="password"')
        || login.body.includes('name="email"') !== (environments[1].CRM_EMAIL_LOGIN === "1")) {
        throw new Error("web_origin_not_ready");
      }
    }
  }
  if (contract.nativeAuth) {
    for (const [port, index] of [[4313, 1], [4174, 2]]) {
      const allowed = environments[index].CRM_WEB_ORIGIN;
      const invalid = await httpResult(`http://127.0.0.1:${port}/api/self-entry`, ["-H", `Origin: ${allowed}`,
        "-H", "Content-Type: application/json", "--data", "{}"]);
      errorCode(invalid.body, invalid.status, "400", "INPUT_INVALID", "web_origin_not_ready");
      const denied = await httpResult(`http://127.0.0.1:${port}/api/self-entry`, ["-H", `Origin: ${foreignOrigin}`,
        "-H", "Content-Type: application/json", "--data", "{}"]);
      errorCode(denied.body, denied.status, "403", "ORIGIN_DENIED", "origin_rejection_failed");
      const reviewUnauth = await httpResult(`http://127.0.0.1:${port}/api/cwos/v2/mail-candidate-review`,
        ["-H", `Origin: ${allowed}`]);
      errorCode(reviewUnauth.body, reviewUnauth.status, "401", "STEP_UP_REQUIRED", "candidate_api_not_401");
    }
    const candidate = await httpResult("http://127.0.0.1:4312/api/cwos/v2/mail-candidate-review");
    if (candidate.status !== "401") throw new Error("candidate_api_not_401");

  } else {
    // The pinned legacy helper has no public health bypass; never read its Basic key.
    const legacy = await httpResult("http://127.0.0.1:4174/", ["--include", "--retry", "120",
      "--retry-connrefused", "--retry-delay", "1", "--retry-max-time", "120"]);
    const separator = legacy.body.indexOf("\r\n\r\n");
    const headers = legacy.body.slice(0, separator).split("\r\n");
    const challenge = headers.find(line => line.toLowerCase().startsWith("www-authenticate:"))?.slice(17).trim();
    if (legacy.status !== "401" || separator < 0 || challenge !== 'Basic realm="Core5 review"'
      || legacy.body.slice(separator + 4) !== "Core5 review access key required.") {
      throw new Error("legacy_review_not_ready");
    }
  }
  await requireActive("active");
  for (const [index, unit] of services.entries()) {
    await verifyEnvironment(unit, environments[index]);
    await verifyWorkingDirectory(unit, directories[index]);
  }
  await verifyReviewExecution(execution);
  const actualDatabase = databaseIdentity(await runtimeEnvironment("core5-api", databaseNames));
  if (JSON.stringify(actualDatabase) !== JSON.stringify(expectedDatabase)) throw new Error("runtime_database_identity_mismatch");
}

async function rollback() {
  if (!changed) return;
  stage = "rollback";
  for (const item of snapshots) await restoreSnapshot(item);
  await command("rollback_reload", "systemctl", ["--user", "daemon-reload"]);
  await command("rollback_restart", "systemctl", ["--user", "restart", "core5-api", "core5-web", "core5-review-ui"]);
  await verifyRuntime([...previousEnvironment.values()],
    services.map((_, index) => index === 2 && !loginPolicy ? legacyReview : join(oldRelease, index ? "apps/web" : "apps/api")),
    previousReviewExecution, loginPolicy ? releaseContracts.target : releaseContracts.baseline, previousDatabase);
  changed = false;
  process.stderr.write(`CRM_ROLLBACK_OK release=app-${baseline.slice(0, 8)}\n`);
}

async function markRollbackFailed() {
  rollbackFailed = true;
  process.stderr.write("ROLLBACK_INCOMPLETE operator_action_required\nCRM_ROLLBACK_FAILED operator_action_required\n");
  const marker = join(root, "CRM_ROLLBACK_FAILED");
  await mkdir(root, { recursive: true, mode: 0o700 });
  await writeFile(marker, "CRM_ROLLBACK_FAILED operator_action_required\n", { mode: 0o600 });
}

function watchUnit(unit, pattern) {
  let pending = "";
  let matched = false;
  const child = startChild("journalctl", ["--user", "-u", unit, "--since", `@${Math.floor(Date.now() / 1000)}`,
    "-f", "-o", "json"], { stdio: ["ignore", "pipe", "pipe"] });
  child.stderr.on("data", () => {});
  watchers.push(child);
  const spawned = new Promise((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  const ready = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", () => { if (!matched) reject(new Error("startup_watch_ended")); });
    child.stdout.on("data", chunk => {
      pending = (pending + chunk.toString("utf8")).slice(-16384);
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (!line) continue;
        let record;
        try { record = JSON.parse(line); } catch { continue; }
        const owner = record._SYSTEMD_USER_UNIT;
        if (owner && owner !== `${unit}.service`) continue;
        const message = typeof record.MESSAGE === "string" ? record.MESSAGE : "";
        if (pattern.test(message)) { matched = true; resolve(); }
      }
    });
  });
  return { spawned, ready };
}

async function verifyLegacyBaseline() {
  for (const [index, unit] of ["core5-api", "core5-web"].entries()) {
    const current = (await command("baseline_unit", "systemctl", ["--user", "show", unit,
      "--property=WorkingDirectory", "--value"])).toString().trim();
    if (current !== join(oldRelease, index ? "apps/web" : "apps/api")) throw new Error("baseline_changed");
    const text = await readFile(index ? webDropin : apiDropin, "utf8");
    if (!/^WorkingDirectory=.*app-e91bb512\/apps\/(api|web)$/m.test(text)) throw new Error("dropin_changed");
  }
  const reviewWd = (await command("review_baseline", "systemctl", ["--user", "show", "core5-review-ui",
    "--property=WorkingDirectory", "--value"])).toString().trim();
  const reviewExec = (await command("review_exec", "systemctl", ["--user", "show", "core5-review-ui",
    "--property=ExecStart", "--value"])).toString();
  if (reviewWd !== legacyReview || !reviewExec.includes("review-server.mjs")) throw new Error("review_baseline_changed");
  previousReviewExecution = executionSpec(reviewExec);
  try {
    const migrate = await readFile(reviewMigrate);
    migrateHash = createHash("sha256").update(migrate).digest("hex");
    const text = migrate.toString("utf8");
    if (!/^ExecStart=$/m.test(text) || !text.includes("review-server.mjs")) throw new Error("review_baseline_changed");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

async function main() {
  if (!process.versions.node.startsWith("22.")) throw new Error("node22_required");
  if (!/^[0-9a-f]{40}$/.test(target ?? "")) throw new Error("target_sha_required");
  const origin = process.env.CRM_WEB_ORIGIN;
  const reviewOrigin = process.env.CRM_REVIEW_WEB_ORIGIN;
  const identityOrigin = process.env.OPERATOR_AUTH_API_BASE_URL;
  if (!httpsOrigin(origin) || !httpsOrigin(reviewOrigin) || !httpsOrigin(identityOrigin)) {
    throw new Error("production_https_origins_required");
  }
  const authPath = process.env.CWOS_V2_OPERATOR_AUTH_STATE_PATH;
  if (!authPath || /[\r\n\0]/.test(authPath)) throw new Error("owner_enrollment_required");
  let pendingEnrollment = false;
  let bootstrapToken;
  try {
    const owner = JSON.parse(await privateText(authPath));
    if (!owner.enrolled || owner.totpPending !== false || !/^\$2b\$12\$[./A-Za-z0-9]{53}$/.test(owner.passwordHash)) {
      throw new Error("new_bcrypt_enrollment_required");
    }
  } catch (error) {
    if (error?.code === "ENOENT" && process.env.CRM_ALLOW_PENDING_OWNER_ENROLLMENT === "1") {
      bootstrapToken = process.env.CRM_ENROLLMENT_BOOTSTRAP_TOKEN?.trim();
      if (!bootstrapToken || bootstrapToken.length < 24 || /[\r\n\0]/.test(bootstrapToken)) {
        throw new Error("owner_enrollment_required");
      }
      pendingEnrollment = true;
    } else {
      throw error;
    }
  }
  const binding = {
    ...parseEnv(await privateText(appEnv)), ...parseEnv(await privateText(humanEnv)),
    NODE_ENV: "production", CRM_WEB_ORIGIN: origin, OPERATOR_AUTH_API_BASE_URL: identityOrigin,
    CWOS_V2_OPERATOR_AUTH_STATE_PATH: authPath,
  };
  const expectedDatabase = databaseIdentity(binding);
  const oldAuthPath = parseEnv(await privateText(humanEnv)).CWOS_V2_OPERATOR_AUTH_STATE_PATH;
  const resolvedAuth = pendingEnrollment
    ? join(await realpath(dirname(authPath)), basename(authPath))
    : await realpath(authPath);
  const resolvedOldAuth = await realpath(oldAuthPath);
  if (resolvedAuth === resolvedOldAuth) {
    throw new Error("legacy_auth_state_must_be_preserved");
  }
  if (!pendingEnrollment) {
    const authStat = await lstat(resolvedAuth), oldAuthStat = await lstat(resolvedOldAuth);
    if (authStat.dev === oldAuthStat.dev && authStat.ino === oldAuthStat.ino) {
      throw new Error("legacy_auth_state_must_be_preserved");
    }
  }
  delete binding.CWOS_V2_OPERATOR_STEP_UP_VERIFIED;
  binding.OPERATOR_PRINCIPAL_ID = binding.CWOS_V2_OPERATOR_PRINCIPAL_ID;
  const runtimeValues = [
    { CWOS_V2_OPERATOR_AUTH_STATE_PATH: authPath },
    { CRM_WEB_ORIGIN: origin, OPERATOR_AUTH_API_BASE_URL: identityOrigin,
      OPERATOR_PRINCIPAL_ID: binding.OPERATOR_PRINCIPAL_ID,
      ...(pendingEnrollment ? { CWOS_V2_OPERATOR_AUTH_STATE_PATH: authPath, CRM_ENROLLMENT_BOOTSTRAP_TOKEN: bootstrapToken } : {}) },
    { CRM_WEB_ORIGIN: reviewOrigin, OPERATOR_AUTH_API_BASE_URL: identityOrigin,
      OPERATOR_PRINCIPAL_ID: binding.OPERATOR_PRINCIPAL_ID, CRM_REVIEW_UI: "1",
      PATH: `${dirname(node)}:/usr/bin:/bin` },
  ];
  await verifyIdentity(identityOrigin);
  if (/\s/.test(node) || /\s/.test(pnpm)) throw new Error("path_whitespace_rejected");
  for (const executable of [node, pnpm, ...(slot ? [slot] : [])]) await access(executable);
  let revision;
  try {
    revision = (await command("source_pin", "git", ["-C", repo, "rev-parse", `${target}^{commit}`])).toString().trim();
  } catch { throw new Error("source_pin_mismatch"); }
  if (revision !== target) throw new Error("source_pin_mismatch");
  try {
    await command("target_ancestor", "git", ["-C", repo, "merge-base", "--is-ancestor", masterPin, target]);
    await command("baseline_ancestor", "git", ["-C", repo, "merge-base", "--is-ancestor", baseline, target]);
  } catch { throw new Error("target_not_descendant"); }
  let page;
  try {
    page = (await command("target_marker", "git", ["-C", repo, "show", `${target}:apps/web/app/page.tsx`])).toString();
  } catch { throw new Error("target_marker_missing"); }
  if (!page.includes("CRM_REVIEW_UI")) throw new Error("target_marker_missing");
  try {
    await command("sql_delta", "git", ["-C", repo, "diff", "--exit-code", baseline, target, "--",
      "packages/persistence/migrations", "apps/api/migrations", "scripts/migrations"]);
  } catch (error) {
    if (String(error?.message).startsWith("sql_delta_exit_")) throw new Error("sql_delta_refused");
    throw error;
  }
  if (loginPolicy) {
    if (pendingEnrollment) throw new Error("owner_enrollment_required");
    // Only a commit that passed review and was merged may roll; a local or open-PR commit is refused.
    try {
      await command("source_merged", "git", ["-C", repo, "merge-base", "--is-ancestor", target, "refs/remotes/origin/master"]);
    } catch { throw new Error("target_not_merged"); }
    const policy = parseEnv(await privateText(loginPolicy));
    const email = policy.CWOS_V2_OPERATOR_LOGIN_EMAIL;
    if (policy.CRM_EMAIL_LOGIN !== "1" || !email || email.length > 254
      || !/^[^\s@"\\]+@[^\s@"\\]+\.[^\s@"\\]+$/.test(email)) throw new Error("review_config_missing");
    const viewer = await runtimeEnvironment("core5-api", ["CWOS_V2_VIEWER_PRINCIPAL_ID", "CWOS_V2_VIEWER_AUTH_STATE_PATH"]);
    if (!viewer.CWOS_V2_VIEWER_PRINCIPAL_ID || !viewer.CWOS_V2_VIEWER_AUTH_STATE_PATH) throw new Error("review_config_missing");
    Object.assign(binding, viewer, { CWOS_V2_OPERATOR_LOGIN_EMAIL: email, CRM_EMAIL_LOGIN: "1" });
    Object.assign(runtimeValues[0], viewer, { CWOS_V2_OPERATOR_LOGIN_EMAIL: email });
    for (const values of runtimeValues.slice(1)) values.CRM_EMAIL_LOGIN = "1";
    for (const values of runtimeValues) values.CORE5_RELEASE_SHA = target;
    for (const [index, unit] of services.entries()) {
      const cwd = join(oldRelease, index ? "apps/web" : "apps/api");
      await verifyWorkingDirectory(unit, cwd);
      await verifyEnvironment(unit, { CORE5_RELEASE_SHA: baseline });
      const text = await readFile(snapshots[index].path, "utf8");
      if (!text.split("\n").includes(`WorkingDirectory=${cwd}`)) throw new Error("dropin_changed");
    }
    await verifyEnvironment("core5-api", { CWOS_V2_OPERATOR_AUTH_STATE_PATH: authPath });
    for (const [unit, expectedOrigin] of [["core5-web", origin], ["core5-review-ui", reviewOrigin]]) {
      await verifyEnvironment(unit, { CRM_WEB_ORIGIN: expectedOrigin, OPERATOR_AUTH_API_BASE_URL: identityOrigin });
    }
    previousReviewExecution = `${node}\n${[node, join(oldRelease, "apps/web/node_modules/next/dist/bin/next"),
      "start", "-H", "127.0.0.1", "-p", "4174"].join(" ")}`;
    await verifyReviewExecution(previousReviewExecution);
  } else {
    await verifyLegacyBaseline();
  }
  const webEnvironment = await runtimeEnvironment("core5-web", ["API_BASE_URL"]);
  if (!webEnvironment.API_BASE_URL) throw new Error("review_config_missing");
  // Copy a named effective value into the private file, never a raw unit line.
  runtimeValues[2].API_BASE_URL = webEnvironment.API_BASE_URL;
  for (const [index, unit] of services.entries()) {
    previousEnvironment.set(unit, await runtimeEnvironment(unit, Object.keys(runtimeValues[index])));
  }
  previousDatabase = databaseIdentity(await runtimeEnvironment("core5-api", databaseNames));
  if (loginPolicy) {
    if (JSON.stringify(previousDatabase) !== JSON.stringify(expectedDatabase)) throw new Error("runtime_database_identity_mismatch");
    await verifyRuntime([...previousEnvironment.values()],
      services.map((_, i) => join(oldRelease, i ? "apps/web" : "apps/api")),
      previousReviewExecution, releaseContracts.target, previousDatabase);
  }
  try { await lstat(release); throw new Error("immutable_release_exists"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  await mkdir(root, { recursive: true, mode: 0o700 });
  await mkdir(join(root, "backups"), { recursive: true, mode: 0o700 });
  scratch = await mkdtemp(join(root, `.prepare-${target.slice(0, 8)}-`));
  await chmod(scratch, 0o700);
  const archive = await command("archive", "git", ["-C", repo, "archive", target]);
  const tar = join(scratch, "source.tar");
  await writeFile(tar, archive, { flag: "wx", mode: 0o600 });
  await mkdir(release, { mode: 0o700 });
  createdRelease = true;
  await command("extract", "tar", ["-xf", tar, "-C", release]);
  backupDir = await mkdtemp(join(root, "backups", `pre-${target.slice(0, 8)}-`));
  await chmod(backupDir, 0o700);
  const database = new URL(binding.ADMIN_DATABASE_URL);
  if (!["postgres:", "postgresql:"].includes(database.protocol)) throw new Error("database_profile_invalid");
  const pgEnv = { ...process.env, PGHOST: expectedDatabase.ADMIN_DATABASE_URL.host, PGPORT: expectedDatabase.ADMIN_DATABASE_URL.port,
    PGDATABASE: expectedDatabase.ADMIN_DATABASE_URL.dbname, PGUSER: expectedDatabase.ADMIN_DATABASE_URL.role,
    PGPASSWORD: decodeURIComponent(database.password), PGSSLMODE: database.searchParams.get("sslmode") || "prefer" };
  const image = process.env.CRM_PG_IMAGE || "postgres:16";
  const dumpPath = join(backupDir, `crm-before-${target.slice(0, 8)}.dump`);
  const dump = await open(dumpPath, "wx", 0o600);
  try {
    await command("pg_dump", "docker", ["run", "--rm", "--network=host",
      ...["PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD", "PGSSLMODE"].flatMap(key => ["--env", key]),
      image, "pg_dump", "--format=custom", "--no-owner"], { env: pgEnv, outputFd: dump.fd });
  } finally { await dump.close(); }
  const input = await open(dumpPath, "r");
  try {
    const { size } = await input.stat();
    if (!size) throw new Error("empty_dump");
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(dumpPath)) {
      checkInterrupted();
      hash.update(chunk);
    }
    await command("dump_catalog", "docker", ["run", "--rm", "-i", image, "pg_restore", "--list"],
      { inputFd: input.fd, outputFd: "ignore" });
    const rolesPath = join(backupDir, "restore-roles.sql");
    const roles = await open(rolesPath, "wx", 0o600);
    try {
      await command("backup_roles", "docker", ["run", "--rm", "--network=host",
        ...["PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD", "PGSSLMODE"].flatMap(key => ["--env", key]),
        image, "pg_dumpall", "--roles-only", "--no-role-passwords"], { env: pgEnv, outputFd: roles.fd });
    } finally { await roles.close(); }
    const restoreId = randomUUID().replaceAll("-", "");
    restoreContainer = `crm-restore-${restoreId}`;
    const restoreInput = await open(dumpPath, "r");
    try {
      await command("backup_restore", "docker", ["run", "--name", restoreContainer, "--network=none", "-i",
        "--mount", `type=bind,src=${rolesPath},dst=/restore-roles.sql,readonly`, image, "bash", "-ec", `
directory=$(mktemp -d)
chown postgres:postgres "$directory"
trap 'gosu postgres pg_ctl -D "$directory/data" -m immediate -w stop; rm -rf "$directory"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
gosu postgres initdb -D "$directory/data" -U "$1" -A trust --no-locale --encoding=UTF8
gosu postgres pg_ctl -D "$directory/data" -l "$directory/server.log" -o "-c listen_addresses='' -k $directory" -w start
gosu postgres psql -h "$directory" -U "$1" -d postgres -v ON_ERROR_STOP=1 < /restore-roles.sql
gosu postgres pg_restore -h "$directory" -U "$1" -d postgres --exit-on-error --single-transaction --no-owner
`, "restore-backup", `crm_restore_${restoreId}`], { inputFd: restoreInput.fd, outputFd: "ignore" });
    } finally { await restoreInput.close(); }
    process.stdout.write(`CRM_BACKUP_OK bytes=${size} sha256=${hash.digest("hex")}\n`);
  } finally { await input.close(); }
  process.stdout.write("CRM_MIGRATIONS_REQUIRED=0\n");
  const publicBuildKeys = ["NEXT_PUBLIC_API_BASE_URL", "NEXT_PUBLIC_WORKSPACE_ID",
    "NEXT_PUBLIC_OPERATOR_PRINCIPAL_ID", "NEXT_PUBLIC_APPROVER_PRINCIPAL_ID"];
  const buildEnvironment = { HOME: join(scratch, "build-home"), PATH: `${dirname(node)}:${process.env.PATH}`,
    NODE_ENV: "production", CI: "1", ...Object.fromEntries(Object.entries({ ...process.env, ...binding })
      .filter(([key]) => publicBuildKeys.includes(key))) };
  await mkdir(buildEnvironment.HOME, { mode: 0o700 });
  await command("frozen_dependencies", pnpm, ["install", "--frozen-lockfile", "--prod=false"], { cwd: release, env: buildEnvironment });
  // Privileged target validation runs only after the verified pre-target backup.
  await command("target_auth_check", pnpm, ["exec", "tsx", "--eval",
    'import {parseOperatingConfig} from "./apps/api/src/ops-boot.ts"; import {FileOperatorAuthStore} from "./apps/api/src/operator-auth-store.ts"; import {selfEntryConfiguration} from "./apps/web/app/self-entry-server.ts"; const c=parseOperatingConfig(); try { new FileOperatorAuthStore(c.authStatePath!).read(); } catch (e) { if (!(process.env.CRM_ALLOW_PENDING_OWNER_ENROLLMENT === "1" && (e as NodeJS.ErrnoException)?.code === "ENOENT")) throw e; } if(!selfEntryConfiguration().ready) throw new Error("CONFIGURATION_REQUIRED");'],
    { cwd: release, env: { ...process.env, ...binding, PATH: buildEnvironment.PATH } });
  const buildArgs = ["--filter", "@ai-crm/web", "build"];
  await command("web_build", slot ? "bash" : pnpm, slot ? [slot, pnpm, ...buildArgs] : buildArgs, { cwd: release, env: buildEnvironment });
  const prerender = JSON.parse(await readFile(join(release, "apps/web/.next/prerender-manifest.json"), "utf8"));
  if (prerender.version !== 4 || !prerender.routes || typeof prerender.routes !== "object" || Array.isArray(prerender.routes)) {
    throw new Error("runtime_manifest_invalid");
  }
  if (["/", "/work", "/pilot", "/approvals", "/monitor", "/v2"].some(route => Object.hasOwn(prerender.routes, route))) {
    throw new Error("runtime_page_prerendered");
  }
  await access(reviewEntry, constants.R_OK);
  for (const item of snapshots) {
    try {
      const stat = await lstat(item.path);
      if (!stat.isFile()) throw new Error(item.required ? "dropin_changed" : "review_baseline_changed");
      await copyFile(item.path, join(backupDir, item.name));
      const mode = stat.mode & 0o777;
      await chmod(join(backupDir, item.name), mode);
      await writeFile(join(backupDir, `${item.name}.meta`), `${mode.toString(8)}\n`, { mode: 0o600 });
    } catch (error) {
      if (error?.code === "ENOENT" && !item.required) {
        await writeFile(join(backupDir, `${item.name}.meta`), "absent\n", { mode: 0o600 });
        continue;
      }
      throw error;
    }
  }
  const runtimeFiles = services.map(unit => join(release, `${unit}.env`));
  for (const [index, path] of runtimeFiles.entries()) {
    const text = Object.entries(runtimeValues[index]).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join("\n") + "\n";
    await writeFile(path, text, { flag: "wx", mode: 0o600 });
  }
  checkInterrupted();
  changed = true;
  const reviewLines = [
    "[Service]",
    ...(loginPolicy ? [] : [`EnvironmentFile=`, `EnvironmentFile=${unitPath(appEnv)}`,
      `EnvironmentFile=${unitPath(humanEnv)}`]),
    `EnvironmentFile=${unitPath(runtimeFiles[2])}`,
    `WorkingDirectory=${unitPath(join(release, "apps/web"))}`,
    "ExecStart=",
    `ExecStart=${reviewCommand.map(value => JSON.stringify(value)).join(" ")}`,
    "",
  ];
  await mkdir(dirname(reviewDropin), { recursive: true, mode: 0o755 });
  for (const [index, file] of [apiDropin, webDropin].entries()) {
    checkInterrupted();
    const directory = `WorkingDirectory=${unitPath(join(release, index ? "apps/web" : "apps/api"))}`;
    let text = loginPolicy ? `[Unit]\nDescription=${services[index]} (${target.slice(0, 8)}) on localhost\n[Service]\n${directory}\n`
      : (await readFile(file, "utf8")).replace(/^WorkingDirectory=.*$/m, directory);
    if (!text.endsWith("\n")) text += "\n";
    text += `EnvironmentFile=${unitPath(runtimeFiles[index])}\n`;
    await writeDropin(file, text, (await lstat(file)).mode & 0o777);
    checkInterrupted();
  }
  await writeDropin(reviewDropin, reviewLines.join("\n"), 0o644);
  checkInterrupted();
  if (migrateHash) {
    const again = createHash("sha256").update(await readFile(reviewMigrate)).digest("hex");
    if (again !== migrateHash) throw new Error("review_baseline_changed");
  }
  await command("reload", "systemctl", ["--user", "daemon-reload"]);
  const plans = [
    watchUnit("core5-api", /core5 api listening/),
    watchUnit("core5-web", /Ready in/),
    watchUnit("core5-review-ui", /Ready in/),
  ];
  const timeout = new Promise((_, reject) => {
    startupTimer = setTimeout(() => reject(new Error("startup_timeout")), 120_000);
  });
  const readyAll = Promise.all(plans.map(plan => plan.ready));
  await Promise.all([Promise.race([readyAll, timeout]),
    Promise.all(plans.map(plan => plan.spawned)).then(() =>
      command("restart", "systemctl", ["--user", "restart", "core5-api", "core5-web", "core5-review-ui"]))]);
  clearTimeout(startupTimer);
  await stopWatchers();
  await verifyRuntime(runtimeValues,
    services.map((_, index) => join(release, index ? "apps/web" : "apps/api")),
    `${node}\n${reviewCommand.join(" ")}`, releaseContracts.target, expectedDatabase);
  checkInterrupted();
  changed = false;
  published = true;
  process.stdout.write(`CRM_REVIEW_UI_LIVE release=app-${target.slice(0, 8)} rollback=app-${baseline.slice(0, 8)} review=127.0.0.1:4174 backup=${dumpPath}\n`);
}

try {
  await main();
} catch (error) {
  const failedStage = stage;
  const safeReason = /^(production_https_origins_required|owner_enrollment_required|new_bcrypt_enrollment_required|legacy_auth_state_must_be_preserved|environment_value_rejected|source_pin_mismatch|target_sha_required|target_marker_missing|target_not_descendant|target_not_merged|sql_delta_refused|baseline_changed|dropin_changed|review_baseline_changed|review_config_missing|immutable_release_exists|private_file_required|database_profile_invalid|empty_dump|startup_timeout|startup_watch_ended|health_not_200|web_origin_not_ready|origin_rejection_failed|candidate_api_not_401|legacy_review_not_ready|runtime_process_unavailable|runtime_environment_mismatch|runtime_working_directory_mismatch|runtime_execution_mismatch|runtime_manifest_invalid|runtime_page_prerendered|path_whitespace_rejected|node22_required|[a-z0-9_]+_exit_(\d+|null))$/;
  const reason = interruptedSignal ? `interrupted_${interruptedSignal}`
    : typeof error?.message === "string" && (safeReason.test(error.message)
      || ["identity_not_ready", "runtime_database_identity_mismatch"].includes(error.message))
      ? error.message : "private_input_or_io_rejected";
  rollingBack = true;
  clearTimeout(startupTimer);
  await stopChildren();
  try { await rollback(); }
  catch { try { await markRollbackFailed(); } catch { process.stderr.write("ROLLBACK_INCOMPLETE operator_action_required\nCRM_ROLLBACK_FAILED operator_action_required\n"); } }
  process.stderr.write(`CRM_DEPLOY_REFUSED_OR_FAILED stage=${failedStage} reason=${reason}\n`);
  process.exitCode = interruptedSignal === "SIGHUP" ? 129 : interruptedSignal === "SIGINT" ? 130 : interruptedSignal === "SIGTERM" ? 143 : 1;
} finally {
  clearTimeout(startupTimer);
  await stopChildren();
  for (const cleanup of [
    async () => {
      if (!restoreContainer) return;
      const existing = (await command("restore_cleanup_exists", "docker",
        ["container", "ls", "--all", "--filter", `name=^/${restoreContainer}$`, "--format", "{{.Names}}"])).toString().trim();
      if (existing === restoreContainer) {
        await command("restore_cleanup", "docker", ["rm", "--force", "--volumes", restoreContainer]);
      }
    },
    async () => { if (scratch) await rm(scratch, { recursive: true }); },
    async () => { if (createdRelease && !published && !changed && !rollbackFailed) await rm(release, { recursive: true }); },
  ]) {
    try { await cleanup(); }
    catch {
      process.stderr.write("CRM_CLEANUP_FAILED operator_action_required\n");
      process.exitCode ||= 1;
    }
  }
  process.off("SIGINT", onSigint);
  process.off("SIGTERM", onSigterm);
  process.off("SIGHUP", onSighup);
}
NODE

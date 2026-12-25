import { describe, expect, it, vi } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { withDeployment as runDeployment, readJson, readText, exists } from "./fixtures/deployment.mjs";

// Each case runs the real deployment script in several processes; five seconds is not a bound on a busy host.
vi.setConfig({ testTimeout: 120_000 });

const withDeployment = (options, inspect) => runDeployment({
  script: "deploy/crm-deploy-review-ui.sh",
  target: "f1fde1cf73c013a17e606b98c0076ae289af8740",
  units: ["core5-api", "core5-web", "core5-review-ui"], ...options,
}, inspect);

function restored(result) {
  for (const [index, unit] of result.units.entries()) {
    if (unit === "core5-review-ui") {
      expect(exists(result.dropins[index])).toBe(false);
      continue;
    }
    expect(readText(result.dropins[index])).toBe(result.originals[unit]);
    expect(statSync(result.dropins[index]).mode & 0o777).toBe(0o640);
  }
  expect(readText(result.humanEnv)).toBe(result.humanBefore);
  expect(readText(result.newAuth)).toBe(result.ownerBefore);
}

// Each case runs a full modeled deployment; on a loaded CI runner that passes the 5s default.
describe("native owner login deployment", { timeout: 20_000 }, () => {
  it("enables both web entry points without sending the owner ID to web services", async () => {
    await withDeployment({ nativeLogin: true }, result => {
      expect(result.code, result.stderr).toBe(0);
      expect(result.approvalLockEvents).toEqual(["approval_verified_before_flock", "flock"]);
      const api = result.configuration("core5-api").environment;
      expect(api.CWOS_V2_OPERATOR_LOGIN_EMAIL).toBe("owner@example.test");
      expect(api.CWOS_V2_OPERATOR_AUTH_STATE_PATH).toBe(result.newAuth);
      expect(api.CWOS_V2_VIEWER_PRINCIPAL_ID).toBe("viewer");
      for (const file of result.dropins) {
        expect(readText(file)).toMatch(/^WorkingDirectory=\//m);
        expect(readText(file)).toMatch(/^EnvironmentFile=\//m);
      }
      for (const name of ["core5-web", "core5-review-ui"]) {
        const web = result.configuration(name);
        expect(web.cwd).toBe(join(result.release, "apps/web"));
        expect(web.environment.CRM_EMAIL_LOGIN).toBe("1");
        expect(web.environment.CWOS_V2_OPERATOR_LOGIN_EMAIL).toBeUndefined();
      }
    });
  });
  it("rejects a release that is not merged to master before touching services or backups", async () => {
    await withDeployment({ nativeLogin: true, unmergedTarget: true }, result => {
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("target_not_merged");
      expect(result.events.some(e => e.name === "systemctl" || e.name === "docker")).toBe(false);
    });
  });
  it.each([{ ownerApproval: "missing" }, { wrongDecision: true }, { decision: "100", approvedDecision: "93" }])("requires approval for this change before lock %j", async options => {
    await withDeployment({ nativeLogin: true, ...options }, result => {
      expect(result.code).toBe(1);
      expect(result.approvalRecorded).toBe(false);
      expect(result.lockCreated).toBe(false);
    });
  });
  it("accepts a later native release under its own approved decision", async () => {
    await withDeployment({ nativeLogin: true, decision: "100", stopAtLock: true }, result => {
      expect(result.approvalRecorded).toBe(true);
      expect(result.lockCreated).toBe(true);
    });
  });
  it("refuses a public owner login policy before backup", async () => {
    await withDeployment({ nativeLogin: true, publicPolicy: true }, result => {
      expect(result.stderr).toContain("private_file_required");
      expect(result.events.some(e => e.name === "docker")).toBe(false);
    });
  });
  it.each(["4313", "4174"])("restores the native login on all services if email is missing on %s", async missingEmailPort => {
    await withDeployment({ nativeLogin: true, missingEmailPort }, result => {
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("CRM_ROLLBACK_OK release=app-f9aa0a42");
      expect(result.stderr).toContain("web_origin_not_ready");
      for (const [i, name] of result.units.entries()) {
        expect(readText(result.dropins[i])).toBe(result.originals[name]);
        expect(result.configuration(name).environment.CRM_EMAIL_LOGIN).toBeUndefined();
      }
      expect(readText(result.newAuth)).toBe(result.ownerBefore);
    });
  });
});

describe("PR65 deployment runtime regressions", { timeout: 20_000 }, () => {
  it.each(["missing", "denied", "wrongUser", "negated", "approvalRequest", "directGroupedHeld", "prefixedHold", "wrongNumberPrefix", "delegatedFutureRec", "delegatedEditedAfter", "delegatedWrongThread", "delegatedOtherScope", "delegatedTableNegated", "delegatedRequest", "blanketReview", "fixtureEnvBypass", "missingToken"])(
    "leaves the lock untouched when owner approval fails (%s)",
    async ownerApproval => {
      await withDeployment({ ownerApproval }, result => {
        expect(result.code).toBe(1);
        expect(result.stderr).toContain("reason=operator_approval_required");
        expect(result.approvalLockEvents).toEqual([]);
        expect(result.approvalRecorded).toBe(false);
        expect(result.lockCreated).toBe(false);
      });
    },
  );

  it.each(["direct", "directGrouped", "delegatedValid", "delegatedSameScope"])("attempts the lock only after the shipped owner approval verifier records approval (%s)", async ownerApproval => {
    await withDeployment({ ownerApproval, stopAtLock: true }, result => {
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("reason=deployment_in_progress");
      expect(result.approvalLockEvents).toEqual(["approval_verified_before_flock", "flock"]);
      expect(result.approvalRecorded).toBe(true);
      expect(result.lockCreated).toBe(true);
    });
  });

  it.each([
    { DATABASE_URL: "postgresql://runtime_api@wrong.invalid/fixture" },
    { DATABASE_URL: "postgresql://runtime_api@127.0.0.1:5433/fixture" },
    { DATABASE_URL: "postgresql://runtime_api@127.0.0.1/other" },
    { DATABASE_URL: "postgresql://wrong_role@127.0.0.1/fixture" },
    { ADMIN_DATABASE_URL: "postgresql://admin@wrong.invalid/fixture" },
    { ADMIN_DATABASE_URL: "postgresql://wrong_admin@127.0.0.1/fixture" },
    { WORKSPACE_ID: "wrong-workspace" },
    { CWOS_V2_OPERATOR_WORKSPACE_ID: "wrong-workspace" },
  ])("rolls back mismatched API database identity: %j", async deployDatabaseEnvironment => {
    await withDeployment({ deployDatabaseEnvironment }, result => {
      expect(result.code).toBe(1);
      expect(result.stdout).not.toContain("CRM_REVIEW_UI_LIVE");
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      expect(exists(result.release)).toBe(false);
      restored(result);
    });
  });

  it.each([
    { DATABASE_URL: "postgresql://runtime_api@wrong.invalid/fixture" },
    { DATABASE_URL: "postgresql://runtime_api@127.0.0.1/fixture?host=wrong.invalid" },
    { DATABASE_URL: "postgresql://admin@127.0.0.1/fixture" },
    { WORKSPACE_ID: "wrong-workspace" },
  ])("rejects inconsistent configured database identity before backup: %j", async databaseBinding => {
    await withDeployment({ databaseBinding }, result => {
      expect(result.code).toBe(1);
      expect(result.events.some(event => event.backupIdentity)).toBe(false);
      expect(result.events.some(event => event.args.includes("daemon-reload"))).toBe(false);
      restored(result);
    });
  });

  it("retains recovery files when restored API database identity mismatches", async () => {
    await withDeployment({ failReload: true, rollbackDatabaseEnvironment: { WORKSPACE_ID: "wrong-workspace" } }, result => {
      expect(result.stderr).toContain("ROLLBACK_INCOMPLETE");
      expect(result.stderr).not.toContain("CRM_ROLLBACK_OK");
      expect(exists(result.release)).toBe(true);
      restored(result);
    });
  });

  it("normalizes database identity without comparing passwords or default-port spelling", async () => {
    await withDeployment({ deployDatabaseEnvironment: { DATABASE_URL: "postgresql://runtime_api:changed-password@127.0.0.1/fixture" } }, result => {
      expect(result.code, result.stderr).toBe(0);
      expect(result.events.find(event => event.backupIdentity).backupIdentity)
        .toEqual({ host: "127.0.0.1", port: "5432", dbname: "fixture", role: "admin" });
      expect(result.stdout + result.stderr).not.toContain("changed-password");
    });
  });

  it.each(["unreachable", "untrusted", "hostname", "not-ready", "wrong-body", "invalid-json", "redirect"])(
    "rejects identity HTTPS failure before switching: %s", async identityFailure => {
      await withDeployment({ realIdentity: true, identityFailure }, result => {
        expect(result.code).toBe(1);
        expect(result.stdout).not.toContain("CRM_REVIEW_UI_LIVE");
        expect(result.events.some(event => event.args.includes("daemon-reload"))).toBe(false);
        expect(result.events.some(event => event.realIdentity)).toBe(true);
        expect(exists(result.release)).toBe(false);
        restored(result);
      });
    });

  it("verifies identity HTTPS health and readiness without credentials", async () => {
    await withDeployment({ realIdentity: true }, result => {
      expect(result.code, result.stderr).toBe(0);
      const responses = result.events.filter(event => event.realIdentity);
      expect(responses).toHaveLength(2);
      expect(responses.every(event => event.realIdentity.code === 0
        && event.realIdentity.requests.length === 1 && !event.realIdentity.requests[0].credentialSent)).toBe(true);
      expect(responses.map(event => event.realIdentity.requests[0].path).sort()).toEqual(["/health", "/ready"]);
    });
  });

  it("cleanup permits retry after restore fails before container creation", async () => {
    await withDeployment({ restoreNotCreated: true, retryAfterFailure: true }, result => {
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("backup_restore_exit_29");
      expect(result.stderr).not.toContain("CRM_CLEANUP_FAILED");
      expect(result.retry.code, result.retry.stderr).toBe(0);
      expect(result.retry.stdout).toContain("CRM_REVIEW_UI_LIVE");
      expect(readdirSync(join(result.root, "state")).filter(name => name.startsWith(".prepare-"))).toEqual([]);
      expect(result.liveOwnedProcesses).toBe(0);
    });
  }, 15_000);

  it.each([
    { badRestore: true, cleanupContainerFailure: true },
    { badRestore: true, cleanupListFailure: true },
    { badRestore: true, cleanupScratchFailure: true },
  ])("cleanup continues independent removals after failure: %j", async options => {
    await withDeployment(options, result => {
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("CRM_CLEANUP_FAILED");
      expect(exists(result.release)).toBe(false);
      expect(readdirSync(join(result.root, "state")).filter(name => name.startsWith(".prepare-")))
        .toHaveLength(options.cleanupScratchFailure ? 1 : 0);
      expect(result.liveOwnedProcesses).toBe(0);
      restored(result);
    });
  });

  for (const atomicPhase of ["forward", "rollback"]) {
    it.each(["partial-write", "before-rename", "after-rename"])(`atomic drop-in remains complete on ${atomicPhase} crash at %s`, async atomicCrash => {
      await withDeployment({ atomicCrash, atomicPhase, failReload: atomicPhase === "rollback" }, result => {
        expect(result.signal).toBe("SIGKILL");
        const receipt = readJson(join(result.root, "atomic-receipt.json"));
        expect(readText(result.dropins[0])).toBe(atomicCrash === "after-rename" ? receipt.next : receipt.before);
        expect(statSync(result.dropins[0]).mode & 0o777).toBe(receipt.beforeMode);
        expect(dirname(receipt.path)).toBe(dirname(result.dropins[0]));
        expect(result.stdout).not.toContain("CRM_REVIEW_UI_LIVE");
        expect(exists(result.release)).toBe(true);
      });
    });
  }

  it("atomic drop-in publication covers every forward and restored file", async () => {
    await withDeployment({ failReload: true }, result => {
      const renames = result.events.filter(event => event.name === "rename");
      expect(renames).toHaveLength(5);
      expect(renames.every(event => dirname(event.source) === dirname(event.destination) && event.complete)).toBe(true);
      for (const destination of result.dropins.slice(0, 2)) {
        expect(renames.filter(event => event.destination === destination)).toHaveLength(2);
      }
      expect(renames.find(event => event.destination === result.dropins[2]).mode).toBe(0o644);
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      restored(result);
    });
  });

  it.each([4312, 4313, 4174])("rejects target candidate authentication failure on %s", async port => {
    await withDeployment({ deployBoundaryFailure: `http://127.0.0.1:${port}/api/cwos/v2/mail-candidate-review` }, result => {
      expect(result.stdout).not.toContain("CRM_REVIEW_UI_LIVE");
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      expect(exists(result.release)).toBe(false);
      restored(result);
    });
  });

  it.each([4313, 4174])("rejects target foreign Origin boundary failure on %s", async port => {
    await withDeployment({ deployForeignOriginUrl: `http://127.0.0.1:${port}/api/self-entry` }, result => {
      expect(result.stdout).not.toContain("CRM_REVIEW_UI_LIVE");
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      expect(exists(result.release)).toBe(false);
      restored(result);
    });
  });

  it.each([4313, 4174])("requires target self-entry input validation on %s", async port => {
    await withDeployment({ deployBoundaryFailure: `http://127.0.0.1:${port}/api/self-entry` }, result => {
      expect(result.code).toBe(1);
      expect(result.stdout).not.toContain("CRM_REVIEW_UI_LIVE");
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      restored(result);
    });
  });

  it("recovers through historical HTTP contracts without new login endpoints", async () => {
    await withDeployment({ failReload: true, legacyHttp: true }, result => {
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      const http = result.events.filter(event => event.realHttp);
      expect(http.map(event => event.args.at(-1)).sort()).toEqual(["http://127.0.0.1:4174/", "http://127.0.0.1:4313/"]);
      const web = http.find(event => event.args.at(-1).includes(":4313/")).realHttp;
      expect(web.missingRoutes.map(route => route.status)).toEqual([404, 404]);
      const review = http.find(event => event.args.at(-1).includes(":4174/")).realHttp;
      expect(review.output).toContain("Core5 review access key required.\n401");
      expect(review.headers).toContain('WWW-Authenticate: Basic realm="Core5 review"');
      expect(result.events.filter(event => event.rollback && event.name === "curl")
        .every(event => !event.args.at(-1).endsWith("/login") && !event.args.at(-1).includes("/api/self-entry"))).toBe(true);
      expect(result.liveOwnedProcesses).toBe(0);
      expect(exists(result.release)).toBe(false);
      restored(result);
    });
  }, 20_000);

  it.each([{ legacyBadWeb: true }, { legacyBadReview: true }])("retains artifacts for failed historical HTTP contract: %j", async options => {
    await withDeployment({ failReload: true, legacyHttp: true, ...options }, result => {
      expect(result.stderr).toContain("ROLLBACK_INCOMPLETE");
      expect(result.stderr).not.toContain("CRM_ROLLBACK_OK");
      expect(exists(result.release)).toBe(true);
      expect(result.events.some(event => event.realHttp)).toBe(true);
      restored(result);
    });
  }, 20_000);

  it.each(["/", "/work", "/pilot", "/approvals", "/monitor", "/v2"])("refuses a build with frozen runtime route %s", async staticRoute => {
    await withDeployment({ staticRoute }, result => {
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("runtime_page_prerendered");
      expect(result.events.some(event => event.args.includes("daemon-reload"))).toBe(false);
      expect(exists(result.release)).toBe(false);
      restored(result);
    });
  });

  it("preserves explicit public build settings without exposing operational secrets", async () => {
    await withDeployment({ publicApiBase: "https://build-api.invalid" }, result => {
      expect(result.code, result.stderr).toBe(0);
      const build = result.events.filter(event => event.build);
      expect(build.every(event => event.publicApiBase === "https://build-api.invalid")).toBe(true);
      expect(build.every(event => event.exposed.length === 0)).toBe(true);
    });
  });

  it("uses the approved corrected source target", async () => {
    await withDeployment({ target: "2".repeat(40) }, result => {
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toContain("release=app-22222222");
      expect(result.configuration("core5-api").cwd).toBe(join(result.release, "apps/api"));
    });
  });

  it("rejects catalog-readable data that fails restoration before target execution", async () => {
    await withDeployment({ badRestore: true }, result => {
      expect(exists(join(result.root, "catalog.json"))).toBe(true);
      expect(result.code).toBe(1);
      expect(result.stdout).not.toContain("CRM_BACKUP_OK");
      expect(result.events.some(event => event.name === "pnpm")).toBe(false);
      expect(result.events.some(event => event.args.includes("daemon-reload"))).toBe(false);
      expect(exists(join(result.root, "restore-container-removed"))).toBe(true);
      expect(exists(result.release)).toBe(false);
      restored(result);
    });
  });

  it("removes the temporary restore container after interruption", async () => {
    await withDeployment({ signal: "SIGHUP", signalAt: "restore" }, result => {
      expect(result.code).toBe(129);
      expect(result.stdout).not.toContain("CRM_BACKUP_OK");
      expect(result.events.some(event => event.name === "pnpm")).toBe(false);
      expect(readText(join(result.root, "restore-container-removed")))
        .toBe(readText(join(result.root, "restore-container")));
      expect(result.liveOwnedProcesses).toBe(0);
      expect(exists(result.release)).toBe(false);
      restored(result);
    });
  });

  it("waits for restored 4313 root before accepting rollback", async () => {
    await withDeployment({ failReload: true, coldRollbackUrls: ["http://127.0.0.1:4313/"] }, result => {
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      const response = result.events.find(event => event.realHttp);
      expect(response?.realHttp.refused).toBe(true);
      expect(response?.realHttp.output).toBe("<!doctype html><title>e91 fixture</title>\n200");
      expect(response?.realHttp.requests).toEqual(["/"]);
      expect(exists(result.release)).toBe(false);
      restored(result);
    });
  }, 20_000);

  it.each([
    { rollbackHttpFailure: "http://127.0.0.1:4313/" },
    { rollbackUnavailableUrl: "http://127.0.0.1:4313/" },
  ])("preserves artifacts when the restored web surface fails: %j", async options => {
    await withDeployment({ failReload: true, ...options }, result => {
      expect(result.stderr).toContain("ROLLBACK_INCOMPLETE");
      expect(result.stderr).not.toContain("CRM_ROLLBACK_OK");
      expect(exists(result.release)).toBe(true);
      restored(result);
    });
  });

  it("rejects forward 4313 failure and checks the restored web surface", async () => {
    await withDeployment({ deployHttpFailure: "http://127.0.0.1:4313/login" }, result => {
      expect(result.code).toBe(1);
      expect(result.stdout).not.toContain("CRM_REVIEW_UI_LIVE");
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      expect(result.events.some(event => event.rollback
        && event.args.at(-1) === "http://127.0.0.1:4313/")).toBe(true);
      restored(result);
    });
  });

  it("waits for restored 4174 Basic challenge before accepting rollback", async () => {
    await withDeployment({ failReload: true, coldRollbackUrls: ["http://127.0.0.1:4174/"] }, result => {
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      const response = result.events.find(event => event.realHttp);
      expect(response?.realHttp.refused).toBe(true);
      expect(response?.realHttp.output).toContain("Core5 review access key required.\n401");
      expect(response?.realHttp.requests).toEqual(["/"]);
      expect(exists(result.release)).toBe(false);
      restored(result);
    });
  }, 20_000);

  it.each([
    { rollbackHttpFailure: "http://127.0.0.1:4174/" },
    { rollbackUnavailableUrl: "http://127.0.0.1:4174/" },
  ])("preserves artifacts when the restored web surface fails: %j", async options => {
    await withDeployment({ failReload: true, ...options }, result => {
      expect(result.stderr).toContain("ROLLBACK_INCOMPLETE");
      expect(result.stderr).not.toContain("CRM_ROLLBACK_OK");
      expect(exists(result.release)).toBe(true);
      restored(result);
    });
  });

  it("rejects forward 4174 failure and checks the restored web surface", async () => {
    await withDeployment({ deployHttpFailure: "http://127.0.0.1:4174/login" }, result => {
      expect(result.code).toBe(1);
      expect(result.stdout).not.toContain("CRM_REVIEW_UI_LIVE");
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      expect(result.events.some(event => event.rollback
        && event.args.at(-1) === "http://127.0.0.1:4174/")).toBe(true);
      restored(result);
    });
  });


  it.each(["core5-api", "core5-web", "core5-review-ui"])("does not publish when only %s is dead", async deadUnit => {
    await withDeployment({ deadUnit, deadPhase: "deploy" }, result => {
      expect(result.code).not.toBe(0);
      expect(result.stdout).not.toContain("CRM_REVIEW_UI_LIVE");
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      restored(result);
    });
  });

  it.each(["core5-api", "core5-web", "core5-review-ui"])("retains recovery files when %s alone fails rollback", async deadUnit => {
    await withDeployment({ deadUnit, deadPhase: "rollback", failReload: true }, result => {
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("CRM_ROLLBACK_FAILED");
      expect(result.stderr).toContain("ROLLBACK_INCOMPLETE");
      expect(result.stderr).not.toContain("CRM_ROLLBACK_OK");
      expect(exists(result.release)).toBe(true);
      restored(result);
    });
  });

  for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) {
    for (const signalAt of ["write", "restart"]) {
      it(`finishes rollback for ${signal} at ${signalAt}, including repeated interruption`, async () => {
        await withDeployment({ signal, signalAt, repeatSignal: true }, result => {
          expect(result.signal).toBeNull();
          expect(result.code).toBe({ SIGHUP: 129, SIGINT: 130, SIGTERM: 143 }[signal]);
          expect(result.liveOwnedProcesses).toBe(0);
          expect(result.stderr).toContain("CRM_ROLLBACK_OK");
          expect(result.stdout).not.toContain("CRM_REVIEW_UI_LIVE");
          expect(exists(join(result.root, "rollback-signal-sent"))).toBe(true);
          if (signalAt === "restart") expect(exists(join(result.root, "interrupted-child-closed"))).toBe(true);
          expect(exists(result.release)).toBe(false);
          restored(result);
        });
      });
    }
  }

  it("applies private EnvironmentFiles and verifies restarted auth without changing human env", async () => {
    await withDeployment({}, result => {
      expect(result.code, result.stderr).toBe(0);
      expect(result.usage.nodeMajor).toBe(22);
      expect(result.state.units["core5-api"].environment.CWOS_V2_OPERATOR_AUTH_STATE_PATH).toBe(result.newAuth);
      expect(result.state.units["core5-web"].environment.CRM_WEB_ORIGIN).toBe("https://web.invalid");
      expect(result.state.units["core5-review-ui"].environment.CRM_WEB_ORIGIN).toBe("https://review.invalid");
      expect(result.state.units["core5-review-ui"].environment.CRM_REVIEW_UI).toBe("1");
      expect(result.configuration("core5-review-ui").exec.includes(join(result.release, "apps/web/node_modules/next/dist/bin/next"))).toBe(true);
      expect(statSync(result.configuration("core5-review-ui").envFiles.at(-1)).mode & 0o777).toBe(0o600);
      const overlay = result.configuration("core5-api").envFiles.at(-1);
      expect(overlay).not.toBe(result.humanEnv);
      expect(statSync(overlay).mode & 0o777).toBe(0o600);
      expect(result.events.filter(event => event.args.includes("is-active")).every(event =>
        event.args.filter(arg => arg.startsWith("core5-")).length === 1)).toBe(true);
      expect(result.events.some(event => event.args.includes("--property=MainPID"))).toBe(true);
      expect(readText(result.humanEnv)).toBe(result.humanBefore);
      expect(readText(result.newAuth)).toBe(result.ownerBefore);
    });
  });

  it.each([false, true])("handles missing final newlines with rollback=%s", async failReload => {
    await withDeployment({ noFinalNewline: true, failReload }, result => {
      if (failReload) {
        expect(result.code).not.toBe(0);
        expect(result.stderr).toContain("CRM_ROLLBACK_OK");
        restored(result);
      } else {
        expect(result.code, result.stderr).toBe(0);
        expect(result.state.units["core5-api"].environment.CWOS_V2_OPERATOR_AUTH_STATE_PATH).toBe(result.newAuth);
        expect(result.state.units["core5-web"].environment.CRM_WEB_ORIGIN).toBe("https://web.invalid");
      }
    });
  });

  it.each([false, true])("excludes concurrent writers through cleanup with rollback=%s", async failReload => {
    await withDeployment({ contend: true, failReload, contenderTarget: "2".repeat(40) }, result => {
      expect(result.lockHeld).toBe(true);
      expect(result.contender.code).toBe(1);
      expect(result.contender.stderr).toContain("reason=deployment_in_progress");
      expect(result.events.filter(event => event.contender)).toHaveLength(0);
      expect(result.lockReleased).toBe(true);
      expect(result.liveOwnedProcesses).toBe(0);
      if (failReload) {
        expect(result.stderr).toContain("CRM_ROLLBACK_OK");
        restored(result);
      } else expect(result.code, result.stderr).toBe(0);
    });
  });

  it.each([{ sourceMismatch: true }, { sqlDelta: true }, { sourceUnrelated: true }])("preserves source guards with modeled Git: %j", async options => {
    await withDeployment(options, result => {
      expect(result.code).not.toBe(0);
      expect(result.events.some(event => event.name === "systemctl")).toBe(false);
      expect(exists(result.release)).toBe(false);
      restored(result);
    });
  });

  it("rolls back when a healthy process still received the legacy auth path", async () => {
    await withDeployment({ staleAuth: true }, result => {
      expect(result.code).not.toBe(0);
      expect(result.stdout).not.toContain("CRM_REVIEW_UI_LIVE");
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      expect(result.state.units["core5-api"].environment.CWOS_V2_OPERATOR_AUTH_STATE_PATH).toBe(result.oldAuth);
      restored(result);
    });
  }, 15_000);

  it("rolls back when the review process keeps the old origin despite healthy probes", async () => {
    await withDeployment({ staleReview: true }, result => {
      expect(result.code).not.toBe(0);
      expect(result.stdout).not.toContain("CRM_REVIEW_UI_LIVE");
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      expect(result.state.units["core5-review-ui"].environment.CRM_WEB_ORIGIN).toBe("https://old.invalid");
      restored(result);
    });
  }, 15_000);

  it.each(["quoted public first", "unquoted", "secret first"])("does not copy mixed Environment secrets: %s", async shape => {
    const secret = "fixture-only-private-value";
    const publicValues = "API_BASE_URL=http://127.0.0.1:4999 OPERATOR_PRINCIPAL_ID=fixture";
    const assignments = shape === "secret first"
      ? [`AUTH_API_KEY=${secret}`, ...publicValues.split(" ")]
      : [...publicValues.split(" "), `AUTH_API_KEY=${secret}`];
    const webEnvironment = "Environment=" + assignments.map(value => shape === "unquoted" ? value : JSON.stringify(value)).join(" ");
    await withDeployment({ webEnvironment }, result => {
      expect(result.code, result.stderr).toBe(0);
      const review = result.state.units["core5-review-ui"].environment;
      expect(readText(result.dropins[2]).includes(secret)).toBe(false);
      expect(Object.hasOwn(review, "AUTH_API_KEY")).toBe(false);
      expect(review.API_BASE_URL === "http://127.0.0.1:4999").toBe(true);
      expect(review.OPERATOR_PRINCIPAL_ID).toBe("fixture");
      expect(statSync(result.dropins[2]).mode & 0o777).toBe(0o644);
      expect(readText(result.humanEnv)).toBe(result.humanBefore);
      expect(readText(result.newAuth)).toBe(result.ownerBefore);
    });
  });

  it("streams a 256 MiB dump with exact catalog input and bounded RSS", async () => {
    const bytes = 256 * 1024 * 1024;
    await withDeployment({ dumpBytes: bytes }, result => {
      expect(result.code, result.stderr).toBe(0);
      expect(readJson(join(result.root, "catalog.json"))).toEqual({ bytes, sha256: result.expectedHash });
      expect(result.stdout).toContain(`CRM_BACKUP_OK bytes=${bytes} sha256=${result.expectedHash}`);
      console.info(`DUMP_MEMORY bytes=${bytes} maxRSSKiB=${result.usage.maxRSS}`);
      expect(result.usage.maxRSS).toBeLessThan(192 * 1024);
    });
  }, 30_000);

  it("rejects a later legacy review ExecStart despite correct cwd and environment", async () => {
    await withDeployment({ lateExec: true }, result => {
      expect(result.code).not.toBe(0);
      expect(result.stdout).not.toContain("CRM_REVIEW_UI_LIVE");
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      restored(result);
    });
  }, 15_000);

  it("kills a TERM-ignoring process group before completing rollback", async () => {
    await withDeployment({ signal: "SIGHUP", signalAt: "restart", stubborn: true, deadlineMs: 15_000 }, result => {
      expect(result.code).toBe(129);
      expect(result.signal).toBeNull();
      expect(exists(join(result.root, "parent-ignored-term"))).toBe(true);
      expect(exists(join(result.root, "descendant-ignored-term"))).toBe(true);
      expect(result.childExits.some(exit => exit.signal === "SIGKILL")).toBe(true);
      expect(result.liveOwnedProcesses).toBe(0);
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      restored(result);
    });
  }, 25_000);

  it.each(["SIGHUP", "SIGTERM"])("kills detached-stdio descendants after their leader exits on %s", async signal => {
    await withDeployment({ signal, signalAt: "restart", leaderExitsFirst: true, deadlineMs: 15_000 }, result => {
      expect(result.code).toBe(signal === "SIGHUP" ? 129 : 143);
      expect(result.signal).toBeNull();
      expect(exists(join(result.root, "leader-exited-first"))).toBe(true);
      expect(exists(join(result.root, "descendant-ignored-term"))).toBe(true);
      expect(result.liveOwnedProcesses).toBe(0);
      const leader = Number(readText(join(result.root, "leader-exited-first")));
      const signals = readdirSync(result.root).filter(name => name.startsWith("kill-"))
        .map(name => readJson(join(result.root, name))).filter(event => event.pid === -leader);
      expect(signals.some(event => event.signal === "SIGKILL")).toBe(true);
      const term = signals.find(event => event.signal === "SIGTERM");
      const kill = signals.find(event => event.signal === "SIGKILL");
      expect(kill.at - term.at).toBeGreaterThanOrEqual(4_900);
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      restored(result);
    });
  }, 25_000);

  it("retains recovery files when restored review execution mismatches", async () => {
    await withDeployment({ failReload: true, rollbackExec: true }, result => {
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("ROLLBACK_INCOMPLETE");
      expect(result.stderr).not.toContain("CRM_ROLLBACK_OK");
      expect(exists(result.release)).toBe(true);
      expect(exists(join(result.root, "state/backups"))).toBe(true);
      restored(result);
    });
  });

  it("waits through real connection refusal before accepting cold rollback", async () => {
    await withDeployment({ failReload: true, coldRollback: true }, result => {
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("CRM_ROLLBACK_OK");
      expect(result.stderr).not.toContain("ROLLBACK_INCOMPLETE");
      const http = result.events.filter(event => event.realHttp).map(event => event.realHttp);
      expect(http).toHaveLength(2);
      expect(http.every(event => event.refused && event.code === 0 && event.output === "{}\n200")).toBe(true);
      expect(http.flatMap(event => event.requests).sort()).toEqual(["/health", "/ready"]);
      expect(exists(result.release)).toBe(false);
      expect(result.liveOwnedProcesses).toBe(0);
      restored(result);
    });
  }, 20_000);

  it.each(["core5-api", "core5-web", "core5-review-ui"])("rejects restored %s environment despite cold HTTP recovery", async rollbackEnvironmentUnit => {
    await withDeployment({ failReload: true, coldRollback: true, rollbackEnvironmentUnit }, result => {
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("ROLLBACK_INCOMPLETE");
      expect(result.stderr).not.toContain("CRM_ROLLBACK_OK");
      expect(result.events.filter(event => event.realHttp)).toHaveLength(2);
      expect(exists(result.release)).toBe(true);
      expect(exists(join(result.root, "state/backups"))).toBe(true);
      expect(result.liveOwnedProcesses).toBe(0);
      restored(result);
    });
  }, 20_000);

  it.each(["/health", "/ready"])("retains recovery artifacts when rollback %s is 503", async rollbackHttpFailure => {
    await withDeployment({ failReload: true, rollbackHttpFailure }, result => {
      expect(result.stderr).toContain("CRM_ROLLBACK_FAILED");
      expect(result.stderr).toContain("ROLLBACK_INCOMPLETE");
      expect(result.stderr).not.toContain("CRM_ROLLBACK_OK");
      expect(exists(result.release)).toBe(true);
      expect(exists(join(result.root, "state/backups"))).toBe(true);
      restored(result);
    });
  });

  for (const mismatch of ["lateCwdUnit", "staleCwdUnit"]) {
    it.each(["core5-api", "core5-web", "core5-review-ui"])(`rejects ${mismatch} for %s despite healthy environment`, async unit => {
      await withDeployment({ [mismatch]: unit }, result => {
        expect(result.code).not.toBe(0);
        expect(result.stdout).not.toContain("CRM_REVIEW_UI_LIVE");
        expect(result.stderr).toContain("CRM_ROLLBACK_OK");
        restored(result);
      });
    });
  }

  it("retains recovery artifacts if the rollback process remains in the new directory", async () => {
    await withDeployment({ failReload: true, rollbackCwdUnit: "core5-api" }, result => {
      expect(result.stderr).toContain("CRM_ROLLBACK_FAILED");
      expect(result.stderr).toContain("ROLLBACK_INCOMPLETE");
      expect(result.stderr).not.toContain("CRM_ROLLBACK_OK");
      expect(exists(result.release)).toBe(true);
      restored(result);
    });
  });

  it("backs up before target execution and withholds build database credentials", async () => {
    await withDeployment({ mutateDb: true }, result => {
      expect(result.code, result.stderr).toBe(0);
      const target = result.events.filter(event => event.name === "pnpm");
      expect(target.length).toBe(3);
      expect(target.every(event => event.backupValidated)).toBe(true);
      expect(target.filter(event => event.build).every(event => event.exposed.length === 0)).toBe(true);
      expect(readJson(join(result.root, "dump-snapshot.json")).dbVersion).toBe(0);
      expect(result.state.dbVersion).toBe(0);
    });
  });

  it.each(["dotdot", "symlink", "hardlink"])("rejects %s aliases of the preserved auth state", async authAlias => {
    await withDeployment({ authAlias }, result => {
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("legacy_auth_state_must_be_preserved");
      expect(result.events).toHaveLength(0);
      expect(readText(result.oldAuth)).toBe(result.oldBefore);
      restored(result);
    });
  });

  it.each([{ dumpBytes: 0 }, { badCatalog: true }])("refuses an unusable dump before unit changes: %j", async options => {
    await withDeployment(options, result => {
      expect(result.code).not.toBe(0);
      expect(result.events.some(event => event.args.includes("daemon-reload"))).toBe(false);
      expect(exists(result.release)).toBe(false);
      restored(result);
    });
  });
});

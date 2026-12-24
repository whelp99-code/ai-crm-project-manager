import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { FastifyInstance } from "fastify";
import { Pool } from "pg";
import { createApp } from "./app.js";
import { FileOperatorAuthStore, type OperatorAuthStore } from "./operator-auth-store.js";
import { OperatorStepUpService } from "./operator-step-up.js";
import { registerReadonlyListRoutes } from "./readonly-list-routes.js";

export interface OperatingEnv {
  readonly CORE5_API_MODE?: string;
  readonly DATABASE_URL?: string;
  readonly ADMIN_DATABASE_URL?: string;
  readonly MODEL_GATEWAY_DATABASE_URL?: string;
  readonly CORE5_API_PORT?: string;
  readonly WORKSPACE_ID?: string;
  readonly AUTH_API_KEY?: string;
  readonly API_AUTH_TOKEN?: string;
  readonly CWOS_V2_OPERATOR_WORKSPACE_ID?: string;
  readonly CWOS_V2_OPERATOR_PRINCIPAL_ID?: string;
  readonly CWOS_V2_OPERATOR_AUTH_STATE_PATH?: string;
  readonly CWOS_V2_OPERATOR_LOGIN_EMAIL?: string;
  readonly CWOS_V2_VIEWER_AUTH_STATE_PATH?: string;
  readonly CWOS_V2_VIEWER_PRINCIPAL_ID?: string;
  readonly CWOS_V2_OPERATOR_SESSION_SECRET_FILE?: string;
  readonly CWOS_V2_OPERATOR_STEP_UP_VERIFIED?: string;
  readonly CWOS_V2_MAIL_READER_PRINCIPAL_ID?: string;
  readonly CWOS_V2_MAIL_READER_KEY_FILE?: string;
  readonly CWOS_V2_MAIL_READER_ACCOUNT_MASTER_GET?: string;
  readonly CWOS_V2_MAIL_CANDIDATE_WRITER_PRINCIPAL_ID?: string;
  readonly CWOS_V2_MAIL_CANDIDATE_WRITER_KEY_FILE?: string;
  readonly CWOS_V2_MAIL_CANDIDATE_WRITER_SENDER_ACCOUNTS_FILE?: string;
  readonly CWOS_V2_JARVIS_CANDIDATE_READER_PRINCIPAL_ID?: string;
  readonly CWOS_V2_JARVIS_CANDIDATE_READER_KEY_FILE?: string;
  readonly [key: string]: string | undefined;
}

export interface OperatingConfig {
  readonly mode: "human" | "mail-reader" | "mail-candidate-writer" | "jarvis-candidate-reader";
  readonly databaseUrl: string;
  readonly adminDatabaseUrl: string;
  readonly modelGatewayDatabaseUrl: string;
  readonly port: number;
  readonly workspaceId: string;
  readonly apiKey: string;
  readonly principalId: string;
  readonly authStatePath?: string;
  readonly loginEmail?: string;
  readonly viewer?: { readonly principalId: string; readonly authStatePath: string };
  readonly sessionSecret?: string;
  readonly proxySecret?: string;
  readonly mailAccountMasterRead?: true;
  readonly mailSenderAccounts?: ReadonlyMap<string, string>;
}

function required(env: OperatingEnv, name: keyof OperatingEnv): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`[OPS_BOOT_CONFIG_REQUIRED] ${String(name)} is required`);
  return value;
}

function privateFile(path: string, label: string): string {
  if (!isAbsolute(path)) throw new Error(`[OPS_BOOT_PRIVATE_FILE_INVALID] ${label} path must be absolute`);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) {
      throw new Error(`[OPS_BOOT_PRIVATE_FILE_INVALID] ${label} must be a regular, non-symlink private file`);
    }
    return `${stat.dev}:${stat.ino}`;
  } finally {
    closeSync(fd);
  }
}

function privateTextFile(path: string, label: string): string {
  if (!isAbsolute(path)) throw new Error(`[OPS_BOOT_PRIVATE_FILE_INVALID] ${label} path must be absolute`);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) {
      throw new Error(`[OPS_BOOT_PRIVATE_FILE_INVALID] ${label} must be a regular, non-symlink private file`);
    }
    const value = readFileSync(fd, "utf8").trim();
    if (!value) throw new Error(`[OPS_BOOT_PRIVATE_FILE_INVALID] ${label} file is empty`);
    return value;
  } finally {
    closeSync(fd);
  }
}

function senderAccountsFile(path: string): ReadonlyMap<string, string> {
  const invalid = new Error("[OPS_BOOT_SENDER_ACCOUNTS_INVALID] sender accounts must be a JSON object of lowercase domain to account id");
  let value: unknown;
  try { value = JSON.parse(privateTextFile(path, "Mail sender accounts")); } catch (error) {
    if (error instanceof SyntaxError) throw invalid;
    throw error;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid;
  const entries = Object.entries(value);
  if (entries.length === 0 || entries.some(([domain, account]) => !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/u.test(domain)
    || typeof account !== "string" || !account.trim())) throw invalid;
  return new Map(entries as [string, string][]);
}

function rejectInheritedOperatorIdentity(env: OperatingEnv): void {
  const forbidden = Object.keys(env).filter((name) => (
    name === "AUTH_API_KEY" ||
    name === "API_AUTH_TOKEN" ||
    name.startsWith("CWOS_V2_OPERATOR_") || name.startsWith("CWOS_V2_VIEWER_")
  ));
  const inherited = forbidden.filter((name) => env[name]?.trim());
  if (inherited.length) {
    throw new Error(`[OPS_BOOT_READER_OPERATOR_ENV_FORBIDDEN] unset operator environment: ${inherited.join(", ")}`);
  }
}

export function parseOperatingConfig(env: OperatingEnv = process.env): OperatingConfig {
  const mode = required(env, "CORE5_API_MODE");
  if (mode !== "human" && mode !== "mail-reader" && mode !== "mail-candidate-writer" && mode !== "jarvis-candidate-reader") {
    throw new Error("[OPS_BOOT_MODE_INVALID] CORE5_API_MODE must be human, mail-reader, mail-candidate-writer or jarvis-candidate-reader");
  }
  const databaseUrl = required(env, "DATABASE_URL");
  const adminDatabaseUrl = required(env, "ADMIN_DATABASE_URL");
  const modelGatewayDatabaseUrl = required(env, "MODEL_GATEWAY_DATABASE_URL");
  if (databaseUrl === adminDatabaseUrl || databaseUrl === modelGatewayDatabaseUrl || adminDatabaseUrl === modelGatewayDatabaseUrl) {
    throw new Error("[OPS_BOOT_DATABASE_PROFILES_NOT_DISTINCT] all three PostgreSQL profiles must use distinct DSNs");
  }
  const roles = [databaseUrl, adminDatabaseUrl, modelGatewayDatabaseUrl].map(value => {
    let profile: URL;
    let role: string;
    try {
      profile = new URL(value);
      role = decodeURIComponent(profile.username);
    } catch (error) {
      if (error instanceof TypeError || error instanceof URIError) {
        throw new Error("[OPS_BOOT_DATABASE_PROFILE_INVALID] explicit PostgreSQL role profiles required");
      }
      throw error;
    }
    if ((profile.protocol !== "postgres:" && profile.protocol !== "postgresql:") || !role || !profile.pathname.slice(1)
      || profile.searchParams.has("user") || profile.searchParams.has("username")) {
      throw new Error("[OPS_BOOT_DATABASE_PROFILE_INVALID] explicit PostgreSQL role profiles required");
    }
    return role;
  });
  if (new Set(roles).size !== 3) {
    throw new Error("[OPS_BOOT_DATABASE_ROLES_NOT_DISTINCT] API, admin and model gateway roles must differ");
  }
  const portText = mode === "mail-candidate-writer" || mode === "jarvis-candidate-reader" ? required(env, "CORE5_API_PORT")
    : env.CORE5_API_PORT?.trim() || "4312";
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("[OPS_BOOT_PORT_INVALID] CORE5_API_PORT must be an integer from 1 to 65535");
  }
  const workspaceId = required(env, "WORKSPACE_ID");

  if (mode === "human") {
    if (env.CWOS_V2_OPERATOR_STEP_UP_VERIFIED?.trim() === "1") {
      throw new Error("[OPS_BOOT_STEP_UP_ENV_FORBIDDEN] production step-up must be proven per request");
    }
    const apiKey = required(env, "AUTH_API_KEY");
    const operatorWorkspaceId = required(env, "CWOS_V2_OPERATOR_WORKSPACE_ID");
    if (operatorWorkspaceId !== workspaceId) {
      throw new Error("[OPS_BOOT_HUMAN_WORKSPACE_MISMATCH] WORKSPACE_ID must match the operator workspace");
    }
    const principalId = required(env, "CWOS_V2_OPERATOR_PRINCIPAL_ID");
    const authStatePath = required(env, "CWOS_V2_OPERATOR_AUTH_STATE_PATH");
    const ownerFile = privateFile(authStatePath, "operator auth state");
    let viewer: OperatingConfig["viewer"];
    if (env.CWOS_V2_VIEWER_AUTH_STATE_PATH !== undefined || env.CWOS_V2_VIEWER_PRINCIPAL_ID !== undefined) {
      const viewerPrincipal = required(env, "CWOS_V2_VIEWER_PRINCIPAL_ID");
      const viewerPath = required(env, "CWOS_V2_VIEWER_AUTH_STATE_PATH");
      if (viewerPrincipal === principalId || privateFile(viewerPath, "viewer auth state") === ownerFile) {
        throw new Error("[OPS_BOOT_VIEWER_NOT_DISTINCT] viewer principal and auth file must differ from owner");
      }
      const ownerRecord = new FileOperatorAuthStore(authStatePath).read();
      const viewerRecord = new FileOperatorAuthStore(viewerPath, "viewer").read();
      if (ownerRecord.totpSecret === viewerRecord.totpSecret || ownerRecord.passwordHash === viewerRecord.passwordHash) {
        throw new Error("[OPS_BOOT_VIEWER_FACTORS_NOT_DISTINCT] viewer factors must differ from owner");
      }
      viewer = { principalId: viewerPrincipal, authStatePath: viewerPath };
    }
    if (env.NODE_ENV === "production" && !viewer) {
      throw new Error("[OPS_BOOT_VIEWER_REQUIRED] production human boot requires distinct viewer settings");
    }
    const sessionSecretFile = required(env, "CWOS_V2_OPERATOR_SESSION_SECRET_FILE");
    const sessionSecret = privateTextFile(sessionSecretFile, "operator session secret");
    if (sessionSecret.length < 32) {
      throw new Error("[OPS_BOOT_SESSION_SECRET_TOO_SHORT] operator session secret must contain at least 32 characters");
    }
    const proxySecret = env.CWOS_V2_OPERATOR_PROXY_SECRET?.trim();
    if (proxySecret && proxySecret.length < 32) {
      throw new Error("[OPS_BOOT_PROXY_SECRET_TOO_SHORT] authenticated proxy key must contain at least 32 characters");
    }
    return {
      mode,
      databaseUrl,
      adminDatabaseUrl,
      modelGatewayDatabaseUrl,
      port,
      workspaceId: operatorWorkspaceId,
      apiKey,
      principalId,
      authStatePath,
      ...(env.CWOS_V2_OPERATOR_LOGIN_EMAIL !== undefined
        ? { loginEmail: required(env, "CWOS_V2_OPERATOR_LOGIN_EMAIL") } : {}),
      ...(viewer ? { viewer } : {}),
      ...(proxySecret ? { proxySecret } : {}),
      sessionSecret,
    };
  }

  rejectInheritedOperatorIdentity(env);
  if (mode === "jarvis-candidate-reader") {
    if (Object.keys(env).some(name => name.startsWith("CWOS_V2_MAIL_") && env[name]?.trim())) {
      throw new Error("[OPS_BOOT_JARVIS_MAIL_ENV_FORBIDDEN] JARVIS must not inherit Mail credentials");
    }
    const principalId = required(env, "CWOS_V2_JARVIS_CANDIDATE_READER_PRINCIPAL_ID");
    const apiKey = privateTextFile(required(env, "CWOS_V2_JARVIS_CANDIDATE_READER_KEY_FILE"), "JARVIS candidate reader key");
    if (apiKey.length < 32 || /\s/u.test(apiKey)) {
      throw new Error("[OPS_BOOT_JARVIS_KEY_TOO_SHORT] candidate reader key requires at least 32 non-whitespace characters");
    }
    return { mode, databaseUrl, adminDatabaseUrl, modelGatewayDatabaseUrl, port, workspaceId, apiKey, principalId };
  }
  if (Object.keys(env).some(name => name.startsWith("CWOS_V2_JARVIS_CANDIDATE_READER_") && env[name]?.trim())) {
    throw new Error("[OPS_BOOT_MAIL_JARVIS_ENV_FORBIDDEN] Mail profiles must not inherit JARVIS credentials");
  }
  if (mode === "mail-candidate-writer") {
    if (Object.keys(env).some(name => name.startsWith("CWOS_V2_MAIL_READER_") && env[name]?.trim())) {
      throw new Error("[OPS_BOOT_WRITER_READER_ENV_FORBIDDEN] candidate writer must not inherit the Mail reader profile");
    }
    const principalId = required(env, "CWOS_V2_MAIL_CANDIDATE_WRITER_PRINCIPAL_ID");
    const apiKey = privateTextFile(required(env, "CWOS_V2_MAIL_CANDIDATE_WRITER_KEY_FILE"), "Mail candidate writer key");
    if (apiKey.length < 32 || /\s/u.test(apiKey)) {
      throw new Error("[OPS_BOOT_WRITER_KEY_TOO_SHORT] candidate writer key requires at least 32 non-whitespace characters");
    }
    const senderAccounts = env.CWOS_V2_MAIL_CANDIDATE_WRITER_SENDER_ACCOUNTS_FILE?.trim();
    return { mode, databaseUrl, adminDatabaseUrl, modelGatewayDatabaseUrl, port, workspaceId, apiKey, principalId,
      ...(senderAccounts ? { mailSenderAccounts: senderAccountsFile(senderAccounts) } : {}) };
  }
  if (Object.keys(env).some(name => name.startsWith("CWOS_V2_MAIL_CANDIDATE_WRITER_") && env[name]?.trim())) {
    throw new Error("[OPS_BOOT_READER_WRITER_ENV_FORBIDDEN] Mail reader must not inherit the candidate writer profile");
  }
  const principalId = required(env, "CWOS_V2_MAIL_READER_PRINCIPAL_ID");
  const keyFile = required(env, "CWOS_V2_MAIL_READER_KEY_FILE");
  const apiKey = privateTextFile(keyFile, "mail reader key");
  if (apiKey.length < 32 || /\s/u.test(apiKey)) {
    throw new Error("[OPS_BOOT_READER_KEY_TOO_SHORT] mail-reader key requires at least 32 non-whitespace characters");
  }
  const accountMasterGet = env.CWOS_V2_MAIL_READER_ACCOUNT_MASTER_GET?.trim();
  if (accountMasterGet && accountMasterGet !== "1") {
    throw new Error("[OPS_BOOT_READER_ACCOUNT_MASTER_INVALID] account master GET admission must be 1 or unset");
  }
  return {
    mode,
    databaseUrl,
    adminDatabaseUrl,
    modelGatewayDatabaseUrl,
    port,
    workspaceId,
    apiKey,
    principalId,
    ...(accountMasterGet === "1" ? { mailAccountMasterRead: true } : {}),
  };
}

export interface OperatingAppSeams {
  readonly store?: OperatorAuthStore;
  readonly now?: () => number;
  readonly readonlyPool?: Pool;
}

export function createOperatingApp(
  config: OperatingConfig,
  seams: OperatingAppSeams = {},
): FastifyInstance {
  const human = config.mode === "human";
  const app = human
    ? createApp({
        databaseUrl: config.databaseUrl,
        adminDatabaseUrl: config.adminDatabaseUrl,
        modelGatewayDatabaseUrl: config.modelGatewayDatabaseUrl,
        authApiKey: config.apiKey,
        customerWorkOsV2Profile: "production",
        customerWorkOsV2OperatorStepUp: new OperatorStepUpService({
        workspaceId: config.workspaceId,
        principalId: config.principalId,
        sessionSecret: config.sessionSecret ?? "",
        ...(config.loginEmail !== undefined ? { loginEmail: config.loginEmail } : {}),
        ...(config.proxySecret ? { proxySecret: config.proxySecret } : {}),
        store: seams.store ?? new FileOperatorAuthStore(config.authStatePath ?? ""),
        ...(config.viewer ? { viewer: {
          principalId: config.viewer.principalId,
          store: new FileOperatorAuthStore(config.viewer.authStatePath, "viewer"),
        } } : {}),
        ...(seams.now ? { now: seams.now } : {}),
        }),
        customerWorkOsV2ActorBinding: {
            workspaceId: config.workspaceId,
            principalId: config.principalId,
            kind: "human",
            stepUpVerified: false,
          },
      })
    : createApp({
        databaseUrl: config.databaseUrl,
        adminDatabaseUrl: config.adminDatabaseUrl,
        modelGatewayDatabaseUrl: config.modelGatewayDatabaseUrl,
        authApiKey: config.apiKey,
        customerWorkOsV2Profile: "production",
        customerWorkOsV2MachineBinding: {
            workspaceId: config.workspaceId,
            principalId: config.principalId,
            kind: "service",
            ...(config.mode === "mail-candidate-writer" ? { mailCandidateCreateOnly: true } : { readOnly: true }),
            ...(config.mode === "jarvis-candidate-reader" ? { mailCandidateReadOnly: true } : {}),
            ...(config.mailAccountMasterRead ? { mailAccountMasterRead: true } : {}),
            ...(config.mailSenderAccounts ? { mailSenderAccounts: config.mailSenderAccounts } : {}),
          },
      });
  if (config.mode === "mail-candidate-writer" || config.mode === "jarvis-candidate-reader") return app;
  const listPool = seams.readonlyPool ?? new Pool({
    connectionString: config.databaseUrl,
    max: 4,
    application_name: "core5-api-readonly-lists",
  });
  registerReadonlyListRoutes(app, { pool: listPool, workspaceId: config.workspaceId, apiKey: config.apiKey });
  if (!seams.readonlyPool) {
    app.addHook("onClose", async () => {
      await listPool.end();
    });
  }
  return app;
}

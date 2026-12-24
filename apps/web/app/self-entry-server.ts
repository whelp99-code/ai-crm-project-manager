const CONFIG_KEYS = [
  "API_BASE_URL", "CRM_WEB_ORIGIN", "WORKSPACE_ID", "OPERATOR_PRINCIPAL_ID", "AUTH_API_KEY",
] as const;

export interface SelfEntryConfig {
  readonly apiOrigin: string;
  readonly webOrigin: string;
  readonly workspaceId: string;
  readonly principalId: string;
  readonly apiKey: string;
  readonly localDevelopment: boolean;
  readonly emailLogin?: boolean;
  readonly proxySecret?: string;
}
export type SelfEntryConfiguration =
  | { readonly ready: true; readonly config: SelfEntryConfig }
  | { readonly ready: false };

function permittedOrigin(value: string, local: boolean): boolean {
  try {
    const url = new URL(value);
    return url.origin === value && !url.username && !url.password
      && (url.protocol === "https:" || (local && url.protocol === "http:"
        && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)));
  } catch { return false; }
}

/** Uses the existing server-owned CRM binding, never a browser-supplied identity. */
export function selfEntryConfiguration(
  source: Readonly<Record<string, string | undefined>> = process.env,
): SelfEntryConfiguration {
  const values: Readonly<Record<string, string | undefined>> = { ...source, API_BASE_URL: source.OPERATOR_AUTH_API_BASE_URL || source.API_BASE_URL };
  if (CONFIG_KEYS.some(key => !values[key]?.trim())) return { ready: false };
  const apiOrigin = values.API_BASE_URL ?? "";
  const webOrigin = source.CRM_WEB_ORIGIN ?? "";
  const localDevelopment = source.NODE_ENV === "development" || source.NODE_ENV === "test";
  if (!permittedOrigin(apiOrigin, localDevelopment) || !permittedOrigin(webOrigin, localDevelopment)) {
    return { ready: false };
  }
  return { ready: true, config: {
    apiOrigin, webOrigin, localDevelopment, emailLogin: source.CRM_EMAIL_LOGIN === "1",
    workspaceId: source.WORKSPACE_ID ?? "",
    principalId: source.OPERATOR_PRINCIPAL_ID ?? "", apiKey: source.AUTH_API_KEY ?? "",
    ...(source.CWOS_V2_OPERATOR_PROXY_SECRET ? { proxySecret: source.CWOS_V2_OPERATOR_PROXY_SECRET } : {}),
  } };
}

/** Only a gateway-held key can attest an address; caller-supplied XFF is ignored. */
async function trustedClientHeaders(request: Request, config: SelfEntryConfig): Promise<Record<string, string>> {
  const candidate = request.headers.get("x-cwos-client-token");
  const raw = request.headers.get("x-cwos-client-ip");
  if (!config.proxySecret || config.proxySecret.length < 32 || !candidate || !raw) return {};
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(candidate)),
    crypto.subtle.digest("SHA-256", encoder.encode(config.proxySecret)),
  ]);
  const left = new DataView(a), right = new DataView(b);
  let difference = 0;
  for (let index = 0; index < left.byteLength; index += 1) difference |= left.getUint8(index) ^ right.getUint8(index);
  if (difference !== 0) return {};
  let address: string;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(raw) && raw.split(".").every(part => Number(part) <= 255)) {
    address = raw.split(".").map(Number).join(".");
  } else {
    try { address = new URL(`http://[${raw}]/`).hostname.slice(1, -1); }
    catch { return {}; }
  }
  return { "x-cwos-client-ip": address, "x-cwos-client-token": config.proxySecret };
}

function response(status: number, body: Readonly<Record<string, unknown>>, cookie?: string): Response {
  const headers = new Headers({ "cache-control": "no-store" });
  if (cookie) {
    headers.append("set-cookie", cookie);
    // Remove an old imported narrow-path proof so it cannot shadow the fresh session.
    headers.append("set-cookie", "cwos_operator_stepup=; Path=/api/cwos/v2; HttpOnly; SameSite=Strict; Max-Age=0");
  }
  return Response.json(body, { status, headers });
}
function operatorCookie(header: string): string | undefined {
  return header.split(";").map(part => part.trim())
    .find(part => /^cwos_operator_stepup=v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(part));
}
function headers(config: SelfEntryConfig, cookie?: string): Readonly<Record<string, string>> {
  return {
    "x-api-key": config.apiKey, "x-workspace-id": config.workspaceId,
    "x-principal-id": config.principalId, "x-principal-kind": "human",
    ...(cookie ? { cookie } : {}),
  };
}
const DENIAL_CODES = new Set([
  "OPERATOR_UNAUTHENTICATED", "OPERATOR_TOTP_REPLAY", "OPERATOR_RATE_LIMITED",
  "OPERATOR_PROOF_INVALID", "OPERATOR_PROOF_EXPIRED", "OPERATOR_PROOF_SCOPE",
  "ACTOR_BINDING_MISMATCH", "STEP_UP_REQUIRED",
]);
async function denial(upstream: Response): Promise<Response> {
  let code = "AUTHENTICATION_FAILED";
  try {
    const body: unknown = await upstream.json();
    if (body !== null && typeof body === "object" && "error" in body
      && typeof body.error === "string" && DENIAL_CODES.has(body.error)) code = body.error;
  } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  const result = response([401, 403, 429].includes(upstream.status) ? upstream.status : 502, { error: code });
  const retry = upstream.headers.get("retry-after");
  if (retry && /^\d+$/.test(retry) && Number(retry) >= 1 && Number(retry) <= 30) {
    result.headers.set("retry-after", retry);
  }
  return result;
}

/** The API owns identity and password verification. Only one login method per request. */
export async function submitSelfEntry(request: Request,
  configuration: SelfEntryConfiguration = selfEntryConfiguration(),
  transport: typeof fetch = fetch,
): Promise<Response> {
  if (!configuration.ready) return response(503, { error: "CONFIGURATION_REQUIRED" });
  const { config } = configuration;
  if (request.headers.get("origin") !== config.webOrigin) return response(403, { error: "ORIGIN_DENIED" });
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return response(400, { error: "INPUT_INVALID" });
  }
  let body: unknown;
  try { body = await request.json(); } catch { return response(400, { error: "INPUT_INVALID" }); }
  if (body === null || typeof body !== "object" || !("password" in body)
    || typeof body.password !== "string" || body.password.length < 1 || body.password.length > 200
    || Object.keys(body).length !== 2) {
    return response(400, { error: "INPUT_INVALID" });
  }
  const otp = "totp" in body && typeof body.totp === "string" && /^\d{6}$/.test(body.totp);
  const email = config.emailLogin && "email" in body && typeof body.email === "string"
    && body.email.length <= 254 && body.email.trim().length > 0;
  if (!otp && !email) return response(400, { error: "INPUT_INVALID" });
  try {
    const upstream = await transport(`${config.apiOrigin}/api/cwos/v2/operator-step-up`, {
      method: "POST", headers: { ...headers(config), ...await trustedClientHeaders(request, config), "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error", signal: AbortSignal.timeout(10_000), cache: "no-store",
    });
    if (upstream.status !== 200) return denial(upstream);
    const cookie = upstream.headers.get("set-cookie");
    const match = cookie?.match(/^cwos_operator_stepup=(v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+); Path=\/api\/cwos\/v2; HttpOnly; SameSite=Strict; Max-Age=(\d+)(; Secure)?$/);
    const maxAge = Number(match?.[2]);
    if (!match?.[1] || !Number.isSafeInteger(maxAge) || maxAge < 1 || maxAge > 28_800
      || (!config.localDevelopment && !match[3])) {
      return response(502, { error: "SESSION_RESPONSE_INVALID" });
    }
    await upstream.body?.cancel();
    return response(200, { authenticated: true },
      `cwos_operator_stepup=${match[1]}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${match[3] ?? ""}`);
  } catch {
    // Boundary: transport errors can contain credentials and must never reach output.
    return response(502, { error: "AUTHENTICATION_UNAVAILABLE" });
  }
}

export async function verifySelfEntry(cookieHeader: string,
  configuration: SelfEntryConfiguration = selfEntryConfiguration(),
  transport: typeof fetch = fetch,
): Promise<Response> {
  if (!configuration.ready) return response(503, { error: "CONFIGURATION_REQUIRED" });
  const cookie = operatorCookie(cookieHeader);
  if (!cookie) return response(401, { error: "STEP_UP_REQUIRED" });
  try {
    const upstream = await transport(`${configuration.config.apiOrigin}/api/cwos/v2/operator-session`, {
      method: "GET", headers: headers(configuration.config, cookie), redirect: "error",
      signal: AbortSignal.timeout(10_000), cache: "no-store",
    });
    if (upstream.status !== 200) return denial(upstream);
    const body: unknown = await upstream.json();
    if (body === null || typeof body !== "object" || !("authenticated" in body)
      || body.authenticated !== true || !("role" in body) || (body.role !== "owner" && body.role !== "viewer")
      || !("recentLogin" in body) || typeof body.recentLogin !== "boolean" || Object.keys(body).length !== 3) {
      return response(502, { error: "SESSION_RESPONSE_INVALID" });
    }
    return response(200, { authenticated: true, role: body.role, recentLogin: body.recentLogin });
  } catch { return response(502, { error: "AUTHENTICATION_UNAVAILABLE" }); }
}

/** Unverified claims may deny early, never grant authority. The API still verifies every proof. */
export function viewerWriteDenial(cookieHeader: string): Response | undefined {
  const cookie = operatorCookie(cookieHeader);
  const payload = cookie?.split(".")[1];
  if (!payload) return undefined;
  try {
    const claims: unknown = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    if (claims !== null && typeof claims === "object" && "role" in claims && claims.role === "viewer") {
      return response(403, { error: "VIEWER_WRITE_FORBIDDEN" });
    }
  } catch { /* Malformed proofs are rejected by the authenticated session gate. */ }
  return undefined;
}

export async function selfEntryRole(cookieHeader: string): Promise<"owner" | "viewer"> {
  const verified = await verifySelfEntry(cookieHeader);
  if (verified.status !== 200) return "viewer";
  const session: { role: "owner" | "viewer" } = await verified.json();
  return session.role;
}

export async function logoutSelfEntry(request: Request,
  configuration: SelfEntryConfiguration = selfEntryConfiguration(),
  transport: typeof fetch = fetch,
): Promise<Response> {
  if (!configuration.ready) return response(503, { error: "CONFIGURATION_REQUIRED" });
  const { config } = configuration;
  if (request.headers.get("origin") !== config.webOrigin) return response(403, { error: "ORIGIN_DENIED" });
  const csrf = request.headers.get("x-csrf-token");
  const cookie = operatorCookie(request.headers.get("cookie") ?? "");
  if (!cookie || !csrf) return response(403, { error: "OPERATOR_CSRF" });
  try {
    const upstream = await transport(`${config.apiOrigin}/api/cwos/v2/operator-logout`, {
      method: "POST", headers: { ...headers(config, cookie), origin: config.apiOrigin,
        "x-csrf-token": csrf, "content-type": "application/json" },
      body: "{}", redirect: "error", signal: AbortSignal.timeout(10_000), cache: "no-store",
    });
    if (upstream.status !== 200) return denial(upstream);
    const clear = "cwos_operator_stepup=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"
      + (config.localDevelopment ? "" : "; Secure");
    return response(200, { authenticated: false }, clear);
  } catch { return response(502, { error: "AUTHENTICATION_UNAVAILABLE" }); }
}

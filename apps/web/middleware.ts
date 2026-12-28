import { NextResponse, type NextRequest } from "next/server";
import { selfEntryConfiguration, verifySelfEntry, viewerWriteDenial } from "./app/self-entry-server";

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (path === "/login" || path === "/login/enroll"
    || path === "/api/self-entry" || path === "/api/self-entry/logout"
    || path === "/api/self-entry/enroll") return NextResponse.next();
  const writes = path.startsWith("/api/") && request.method !== "GET" && request.method !== "HEAD";
  if (writes) {
    const denied = viewerWriteDenial(request.headers.get("cookie") ?? "");
    if (denied) return denied;
  }
  const configuration = selfEntryConfiguration();
  const verified = await verifySelfEntry(request.headers.get("cookie") ?? "", configuration);
  if (verified.status === 200) {
    // The CWOS v2 API applies its own recent-login rule per route. Every other write is held to it here.
    if (!writes || path.startsWith("/api/cwos/v2/")) return NextResponse.next();
    const session: { recentLogin: boolean } = await verified.json();
    return session.recentLogin ? NextResponse.next()
      : NextResponse.json({ error: "OPERATOR_PROOF_EXPIRED" }, { status: 401 });
  }
  if (path.startsWith("/api/")) return verified;
  const target = new URL("/login", configuration.ready ? configuration.config.webOrigin : request.url);
  const body: unknown = await verified.json();
  const error = body !== null && typeof body === "object" && "error" in body ? body.error : undefined;
  if (error === "OPERATOR_PROOF_EXPIRED") target.searchParams.set("state", "expired");
  if (error === "AUTHENTICATION_UNAVAILABLE") target.searchParams.set("state", "unavailable");
  target.searchParams.set("next", path + request.nextUrl.search);
  return NextResponse.redirect(target);
}
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };

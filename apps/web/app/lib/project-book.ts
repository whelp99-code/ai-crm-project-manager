import { cookies } from "next/headers";
import { selfEntryRole } from "../self-entry-server";
import type { ProjectBook } from "./project-view";

export type LoadedBook = { readonly ok: true; readonly book: ProjectBook; readonly canEdit: boolean } | { readonly ok: false };

/** Server only: the browser never holds the API key. The middleware has already admitted this session. */
export async function loadProjectBook(): Promise<LoadedBook> {
  // Read before the configuration check: a build has no configuration, and without this it would prerender the failure page.
  const cookie = (await cookies()).toString();
  const { API_BASE_URL: base, WORKSPACE_ID: workspace, OPERATOR_PRINCIPAL_ID: principal } = process.env;
  const key = process.env.AUTH_API_KEY ?? process.env.API_AUTH_TOKEN;
  if (!base || !workspace || !principal || !key) return { ok: false };
  try {
    const [response, role] = await Promise.all([
      fetch(`${base.replace(/\/+$/, "")}/api/cwos/v2/projects`, {
        headers: { "x-api-key": key, "x-workspace-id": workspace, "x-principal-id": principal, "x-principal-kind": "human", cookie },
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
      }), selfEntryRole(cookie)]);
    if (!response.ok) return { ok: false };
    return { ok: true, book: await response.json() as ProjectBook, canEdit: role === "owner" };
  } catch { return { ok: false }; }
}

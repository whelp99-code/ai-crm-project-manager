const HOME = "/projects";

/** The page to open after login. Only a page of this app: another site, an API path or the login itself falls back to the project list. */
export function returnPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > 2000) return HOME;
  const base = "http://crm.invalid";
  if (!URL.canParse(value, base)) return HOME;
  const { origin, pathname, search } = new URL(value, base);
  let page: string;
  // The router decodes the path before it picks a page, so "/%6cogin" is the login page too.
  try { page = decodeURIComponent(pathname); } catch { return HOME; }
  // "/.//site" parses to the path "//site", which a browser would open as another site.
  if (origin !== base || /^\/[/\\]/.test(page) || /^\/(api|login)(\/|$)/.test(page)) return HOME;
  return pathname + search;
}

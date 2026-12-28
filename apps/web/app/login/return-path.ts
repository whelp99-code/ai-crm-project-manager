const HOME = "/projects";

/** The page to open after login. Only a page of this app: another site, an API path or the login itself falls back to the project list. */
export function returnPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > 2000) return HOME;
  const base = "http://crm.invalid";
  if (!URL.canParse(value, base)) return HOME;
  const { origin, pathname, search } = new URL(value, base);
  // "/.//site" parses to the path "//site", which a browser would open as another site.
  if (origin !== base || pathname.startsWith("//") || /^\/(api|login)(\/|$)/.test(pathname)) return HOME;
  return pathname + search;
}

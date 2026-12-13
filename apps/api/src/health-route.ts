import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { FastifyInstance } from "fastify";

export function registerHealthRoute(app: FastifyInstance): void {
  let cachedReleaseSha: string | null | undefined;
  const resolveReleaseSha = (): string | null => {
    if (cachedReleaseSha !== undefined) return cachedReleaseSha;
    const fromEnv = process.env.CORE5_RELEASE_SHA?.trim();
    if (fromEnv && /^[a-f0-9]{7,64}$/i.test(fromEnv)) {
      cachedReleaseSha = fromEnv;
      return cachedReleaseSha;
    }
    for (const candidate of [resolve(process.cwd(), "release.manifest.json"), resolve(process.cwd(), "../../release.manifest.json")]) {
      try {
        const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { source_commit?: unknown; release_sha?: unknown; commit?: unknown };
        const sha = typeof parsed.source_commit === "string" ? parsed.source_commit
          : typeof parsed.release_sha === "string" ? parsed.release_sha
            : typeof parsed.commit === "string" ? parsed.commit : null;
        if (sha && /^[a-f0-9]{7,64}$/i.test(sha.trim())) {
          cachedReleaseSha = sha.trim();
          return cachedReleaseSha;
        }
      } catch { /* manifest absent */ }
    }
    cachedReleaseSha = null;
    return null;
  };
  app.get("/health", async () => {
    const releaseSha = resolveReleaseSha();
    return releaseSha ? { status: "ok", releaseSha } : { status: "ok" };
  });
}

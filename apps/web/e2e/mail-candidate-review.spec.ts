import { expect, test } from "@playwright/test";
import { loginOwner, ownerCookie } from "./auth-fixture.js";

test.describe("owner mail candidate review proxy", () => {
  test("refuses candidate data without an owner cookie", async ({ request }) => {
    const response = await request.get("/api/cwos/v2/mail-candidate-review");
    expect(response.status()).toBe(401);
    expect(await response.json()).toEqual({ error: "STEP_UP_REQUIRED" });
  });

  test("refuses cross-origin mutations before forwarding credentials", async ({ page, request }) => {
    await loginOwner(page);
    const response = await request.post("/api/cwos/v2/mail-candidate-review", {
      headers: { origin: "https://other.example.test", cookie: await ownerCookie(page) },
      data: { expectedVersion: 0, candidateId: "candidate", action: "DISCARD", reason: "SPAM" },
    });
    expect(response.status()).toBe(403);
    expect(await response.json()).toEqual({ error: "OWNER_REVIEW_ORIGIN_REQUIRED" });
  });

  test("shows the domain API fail-closed state instead of candidate actions", async ({ page }) => {
    await loginOwner(page);
    const response = await page.goto("/v2/mail-candidate-review");
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "메일 검토", exact: true })).toBeVisible();
    await expect(page.locator("p[role=alert]")).toContainText("메일 목록을 불러오지 못했습니다");
    await expect(page.getByRole("button", { name: "확정", exact: true })).toHaveCount(0);
  });
});

import { expect, test } from "@playwright/test";
import { loginOwner, ownerCookie } from "./auth-fixture";

test.describe("owner quote proxy", () => {
  test("refuses quote data without an owner cookie", async ({ request }) => {
    const response = await request.get("/api/cwos/v2/quotes");
    expect(response.status()).toBe(401);
    expect(await response.json()).toEqual({ error: "STEP_UP_REQUIRED" });
  });

  test("refuses cross-origin quote writes before forwarding credentials", async ({ page, request }) => {
    await loginOwner(page);
    const response = await request.post("/api/cwos/v2/quotes", {
      headers: { origin: "https://other.example.test", cookie: await ownerCookie(page) }, data: {},
    });
    expect(response.status()).toBe(403);
    expect(await response.json()).toEqual({ error: "OWNER_REVIEW_ORIGIN_REQUIRED" });
  });

  test("sends an anonymous visitor to login and the old address to the quote list", async ({ page }) => {
    await page.goto("/quotes");
    await expect(page).toHaveURL(/\/login/);
    await loginOwner(page);
    await page.goto("/v2/quote-renewal");
    await expect(page).toHaveURL(/\/quotes$/);
  });
});

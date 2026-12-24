import { test, expect } from "@playwright/test";
import { loginOwner } from "./auth-fixture";

test("screen layouts at phone and desktop widths", async ({ page }, info) => {
  test.setTimeout(240000);
  const paths = [
    "login", "login/enroll", "projects", "projects/new", "projects/sample", "projects/sample/edit",
    "todo", "customers", "customers/sample", "guide", "v2/accounts", "v2/accounts/list",
    "v2/quote-renewal", "v2/mail-candidate-review", "v2/company-review", "approvals",
    "core5-c06", "monitor", "pilot", "work", "v2", "",
  ];
  for (const path of paths) {
    if (path === "projects") await loginOwner(page);
    await page.goto("/" + path);
    await page.waitForLoadState("domcontentloaded");
    for (const width of [390, 1440]) for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme });
      await page.screenshot({ path: info.outputPath(`${path.replaceAll("/","-")}-${width}-${colorScheme}.png`), fullPage: true });
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(width);
    }
  }
});

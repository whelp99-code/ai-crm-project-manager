import { expect, test } from "@playwright/test";
import { loginOwner } from "./auth-fixture";

test("account lookup combines domain and role and links to separate registration", async ({ page }) => {
  await loginOwner(page);
  let registrations = 0;
  await page.route("**/api/cwos/v2/accounts", route => {
    if (route.request().method() === "POST") {
      registrations++;
      return route.fulfill({ status: 201, json: {} });
    }
    return route.fulfill({ json: { accounts: [
      { id: "1", name: "Alpha", mailDomain: "alpha.example", kinds: ["vendor", "customer"] },
      { id: "2", name: "Beta", mailDomain: null, kinds: ["vendor"] },
    ] } });
  });
  await page.goto("/v2/accounts/list");
  await expect(page.getByText("Beta")).toBeVisible();
  await page.getByRole("combobox", { name: "역할" }).selectOption("customer");
  await expect(page.getByText("Beta")).toHaveCount(0);
  await page.getByRole("searchbox").fill("EXAMPLE");
  await expect(page.getByText("Alpha", { exact: true })).toBeVisible();
  await page.getByRole("searchbox").fill("beta");
  await expect(page.getByText("검색 결과가 없습니다.")).toBeVisible();
  await page.getByRole("link", { name: "거래처 등록" }).click();
  await expect(page.getByLabel("거래처 이름")).toBeVisible();
  await expect(page.getByRole("searchbox")).toHaveCount(0);
  await page.getByLabel("거래처 이름").fill("Gamma");
  await page.getByRole("checkbox", { name: "고객" }).check();
  await page.getByRole("button", { name: "등록", exact: true }).dblclick();
  await expect(page.getByText("Gamma 등록을 마쳤습니다.")).toBeVisible();
  expect(registrations).toBe(1);
});

test("reopens a saved quote, copies sale amounts to a renewal and prints without costs", async ({ page }) => {
  await loginOwner(page);
  const draft = {
    identity: "q1", options: ["설치"], templateRef: "sample", sourceLineIds: ["original", "second"],
    quote: { versionLabel: "v1", engagementId: "p", validUntil: "2027-01-01", scope: "장비",
      totalPriceKrw: "200", totalCostKrw: "66", bomLines: [
        { id: "item", productId: "A", description: "서버", quantity: 2, unitPriceKrw: "100", unitCostKrw: "33" },
        { id: "extra", productId: "B", description: "케이블", quantity: 1, unitPriceKrw: "0", unitCostKrw: "0" },
      ] },
    vat: { netAmountKrw: "200", vatAmountKrw: "20", grossAmountKrw: "220" },
    po: { customerPoId: "client", supplierPoId: "supplier" },
  };
  const saved = [draft];
  await page.route("**/api/cwos/v2/document-drafts", route => {
    if (route.request().method() === "POST") {
      const { input } = route.request().postDataJSON();
      expect(input.lines[0].sourceId).toBe("original");
      saved.push({ ...draft, identity: "q2", quote: { ...draft.quote,
        versionLabel: input.versionLabel, bomLines: input.lines } });
      return route.fulfill({ status: 201, json: {} });
    }
    return route.fulfill({ json: {
      runtimeVersion: 1, engagements: [{ id: "p", name: "Project", version: 1 }], quoteDrafts: saved,
      renewalDrafts: [], contracts: [{ kind: "NORMALIZED", id: "contract", version: 1, reference: "fixture",
        terms: { startDate: null, endDate: null, valueKrw: null, items: null, conditions: null } }],
    } });
  });
  await page.goto("/v2/quote-renewal");
  await page.getByLabel("저장된 프로젝트 견적").selectOption("0");
  await expect(page.locator('[name="source-0"]')).toHaveValue("original");
  await expect(page.locator('[name="revision"]')).toHaveValue("");
  await page.getByRole("combobox", { name: "기존 계약", exact: true }).selectOption({ index: 1 });
  await page.getByLabel("재계약 품목과 공급가 불러오기").selectOption("q1");
  await expect(page.getByLabel("재계약 금액 (원)")).toHaveValue("200");
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await click("마지막 재계약 품목 삭제");
  await click("재계약 품목 추가");
  await expect(page.locator('[name="itemDescription-1"]')).toHaveValue("");
  await expect(page.locator('[name="itemPrice-1"]')).toHaveValue("");
  await click("마지막 품목 삭제");
  await click("품목 추가");
  await expect(page.locator('[name="description-2"]')).toHaveValue("");
  await expect(page.locator('[name="source-2"]')).toHaveValue("");
  await click("마지막 품목 삭제");
  await page.emulateMedia({ media: "print" });
  await expect(page.getByLabel("저장된 프로젝트 견적")).toBeVisible();
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => { window.print = () => {
    document.body.dataset.printed = document.querySelector("table")?.parentElement?.textContent ?? "";
  }; });
  await page.getByRole("button", { name: "견적서 인쇄" }).click();
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("table").first()).toBeVisible();
  await expect(page.getByLabel("저장된 프로젝트 견적")).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await expect(page.getByLabel("저장된 프로젝트 견적")).toBeVisible();
  await page.emulateMedia({ media: "screen" });
  const printed = await page.locator("body").getAttribute("data-printed");
  expect(printed).toContain("220");
  expect(printed).not.toMatch(/매입|supplier|33/);
  await page.getByLabel("초안 버전").fill("v2");
  await page.locator('[name="description-0"]').fill("수정한 서버");
  await page.getByRole("button", { name: "견적·발주 초안 만들기", exact: true }).click();
  await expect(page.getByText("v2 · 미승인 초안")).toBeVisible();
  await page.getByLabel("저장된 프로젝트 견적").selectOption("1");
  await expect(page.locator('[name="description-0"]')).toHaveValue("수정한 서버");
  await page.getByLabel("저장된 프로젝트 견적").selectOption("0");
  await expect(page.locator('[name="description-0"]')).toHaveValue("서버");
});

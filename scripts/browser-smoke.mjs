import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { chromium } from "playwright-core";

const origin = new URL(process.argv[2] ?? "http://127.0.0.1:5173").origin;
assert.ok(!["https://moviloq.com", "https://www.moviloq.com"].includes(origin), "Browser write tests are preview/local only.");
const output = path.resolve(process.argv[3] ?? "../qa/drafts");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE ?? (process.platform === "win32" ? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" : "/usr/bin/google-chrome") });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "en-GB", timezoneId: "Europe/Berlin", reducedMotion: "reduce" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
async function noOverflow() {
  // Chromium can acknowledge viewport resizing before all media-query styles settle.
  await page.evaluate(() => new Promise((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))));
  const metrics = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: window.innerWidth, overflowing: [...document.querySelectorAll("*")].filter((element) => element.getBoundingClientRect().right > window.innerWidth).map((element) => ({ tag: element.tagName, className: element.className })) }));
  assert.ok(metrics.scroll <= metrics.viewport, `Horizontal overflow: ${JSON.stringify(metrics)}`);
}
try {
  await page.goto(`${origin}/book`);
  assert.equal(await page.getByLabel("Country", { exact: true }).nth(0).inputValue(), "DE");
  await page.getByLabel("City", { exact: true }).nth(0).selectOption("Frankfurt am Main");
  await page.getByLabel("City", { exact: true }).nth(1).selectOption("Berlin");
  await page.getByLabel("Country", { exact: true }).nth(1).selectOption("PL");
  assert.equal(await page.getByLabel("City", { exact: true }).nth(1).inputValue(), "", "Changing country clears stale cities");
  assert.equal(await page.getByLabel("City", { exact: true }).nth(1).locator('option[value="Berlin"]').count(), 0);
  await page.getByLabel("City", { exact: true }).nth(1).selectOption("Warsaw");
  await page.getByRole("button", { name: "Add a drop-off" }).click();
  await page.getByLabel("Country", { exact: true }).nth(2).selectOption("ES");
  await page.getByLabel("City", { exact: true }).nth(2).selectOption("Madrid");
  await page.getByRole("button", { name: "Move up 2", exact: true }).click();
  assert.equal(await page.getByLabel("Country", { exact: true }).nth(1).inputValue(), "ES");
  assert.equal(await page.getByLabel("City", { exact: true }).nth(1).inputValue(), "Madrid");
  await page.getByLabel("Goods description", { exact: true }).fill("Browser test boxes");
  await page.getByLabel("Total weight (kg)", { exact: true }).fill("1001");
  await page.getByRole("button", { name: "Calculate estimate", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "exceeds" }).waitFor();
  await page.getByLabel("Total weight (kg)", { exact: true }).fill("25");
  await page.getByRole("button", { name: "Calculate estimate", exact: true }).click();
  await page.locator(".quote-total strong").waitFor();
  await page.getByLabel("City", { exact: true }).nth(0).selectOption("");
  assert.equal(await page.locator(".quote-total").count(), 0, "Changing a location invalidates the estimate");
  await page.getByRole("button", { name: "Calculate estimate", exact: true }).click();
  assert(await page.getByLabel("City", { exact: true }).nth(0).evaluate(select => !select.checkValidity()));
  await page.getByLabel("City", { exact: true }).nth(0).selectOption("Frankfurt am Main");
  await page.getByRole("button", { name: "Calculate estimate", exact: true }).click();
  await page.locator(".quote-total strong").waitFor();
  await noOverflow();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(output, "booking-desktop.png"), fullPage: true });
  await page.locator(".consent-check input").check();
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await page.waitForURL(/draft=/);
  const savedUrl = page.url();
  await page.reload();
  await page.getByLabel("Goods description", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Goods description", { exact: true }).inputValue(), "Browser test boxes");
  assert.equal(await page.getByLabel("City", { exact: true }).count(), 3);
  assert.equal(await page.getByLabel("City", { exact: true }).nth(0).inputValue(), "Frankfurt am Main");
  assert.equal(await page.getByLabel("City", { exact: true }).nth(1).inputValue(), "Madrid");
  assert.equal(await page.getByLabel("Country", { exact: true }).nth(1).inputValue(), "ES");
  assert.equal(await page.getByLabel("Street and building (optional)", { exact: true }).nth(0).inputValue(), "");
  await page.getByLabel("Goods description", { exact: true }).fill("Browser test boxes updated");
  await page.getByRole("button", { name: "中文", exact: true }).click();
  assert.equal(await page.getByLabel("货物名称", { exact: true }).inputValue(), "Browser test boxes updated");
  assert.equal(await page.getByLabel("城市", { exact: true }).nth(1).inputValue(), "Madrid");
  await page.getByRole("button", { name: "计算估价", exact: true }).click();
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await page.locator(".form-success").waitFor();
  for (const width of [320, 375, 768, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await noOverflow();
  }
  await page.setViewportSize({ width: 375, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(output, "booking-mobile-zh.png"), fullPage: true });
  await page.goto(`${origin}/drafts`);
  await page.getByRole("heading", { name: "Browser test boxes updated", exact: true }).waitFor();
  assert.match(await page.locator('.draft-address').nth(1).innerText(), /西班牙 · 马德里.*波兰 · 华沙/);
  await noOverflow();
  await page.screenshot({ path: path.join(output, "drafts-mobile-zh.png"), fullPage: true });
  const other = await browser.newContext({ locale: "en-GB" });
  const stranger = await other.newPage();
  await stranger.goto(savedUrl);
  await stranger.getByRole("alert").filter({ hasText: "unavailable" }).waitFor();
  await other.close();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await page.getByText("确认删除这份草稿？", { exact: true }).waitFor();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await page.getByRole("heading", { name: "下一趟运输，从这里开始。", exact: true }).waitFor();
  for (const role of ["driver", "fleet"]) {
    const activate = `${origin}/${role}/activate`;
    await page.goto(activate);
    await page.locator('[name="email"]').fill(`preview-${role}@example.test`);
    await page.locator('[name="code"]').fill("0".repeat(64));
    await page.locator('[name="password"]').fill("A synthetic browser test password");
    const submission = page.waitForResponse(response => response.url() === activate && response.request().method() === "POST");
    await page.getByRole("button", { name: "激活", exact: true }).click();
    assert.equal((await submission).status(), 401, "A same-origin browser form must reach invitation validation");
    await page.getByRole("alert").filter({ hasText: "无法激活" }).waitFor();
  }
  assert.deepEqual(errors, [], "Uncaught browser errors");
  console.log("Browser verified: booking, draft isolation, responsive layouts and partner activation forms.");
} finally {
  await browser.close();
}

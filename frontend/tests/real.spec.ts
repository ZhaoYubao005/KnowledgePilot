import { test, expect, type Page, type Response } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const baseURL = process.env.KP_E2E_BASE_URL;
const output = process.env.KP_E2E_ARTIFACT_DIR || "test-results";
const receipts: object[] = [];
test.skip(
  !baseURL,
  "Run scripts/verify_v17_browser.py to start the owned real API and frontend",
);
test.setTimeout(120_000);

async function receipt(response: Response) {
  expect(response.ok()).toBeTruthy();
  const pathname = new URL(response.url()).pathname;
  const method = response.request().method();
  expect(response.status()).toBe(
    method === "POST" && /\/api\/(sessions|documents)$/.test(pathname)
      ? 201
      : 200,
  );
  const requestID = response.headers()["x-request-id"];
  expect(requestID).toMatch(/^[a-f0-9]{32}$/);
  receipts.push({
    method: response.request().method(),
    path: new URL(response.url()).pathname,
    status: response.status(),
    request_id: requestID,
  });
}
async function action(
  page: Page,
  method: string,
  pattern: RegExp,
  run: () => Promise<unknown>,
) {
  const waiting = page.waitForResponse(
    (r) =>
      r.request().method() === method &&
      pattern.test(new URL(r.url()).pathname),
  );
  await run();
  const response = await waiting;
  await receipt(response);
  return response;
}
async function ask(page: Page, text: string) {
  await page.getByRole("textbox", { name: "输入问题" }).fill(text);
  const response = await action(
    page,
    "POST",
    /\/api\/(workflow\/chat|chat)$/,
    () => page.getByRole("button", { name: "发送消息", exact: true }).click(),
  );
  const data = await response.json();
  expect(data.status ?? data.stop_reason).toBe("completed");
  return response;
}
test.afterAll(async () => {
  await mkdir(output, { recursive: true });
  await writeFile(
    path.join(output, "browser-http-receipts.json"),
    JSON.stringify(receipts, null, 2),
  );
});

test("actual API: session memory, restore, trace, clear, documents and evidence", async ({
  page,
  browser,
}) => {
  await mkdir(output, { recursive: true });
  await writeFile(
    path.join(output, "browser-version.json"),
    JSON.stringify({
      name: browser.browserType().name(),
      version: browser.version(),
    }),
  );
  await page.goto(baseURL!);
  await action(page, "POST", /\/api\/sessions$/, () =>
    page.getByRole("button", { name: "新建会话", exact: true }).click(),
  );
  await page.getByLabel("处理路径").selectOption("direct");
  await ask(
    page,
    "Remember: my project code is CEDAR731. Reply briefly with ACK.",
  );
  await expect(page.getByTestId("assistant-message")).toHaveCount(1);
  await ask(
    page,
    "What project code did I mention? Reply exactly the code, or NONE if unknown.",
  );
  await expect(page.getByTestId("assistant-message")).toHaveCount(2);
  await expect(page.getByTestId("assistant-message").last()).toContainText(
    "CEDAR731",
  );
  await page.getByText("执行详情", { exact: true }).last().click();
  await expect(
    page.getByText(/request.?id|请求 ID|请求标识/i).first(),
  ).toBeVisible();
  await page.screenshot({
    path: path.join(output, "desktop.png"),
    fullPage: true,
  });
  await page.reload();
  await expect(page.getByTestId("assistant-message")).toHaveCount(2);
  await expect(page.getByTestId("assistant-message").last()).toContainText(
    "CEDAR731",
  );
  await expect(
    page
      .getByText(/历史.*(追踪|详情|trace)|不.*保留.*(追踪|详情|trace)/)
      .first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "清空当前会话", exact: true }).click();
  await action(page, "DELETE", /\/api\/sessions\/[^/]+$/, () =>
    page.getByRole("button", { name: "确认清空", exact: true }).click(),
  );
  await expect(page.getByTestId("assistant-message")).toHaveCount(0);
  await page.getByRole("button", { name: "知识库", exact: true }).click();
  await action(page, "POST", /\/api\/documents$/, () =>
    page.getByLabel("上传 TXT 文档").setInputFiles({
      name: "browser-project.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("The uploaded project status is GREEN123."),
    }),
  );
  await expect(
    page.getByText("browser-project.txt", { exact: true }).first(),
  ).toBeVisible();
  await action(page, "PUT", /\/api\/documents\/[^/]+$/, () =>
    page.getByLabel("更新 browser-project.txt", { exact: true }).setInputFiles({
      name: "updated.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(
        "The uploaded project status is GREEN123. Revised content from browser update.",
      ),
    }),
  );
  await expect(
    page.getByText("updated.txt", { exact: true }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "AI 对话", exact: true }).click();
  await page.getByLabel("处理路径").selectOption("rag");
  await ask(
    page,
    "What is the uploaded project status? Return its status code.",
  );
  await expect(page.getByTestId("assistant-message").last()).toContainText(
    "GREEN123",
  );
  await page.getByRole("button", { name: "检索证据", exact: true }).click();
  await expect(
    page.locator(".evidence-card").filter({ hasText: "updated.txt" }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "知识库", exact: true }).click();
  await page
    .getByRole("button", { name: "删除 updated.txt", exact: true })
    .click();
  await action(page, "DELETE", /\/api\/documents\/[^/]+$/, () =>
    page.getByRole("button", { name: "确认删除", exact: true }).click(),
  );
  await expect(
    page.getByRole("button", { name: "删除 updated.txt", exact: true }),
  ).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: path.join(output, "mobile.png"),
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
  await page.getByRole("button", { name: "打开侧栏", exact: true }).click();
  await page.getByRole("button", { name: "AI 对话", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "输入问题" })).toBeVisible();
  await page.screenshot({
    path: path.join(output, "mobile-chat.png"),
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
  await page.getByRole("button", { name: "打开侧栏", exact: true }).click();
  await page.getByRole("button", { name: "切换主题", exact: true }).click();
  await page.getByRole("button", { name: "AI 对话", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "输入问题" })).toBeVisible();
  await page.screenshot({
    path: path.join(output, "mobile-light.png"),
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.screenshot({
    path: path.join(output, "tablet.png"),
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
});

test("real host Ollama current-turn sample", async ({ page }) => {
  test.skip(
    process.env.KP_E2E_REAL !== "1",
    "Only a real-model run can establish real-model browser acceptance",
  );
  await page.goto(baseURL!);
  await action(page, "POST", /\/api\/sessions$/, () =>
    page.getByRole("button", { name: "新建会话", exact: true }).click(),
  );
  await page.getByLabel("处理路径").selectOption("direct");
  const response = await ask(page, "Reply exactly LOCAL_OK");
  expect((await response.json()).answer.trim()).toBe("LOCAL_OK");
  await expect(page.getByTestId("assistant-message").last()).toContainText(
    "LOCAL_OK",
  );
});

test("Agent mode uses actual API and preserves separate sessions", async ({
  page,
}) => {
  await page.goto(baseURL!);
  await action(page, "POST", /\/api\/sessions$/, () =>
    page.getByRole("button", { name: "新建会话", exact: true }).click(),
  );
  await page.getByLabel("执行模式").selectOption("agent");
  const response = await ask(page, "Reply exactly AGENT_BROWSER_OK");
  expect((await response.json()).answer.trim()).toBe("AGENT_BROWSER_OK");
  await expect(page.getByTestId("assistant-message").last()).toContainText(
    "AGENT_BROWSER_OK",
  );
  await action(page, "POST", /\/api\/sessions$/, () =>
    page.getByRole("button", { name: "新建会话", exact: true }).click(),
  );
  await expect(page.getByTestId("assistant-message")).toHaveCount(0);
  await page
    .getByRole("button", {
      name: "Reply exactly AGENT_BROWSER_OK",
      exact: true,
    })
    .click();
  await expect(page.getByTestId("assistant-message")).toHaveCount(1);
  await expect(page.getByTestId("assistant-message").last()).toContainText(
    "AGENT_BROWSER_OK",
  );
});

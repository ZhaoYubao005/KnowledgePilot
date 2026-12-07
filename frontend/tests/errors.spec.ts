import { test, expect } from "@playwright/test";
const sid = "b".repeat(43);
test("409 refreshes history without resending; safe error and explicit retry", async ({
  page,
}) => {
  let posts = 0,
    gets = 0;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const headers = { "x-request-id": "a".repeat(32) };
    if (path === "/api/health")
      return route.fulfill({ json: { status: "ok" } });
    if (path === "/api/documents") return route.fulfill({ json: [] });
    if (path === "/api/sessions")
      return route.fulfill({
        status: 201,
        headers,
        json: { session_id: sid, revision: 0, turns: [] },
      });
    if (path === `/api/sessions/${sid}`) {
      gets++;
      return route.fulfill({
        headers,
        json: {
          session_id: sid,
          revision: posts ? 1 : 0,
          turns: posts ? [{ query: "其他请求", answer: "服务器最新记录" }] : [],
        },
      });
    }
    if (path === "/api/workflow/chat") {
      posts++;
      return route.fulfill({
        status: 409,
        headers,
        json: { detail: "SENSITIVE_SHOULD_NOT_DISPLAY" },
      });
    }
    return route.abort();
  });
  await page.goto("/");
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await page.getByLabel("输入问题").fill("question");
  await page.getByLabel("发送消息").click();
  await expect(page.getByRole("alert")).toContainText("会话已发生变化");
  await expect(page.getByTestId("assistant-message").last()).toContainText(
    "服务器最新记录",
  );
  await expect(page.getByRole("alert")).toContainText("a".repeat(32));
  await expect(page.locator("body")).not.toContainText(
    "SENSITIVE_SHOULD_NOT_DISPLAY",
  );
  expect(posts).toBe(1);
  expect(gets).toBeGreaterThan(0);
  await page
    .getByRole("button", { name: "重新发起请求（可能重复执行）", exact: true })
    .click();
  await expect.poll(() => posts).toBe(2);
});

test("network ambiguity never automatically repeats model call; theme and mobile remain usable", async ({
  page,
}) => {
  let posts = 0;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/health")
      return route.fulfill({ json: { status: "ok" } });
    if (path === "/api/documents") return route.fulfill({ json: [] });
    if (path === "/api/sessions")
      return route.fulfill({
        status: 201,
        json: { session_id: sid, revision: 0, turns: [] },
      });
    if (path === `/api/sessions/${sid}`)
      return route.fulfill({
        json: { session_id: sid, revision: 0, turns: [] },
      });
    if (path === "/api/workflow/chat") {
      posts++;
      return route.abort("failed");
    }
    return route.abort();
  });
  await page.goto("/");
  await page.getByLabel("切换主题").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await page.getByLabel("输入问题").fill("ambiguous question");
  await page.getByLabel("发送消息").click();
  await expect(page.getByRole("alert")).toContainText("结果未知");
  expect(posts).toBe(1);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
  await page.getByLabel("打开侧栏").click();
  await expect(
    page.getByRole("button", { name: "新建会话", exact: true }),
  ).toBeVisible();
  await page.getByLabel("关闭侧栏").click();
  await expect(page.getByLabel("输入问题")).toBeVisible();
});

test("TXT validation prevents unsupported and invalid UTF8 upload", async ({
  page,
}) => {
  let uploads = 0;
  await page.route("**/api/**", async (route) => {
    if (route.request().method() === "POST") uploads++;
    return route.fulfill({
      json: new URL(route.request().url()).pathname.endsWith("/health")
        ? { status: "ok" }
        : [],
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "知识库", exact: true }).click();
  await page
    .getByLabel("上传 TXT 文档")
    .setInputFiles({
      name: "wrong.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("x"),
    });
  await expect(page.getByRole("alert")).toContainText("仅支持 .txt");
  await page
    .getByLabel("上传 TXT 文档")
    .setInputFiles({
      name: "bad.txt",
      mimeType: "text/plain",
      buffer: Buffer.from([0xff, 0xfe]),
    });
  await expect(page.getByRole("alert")).toContainText("UTF-8");
  expect(uploads).toBe(0);
});

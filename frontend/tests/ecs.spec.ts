// Opt-in real ECS acceptance only. No intercepted routes or fake responses.
import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const base = process.env.KP_ECS_E2E_URL;
const stage = process.env.KP_ECS_E2E_STAGE;
const output = process.env.KP_ECS_E2E_OUTPUT || 'test-results/ecs';
const storage = path.join(output, 'private-browser-state.json');
const sshHost = process.env.KP_ECS_SSH_HOST || 'knowledgepilot-ecs';
test.skip(!base || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base), 'Requires actual private ECS SSH forward');
test.setTimeout(120_000);

test('real ECS: automatic tool trace and browser restore after service restart', async ({ page, request }) => {
  test.skip(stage !== 'prepare', 'Only runs before backup');
  expect(sshHost).toMatch(/^[a-zA-Z0-9_.@-]+$/);
  await mkdir(output, { recursive: true });
  await page.goto(base!);
  const created = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/sessions');
  await page.getByRole('button', { name: '新建会话', exact: true }).click();
  expect((await created).status()).toBe(201);
  await page.getByLabel('处理路径').selectOption('auto');
  await page.getByRole('textbox', { name: '输入问题' }).fill('Use the calculator tool to add 17 and 25.');
  const response = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/workflow/chat');
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  const data = await (await response).json();
  expect(data.status).toBe('completed');
  expect(data.route).toBe('tool');
  expect(data.tool_result).toBe(42);
  expect(data.trace).toEqual(['initialize', 'decide', 'tool', 'generate', 'finish']);
  await expect(page.getByTestId('assistant-message')).toContainText('42');
  await page.getByText('执行详情', { exact: true }).last().click();
  await expect(page.getByText('工具结果', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(output, 'tool-trace.png'), fullPage: true });
  await page.context().storageState({ path: storage });
  await promisify(execFile)('ssh', ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', sshHost,
    'env KP_ECS_ROOT=/srv/knowledgepilot-v17 bash /opt/knowledgepilot-v17/scripts/ecs/stack.sh restart'], { timeout: 60_000 });
  await expect.poll(async () => {
    try { return (await request.get(base + '/api/health')).status(); } catch { return 0; }
  }, { timeout: 45_000 }).toBe(200);
  await page.reload();
  await expect(page.getByTestId('assistant-message')).toContainText('42');
  await page.screenshot({ path: path.join(output, 'after-restart.png'), fullPage: true });
});

test('real ECS: browser session restored from offline backup', async ({ browser }) => {
  test.skip(stage !== 'restored', 'Only runs after fresh-directory restore');
  const context = await browser.newContext({ storageState: storage });
  try {
    const page = await context.newPage();
    await page.goto(base!);
    await expect(page.getByTestId('assistant-message')).toContainText('42');
    await page.screenshot({ path: path.join(output, 'after-backup-restore.png'), fullPage: true });
  } finally { await context.close(); }
});

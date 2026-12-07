import { beforeEach, expect, test, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { ApiError } from "./api";
import type { Session, WorkflowResult } from "./types";
const mocks = vi.hoisted(() => ({
  health: vi.fn(),
  createSession: vi.fn(),
  getSession: vi.fn(),
  listDocuments: vi.fn(),
  workflow: vi.fn(),
  clearSession: vi.fn(),
}));
vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  api: mocks,
}));
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  mocks.workflow.mockReset();
  mocks.health.mockResolvedValue({
    data: { status: "ok" },
    requestId: "health-id",
  });
  mocks.listDocuments.mockResolvedValue({ data: [], requestId: null });
  mocks.createSession.mockResolvedValue({
    data: { session_id: "a".repeat(43), revision: 0, turns: [] },
    requestId: "create-id",
  });
  mocks.getSession.mockResolvedValue({
    data: { session_id: "a".repeat(43), revision: 0, turns: [] },
    requestId: "get-id",
  });
});
function mount() {
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <App />
    </QueryClientProvider>,
  );
}
test("creates an actual session and sends schema-correct workflow, renders safe Markdown and request id", async () => {
  mocks.workflow.mockResolvedValue({
    data: {
      query: "hello",
      answer: "**真实回答** <script>bad()</script>",
      route: "direct",
      status: "completed",
      trace: ["initialize", "decide", "generate", "finish"],
      evidence: [],
      tool_result: null,
      error: null,
    },
    requestId: "actual-id",
  });
  mount();
  fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
  await waitFor(() => expect(mocks.createSession).toHaveBeenCalledTimes(1));
  fireEvent.change(screen.getByLabelText("输入问题"), {
    target: { value: "hello" },
  });
  fireEvent.click(screen.getByLabelText("发送消息"));
  await screen.findByText("真实回答");
  expect(mocks.workflow.mock.calls[0][0]).toMatchObject({
    query: "hello",
    session_id: "a".repeat(43),
    route: "auto",
  });
  expect(document.querySelector("script")).toBeNull();
  expect(screen.getAllByText("actual-id").length).toBeGreaterThan(0);
});
test("empty state explains local session and does not fabricate conversations", () => {
  mount();
  expect(screen.getByText("让知识，成为行动。")).toBeInTheDocument();
  expect(screen.queryAllByTestId("assistant-message")).toHaveLength(0);
});

test("external clear observed after conflict cannot resurrect the previous local answer", async () => {
  let revision = 0;
  mocks.getSession.mockImplementation(async () => ({
    data: {
      session_id: "a".repeat(43),
      revision,
      turns: revision === 1 ? [{ query: "first", answer: "old_answer" }] : [],
    },
    requestId: "get",
  }));
  mocks.workflow.mockImplementationOnce(async () => {
    revision = 1;
    return {
      data: {
        query: "first",
        answer: "old_answer",
        route: "direct",
        status: "completed",
        trace: [],
        evidence: [],
        tool_result: null,
        error: null,
      },
      requestId: "first",
    };
  });
  mocks.workflow.mockImplementationOnce(async () => {
    revision = 2;
    throw new ApiError("会话已发生变化", 409, "conflict");
  });
  mount();
  fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
  await waitFor(() => expect(mocks.createSession).toHaveBeenCalledTimes(1));
  fireEvent.change(screen.getByLabelText("输入问题"), {
    target: { value: "first" },
  });
  fireEvent.click(screen.getByLabelText("发送消息"));
  await screen.findByText("old_answer");
  await waitFor(() => expect(screen.getByLabelText("发送消息")).toBeDisabled());
  fireEvent.change(screen.getByLabelText("输入问题"), {
    target: { value: "second" },
  });
  await waitFor(() => expect(screen.getByLabelText("发送消息")).toBeEnabled());
  fireEvent.click(screen.getByLabelText("发送消息"));
  await screen.findByRole("alert");
  await waitFor(() =>
    expect(screen.queryByText("old_answer")).not.toBeInTheDocument(),
  );
});

test("settings cannot submit fractional retrieval limits", async () => {
  mocks.workflow.mockResolvedValue({
    data: {
      query: "x",
      answer: "ok",
      route: "direct",
      status: "completed",
      trace: [],
      evidence: [],
      tool_result: null,
      error: null,
    },
    requestId: "id",
  });
  mount();
  fireEvent.click(screen.getByRole("button", { name: "偏好设置" }));
  fireEvent.change(screen.getByLabelText("检索片段数"), {
    target: { value: "3.5" },
  });
  fireEvent.click(screen.getByRole("button", { name: "AI 对话" }));
  fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
  await waitFor(() => expect(mocks.createSession).toHaveBeenCalledTimes(1));
  fireEvent.change(screen.getByLabelText("输入问题"), {
    target: { value: "x" },
  });
  fireEvent.click(screen.getByLabelText("发送消息"));
  await waitFor(() => expect(mocks.workflow).toHaveBeenCalledTimes(1));
  expect(mocks.workflow.mock.calls[0][0].top_k).toBe(3);
});

test("a late reply stays with its original session and retains genuine details after switching back", async () => {
  const a = "a".repeat(43),
    b = "b".repeat(43);
  const rows: Record<string, Session> = {
    [a]: { session_id: a, revision: 0, turns: [] },
    [b]: { session_id: b, revision: 0, turns: [] },
  };
  mocks.createSession.mockResolvedValueOnce({ data: rows[a], requestId: null });
  mocks.createSession.mockResolvedValueOnce({ data: rows[b], requestId: null });
  mocks.getSession.mockImplementation(async (id: string) => ({
    data: rows[id],
    requestId: null,
  }));
  let complete!: (value: { data: WorkflowResult; requestId: string }) => void;
  mocks.workflow.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  mount();
  fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
  await waitFor(() => expect(mocks.createSession).toHaveBeenCalledTimes(1));
  fireEvent.change(screen.getByLabelText("输入问题"), {
    target: { value: "bound question" },
  });
  fireEvent.click(screen.getByLabelText("发送消息"));
  await waitFor(() => expect(mocks.workflow).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
  await waitFor(() => expect(mocks.createSession).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(mocks.getSession).toHaveBeenCalledWith(b));
  rows[a] = {
    session_id: a,
    revision: 1,
    turns: [{ query: "bound question", answer: "bound answer" }],
  };
  complete({
    data: {
      query: "bound question",
      answer: "bound answer",
      route: "direct",
      status: "completed",
      trace: ["finish"],
      evidence: [],
      tool_result: null,
      error: null,
    },
    requestId: "bound-request",
  });
  await waitFor(() =>
    expect(
      screen.queryByText("正在等待后端完整响应，执行中…"),
    ).not.toBeInTheDocument(),
  );
  expect(screen.queryByText("bound answer")).not.toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: "bound question" }),
  );
  await screen.findByText("bound answer");
  await waitFor(() =>
    expect(
      mocks.getSession.mock.calls.filter(([id]) => id === a).length,
    ).toBeGreaterThan(1),
  );
  expect(screen.getAllByText("bound-request").length).toBeGreaterThan(0);
});

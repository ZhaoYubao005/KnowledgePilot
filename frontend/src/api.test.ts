import { afterEach, expect, it, vi } from "vitest";
import { api, ApiError, validateTextFile } from "./api";
const mock = vi.fn();
afterEach(() => {
  vi.unstubAllGlobals();
  mock.mockReset();
});
function response(data: unknown = {}, status = 200) {
  vi.stubGlobal(
    "fetch",
    mock.mockImplementation(
      async () =>
        new Response(JSON.stringify(data), {
          status,
          headers: { "X-Request-ID": "req-123" },
        }),
    ),
  );
}
it("calls all endpoints with real backend paths and methods", async () => {
  response();
  const cases = [
    [() => api.health(), "/api/health", "GET"],
    [() => api.createSession(), "/api/sessions", "POST"],
    [() => api.getSession("a/b"), "/api/sessions/a%2Fb", "GET"],
    [() => api.clearSession("a/b"), "/api/sessions/a%2Fb", "DELETE"],
    [() => api.listDocuments(), "/api/documents", "GET"],
    [() => api.deleteDocument("a/b"), "/api/documents/a%2Fb", "DELETE"],
  ] as const;
  for (const [call, url, method] of cases) {
    expect(await call()).toEqual({ data: {}, requestId: "req-123" });
    expect(mock).toHaveBeenLastCalledWith(
      url,
      expect.objectContaining({ method }),
    );
  }
});
it("serializes workflow and agent JSON", async () => {
  response();
  const body = {
    query: "hello",
    session_id: "s",
    route: "rag" as const,
    top_k: 4,
    document_id: "doc",
  };
  await api.workflow(body);
  expect(mock).toHaveBeenLastCalledWith(
    "/api/workflow/chat",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
  );
  await api.agent({ query: "hello", max_steps: 3 });
  expect(mock).toHaveBeenLastCalledWith(
    "/api/chat",
    expect.objectContaining({
      body: JSON.stringify({ query: "hello", max_steps: 3 }),
    }),
  );
  expect(mock).toHaveBeenCalledTimes(2);
});
it("sends multipart file without overriding boundary", async () => {
  response();
  const file = new File(["text"], "note.txt");
  await api.uploadDocument(file);
  await api.updateDocument("a/b", file);
  for (const [, options] of mock.mock.calls) {
    expect(options.body.get("file")).toBe(file);
    expect(options.headers).toBeUndefined();
  }
  expect(mock.mock.calls[0][0]).toBe("/api/documents");
  expect(mock.mock.calls[1][0]).toBe("/api/documents/a%2Fb");
  expect(mock.mock.calls[1][1].method).toBe("PUT");
});
it.each([400, 404, 409, 422, 502, 503, 504, 500, 401])(
  "suppresses sensitive errors and keeps request ID (%i)",
  async (status) => {
    response(
      {
        detail: "password=SECRET /private",
        diagnostics: [{ stage: "secret" }],
      },
      status,
    );
    const error = await api.health().catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(status);
    expect(error.requestId).toBe("req-123");
    expect(error.message).not.toContain("SECRET");
    expect(error.diagnostics).toBeUndefined();
    expect(mock).toHaveBeenCalledTimes(1);
  },
);
it.each([
  "file must be UTF-8 encoded",
  "file cannot be empty",
  "file content cannot be blank",
  "only txt files are supported",
])("maps fixed document input %s", async (detail) => {
  response({ detail }, 400);
  await expect(api.health()).rejects.toThrow(/文件|文本/);
});
it("sanitizes public diagnostics", async () => {
  response(
    {
      diagnostics: [
        {
          stage: "retrieve",
          attempt: 2,
          status: "failed",
          category: "model_timeout",
          retryable: true,
          secret: "private",
        },
      ],
    },
    504,
  );
  const error = await api.health().catch((e) => e);
  expect(error.diagnostics).toEqual([
    {
      stage: "retrieve",
      attempt: 2,
      status: "failed",
      category: "model_timeout",
      retryable: true,
    },
  ]);
});
it("states uncertain network outcome without retry or exception leakage", async () => {
  vi.stubGlobal("fetch", mock.mockRejectedValue(new Error("SECRET")));
  const error = await api.createSession().catch((e) => e);
  expect(error).toMatchObject({ status: 0, requestId: null });
  expect(error.message).toMatch(/结果未知/);
  expect(error.message).toMatch(/可能.*处理/);
  expect(error.message).not.toContain("SECRET");
  expect(mock).toHaveBeenCalledTimes(1);
});
function file(bytes: Uint8Array | string, name = "a.txt") {
  const data =
    typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  return {
    name,
    size: data.byteLength,
    arrayBuffer: async () => data.buffer,
  } as File;
}
it("accepts Chinese UTF-8 with case insensitive extension", async () => {
  await expect(
    validateTextFile(file("你好", "NOTE.TXT")),
  ).resolves.toBeUndefined();
});
it.each([
  file("x", "a.pdf"),
  file(""),
  file(" \n\t"),
  file(new Uint8Array([0xff])),
  { name: "big.txt", size: 5 * 1024 * 1024 + 1 } as File,
])("rejects unsupported, empty, invalid or oversized text", async (value) => {
  await expect(validateTextFile(value)).rejects.toThrow();
});

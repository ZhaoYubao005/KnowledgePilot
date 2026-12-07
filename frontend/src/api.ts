import type {
  AgentRequest,
  AgentResult,
  ApiResult,
  DocumentInfo,
  RecoveryDiagnostic,
  Session,
  WorkflowRequest,
  WorkflowResult,
} from "./types";

const descriptions: Record<number, string> = {
  400: "请求内容无效，请检查输入。",
  401: "请求未获授权。",
  404: "会话或文档不存在，请刷新后重试。",
  409: "会话已发生变化，请先同步当前记录，再决定是否重新提交。",
  422: "请求参数不符合要求，请检查输入。",
  500: "服务内部错误，请稍后检查服务状态。",
  502: "模型服务返回了无效响应。",
  503: "模型服务暂时不可用。",
  504: "模型服务响应超时，请检查会话记录后再决定是否重新提交。",
};
const documentDescriptions: Record<string, string> = {
  "file must be UTF-8 encoded": "文件必须使用 UTF-8 编码。",
  "file cannot be empty": "文件不能为空。",
  "file content cannot be blank": "文本文件不能只包含空白。",
  "only txt files are supported": "仅支持 .txt 文本文件。",
};
const categories = new Set([
  "model_timeout",
  "model_unavailable",
  "model_response_error",
  "model_error",
  "network_timeout",
  "network_unavailable",
  "invalid_arguments",
  "tool_failed",
  "invalid_result",
]);
function safeDiagnostics(value: unknown): RecoveryDiagnostic[] | undefined {
  if (!Array.isArray(value) || value.length > 3) return undefined;
  const result: RecoveryDiagnostic[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return undefined;
    const { stage, attempt, status, category, retryable } = item as Record<
      string,
      unknown
    >;
    if (
      (stage !== "retrieve" && stage !== "tool") ||
      !Number.isInteger(attempt) ||
      (attempt as number) < 1 ||
      (attempt as number) > 3 ||
      (status !== "failed" && status !== "succeeded") ||
      !(
        category === null ||
        (typeof category === "string" && categories.has(category))
      ) ||
      typeof retryable !== "boolean"
    )
      return undefined;
    result.push({
      stage,
      attempt: attempt as number,
      status,
      category: category as string | null,
      retryable,
    });
  }
  return result.length ? result : undefined;
}
export class ApiError extends Error {
  readonly status: number;
  readonly requestId: string | null;
  readonly diagnostics?: RecoveryDiagnostic[];
  constructor(
    message: string,
    status: number,
    requestId: string | null,
    diagnostics?: RecoveryDiagnostic[],
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.requestId = requestId;
    this.diagnostics = diagnostics;
  }
}
async function request<T>(
  path: string,
  method = "GET",
  body?: BodyInit,
  headers?: HeadersInit,
): Promise<ApiResult<T>> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      ...(body === undefined ? {} : { body }),
      ...(headers === undefined ? {} : { headers }),
    });
  } catch {
    throw new ApiError(
      "网络连接中断，结果未知；请求可能已被服务处理。请检查会话或文档状态后再决定是否重新提交。",
      0,
      null,
    );
  }
  const requestId = response.headers.get("X-Request-ID");
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new ApiError(
      response.ok
        ? "服务响应格式无效，请检查当前状态后再决定是否重新提交。"
        : (descriptions[response.status] ?? "请求失败，请检查服务状态。"),
      response.status,
      requestId,
    );
  }
  if (!response.ok) {
    const object =
      data && typeof data === "object" ? (data as Record<string, unknown>) : {};
    const detail = typeof object.detail === "string" ? object.detail : "";
    const message =
      response.status === 400 && Object.hasOwn(documentDescriptions, detail)
        ? documentDescriptions[detail]
        : (descriptions[response.status] ?? "请求失败，请检查服务状态。");
    throw new ApiError(
      message,
      response.status,
      requestId,
      safeDiagnostics(object.diagnostics),
    );
  }
  return { data: data as T, requestId };
}
function json<T>(path: string, body: unknown): Promise<ApiResult<T>> {
  return request<T>(path, "POST", JSON.stringify(body), {
    "Content-Type": "application/json",
  });
}
function multipart<T>(
  path: string,
  method: string,
  file: File,
): Promise<ApiResult<T>> {
  const body = new FormData();
  body.append("file", file);
  return request<T>(path, method, body);
}
export const api = {
  health: (): Promise<ApiResult<{ status: string }>> => request("/health"),
  createSession: (): Promise<ApiResult<Session>> =>
    request("/sessions", "POST"),
  getSession: (id: string): Promise<ApiResult<Session>> =>
    request(`/sessions/${encodeURIComponent(id)}`),
  clearSession: (id: string): Promise<ApiResult<Session>> =>
    request(`/sessions/${encodeURIComponent(id)}`, "DELETE"),
  listDocuments: (): Promise<ApiResult<DocumentInfo[]>> =>
    request("/documents"),
  uploadDocument: (file: File): Promise<ApiResult<DocumentInfo>> =>
    multipart("/documents", "POST", file),
  updateDocument: (id: string, file: File): Promise<ApiResult<DocumentInfo>> =>
    multipart(`/documents/${encodeURIComponent(id)}`, "PUT", file),
  deleteDocument: (
    id: string,
  ): Promise<ApiResult<{ document_id: string; status: string }>> =>
    request(`/documents/${encodeURIComponent(id)}`, "DELETE"),
  workflow: (body: WorkflowRequest): Promise<ApiResult<WorkflowResult>> =>
    json("/workflow/chat", body),
  agent: (body: AgentRequest): Promise<ApiResult<AgentResult>> =>
    json("/chat", body),
};
export const MAX_TEXT_FILE_BYTES = 5 * 1024 * 1024;
export async function validateTextFile(file: File): Promise<void> {
  if (!file.name.toLowerCase().endsWith(".txt"))
    throw new Error("仅支持 .txt 文本文件。");
  if (file.size > MAX_TEXT_FILE_BYTES) throw new Error("文件不能超过 5 MiB。");
  if (!file.size) throw new Error("文件不能为空。");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(
      await file.arrayBuffer(),
    );
  } catch {
    throw new Error("文件必须使用 UTF-8 编码且能够读取。");
  }
  if (!text.trim()) throw new Error("文本文件不能只包含空白。");
}

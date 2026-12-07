export type Mode = "workflow" | "agent";
export type Route = "auto" | "direct" | "rag";
export interface Session {
  session_id: string;
  revision: number;
  turns: { query: string; answer: string }[];
}
export interface DocumentInfo {
  document_id: string;
  source: string;
  chunk_count: number;
}
export interface WorkflowRequest {
  query: string;
  session_id?: string;
  route?: Route;
  top_k?: number;
  document_id?: string;
}
export interface AgentRequest {
  query: string;
  session_id?: string;
  max_steps?: number;
}
export interface RecoveryDiagnostic {
  stage: "retrieve" | "tool";
  attempt: number;
  status: "failed" | "succeeded";
  category: string | null;
  retryable: boolean;
}
export interface WorkflowResult {
  query: string;
  route: Route | "tool";
  tool_result: number | null;
  evidence: { content: string; source?: string | null }[];
  answer: string;
  trace: string[];
  error: "invalid_route" | "tool_failed" | "retrieval_failed" | null;
  status: "completed" | "no_results" | "failed";
  diagnostics?: RecoveryDiagnostic[] | null;
}
export interface AgentResult {
  answer: string;
  trace: unknown[];
  stop_reason: string;
}
export interface ApiResult<T> {
  data: T;
  requestId: string | null;
}

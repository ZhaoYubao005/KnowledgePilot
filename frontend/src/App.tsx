import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronRight,
  Copy,
  FileText,
  FolderOpen,
  Layers,
  LoaderCircle,
  Menu,
  MessageSquare,
  Moon,
  Network,
  PanelRight,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { api, ApiError, validateTextFile } from "./api";
import type {
  AgentResult,
  DocumentInfo,
  Mode,
  Route,
  WorkflowResult,
} from "./types";
import { loadSessions, saveSessions, type LocalSession } from "./session-list";

type View = "chat" | "documents" | "settings";
type Outcome = {
  query: string;
  data: WorkflowResult | AgentResult;
  mode: Mode;
  requestId: string | null;
  revision?: number;
};
type SendOptions = {
  sid: string;
  query: string;
  mode: Mode;
  route: Route;
  top_k: number;
  document_id?: string;
  max_steps: number;
};
type Confirmation = {
  kind: "clear" | "remove" | "delete";
  id: string;
  title: string;
};
function isWorkflow(
  data: WorkflowResult | AgentResult,
): data is WorkflowResult {
  return "status" in data;
}
function errorValue(error: unknown): ApiError {
  return error instanceof ApiError
    ? error
    : new ApiError("操作未完成，请刷新状态后再试。", 0, null);
}
function initialTheme(): string {
  try {
    return localStorage.getItem("kp.theme") === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function ErrorBox({
  error,
  onRefresh,
  onRetry,
}: {
  error: ApiError;
  onRefresh?: () => void;
  onRetry?: () => void;
}) {
  return (
    <div className="errorbox" role="alert">
      <div>{error.message}</div>
      {error.requestId && (
        <div className="requestid">
          请求 ID：<span>{error.requestId}</span>
        </div>
      )}
      {error.diagnostics && (
        <details>
          <summary>故障诊断</summary>
          <pre className="raw-data">
            {JSON.stringify(error.diagnostics, null, 2)}
          </pre>
        </details>
      )}
      {onRefresh && <button onClick={onRefresh}>同步当前记录</button>}
      {onRetry && (
        <button onClick={onRetry}>重新发起请求（可能重复执行）</button>
      )}
    </div>
  );
}
function Markdown({ children }: { children: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ children, href }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
          img: () => <span className="muted">[外部图片已隐藏]</span>,
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
function ConfirmDialog({
  value,
  busy,
  onCancel,
  onConfirm,
}: {
  value: Confirmation;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => previous?.focus();
  }, []);
  const titles = {
    clear: "清空当前会话？",
    remove: "从本地列表移除？",
    delete: "删除文档？",
  };
  return (
    <div className="dialog-backdrop">
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dialog-title"
        ref={ref}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !busy) onCancel();
          if (e.key === "Tab") {
            const buttons = ref.current?.querySelectorAll<HTMLButtonElement>(
              "button:not(:disabled)",
            );
            if (!buttons?.length) return;
            const first = buttons[0],
              last = buttons[buttons.length - 1];
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault();
              last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <h2 id="dialog-title">{titles[value.kind]}</h2>
        <p>
          {value.kind === "clear"
            ? "将清空服务端历史并增加版本号，会话 ID 仍然保留。此操作无法撤销。"
            : value.kind === "remove"
              ? "只移除当前浏览器保存的会话入口。服务端内容仍然存在；丢失 ID 后可能无法再次访问。"
              : `将删除 ${value.title} 的原文和知识库片段。此操作无法撤销。`}
        </p>
        <div className="dialog-actions">
          <button className="secondary" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button className="primary" disabled={busy} onClick={onConfirm}>
            {busy
              ? "处理中…"
              : value.kind === "clear"
                ? "确认清空"
                : value.kind === "delete"
                  ? "确认删除"
                  : "确认移除"}
          </button>
        </div>
      </div>
    </div>
  );
}
function ExecutionPanel({
  outcome,
  visible,
  onClose,
  tab,
  setTab,
}: {
  outcome?: Outcome;
  visible: boolean;
  onClose: () => void;
  tab: "trace" | "evidence";
  setTab: (t: "trace" | "evidence") => void;
}) {
  const data = outcome?.data;
  const wf = data && isWorkflow(data) ? data : undefined;
  return (
    <aside
      className={`inspector ${visible ? "show" : ""}`}
      aria-label="执行与检索详情"
    >
      <div className="inspector-header">
        <strong>执行观察台</strong>
        <small>OBSERVABILITY</small>
        <button
          className="iconbutton inspect-open"
          aria-label="关闭执行面板"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>
      {!data ? (
        <div className="inspector-empty">
          <Network size={33} />
          <strong>每一次执行，都有迹可循</strong>发送问题后，在这里查看
          <br />
          实际节点、工具结果与检索证据。
          <div className="trace-footer">
            仅展示后端公开执行事件
            <br />
            不包含模型内部思考过程
          </div>
        </div>
      ) : (
        <div className="inspector-body">
          <div className="tabs">
            <button
              className={tab === "trace" ? "active" : ""}
              onClick={() => setTab("trace")}
            >
              执行轨迹
            </button>
            <button
              className={tab === "evidence" ? "active" : ""}
              onClick={() => setTab("evidence")}
            >
              检索证据
            </button>
          </div>
          {tab === "trace" ? (
            <>
              <p className="panel-caption">
                本次请求 /{" "}
                {outcome?.mode === "agent" ? "AGENT LOOP" : "LANGGRAPH"}
              </p>
              <div
                className={`badge ${wf?.status === "failed" ? "warning" : ""}`}
              >
                {wf ? wf.status : (data as AgentResult).stop_reason}
              </div>
              {wf && (
                <p className="notice">
                  实际路由：<strong>{wf.route}</strong>
                  {wf.error && <> · 错误分类：{wf.error}</>}
                </p>
              )}
              <ol className="trace-list">
                {data.trace.map((step, index) => (
                  <li className="trace-step" key={index}>
                    <span className="step-number">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <div>
                      {typeof step === "string" ? (
                        <strong>{step}</strong>
                      ) : (
                        <pre>{JSON.stringify(step, null, 2)}</pre>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
              {!data.trace.length && (
                <p className="panel-empty">后端本次未返回执行事件。</p>
              )}
              {wf?.tool_result != null && (
                <>
                  <p className="panel-caption">工具结果</p>
                  <pre className="raw-data">{String(wf.tool_result)}</pre>
                </>
              )}
              {wf?.diagnostics && (
                <>
                  <p className="panel-caption">恢复诊断</p>
                  <pre className="raw-data">
                    {JSON.stringify(wf.diagnostics, null, 2)}
                  </pre>
                </>
              )}
            </>
          ) : (
            <>
              <p className="panel-caption">
                检索证据 / {wf?.evidence.length ?? 0} 个片段
              </p>
              {wf?.evidence.length ? (
                wf.evidence.map((item, i) => (
                  <details className="evidence-card" key={i} open>
                    <summary>
                      <FileText size={13} />
                      {item.source || "未提供来源"}
                      <span className="muted">#{i + 1}</span>
                    </summary>
                    <p>{item.content}</p>
                  </details>
                ))
              ) : (
                <p className="panel-empty">
                  本次没有检索证据。普通 Agent 的历史接口不提供独立 Evidence
                  字段。
                </p>
              )}
            </>
          )}
          <div className="trace-footer">
            请求 ID
            <br />
            <span className="requestid">
              {outcome?.requestId || "后端未提供"}
            </span>
            <br />
            事件顺序与后端响应一致。
            <br />
            历史会话不保留执行详情，刷新后仅恢复对话。
          </div>
        </div>
      )}
    </aside>
  );
}

export default function App() {
  const client = useQueryClient();
  const [sessions, setSessions] = useState<LocalSession[]>(loadSessions);
  const [current, setCurrent] = useState<string | null>(() => {
    try {
      const id = localStorage.getItem("kp.active");
      return loadSessions().some((s) => s.id === id) ? id : null;
    } catch {
      return null;
    }
  });
  const [view, setView] = useState<View>("chat"),
    [theme, setTheme] = useState(initialTheme),
    [mobile, setMobile] = useState(false);
  const [mode, setMode] = useState<Mode>("workflow"),
    [route, setRoute] = useState<Route>("auto"),
    [topK, setTopK] = useState(3),
    [maxSteps, setMaxSteps] = useState(5),
    [documentId, setDocumentId] = useState("");
  const [draft, setDraft] = useState(""),
    [pending, setPending] = useState<SendOptions | null>(null),
    [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({}),
    [errors, setErrors] = useState<Record<string, ApiError | undefined>>({}),
    [failed, setFailed] = useState<Record<string, SendOptions | undefined>>({});
  const [globalError, setGlobalError] = useState<ApiError | null>(null),
    [docError, setDocError] = useState<ApiError | null>(null),
    [docBusy, setDocBusy] = useState(false),
    [docRequestId, setDocRequestId] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null),
    [toast, setToast] = useState(""),
    [inspect, setInspect] = useState(false),
    [tab, setTab] = useState<"trace" | "evidence">("trace");
  const endRef = useRef<HTMLDivElement>(null),
    inputRef = useRef<HTMLTextAreaElement>(null);
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => api.health(),
    refetchInterval: 30000,
  });
  const documents = useQuery({
    queryKey: ["documents"],
    queryFn: () => api.listDocuments(),
  });
  const history = useQuery({
    queryKey: ["session", current],
    queryFn: () => api.getSession(current!),
    enabled: !!current,
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("kp.theme", theme);
    } catch {
      /* in-memory theme still works */
    }
  }, [theme]);
  useEffect(() => {
    try {
      if (current) localStorage.setItem("kp.active", current);
      else localStorage.removeItem("kp.active");
    } catch {
      setToast("浏览器存储不可用，刷新后将无法自动恢复会话。");
    }
  }, [current]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 5000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [history.data, current, pending, outcomes]);
  function persist(rows: LocalSession[]) {
    setSessions(rows);
    if (!saveSessions(rows))
      setToast("浏览器存储不可用，请保管会话 ID；刷新后可能无法恢复。");
  }
  async function createSession() {
    if (busy) return;
    setBusy(true);
    setGlobalError(null);
    try {
      const { data } = await api.createSession();
      persist(
        [
          { id: data.session_id, title: "新的对话", createdAt: Date.now() },
          ...sessions,
        ].slice(0, 100),
      );
      client.setQueryData(["session", data.session_id], {
        data,
        requestId: null,
      });
      setCurrent(data.session_id);
      setDraft("");
      setView("chat");
      setMobile(false);
      setTimeout(() => inputRef.current?.focus(), 0);
      return data.session_id;
    } catch (e) {
      setGlobalError(errorValue(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  function choose(id: string) {
    setCurrent(id);
    setDraft("");
    setView("chat");
    setMobile(false);
  }
  async function submit(options?: SendOptions) {
    if (pending || busy) return;
    let sid = options?.sid || current;
    const query = options?.query || draft.trim();
    if (!query || query.length > 8000) return;
    if (!sid) sid = (await createSession()) || null;
    if (!sid) return;
    const request: SendOptions = options || {
      sid,
      query,
      mode,
      route,
      top_k: topK,
      max_steps: maxSteps,
      ...(documentId ? { document_id: documentId } : {}),
    };
    setPending(request);
    setDraft("");
    setErrors((prev) => ({ ...prev, [request.sid]: undefined }));
    setFailed((prev) => ({ ...prev, [request.sid]: undefined }));
    setView("chat");
    persist(
      (sessions.some((s) => s.id === request.sid)
        ? sessions
        : [
            { id: request.sid, title: "新的对话", createdAt: Date.now() },
            ...sessions,
          ]
      ).map((s) =>
        s.id === request.sid && s.title === "新的对话"
          ? { ...s, title: query.slice(0, 32) }
          : s,
      ),
    );
    try {
      const result =
        request.mode === "workflow"
          ? await api.workflow({
              query,
              session_id: request.sid,
              route: request.route,
              top_k: request.top_k,
              ...(request.document_id
                ? { document_id: request.document_id }
                : {}),
            })
          : await api.agent({
              query,
              session_id: request.sid,
              max_steps: request.max_steps,
            });
      setOutcomes((prev) => ({
        ...prev,
        [request.sid]: {
          query,
          data: result.data,
          mode: request.mode,
          requestId: result.requestId,
        },
      }));
      setTab("trace");
      // Fetch even if the user has switched away and the old query is inactive.
      const snapshot = await client
        .fetchQuery({
          queryKey: ["session", request.sid],
          queryFn: () => api.getSession(request.sid),
          staleTime: 0,
        })
        .catch(() => {
          setToast(
            "回答已返回，但会话历史同步失败；请刷新记录，无需重新推理。",
          );
          return undefined;
        });
      setOutcomes((prev) => ({
        ...prev,
        [request.sid]: {
          ...prev[request.sid],
          revision: snapshot?.data.revision,
        },
      }));
    } catch (e) {
      setErrors((prev) => ({ ...prev, [request.sid]: errorValue(e) }));
      setFailed((prev) => ({ ...prev, [request.sid]: request }));
      await client.invalidateQueries({ queryKey: ["session", request.sid] });
    } finally {
      setPending(null);
    }
  }
  async function confirm() {
    if (!confirmation || busy || pending || docBusy) return;
    const item = confirmation;
    setBusy(true);
    setGlobalError(null);
    try {
      if (item.kind === "clear") {
        const result = await api.clearSession(item.id);
        client.setQueryData(["session", item.id], result);
        setOutcomes((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
        setErrors((prev) => ({ ...prev, [item.id]: undefined }));
        setFailed((prev) => ({ ...prev, [item.id]: undefined }));
        setToast("服务端历史已清空，会话 ID 仍保留。");
      } else if (item.kind === "remove") {
        persist(sessions.filter((s) => s.id !== item.id));
        client.removeQueries({ queryKey: ["session", item.id] });
        setOutcomes((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
        if (current === item.id) setCurrent(null);
        setToast("已从本地列表移除，服务端数据未删除。");
      } else {
        const result = await api.deleteDocument(item.id);
        setDocRequestId(result.requestId);
        if (documentId === item.id) setDocumentId("");
        await client.invalidateQueries({ queryKey: ["documents"] });
        setToast("文档已删除。");
      }
      setConfirmation(null);
    } catch (e) {
      setConfirmation(null);
      setGlobalError(errorValue(e));
      if (item.kind === "delete")
        await client.invalidateQueries({ queryKey: ["documents"] });
    } finally {
      setBusy(false);
    }
  }
  async function fileChange(file: File | undefined, doc?: DocumentInfo) {
    if (!file || docBusy) return;
    setDocBusy(true);
    setDocError(null);
    try {
      try {
        await validateTextFile(file);
      } catch (e) {
        setDocError(
          new ApiError(
            e instanceof Error ? e.message : "文件校验失败。",
            400,
            null,
          ),
        );
        return;
      }
      const result = doc
        ? await api.updateDocument(doc.document_id, file)
        : await api.uploadDocument(file);
      setDocRequestId(result.requestId);
      await client.invalidateQueries({ queryKey: ["documents"] });
      setToast(doc ? "文档已更新。" : "文档上传完成。");
    } catch (e) {
      setDocError(errorValue(e));
      await client.invalidateQueries({ queryKey: ["documents"] });
    } finally {
      setDocBusy(false);
    }
  }
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setToast("回答已复制。");
    } catch {
      setToast("复制不可用，请选中文本手动复制。");
    }
  }
  const candidateOutcome = current ? outcomes[current] : undefined;
  const activeOutcome =
    candidateOutcome &&
    (candidateOutcome.revision === undefined ||
      candidateOutcome.revision === history.data?.data.revision)
      ? candidateOutcome
      : undefined;
  const turns = history.data?.data.turns || [];
  const latestStored =
    activeOutcome &&
    turns.length > 0 &&
    turns.at(-1)?.query === activeOutcome.query &&
    turns.at(-1)?.answer === activeOutcome.data.answer;
  const conversation =
    activeOutcome && !latestStored
      ? [
          ...turns,
          { query: activeOutcome.query, answer: activeOutcome.data.answer },
        ]
      : turns;
  const activeError = current ? errors[current] : undefined;
  function message(answer: string, index: number, outcome?: Outcome) {
    const wf = outcome && isWorkflow(outcome.data) ? outcome.data : undefined;
    return (
      <article
        className="message"
        key={`a${index}`}
        data-testid="assistant-message"
      >
        <div className="assistant-head">
          <span className="assistant-logo">
            <Layers size={15} />
          </span>
          <strong>KnowledgePilot</strong>
          <small>
            {outcome?.mode === "agent"
              ? "AGENT LOOP"
              : outcome
                ? "LANGGRAPH"
                : "会话历史"}
          </small>
        </div>
        {answer ? (
          <Markdown>{answer}</Markdown>
        ) : (
          <p className="muted">本次未生成回答。</p>
        )}
        {wf && (
          <div className={`badge ${wf.status === "failed" ? "warning" : ""}`}>
            {wf.status === "completed"
              ? "已完成"
              : wf.status === "no_results"
                ? "未找到检索证据"
                : "执行失败"}{" "}
            · {wf.route}
            {wf.error && ` · ${wf.error}`}
          </div>
        )}
        {outcome && !wf && (
          <span className="badge">
            {(outcome.data as AgentResult).stop_reason}
          </span>
        )}
        <div className="message-actions">
          <button
            className="tinybutton"
            aria-label="复制回答"
            onClick={() => void copy(answer)}
          >
            <Copy size={12} />
            复制
          </button>
          {outcome && (
            <>
              <button
                className="tinybutton"
                onClick={() => {
                  setInspect(true);
                  setTab("trace");
                }}
              >
                <Network size={12} />
                查看轨迹
              </button>
              <span>
                请求 ID：
                <span className="requestid">
                  {outcome.requestId || "未提供"}
                </span>
              </span>
            </>
          )}
        </div>
        {outcome && (
          <details className="trace-inline">
            <summary
              onClick={() => {
                setTab("trace");
              }}
            >
              执行详情
            </summary>
            <p>后端公开事件，不是模型思考过程。</p>
            <ol>
              {outcome.data.trace.map((x, i) => (
                <li key={i}>
                  {typeof x === "string" ? (
                    x
                  ) : (
                    <pre className="raw-data">{JSON.stringify(x, null, 2)}</pre>
                  )}
                </li>
              ))}
            </ol>
          </details>
        )}
      </article>
    );
  }
  return (
    <div className="app">
      {mobile && (
        <button
          className="mobile-scrim"
          aria-label="关闭导航遮罩"
          onClick={() => setMobile(false)}
        />
      )}
      <aside className={`sidebar ${mobile ? "show" : ""}`}>
        <button
          className="iconbutton mobile-menu"
          aria-label="关闭侧栏"
          style={{ position: "absolute", top: 5, right: 5 }}
          onClick={() => setMobile(false)}
        >
          <X size={16} />
        </button>
        <div className="brand">
          <div className="brandmark">
            <Layers size={21} />
          </div>
          <div>
            <strong>KnowledgePilot</strong>
            <small>YOUR KNOWLEDGE, IN ACTION</small>
          </div>
        </div>
        <button
          className="newchat"
          aria-label="新建会话"
          disabled={busy}
          onClick={() => void createSession()}
        >
          <Plus size={16} />
          新建会话<kbd>NEW</kbd>
        </button>
        <nav>
          <button
            className={`navbutton ${view === "chat" ? "active" : ""}`}
            onClick={() => {
              setView("chat");
              setMobile(false);
            }}
          >
            <MessageSquare size={16} />
            AI 对话
            <ChevronRight size={12} style={{ marginLeft: "auto" }} />
          </button>
          <button
            className={`navbutton ${view === "documents" ? "active" : ""}`}
            aria-label="知识库"
            onClick={() => {
              setView("documents");
              setMobile(false);
            }}
          >
            <BookOpen size={16} />
            知识库
            <span style={{ marginLeft: "auto", fontSize: 10 }}>
              {documents.data?.data.length ?? "—"}
            </span>
          </button>
        </nav>
        <div className="session-nav">
          <div className="sidebar-label">当前浏览器的会话</div>
          {!sessions.length && (
            <p className="notice" style={{ padding: "0 12px" }}>
              还没有会话，开始一次新的探索。
            </p>
          )}
          {sessions.map((s) => (
            <div
              className={`session-row ${current === s.id ? "selected" : ""}`}
              key={s.id}
            >
              <button className="navbutton" onClick={() => choose(s.id)}>
                <MessageSquare size={13} />
                <span className="ellipsis">{s.title}</span>
                {pending?.sid === s.id && (
                  <LoaderCircle className="spin" size={12} />
                )}
              </button>
              <button
                className="iconbutton remove"
                aria-label={`从本地移除 ${s.title}`}
                disabled={!!pending || busy}
                onClick={() =>
                  setConfirmation({ kind: "remove", id: s.id, title: s.title })
                }
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
        <button
          className={`navbutton ${view === "settings" ? "active" : ""}`}
          onClick={() => {
            setView("settings");
            setMobile(false);
          }}
        >
          <Settings2 size={16} />
          偏好设置
        </button>
        <div className="local-note">
          <ShieldCheck size={12} />
          受控本机使用 · 无用户身份认证
          <br />
          本浏览器保存会话入口。共享设备上的其他使用者可能读取历史。
        </div>
        <div className="sidebar-bottom">
          <div className="identity">
            <span className="avatar">KP</span>
            <div>
              本地工作空间<small>V1.7 · DEVELOPMENT</small>
            </div>
          </div>
          <button
            className="iconbutton"
            aria-label="切换主题"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          >
            {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <div className="crumb">
            <button
              className="iconbutton mobile-menu"
              aria-label="打开侧栏"
              onClick={() => setMobile(true)}
            >
              <Menu size={18} />
            </button>
            <span>工作空间</span>
            <ChevronRight size={12} />
            <strong>
              {view === "chat"
                ? "AI 对话"
                : view === "documents"
                  ? "知识库"
                  : "偏好设置"}
            </strong>
            <span className="title-suffix">/ KNOWLEDGEPILOT</span>
          </div>
          <div className="top-actions">
            {current && view === "chat" && (
              <div style={{ display: "flex", alignItems: "center" }}>
                <button
                  className="tinybutton"
                  aria-label="清空当前会话"
                  title="清空服务端内容，保留 ID"
                  disabled={!!pending || busy}
                  onClick={() =>
                    setConfirmation({ kind: "clear", id: current, title: "" })
                  }
                >
                  <Trash2 size={12} />
                  <span className="title-suffix">清空</span>
                </button>
              </div>
            )}
            <div
              className={`status ${health.isError ? "offline" : ""}`}
              title="健康检查仅代表 API 存活，不证明 Ollama 可用"
            >
              <span className="status-dot" />
              {health.isError
                ? "API 连接失败"
                : health.isPending
                  ? "正在连接 API"
                  : "API 已连接"}
            </div>
            <button
              className="iconbutton inspect-open"
              aria-label="打开执行面板"
              onClick={() => setInspect(!inspect)}
            >
              <PanelRight size={16} />
            </button>
          </div>
        </header>
        {globalError && (
          <div style={{ padding: "0 24px" }}>
            <ErrorBox
              error={globalError}
              onRefresh={() => {
                setGlobalError(null);
                void history.refetch();
                void documents.refetch();
              }}
            />
          </div>
        )}
        <div className="workspace">
          {view === "chat" ? (
            <section className="chatspace">
              <div className="chat-scroll">
                {!conversation.length && !pending && (
                  <div className="welcome">
                    <div className="eyebrow">
                      <span
                        style={{
                          width: 16,
                          height: 1,
                          background: "currentColor",
                        }}
                      />
                      KNOWLEDGE, CONNECTED.
                    </div>
                    <h1>让知识，成为行动。</h1>
                    <p>
                      从一个问题开始。连接你的文档与想法，
                      <br />让 AI 协助检索、计算，并看清每一步执行。
                    </p>
                    <div className="suggestions">
                      {[
                        {
                          icon: <BookOpen size={19} />,
                          title: "与知识库对话",
                          text: "从你的文档中寻找有依据的答案",
                          prompt: "请根据知识库文档，概括其中的核心内容。",
                          path: "rag" as Route,
                        },
                        {
                          icon: <Zap size={19} />,
                          title: "交给 Agent 执行",
                          text: "计算与检索，由工作流选择路径",
                          prompt: "计算 23 乘以 17。",
                          path: "auto" as Route,
                        },
                        {
                          icon: <Sparkles size={19} />,
                          title: "开启一个新想法",
                          text: "带着上下文，继续深入讨论",
                          prompt: "请帮我梳理学习 RAG 的基本步骤。",
                          path: "direct" as Route,
                        },
                      ].map((card) => (
                        <button
                          className="suggestion"
                          key={card.title}
                          onClick={() => {
                            setDraft(card.prompt);
                            setRoute(card.path);
                            inputRef.current?.focus();
                          }}
                        >
                          {card.icon}
                          <strong>
                            {card.title}
                            <ArrowUpRight
                              size={11}
                              style={{ float: "right", margin: 0 }}
                            />
                          </strong>
                          <p>{card.text}</p>
                        </button>
                      ))}
                    </div>
                    <div className="welcome-footer">
                      <span>
                        <Network size={12} />
                        真实执行轨迹
                      </span>
                      <span>
                        <FileText size={12} />
                        可查阅的文档证据
                      </span>
                      <span>
                        <ShieldCheck size={12} />
                        本地会话记忆
                      </span>
                    </div>
                  </div>
                )}
                {history.isPending && current && (
                  <p className="pending">
                    <LoaderCircle className="spin" size={14} />
                    正在读取会话…
                  </p>
                )}
                {history.isError && (
                  <ErrorBox
                    error={errorValue(history.error)}
                    onRefresh={() => void history.refetch()}
                  />
                )}
                {conversation.map((turn, index) => (
                  <div key={index}>
                    <div className="message user-message">{turn.query}</div>
                    {message(
                      turn.answer,
                      index,
                      index === conversation.length - 1
                        ? activeOutcome
                        : undefined,
                    )}
                  </div>
                ))}
                {conversation.length > 0 && !activeOutcome && (
                  <p className="notice">
                    历史会话仅恢复对话，不保留执行详情与检索证据。
                  </p>
                )}
                {pending?.sid === current && (
                  <>
                    <div className="message user-message">{pending.query}</div>
                    <p className="pending" role="status">
                      <LoaderCircle className="spin" size={14} />
                      正在等待后端完整响应，执行中…
                    </p>
                  </>
                )}
                {activeError && (
                  <ErrorBox
                    error={activeError}
                    onRefresh={() => void history.refetch()}
                    onRetry={
                      failed[current!] && !pending
                        ? () => void submit(failed[current!])
                        : undefined
                    }
                  />
                )}
                <div ref={endRef} />
              </div>
              <div className="composer-wrap">
                <form
                  className="composer"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submit();
                  }}
                >
                  <textarea
                    ref={inputRef}
                    aria-label="输入问题"
                    placeholder="向 KnowledgePilot 提问…"
                    value={draft}
                    maxLength={8000}
                    rows={2}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing
                      ) {
                        e.preventDefault();
                        void submit();
                      }
                    }}
                  />
                  <div className="composer-tools">
                    <div className="mode-pill">
                      <Layers size={13} />
                      <select
                        aria-label="执行模式"
                        value={mode}
                        onChange={(e) => setMode(e.target.value as Mode)}
                      >
                        <option value="workflow">LangGraph Workflow</option>
                        <option value="agent">普通 Agent</option>
                      </select>
                      {mode === "workflow" && (
                        <select
                          aria-label="处理路径"
                          value={route}
                          onChange={(e) => setRoute(e.target.value as Route)}
                        >
                          <option value="auto">自动路由</option>
                          <option value="direct">直接回答</option>
                          <option value="rag">知识库检索</option>
                        </select>
                      )}
                    </div>
                    <button
                      className="send"
                      aria-label="发送消息"
                      disabled={
                        !draft.trim() ||
                        !!pending ||
                        busy ||
                        (history.isError && !!current)
                      }
                      type="submit"
                    >
                      {pending ? (
                        <LoaderCircle size={16} className="spin" />
                      ) : (
                        <ArrowUp size={18} />
                      )}
                    </button>
                  </div>
                </form>
                <p className="composer-help">
                  Enter 发送 · Shift + Enter 换行 · {draft.length}/8000
                  {pending && pending.sid !== current
                    ? " · 另一个会话正在执行"
                    : ""}
                  <br />
                  回答由模型生成，请结合证据核实。会话历史按后端预算保留。
                </p>
              </div>
            </section>
          ) : view === "documents" ? (
            <section className="page">
              <div className="page-heading">
                <div>
                  <div className="eyebrow">KNOWLEDGE LIBRARY</div>
                  <h1>给回答，一份可靠的依据。</h1>
                  <p>管理上传的文本资料，让工作流从你的知识中找到答案。</p>
                </div>
                <button
                  className="secondary"
                  disabled={documents.isFetching}
                  onClick={() => void documents.refetch()}
                >
                  <RefreshCw size={13} />
                  刷新列表
                </button>
              </div>
              <div className="stats">
                <div className="stat">
                  <strong>{documents.data?.data.length ?? "—"}</strong>
                  <small>文档</small>
                </div>
                <div className="stat">
                  <strong>
                    {documents.data?.data.reduce(
                      (sum, d) => sum + d.chunk_count,
                      0,
                    ) ?? "—"}
                  </strong>
                  <small>知识片段 / CHUNKS</small>
                </div>
              </div>
              <div className="uploadbox">
                <Upload
                  size={23}
                  style={{ color: "var(--muted)", marginBottom: 13 }}
                />
                <div>
                  <label>
                    <Plus size={14} />
                    {docBusy ? "正在上传或更新，请稍候…" : "选择 TXT 文件上传"}
                    <input
                      className="sr-only"
                      type="file"
                      aria-label="上传 TXT 文档"
                      accept=".txt,text/plain"
                      disabled={docBusy}
                      onChange={(e) => {
                        void fileChange(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>
                <p>
                  仅 UTF-8 编码的非空 .txt · 前端单文件上限 5 MiB
                  <br />
                  文档会发送给本地 API 并建立检索索引。
                </p>
              </div>
              {docError && (
                <ErrorBox
                  error={docError}
                  onRefresh={() => void documents.refetch()}
                />
              )}
              {documents.isError && (
                <ErrorBox
                  error={errorValue(documents.error)}
                  onRefresh={() => void documents.refetch()}
                />
              )}
              {documents.isPending ? (
                <p className="pending">
                  <LoaderCircle size={14} className="spin" />
                  正在读取文档列表…
                </p>
              ) : documents.data?.data.length ? (
                <div className="doclist">
                  {documents.data.data.map((doc) => (
                    <div className="docrow" key={doc.document_id}>
                      <span className="docicon">
                        <FileText size={19} />
                      </span>
                      <div className="docinfo">
                        <strong>{doc.source}</strong>
                        <code>{doc.document_id}</code>
                        <small>{doc.chunk_count} 个知识片段</small>
                      </div>
                      <div className="docactions">
                        <label
                          className="secondary"
                          style={{ cursor: docBusy ? "wait" : "pointer" }}
                        >
                          更新
                          <input
                            className="sr-only"
                            type="file"
                            accept=".txt,text/plain"
                            aria-label={`更新 ${doc.source}`}
                            disabled={docBusy || busy}
                            onChange={(e) => {
                              void fileChange(e.target.files?.[0], doc);
                              e.target.value = "";
                            }}
                          />
                        </label>
                        <button
                          className="iconbutton danger"
                          aria-label={`删除 ${doc.source}`}
                          disabled={docBusy || busy || !!pending}
                          onClick={() =>
                            setConfirmation({
                              kind: "delete",
                              id: doc.document_id,
                              title: doc.source,
                            })
                          }
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                !documents.isError && (
                  <div className="inspector-empty">
                    <FolderOpen size={30} />
                    <strong>知识库还是空的</strong>上传第一份
                    TXT，让答案有据可依。
                  </div>
                )
              )}
              {docRequestId && (
                <p className="notice">
                  最近文档操作请求 ID：
                  <span className="requestid">{docRequestId}</span>
                </p>
              )}
            </section>
          ) : (
            <section className="page">
              <div className="page-heading">
                <div>
                  <div className="eyebrow">WORKSPACE PREFERENCES</div>
                  <h1>让工作台，适合你的习惯。</h1>
                  <p>
                    聊天参数只在当前页面内使用。主题和会话入口保存在当前浏览器。
                  </p>
                </div>
              </div>
              <div className="settings-grid">
                <div className="settingbox">
                  <h2>回答与检索</h2>
                  <div className="formrow">
                    <label htmlFor="top-k">检索片段数</label>
                    <input
                      id="top-k"
                      type="number"
                      min={1}
                      max={20}
                      value={topK}
                      onChange={(e) =>
                        setTopK(
                          Math.max(
                            1,
                            Math.min(
                              20,
                              Math.trunc(Number(e.target.value)) || 1,
                            ),
                          ),
                        )
                      }
                    />
                  </div>
                  <div className="formrow">
                    <label htmlFor="document-filter">限定检索文档</label>
                    <select
                      id="document-filter"
                      value={documentId}
                      onChange={(e) => setDocumentId(e.target.value)}
                    >
                      <option value="">所有文档</option>
                      {documents.data?.data.map((d) => (
                        <option key={d.document_id} value={d.document_id}>
                          {d.source}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="formrow">
                    <label htmlFor="steps">普通 Agent 最大轮数</label>
                    <input
                      id="steps"
                      type="number"
                      min={1}
                      max={10}
                      value={maxSteps}
                      onChange={(e) =>
                        setMaxSteps(
                          Math.max(
                            1,
                            Math.min(
                              10,
                              Math.trunc(Number(e.target.value)) || 1,
                            ),
                          ),
                        )
                      }
                    />
                  </div>
                  <p className="muted">
                    检索参数用于 Workflow 的 RAG 路径。普通 Agent
                    的工具选择由模型决定。
                  </p>
                </div>
                <div className="settingbox">
                  <h2>外观与数据边界</h2>
                  <div className="formrow">
                    <span>工作台主题</span>
                    <button
                      className="secondary"
                      onClick={() =>
                        setTheme(theme === "dark" ? "light" : "dark")
                      }
                    >
                      {theme === "dark" ? (
                        <Sun size={13} />
                      ) : (
                        <Moon size={13} />
                      )}
                      切换至{theme === "dark" ? "浅色" : "深色"}
                    </button>
                  </div>
                  <p className="muted">
                    浏览器仅保存会话
                    ID、展示标题与主题，不保存模型凭据或消息正文。标题可能包含问题的开头；共享设备请谨慎使用。
                  </p>
                  <p className="muted">
                    持有 Session ID
                    的客户端可能读取历史。此版本不提供登录、跨设备同步或用户身份隔离。API
                    存活不等于模型服务可用。
                  </p>
                </div>
              </div>
            </section>
          )}
          {view === "chat" && (
            <ExecutionPanel
              outcome={activeOutcome}
              visible={inspect}
              onClose={() => setInspect(false)}
              tab={tab}
              setTab={setTab}
            />
          )}
        </div>
      </main>
      {confirmation && (
        <ConfirmDialog
          value={confirmation}
          busy={busy}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => void confirm()}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          <Check size={13} style={{ display: "inline", marginRight: 7 }} />
          {toast}
        </div>
      )}
    </div>
  );
}

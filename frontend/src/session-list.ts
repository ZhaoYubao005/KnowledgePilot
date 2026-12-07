export interface LocalSession {
  id: string;
  title: string;
  createdAt: number;
}
const key = "kp.sessions.v1";
function valid(value: unknown): value is LocalSession {
  if (!value || typeof value !== "object") return false;
  const x = value as Record<string, unknown>;
  return (
    typeof x.id === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(x.id) &&
    typeof x.title === "string" &&
    x.title.length <= 80 &&
    typeof x.createdAt === "number" &&
    Number.isFinite(x.createdAt)
  );
}
export function loadSessions(): LocalSession[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(rows)
      ? rows
          .filter(valid)
          .slice(0, 100)
          .map(({ id, title, createdAt }) => ({ id, title, createdAt }))
      : [];
  } catch {
    return [];
  }
}
export function saveSessions(rows: LocalSession[]): boolean {
  try {
    localStorage.setItem(
      key,
      JSON.stringify(
        rows
          .filter(valid)
          .slice(0, 100)
          .map(({ id, title, createdAt }) => ({ id, title, createdAt })),
      ),
    );
    return true;
  } catch {
    return false;
  }
}

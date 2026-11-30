import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

import { writeConfig, readConfig } from "./config";

const DEFAULT_API_URL = "https://pythagora.bitwaysystem.com.br/api/";

type PythagoraSessionResponse = {
  access_token?: string;
  refresh_token?: string;
  message?: string;
  workspace?: { id?: string; name?: string; slug?: string };
  identity?: { is_admin?: boolean; is_collaborator?: boolean };
};

type PythagoraDailyOverview = { projects: { squad_id: number; squad_name: string; status: string }[] };
type PythagoraTimeEntry = { start: string; end: string | null; squad_id: number | null; work_type: string };

export class PythagoraApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = "PythagoraApiError";
  }
}

function apiUrl() {
  const configured = readConfig().pythagora?.apiUrl ?? process.env.WORKBENCH_PYTHAGORA_API_URL ?? DEFAULT_API_URL;
  const parsed = new URL(configured);
  if (
    parsed.protocol !== "https:" &&
    !(parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname))
  ) {
    throw new Error("Pythagora API URL must use HTTPS (HTTP is allowed only for localhost)");
  }
  return parsed.href.endsWith("/") ? parsed.href : `${parsed.href}/`;
}

function saveSession(session: PythagoraSessionResponse) {
  if (!session.access_token || !session.refresh_token) throw new Error("Pythagora did not return an access and refresh token");
  const current = readConfig().pythagora ?? {};
  writeConfig({
    pythagora: { ...current, session: { refreshToken: session.refresh_token, accessToken: session.access_token } }
  });
}

function openBrowser(url: string) {
  const [cmd, args]: [string, string[]] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url.replace(/&/g, "^&")]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // The URL is also printed for environments without a desktop browser.
  }
}

export async function beginLogin(): Promise<void> {
  const response = await fetch(new URL("slack/authorize", apiUrl()));
  const data = (await response.json().catch(() => ({}))) as { authorization_url?: string; message?: string };
  if (!response.ok || !data.authorization_url) {
    throw new Error(data.message ?? `Could not start Pythagora login (${response.status})`);
  }
  process.stdout.write(`\nAbra este endereço para entrar com Slack:\n${data.authorization_url}\n\n`);
  openBrowser(data.authorization_url);
}

export function connectFromOAuthResponse(raw: string): void {
  let session: PythagoraSessionResponse;
  try {
    session = JSON.parse(raw) as PythagoraSessionResponse;
  } catch {
    throw new Error("Paste the JSON response shown after Slack sign-in (it must include access_token and refresh_token)");
  }
  saveSession(session);
}

export function disconnect() {
  const current = readConfig().pythagora;
  if (!current) return false;
  writeConfig({ pythagora: { ...current, session: undefined } });
  return Boolean(current.session);
}

export function sessionConfigured() {
  return Boolean(readConfig().pythagora?.session);
}

function decodeExpiry(token: string): number | undefined {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as { exp?: unknown };
    return typeof payload.exp === "number" ? payload.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

async function refreshSession(): Promise<void> {
  const current = readConfig().pythagora;
  if (!current?.session) throw new Error("Pythagora is not connected. Run: workbench config pythagora login");
  const response = await fetch(new URL("auth/refresh", apiUrl()), {
    headers: { authorization: `Bearer ${current.session.refreshToken}` },
    method: "PUT"
  });
  const payload = (await response.json().catch(() => ({}))) as PythagoraSessionResponse;
  if (!response.ok || !payload.access_token) {
    if (response.status === 401 || response.status === 403 || response.status === 422) disconnect();
    throw new Error(payload.message ?? `Could not refresh the Pythagora session (${response.status}); reconnect if needed`);
  }
  const config = readConfig().pythagora!;
  saveSession({ ...payload, refresh_token: payload.refresh_token ?? current.session.refreshToken });
  // Keep non-session settings exactly as configured.
  if (config.apiUrl) writeConfig({ pythagora: { ...readConfig().pythagora!, apiUrl: config.apiUrl } });
}

async function request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  let session = readConfig().pythagora?.session;
  if (!session) throw new Error("Pythagora is not connected. Run: workbench config pythagora login");
  const expiry = decodeExpiry(session.accessToken);
  if (expiry !== undefined && expiry <= Date.now() + 30_000) {
    await refreshSession();
    session = readConfig().pythagora?.session;
  }
  const response = await fetch(new URL(path, apiUrl()), {
    ...init,
    headers: { authorization: `Bearer ${session!.accessToken}`, accept: "application/json", ...init.headers }
  });
  const payload = (await response.json().catch(() => ({}))) as T & { message?: string; error?: string };
  if (response.status === 401 && retry) {
    await refreshSession();
    return request<T>(path, init, false);
  }
  if (!response.ok)
    throw new PythagoraApiError(payload.message ?? payload.error ?? `Pythagora API returned ${response.status}`, response.status);
  return payload;
}

export async function getTimesForDay(day: string): Promise<PythagoraTimeEntry[]> {
  const response = await request<{ days: { date: string; entries: PythagoraTimeEntry[] }[] }>(
    `v1/internal/ritos/timesheet?start=${encodeURIComponent(day)}&end=${encodeURIComponent(day)}`
  );
  return response.days.find((item) => item.date === day)?.entries ?? [];
}

export async function getDailyOverview(day: string): Promise<PythagoraDailyOverview> {
  return request<PythagoraDailyOverview>(`v1/internal/ritos/daily?week=${encodeURIComponent(day)}`);
}

export async function getDaily(squadId: number, day: string): Promise<{ entry: unknown | null }> {
  return request<{ entry: unknown | null }>(`v1/internal/ritos/daily/${squadId}/${day}`);
}

export async function submitDaily(payload: {
  squad_id: number;
  day: string;
  yesterday: string;
  today: string;
  blockers: string;
  need_help: boolean;
}) {
  return request<{ entry?: { id?: number } }>("v1/internal/ritos/daily", {
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    method: "POST"
  });
}

export async function submitTime(payload: {
  request_id: string;
  squad_id: number;
  work_type: "regular" | "extra";
  description: string;
  start: string;
  end: string;
  tz: string;
}) {
  return request<{ entry?: { id?: number } }>("v1/internal/ritos/timesheet/entries/manual", {
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    method: "POST"
  });
}

export function requestId(value: string) {
  return createHash("sha256").update(`workbench:${value}`).digest("hex");
}

export type { PythagoraDailyOverview, PythagoraTimeEntry };

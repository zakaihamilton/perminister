import { createHmac, timingSafeEqual } from "node:crypto";
import { MAX_CONSUMER_SESSION_LIFETIME_MS } from "./domain";

export const LEGACY_SESSION_COOKIE = "perminister_session";
export const HOST_SESSION_COOKIE = "__Host-perminister_session";
export const LEGACY_SESSION_ACTIVITY_COOKIE = "perminister_session_activity";
export const HOST_SESSION_ACTIVITY_COOKIE = "__Host-perminister_session_activity";

export const DEFAULT_SESSION_IDLE_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_SESSION_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
export const SESSION_ACTIVITY_REFRESH_INTERVAL_MS = 15 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 60 * 1000;
const SESSION_TOKEN_PATTERN = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{40,})$/i;
const ACTIVITY_COOKIE_PATTERN = /^([0-9a-f-]{36})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/i;

export interface CookieReader {
  get(name: string): { value: string } | undefined;
}

export function isProductionCookies(): boolean {
  return process.env.NODE_ENV === "production";
}

export function sessionCookieName(): string {
  return isProductionCookies() ? HOST_SESSION_COOKIE : LEGACY_SESSION_COOKIE;
}

export function sessionActivityCookieName(): string {
  return isProductionCookies() ? HOST_SESSION_ACTIVITY_COOKIE : LEGACY_SESSION_ACTIVITY_COOKIE;
}

export function sessionIdleTimeoutMs(): number {
  const configured = Number(process.env.PERMINISTER_SESSION_IDLE_TIMEOUT_MS);
  if (!Number.isFinite(configured) || configured <= 0) {
    return DEFAULT_SESSION_IDLE_TIMEOUT_MS;
  }
  return Math.min(
    MAX_CONSUMER_SESSION_LIFETIME_MS,
    Math.max(MIN_SESSION_IDLE_TIMEOUT_MS, Math.floor(configured)),
  );
}

export function sessionCookieOptions(maxAgeSeconds = MAX_CONSUMER_SESSION_LIFETIME_MS / 1000) {
  return {
    httpOnly: true,
    secure: isProductionCookies(),
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSeconds,
    priority: "high" as const,
  };
}

export function sessionActivityCookieOptions() {
  return {
    httpOnly: true,
    secure: isProductionCookies(),
    sameSite: "lax" as const,
    path: "/",
    maxAge: Math.floor(sessionIdleTimeoutMs() / 1000),
    priority: "medium" as const,
  };
}

export function readSessionCookieToken(cookies: CookieReader): string | undefined {
  if (isProductionCookies()) {
    return (
      cookies.get(HOST_SESSION_COOKIE)?.value ?? cookies.get(LEGACY_SESSION_COOKIE)?.value
    );
  }
  return cookies.get(LEGACY_SESSION_COOKIE)?.value ?? cookies.get(HOST_SESSION_COOKIE)?.value;
}

export function readSessionActivityCookieValue(cookies: CookieReader): string | undefined {
  if (isProductionCookies()) {
    return (
      cookies.get(HOST_SESSION_ACTIVITY_COOKIE)?.value ??
      cookies.get(LEGACY_SESSION_ACTIVITY_COOKIE)?.value
    );
  }
  return (
    cookies.get(LEGACY_SESSION_ACTIVITY_COOKIE)?.value ??
    cookies.get(HOST_SESSION_ACTIVITY_COOKIE)?.value
  );
}

export function extractSessionIdFromToken(token: string | null | undefined): string | null {
  if (!token) return null;
  const match = SESSION_TOKEN_PATTERN.exec(token);
  return match ? match[1] : null;
}

function activitySigningKey(): string | null {
  const configured =
    process.env.PERMINISTER_IDENTITY_INDEX_SECRET?.trim() ||
    process.env.PERMINISTER_WRITE_PROXY_SECRET?.trim();
  if (configured) return configured;
  return isProductionCookies() ? null : "perminister-dev-session-activity";
}

function signActivityPayload(payload: string, key: string): string {
  return createHmac("sha256", key)
    .update(`perminister-session-activity\0${payload}`)
    .digest("base64url");
}

export function createSessionActivityCookieValue(
  sessionId: string,
  nowMs = Date.now(),
): string | null {
  const key = activitySigningKey();
  if (!key) return null;
  const unixSeconds = Math.floor(nowMs / 1000);
  const payload = `${sessionId}.${unixSeconds}`;
  const signature = signActivityPayload(payload, key);
  return `${payload}.${signature}`;
}

export function parseSessionActivityCookie(
  value: string | null | undefined,
  expectedSessionId: string,
  nowMs = Date.now(),
): number | null {
  if (!value) return null;
  const key = activitySigningKey();
  if (!key) return null;
  const match = ACTIVITY_COOKIE_PATTERN.exec(value);
  if (!match) return null;
  const [, sessionId, rawSeconds, signature] = match;
  if (sessionId !== expectedSessionId) return null;
  const expected = signActivityPayload(`${sessionId}.${rawSeconds}`, key);
  const actualBuf = Buffer.from(signature, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }
  const timestampMs = Number(rawSeconds) * 1000;
  if (!Number.isFinite(timestampMs) || timestampMs > nowMs + MAX_CLOCK_SKEW_MS) {
    return null;
  }
  return timestampMs;
}

export function refreshedSessionActivityCookie(
  cookies: CookieReader,
  nowMs = Date.now(),
): { name: string; value: string; options: ReturnType<typeof sessionActivityCookieOptions> } | null {
  const sessionId = extractSessionIdFromToken(readSessionCookieToken(cookies));
  if (!sessionId) return null;
  const activityValue = readSessionActivityCookieValue(cookies);
  const lastActivityMs = parseSessionActivityCookie(activityValue, sessionId, nowMs);
  if (lastActivityMs === null) return null;
  const idleMs = nowMs - lastActivityMs;
  if (idleMs > sessionIdleTimeoutMs() || idleMs < SESSION_ACTIVITY_REFRESH_INTERVAL_MS) {
    return null;
  }
  const nextValue = createSessionActivityCookieValue(sessionId, nowMs);
  if (!nextValue) return null;
  return {
    name: sessionActivityCookieName(),
    value: nextValue,
    options: sessionActivityCookieOptions(),
  };
}

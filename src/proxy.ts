import { isIP } from "node:net";
import { type NextRequest, NextResponse } from "next/server";
import {
  GOOGLE_LOGIN_CALLBACK_PATH,
  legacyConsumerAuthorizationEnabled,
  parseConsumerAuthorizationRequest,
} from "@/lib/auth/consumer-sso";
import { safeDashboardReturnPath } from "@/lib/auth/http";
import { FEDERATED_OIDC_CALLBACK_PATH } from "@/lib/auth/federated-oidc";
import { getOAuthAuthorizationClient } from "@/lib/auth/service";
import { invitationFormActionOrigin } from "@/lib/auth/service/invitation-preverification";
import { refreshedSessionActivityCookie } from "@/lib/auth/session-cookies";
import { lastValidForwardedIp } from "@/lib/client-ip";
import {
  buildContentSecurityPolicy,
  CONTENT_SECURITY_POLICY_HEADER,
  CSP_NONCE_HEADER,
  generateCspNonce,
} from "@/lib/csp";
import { currentDeploymentId, currentWriterRevision } from "@/lib/deployment";
import {
  getConfiguredWriteProxySecret,
  matchesWriteProxySecret,
  WRITE_PROXY_SECRET_HEADER,
} from "@/lib/write-proxy-secret";

const PUBLIC_ORIGIN_HOST_HEADER = "x-perminister-public-host";
const PUBLIC_ORIGIN_PROTOCOL_HEADER = "x-perminister-public-proto";
const PROXY_CLIENT_IP_HEADER = "x-perminister-client-ip";
const INTERNAL_PROXY_HEADERS = [
  PUBLIC_ORIGIN_HOST_HEADER,
  PUBLIC_ORIGIN_PROTOCOL_HEADER,
  PROXY_CLIENT_IP_HEADER,
  WRITE_PROXY_SECRET_HEADER,
] as const;
const RELEASE_ID_HEADER = "x-perminister-release-id";
const RELEASE_MISMATCH_HEADER = "x-perminister-release-mismatch";
const ACTION_NOT_FOUND_HEADER = "x-nextjs-action-not-found";
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const HOP_BY_HOP_HEADERS = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];
const CLIENT_IP_HEADERS = [
  "x-vercel-forwarded-for",
  "cf-connecting-ip",
  "x-real-ip",
  "x-forwarded-for",
];
const HEALTH_PATHS = new Set(["/api/health", "/api/ready", "/api/live"]);
const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

function errorResponse(status: number, error: string, extraHeaders?: HeadersInit): Response {
  return Response.json({ error }, { status, headers: { ...NO_STORE_HEADERS, ...extraHeaders } });
}

function isWriterRuntime(): boolean {
  if (process.env.PERMINISTER_DEPLOYMENT_PROFILE === "self-hosted") return false;
  return (
    process.env.PERMINISTER_WRITER_MODE === "true" ||
    (process.env.NODE_ENV === "production" && process.env.VERCEL !== "1")
  );
}

function isHttpsRequest(request: NextRequest): boolean {
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwardedProto === "https") return true;
  if (forwardedProto === "http") return false;
  return request.nextUrl.protocol === "https:";
}

function nextWithSanitizedRequestHeaders(
  request: NextRequest,
  options?: { formActionTarget?: string | null },
): NextResponse {
  const headers = new Headers(request.headers);
  for (const name of INTERNAL_PROXY_HEADERS) headers.delete(name);
  headers.delete(CSP_NONCE_HEADER);
  headers.delete(CONTENT_SECURITY_POLICY_HEADER);

  const nonce = generateCspNonce();
  const contentSecurityPolicy = buildContentSecurityPolicy({
    nonce,
    pathname: request.nextUrl.pathname,
    formActionTarget: options?.formActionTarget,
    isHttps: isHttpsRequest(request),
  });
  headers.set(CSP_NONCE_HEADER, nonce);
  headers.set(CONTENT_SECURITY_POLICY_HEADER, contentSecurityPolicy);

  const response = NextResponse.next({ request: { headers } });
  response.headers.set(CONTENT_SECURITY_POLICY_HEADER, contentSecurityPolicy);

  const refreshedActivity = refreshedSessionActivityCookie(request.cookies);
  if (refreshedActivity) {
    response.cookies.set(
      refreshedActivity.name,
      refreshedActivity.value,
      refreshedActivity.options,
    );
  }
  return response;
}

async function readFormReturnTo(request: NextRequest): Promise<string | null | undefined> {
  try {
    const values = (await request.clone().formData()).getAll("returnTo");
    if (values.length === 0) return undefined;
    if (values.length !== 1 || typeof values[0] !== "string") return null;
    return values[0];
  } catch {
    return undefined;
  }
}

function refreshTarget(
  request: NextRequest,
  formReturnTo?: { value: string | null | undefined },
): URL {
  let target = new URL(request.url);
  const actionPath = request.nextUrl.pathname.startsWith("/actions/");
  const actionReturnPath = actionPath
    ? safeDashboardReturnPath(request, formReturnTo?.value)
    : null;
  const referer = request.headers.get("referer");

  if (actionPath) {
    target = actionReturnPath
      ? new URL(actionReturnPath, request.url)
      : new URL("/dashboard", request.url);
  } else if (referer) {
    try {
      const referringPage = new URL(referer);
      if (
        referringPage.origin === request.nextUrl.origin &&
        !referringPage.pathname.startsWith("/actions/")
      ) {
        target = referringPage;
      }
    } catch {
      // Fall back to the request URL when the browser omits a valid page URL.
    }
  }

  if (target.pathname === "/login/submit") {
    target = new URL("/login", request.url);
  } else if (target.pathname === "/logout/submit") {
    target = new URL("/login", request.url);
  }
  target.searchParams.set("__perminister_action", "refresh");
  return target;
}

async function staleActionResponse(
  request: NextRequest,
  formReturnTo?: { value: string | null | undefined },
): Promise<Response> {
  const target = refreshTarget(
    request,
    formReturnTo ?? { value: await readFormReturnTo(request) },
  );
  const location = `${target.pathname}${target.search}`;
  if (request.headers.has("next-action")) {
    return new Response(null, {
      status: 200,
      headers: {
        ...NO_STORE_HEADERS,
        "Content-Type": "text/plain; charset=utf-8",
        "x-action-redirect": `${location};replace`,
      },
    });
  }

  return new Response(null, {
    status: 303,
    headers: { ...NO_STORE_HEADERS, Location: target.toString() },
  });
}

function isReadMethod(method: string): boolean {
  return method === "GET" || method === "HEAD";
}

async function consumerAuthorizationFormActionTarget(
  request: NextRequest,
): Promise<string | null> {
  if (request.nextUrl.pathname !== "/oauth/authorize" || request.method !== "GET") {
    return null;
  }

  const params = request.nextUrl.searchParams;
  const clientId = params.get("client_id") ?? "";
  const client = await getOAuthAuthorizationClient(clientId, params.get("resource")).catch(
    () => null,
  );
  const authorization = parseConsumerAuthorizationRequest(params, client, {
    allowLegacy: legacyConsumerAuthorizationEnabled(),
  });
  if (!authorization) return null;

  const callback = new URL(authorization.redirectUri);
  return `${callback.origin}${callback.pathname}`;
}

async function invitationFormActionTarget(request: NextRequest): Promise<string | null> {
  if (request.method !== "GET") return null;
  const path = request.nextUrl.pathname;
  const key = path === "/accept-invitation" ? "token" : path === "/register" ? "invitationToken" : null;
  if (!key) return null;
  const tokens = request.nextUrl.searchParams.getAll(key);
  if (tokens.length !== 1) return null;
  return invitationFormActionOrigin(tokens[0]).catch(() => null);
}

function removeHopByHopHeaders(headers: Headers): void {
  const connectionTokens = headers.get("connection");

  for (const header of HOP_BY_HOP_HEADERS) headers.delete(header);
  for (const token of connectionTokens?.split(",") ?? []) {
    const name = token.trim();
    if (name) headers.delete(name);
  }
}

function extractTrustedClientIp(headers: Headers): string | null {
  for (const name of ["x-vercel-forwarded-for", "cf-connecting-ip", "x-real-ip"]) {
    const raw = headers.get(name);
    if (!raw) continue;
    const candidate = raw.split(",")[0]?.trim();
    if (candidate && isIP(candidate)) return candidate;
  }
  return lastValidForwardedIp(headers.get("x-forwarded-for"));
}

function forwardHeaders(request: NextRequest, secret: string): Headers {
  const headers = new Headers(request.headers);
  const clientIp = extractTrustedClientIp(request.headers);
  removeHopByHopHeaders(headers);
  for (const ipHeader of CLIENT_IP_HEADERS) headers.delete(ipHeader);
  headers.delete(PROXY_CLIENT_IP_HEADER);
  if (clientIp) headers.set(PROXY_CLIENT_IP_HEADER, clientIp);
  headers.delete("content-length");
  headers.delete("host");
  headers.set(WRITE_PROXY_SECRET_HEADER, secret);
  // Next's default same-origin check for stale Server Action posts uses this public host.
  headers.set("x-forwarded-host", request.headers.get("host") ?? request.nextUrl.host);
  headers.set("x-forwarded-proto", request.nextUrl.protocol.replace(/:$/, ""));
  // Preserve the browser-facing origin across the writer hop, where the host is rewritten.
  headers.set(PUBLIC_ORIGIN_HOST_HEADER, request.headers.get("host") ?? request.nextUrl.host);
  headers.set(PUBLIC_ORIGIN_PROTOCOL_HEADER, request.nextUrl.protocol.replace(/:$/, ""));
  const releaseId = currentWriterRevision();
  if (releaseId) headers.set(RELEASE_ID_HEADER, releaseId);
  return headers;
}

function responseHeaders(upstream: Response, writerOrigin: string): Headers {
  const headers = new Headers(upstream.headers);
  removeHopByHopHeaders(headers);
  // Fetch may decompress the upstream body, so the origin's length and encoding no longer apply.
  headers.delete("content-encoding");
  headers.delete("content-length");

  const location = headers.get("location");
  if (location) {
    try {
      const redirect = new URL(location, writerOrigin);
      if (redirect.origin === writerOrigin) {
        headers.set("location", `${redirect.pathname}${redirect.search}${redirect.hash}`);
      }
    } catch {
      // Preserve a non-URL Location value; the browser will handle it as the origin intended.
    }
  }

  return headers;
}

function getWriterOrigin(allowLocalHttp: boolean): string | null {
  const configuredUrl = process.env.PERMINISTER_WRITE_PROXY_URL;
  if (!configuredUrl) return null;

  try {
    const writerUrl = new URL(configuredUrl);
    const localHost = new Set(["localhost", "127.0.0.1", "[::1]"]).has(writerUrl.hostname);
    const secureProtocol = writerUrl.protocol === "https:";
    const localDevelopmentProtocol = allowLocalHttp && localHost && writerUrl.protocol === "http:";
    if (
      (!secureProtocol && !localDevelopmentProtocol) ||
      writerUrl.username ||
      writerUrl.password ||
      writerUrl.pathname !== "/" ||
      writerUrl.search ||
      writerUrl.hash
    ) {
      return null;
    }
    return writerUrl.origin;
  } catch {
    return null;
  }
}

function writerRequest(request: NextRequest): Response {
  if (isReadMethod(request.method)) {
    if (!HEALTH_PATHS.has(request.nextUrl.pathname)) {
      return errorResponse(404, "Not found.");
    }

    if (request.nextUrl.pathname === "/api/ready" && !getConfiguredWriteProxySecret()) {
      return errorResponse(503, "The writer service is not configured.");
    }

    return NextResponse.next();
  }

  if (!WRITE_METHODS.has(request.method)) {
    return errorResponse(405, "Method not allowed.");
  }

  const secret = getConfiguredWriteProxySecret();
  if (!secret) return errorResponse(503, "The writer service is not configured.");
  if (!matchesWriteProxySecret(request.headers.get(WRITE_PROXY_SECRET_HEADER), secret)) {
    return errorResponse(403, "Forbidden.");
  }

  if (process.env.NODE_ENV === "production") {
    const expectedReleaseId = request.headers.get(RELEASE_ID_HEADER);
    const currentReleaseId = currentWriterRevision();
    if (!expectedReleaseId || !currentReleaseId || expectedReleaseId !== currentReleaseId) {
      return errorResponse(503, "The writer is on a different deployment.", {
        [RELEASE_MISMATCH_HEADER]: "1",
      });
    }
  }

  const headers = new Headers(request.headers);
  headers.delete(WRITE_PROXY_SECRET_HEADER);
  headers.delete(CSP_NONCE_HEADER);
  return NextResponse.next({ request: { headers } });
}

async function proxyWrite(request: NextRequest, method = request.method): Promise<Response> {
  const authorizationRead = method === "GET" && request.nextUrl.pathname === "/oauth/authorize";
  if (!WRITE_METHODS.has(method) && !authorizationRead) {
    return errorResponse(405, "Method not allowed.");
  }

  const hostedVercel = process.env.VERCEL === "1" && process.env.VERCEL_ENV !== "development";
  if (hostedVercel && process.env.VERCEL_ENV !== "production") {
    return errorResponse(503, "Mutations are only enabled in the production deployment.");
  }

  const secret = getConfiguredWriteProxySecret();
  const writerOrigin = getWriterOrigin(!hostedVercel && process.env.NODE_ENV !== "production");
  if (!secret || !writerOrigin) {
    return errorResponse(503, "The mutation proxy is not configured.");
  }

  const destination = new URL(`${request.nextUrl.pathname}${request.nextUrl.search}`, writerOrigin);
  const formReturnTo =
    method === "POST" && request.nextUrl.pathname.startsWith("/actions/")
      ? { value: await readFormReturnTo(request) }
      : undefined;
  const body =
    isReadMethod(method) || (method === "POST" && request.method === "GET")
      ? undefined
      : await request.arrayBuffer();

  try {
    const upstream = await fetch(destination, {
      method,
      headers: forwardHeaders(request, secret),
      ...(body ? { body } : {}),
      cache: "no-store",
      redirect: "manual",
    });

    if (upstream.headers.get(ACTION_NOT_FOUND_HEADER) === "1") {
      console.warn("Server action deployment skew detected", {
        path: request.nextUrl.pathname,
        clientReleaseId: request.headers.get("x-deployment-id"),
        currentReleaseId: currentDeploymentId(),
      });
      return staleActionResponse(request, formReturnTo);
    }

    if (upstream.headers.get(RELEASE_MISMATCH_HEADER) === "1") {
      console.warn("Mutation blocked while deployments are out of sync", {
        path: request.nextUrl.pathname,
        currentReleaseId: currentWriterRevision(),
      });
      if (request.headers.get("accept")?.includes("application/json")) {
        return errorResponse(503, "Perminister is updating. Reload the page and try again.");
      }
      return staleActionResponse(request, formReturnTo);
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders(upstream, writerOrigin),
    });
  } catch {
    return errorResponse(502, "The writer service could not be reached.");
  }
}

export async function proxy(request: NextRequest): Promise<Response> {
  if (process.env.PERMINISTER_DEPLOYMENT_PROFILE === "self-hosted") {
    const formActionTarget =
      request.nextUrl.pathname === "/oauth/authorize" && request.method === "GET"
        ? await consumerAuthorizationFormActionTarget(request)
        : await invitationFormActionTarget(request);
    return nextWithSanitizedRequestHeaders(request, { formActionTarget });
  }

  if (
    process.env.NODE_ENV === "development" &&
    process.env.PERMINISTER_UI_PREVIEW === "1" &&
    !isReadMethod(request.method)
  ) {
    return errorResponse(403, "Mutations are disabled in UI preview mode.");
  }
  const hostedVercel = process.env.VERCEL === "1" && process.env.VERCEL_ENV !== "development";
  const hasLocalProxyConfiguration = Boolean(
    process.env.PERMINISTER_WRITE_PROXY_URL || process.env.PERMINISTER_WRITE_PROXY_SECRET,
  );
  const shouldUseLocalWriteProxy =
    !hostedVercel && !isWriterRuntime() && hasLocalProxyConfiguration;
  if (request.nextUrl.pathname === "/oauth/authorize" && request.method === "GET") {
    if (
      (hostedVercel && process.env.VERCEL_ENV === "production") ||
      shouldUseLocalWriteProxy
    ) {
      return proxyWrite(request, "GET");
    }

    const formActionTarget = await consumerAuthorizationFormActionTarget(request);
    return nextWithSanitizedRequestHeaders(request, { formActionTarget });
  }

  const googleOAuthCallback =
    request.nextUrl.pathname === GOOGLE_LOGIN_CALLBACK_PATH && request.method === "GET";
  if (googleOAuthCallback && (hostedVercel || shouldUseLocalWriteProxy)) {
    return proxyWrite(request, "POST");
  }

  const federatedOidcCallback =
    request.nextUrl.pathname === FEDERATED_OIDC_CALLBACK_PATH && request.method === "GET";
  if (federatedOidcCallback && (hostedVercel || shouldUseLocalWriteProxy)) {
    return proxyWrite(request, "POST");
  }

  if (hostedVercel) {
    if (isReadMethod(request.method)) {
      return nextWithSanitizedRequestHeaders(request, { formActionTarget: await invitationFormActionTarget(request) });
    }
    const clientReleaseId = request.headers.get("x-deployment-id");
    const currentReleaseId = currentDeploymentId();
    if (
      request.method === "POST" &&
      clientReleaseId &&
      currentReleaseId &&
      clientReleaseId !== currentReleaseId
    ) {
      console.warn("Stale page submission refreshed", {
        path: request.nextUrl.pathname,
        clientReleaseId,
        currentReleaseId,
      });
      return staleActionResponse(request);
    }
    return proxyWrite(request);
  }

  if (isWriterRuntime()) return writerRequest(request);

  if (!isReadMethod(request.method)) {
    if (shouldUseLocalWriteProxy) return proxyWrite(request);
  }

  return nextWithSanitizedRequestHeaders(request, { formActionTarget: await invitationFormActionTarget(request) });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|icon\\.svg|robots\\.txt|sitemap\\.xml).*)"],
};

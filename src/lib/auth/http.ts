export const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
};

export function noStoreJsonResponse(
  body: unknown,
  status = 200,
  unauthorizedChallenge?: string,
): Response {
  return Response.json(body, {
    status,
    headers: {
      ...NO_STORE_HEADERS,
      ...(status === 401 && unauthorizedChallenge
        ? { "WWW-Authenticate": unauthorizedChallenge }
        : {}),
    },
  });
}

export function uniqueFormValue(params: URLSearchParams, name: string): string | null {
  const values = params.getAll(name);
  return values.length === 1 ? (values[0] ?? null) : null;
}

export function safeDashboardReturnPath(
  request: Request,
  returnToOverride?: string | null,
): string | null {
  const requestUrl = new URL(request.url);
  const returnTo =
    returnToOverride === undefined
      ? requestUrl.searchParams.get("returnTo")
      : returnToOverride;
  if (!returnTo) return null;

  try {
    const target = new URL(returnTo, requestUrl.origin);
    if (target.origin !== requestUrl.origin || !target.pathname.startsWith("/dashboard/")) {
      return null;
    }
    return `${target.pathname}${target.search}`;
  } catch {
    return null;
  }
}

const PUBLIC_ORIGIN_HOST_HEADER = "x-perminister-public-host";
const PUBLIC_ORIGIN_PROTOCOL_HEADER = "x-perminister-public-proto";

function trustsWriteProxyHeaders(): boolean {
  if (process.env.PERMINISTER_DEPLOYMENT_PROFILE === "self-hosted") return false;
  return (
    process.env.PERMINISTER_WRITER_MODE === "true" ||
    (process.env.NODE_ENV === "production" && process.env.VERCEL !== "1")
  );
}

function configuredSelfHostedOrigin(): string | null {
  if (process.env.PERMINISTER_DEPLOYMENT_PROFILE !== "self-hosted") return null;
  const configured = process.env.PERMINISTER_PUBLIC_ORIGIN?.trim();
  if (!configured) return null;
  try {
    const origin = new URL(configured);
    if (
      (origin.protocol !== "https:" && origin.protocol !== "http:") ||
      (process.env.NODE_ENV === "production" && origin.protocol !== "https:") ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash ||
      origin.username ||
      origin.password
    ) {
      return null;
    }
    return origin.origin;
  } catch {
    return null;
  }
}

function getProxyPublicOrigin(request: Request): string | null {
  if (!trustsWriteProxyHeaders()) return null;
  const host = request.headers.get(PUBLIC_ORIGIN_HOST_HEADER);
  const protocol = request.headers.get(PUBLIC_ORIGIN_PROTOCOL_HEADER);
  if (!host || (protocol !== "http" && protocol !== "https")) return null;

  try {
    const origin = new URL(`${protocol}://${host}`);
    if (
      origin.host.toLowerCase() !== host.toLowerCase() ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash ||
      origin.username ||
      origin.password
    ) {
      return null;
    }
    return origin.origin;
  } catch {
    return null;
  }
}

function publicRequestOrigin(request: Request): string {
  const selfHostedOrigin = configuredSelfHostedOrigin();
  if (selfHostedOrigin) return selfHostedOrigin;

  const trustedProxy = trustsWriteProxyHeaders();
  const host =
    (trustedProxy ? request.headers.get(PUBLIC_ORIGIN_HOST_HEADER) : null) ??
    request.headers.get("host");

  for (const sourceHeader of [request.headers.get("origin"), request.headers.get("referer")]) {
    if (!sourceHeader) continue;
    try {
      const source = new URL(sourceHeader);
      if (
        source.host === host &&
        (source.protocol === "http:" || source.protocol === "https:") &&
        !source.username &&
        !source.password
      ) {
        return source.origin;
      }
    } catch {
      // Fall back to the proxy-provided browser origin or this request's origin.
    }
  }

  return getProxyPublicOrigin(request) ?? new URL(request.url).origin;
}

export function publicRedirectResponse(request: Request, path: string): Response {
  return new Response(null, {
    status: 303,
    headers: {
      ...NO_STORE_HEADERS,
      Location: new URL(path, publicRequestOrigin(request)).toString(),
    },
  });
}

export function isSameOriginBrowserRequest(request: Request): boolean {
  const originHeader = request.headers.get("origin");
  const refererHeader = request.headers.get("referer");
  const isSameOriginFetch = request.headers.get("sec-fetch-site") === "same-origin";

  // Fetch Metadata is set by the browser and cannot be supplied by page
  // JavaScript. Use it when browser privacy settings or a local proxy omit or
  // rewrite Origin and Referer.
  if (isSameOriginFetch) return true;
  if (!originHeader && !refererHeader) return false;

  try {
    const source = new URL(originHeader ?? refererHeader!);
    const requestUrl = new URL(request.url);
    const trustedProxy = trustsWriteProxyHeaders();
    const publicProtocol = trustedProxy ? request.headers.get(PUBLIC_ORIGIN_PROTOCOL_HEADER) : null;
    const host =
      (trustedProxy ? request.headers.get(PUBLIC_ORIGIN_HOST_HEADER) : null) ??
      request.headers.get("host");
    const protocol = publicProtocol ?? requestUrl.protocol.slice(0, -1);
    return (
      !!host &&
      source.host === host &&
      source.protocol === `${protocol}:` &&
      (!originHeader || (source.pathname === "/" && !source.search && !source.hash)) &&
      !source.username &&
      !source.password
    );
  } catch {
    return false;
  }
}

export class RequestBodyTooLargeError extends Error {}

export async function readBoundedRequestBody(
  request: Request,
  maximumBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > maximumBytes) throw new RequestBodyTooLargeError();
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Request body is empty.");
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > maximumBytes) {
        await reader.cancel();
        throw new RequestBodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function readBoundedJson(request: Request, maximumBytes = 8192): Promise<unknown> {
  const bytes = await readBoundedRequestBody(request, maximumBytes);
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

export function bearerToken(request: Request): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "");
  return match?.[1] ?? null;
}

export function isJsonRequest(request: Request): boolean {
  return (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json"
  );
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

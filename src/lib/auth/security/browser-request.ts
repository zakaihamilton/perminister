import "server-only";

import { isJsonRequest, isSameOriginBrowserRequest, noStoreJsonResponse, readBoundedJson } from "../http";
import { getCurrentSession } from "../service";

export async function readSecurityBrowserRequest(request: Request, maxBytes: number) {
  if (!isSameOriginBrowserRequest(request) || !isJsonRequest(request)) {
    return noStoreJsonResponse({ error: "Forbidden." }, 403);
  }
  const current = await getCurrentSession();
  if (!current) return noStoreJsonResponse({ error: "Sign in required." }, 401);
  return { current, body: await readBoundedJson(request, maxBytes) };
}

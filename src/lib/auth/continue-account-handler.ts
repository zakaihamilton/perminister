import "server-only";

import { safeConsumerAuthorizationReturnTo } from "./consumer-sso";
import { isSameOriginBrowserRequest, publicRedirectResponse, readBoundedRequestBody } from "./http";
import { postLoginDestination } from "./login-redirect";
import { getCurrentSession } from "./service";

export async function handleContinueAccount(request: Request): Promise<Response> {
  if (!isSameOriginBrowserRequest(request)) return publicRedirectResponse(request, "/login?error=request");
  let form: FormData;
  try {
    const body = await readBoundedRequestBody(request, 8192);
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    headers.delete("transfer-encoding");
    form = await new Request(request.url, { method: "POST", headers, body }).formData();
  } catch {
    return publicRedirectResponse(request, "/login?error=request");
  }
  const next = safeConsumerAuthorizationReturnTo(typeof form.get("next") === "string" ? String(form.get("next")) : "");
  const expected = form.get("expected_subject_id");
  if (!next || new URL(next, "https://perminister.invalid").searchParams.get("prompt") !== "select_account") {
    return publicRedirectResponse(request, "/login?error=request");
  }
  const current = await getCurrentSession();
  if (!current || typeof expected !== "string" || current.subject.subjectId !== expected) {
    return publicRedirectResponse(request, `/login?${new URLSearchParams({ next })}`);
  }
  return publicRedirectResponse(request, postLoginDestination(next, ""));
}

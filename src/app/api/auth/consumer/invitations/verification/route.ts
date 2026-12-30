import { requireConsumerClientJsonObjectBody } from "@/lib/auth/consumer-route";
import { noStoreJsonResponse } from "@/lib/auth/http";
import { publicOrigin } from "@/lib/auth/mail";
import { exchangeInvitationPreverification } from "@/lib/auth/service/invitation-preverification";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const parsed = await requireConsumerClientJsonObjectBody(request, 2048, "Provide a verification code and action.");
  if (parsed instanceof Response) return parsed;
  const { code, action } = parsed.body;
  if (typeof code !== "string" || (action !== "inspect" && action !== "approve")) {
    return noStoreJsonResponse({ error: "Provide a verification code and action." }, 400);
  }
  try {
    const origin = action === "approve" ? publicOrigin().origin : undefined;
    const result = await exchangeInvitationPreverification(parsed.client.clientId, parsed.client.productId, code, action === "approve");
    if (!result) return noStoreJsonResponse({ error: "Invalid or expired verification code." }, 400);
    if (result.kind === "identity") return noStoreJsonResponse(result);
    const destination = new URL("/accept-invitation", origin);
    destination.searchParams.set("token", result.ticket);
    return noStoreJsonResponse({ returnUrl: destination.toString() });
  } catch {
    return noStoreJsonResponse({ error: "Invitation verification is unavailable." }, 503);
  }
}

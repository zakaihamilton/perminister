import { requireConsumerClientJsonObjectBody } from "@/lib/auth/consumer-route";
import { noStoreJsonResponse } from "@/lib/auth/http";
import { redeemInvitationCompletion } from "@/lib/auth/service/integration-invitations";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const parsed = await requireConsumerClientJsonObjectBody(request, 2048, "Provide a completion code.");
  if (parsed instanceof Response) return parsed;
  if (typeof parsed.body.code !== "string") return noStoreJsonResponse({ error: "Invalid completion code." }, 400);
  try {
    const result = await redeemInvitationCompletion(parsed.client.clientId, parsed.client.productId, parsed.body.code);
    return result ? noStoreJsonResponse(result) : noStoreJsonResponse({ error: "Invalid or expired completion code." }, 400);
  } catch {
    return noStoreJsonResponse({ error: "Completion is unavailable." }, 503);
  }
}

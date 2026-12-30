import { consumerRequestContext, readConsumerJsonBody } from "@/lib/auth/consumer-route";
import { isJsonObject, noStoreJsonResponse } from "@/lib/auth/http";
import { getClientCompany, registerClientCompany, requestClientCompany } from "@/lib/auth/service/company-onboarding";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const auth = await consumerRequestContext(request, { resourceScope: "company:register" });
  if (auth instanceof Response) return auth;
  if (!auth) return noStoreJsonResponse({ error: "Authentication required." }, 401);
  const body = await readConsumerJsonBody(request, 4096);
  if (body instanceof Response) return body;
  if (!isJsonObject(body) || typeof body.externalId !== "string" ||
    (typeof body.organizationId !== "string" && typeof body.name !== "string") ||
    (body.organizationId !== undefined && body.name !== undefined)) {
    return noStoreJsonResponse({ error: "Provide externalId and either organizationId or name." }, 400);
  }
  try {
    const company = typeof body.name === "string"
      ? await requestClientCompany(auth.client.clientId, auth.current, body.externalId, body.name)
      : await registerClientCompany(
          auth.client.clientId, auth.client.productId, auth.current, body.organizationId as string, body.externalId,
        );
    return noStoreJsonResponse(company);
  } catch {
    return noStoreJsonResponse({ error: "Company registration was denied or conflicts with an existing registration." }, 403);
  }
}

export async function GET(request: Request): Promise<Response> {
  const auth = await consumerRequestContext(request, { resourceScope: "company:read" });
  if (auth instanceof Response) return auth;
  if (!auth) return noStoreJsonResponse({ error: "Authentication required." }, 401);
  try {
    const externalId = new URL(request.url).searchParams.get("externalId") ?? "";
    const company = await getClientCompany(
      auth.client.clientId, auth.client.productId, auth.current.subject.subjectId, externalId,
    );
    return company ? noStoreJsonResponse(company) : noStoreJsonResponse({ error: "Company not found." }, 404);
  } catch {
    return noStoreJsonResponse({ error: "Company service unavailable." }, 503);
  }
}

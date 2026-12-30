import "server-only";

import { authenticateConsumerClient, type ConsumerClient } from "./consumer-clients";
import { isConsumerResourceId, isOrganizationId } from "./consumer-policy";
import {
  bearerToken,
  isJsonObject,
  isJsonRequest,
  noStoreJsonResponse,
  NO_STORE_HEADERS,
  RequestBodyTooLargeError,
  readBoundedJson,
} from "./http";
import { sendVerificationEmail } from "./mail";
import { withApiRoutePerformance } from "./performance";
import { getClientSecurityPolicy, isFreshMfa } from "./security/mfa";
import {
  type AuthenticatedSession,
  bootstrapProjectAdmin,
  bootstrapWorkspaceAdmin,
  consumeEmailVerificationRateLimit,
  findAccountByEmail,
  getSessionFromToken,
  issueEmailAction,
} from "./service";

export interface ConsumerRequestContext {
  client: ConsumerClient;
  current: AuthenticatedSession;
}

export async function readConsumerJsonBody(
  request: Request,
  maxBytes: number,
): Promise<unknown | Response> {
  if (!isJsonRequest(request)) {
    return Response.json(
      { error: "Content-Type must be application/json." },
      { status: 415, headers: NO_STORE_HEADERS },
    );
  }
  try {
    return await readBoundedJson(request, maxBytes);
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof RequestBodyTooLargeError
            ? "Request body is too large."
            : "Request body must be valid JSON.",
      },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 400, headers: NO_STORE_HEADERS },
    );
  }
}

export async function consumerRequestContext(
  request: Request,
  options: { resourceScope?: string } = {},
): Promise<ConsumerRequestContext | Response | null> {
  try {
    const token = bearerToken(request);
    if (!token) return null;
    const [client, current] = await Promise.all([
      authenticateConsumerClient(request),
      getSessionFromToken(token),
    ]);
    if (
      !client ||
      !current ||
      current.session.applicationClientId !== client.clientId ||
      current.session.productId !== client.productId ||
      (Boolean(current.session.resource || current.session.oauthClientId) &&
        (!options.resourceScope || !current.session.resource ||
          !client.resourceUris.includes(current.session.resource) ||
          !client.oauthScopes.includes(options.resourceScope) ||
          !current.session.oauthScopes?.includes(options.resourceScope)))
    ) {
      return null;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      const policy = await getClientSecurityPolicy(client.clientId);
      if (policy.sensitiveActions.length &&
        !isFreshMfa(current.session.mfaVerifiedAt, policy.freshSeconds)) {
        return noStoreJsonResponse({ error: "Fresh verification required.", code: "step_up_required" }, 403);
      }
    }
    return { client, current };
  } catch {
    return Response.json(
      { error: "Authentication service is temporarily unavailable." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
}

export async function requireConsumerRequestContext(
  request: Request,
  options: { resourceScope?: string } = {},
): Promise<ConsumerRequestContext | Response> {
  const context = await consumerRequestContext(request, options);
  if (context instanceof Response) return context;
  return context ?? authenticationRequired();
}

export async function requireConsumerJsonRequest(
  request: Request,
  maxBytes: number,
  options: { resourceScope?: string } = {},
): Promise<(ConsumerRequestContext & { body: unknown }) | Response> {
  const context = await requireConsumerRequestContext(request, options);
  if (context instanceof Response) return context;
  const body = await readConsumerJsonBody(request, maxBytes);
  if (body instanceof Response) return body;
  return { ...context, body };
}

export function consumerResourceBootstrapRoute(resourceKind: "project" | "workspace") {
  const routePath = `POST /api/auth/consumer/${resourceKind}s`;
  const resourceName = resourceKind === "project" ? "Project" : "Workspace";
  const bootstrap = resourceKind === "project" ? bootstrapProjectAdmin : bootstrapWorkspaceAdmin;

  return withApiRoutePerformance(routePath, async function POST(request: Request) {
    const parsed = await requireConsumerJsonRequest(request, 4096);
    if (parsed instanceof Response) return parsed;
    const { body, ...auth } = parsed;
    const resourceId = isJsonObject(body) ? body[`${resourceKind}Id`] : undefined;
    if (
      !isJsonObject(body) ||
      !isOrganizationId(body.organizationId) ||
      typeof resourceId !== "string" ||
      (resourceKind === "project"
        ? !isConsumerResourceId(resourceId)
        : !isOrganizationId(resourceId))
    ) {
      return Response.json(
        { error: `Provide a valid organizationId and ${resourceKind}Id.` },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    try {
      await bootstrap(
        auth.current.subject.subjectId,
        auth.client.productId,
        body.organizationId.toLowerCase(),
        resourceId.toLowerCase(),
        auth.current.session.mfaVerifiedAt,
      );
      return Response.json({ granted: true }, { headers: NO_STORE_HEADERS });
    } catch (error) {
      return consumerServiceError(error, `${resourceName} access could not be provisioned.`);
    }
  });
}

async function requireJsonObjectBody<T extends { body: unknown }>(
  parsedRequest: Promise<T | Response>,
  invalidBodyMessage: string,
): Promise<(Omit<T, "body"> & { body: Record<string, unknown> }) | Response> {
  const parsed = await parsedRequest;
  if (parsed instanceof Response) return parsed;
  if (!isJsonObject(parsed.body)) {
    return Response.json({ error: invalidBodyMessage }, { status: 400, headers: NO_STORE_HEADERS });
  }
  return { ...parsed, body: parsed.body };
}

export function requireConsumerJsonObjectRequest(
  request: Request,
  maxBytes: number,
  invalidBodyMessage: string,
): Promise<(ConsumerRequestContext & { body: Record<string, unknown> }) | Response> {
  return requireJsonObjectBody(requireConsumerJsonRequest(request, maxBytes), invalidBodyMessage);
}

export function consumerStatusPasswordFields(body: Record<string, unknown>): {
  status?: "active" | "disabled";
  password?: string;
} {
  const status = body.status;
  const password = body.password;
  return {
    ...(status === "active" || status === "disabled" ? { status } : {}),
    ...(typeof password === "string" ? { password } : {}),
  };
}

export async function requireConsumerClient(request: Request): Promise<ConsumerClient | Response> {
  let client: ConsumerClient | null;
  try {
    client = await authenticateConsumerClient(request);
  } catch {
    return Response.json(
      { error: "Authentication service is temporarily unavailable." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
  if (client) return client;
  return Response.json(
    { error: "Invalid application credentials." },
    { status: 401, headers: NO_STORE_HEADERS },
  );
}

export async function requireConsumerClientJsonBody(
  request: Request,
  maxBytes: number,
): Promise<{ client: ConsumerClient; body: unknown } | Response> {
  const client = await requireConsumerClient(request);
  if (client instanceof Response) return client;
  const body = await readConsumerJsonBody(request, maxBytes);
  if (body instanceof Response) return body;
  return { client, body };
}

export function requireConsumerClientJsonObjectBody(
  request: Request,
  maxBytes: number,
  invalidBodyMessage: string,
): Promise<{ client: ConsumerClient; body: Record<string, unknown> } | Response> {
  return requireJsonObjectBody(
    requireConsumerClientJsonBody(request, maxBytes),
    invalidBodyMessage,
  );
}

export function consumerIntegrationError(
  error: unknown,
  notFoundMessage: string,
  fallback: string,
): Response {
  const message = error instanceof Error ? error.message : "";
  const status = message.includes("permission")
    ? 403
    : message.includes("Integration not found") || message.includes("Organization not found")
      ? 404
      : 503;
  return Response.json(
    {
      error:
        status === 403
          ? "You cannot manage this integration."
          : status === 404
            ? notFoundMessage
            : fallback,
    },
    { status, headers: NO_STORE_HEADERS },
  );
}

export function invalidConsumerEmailResponse(): Response {
  return Response.json(
    { error: "Provide a valid email address." },
    { status: 400, headers: NO_STORE_HEADERS },
  );
}

export function organizationIdFromRequest(request: Request): string | Response {
  const organizationId = new URL(request.url).searchParams.get("organizationId") ?? "";
  if (isOrganizationId(organizationId)) return organizationId.toLowerCase();
  return Response.json(
    { error: "Provide a valid organizationId." },
    { status: 400, headers: NO_STORE_HEADERS },
  );
}

export function consumerServiceError(error: unknown, fallback: string): Response {
  const message = error instanceof Error ? error.message : "";
  const status = /permission|administrator|cannot|ask another/i.test(message)
    ? 403
    : /not found|does not exist/i.test(message)
      ? 404
      : /already|in use|different accounts|must keep|collision|disabled/i.test(message)
        ? 409
        : /valid|provide|choose|password|email|username|role|characters|unsupported|must be|uuid|identifier/i.test(
              message,
            )
          ? 400
          : 503;
  return Response.json(
    {
      error:
        status === 400 || status === 409
          ? message
          : status === 403
            ? "You do not have permission to perform this operation."
            : status === 404
              ? "The requested account or resource was not found."
              : fallback,
    },
    { status, headers: NO_STORE_HEADERS },
  );
}

export function authenticationRequired(): Response {
  return Response.json(
    { error: "Authentication is required." },
    { status: 401, headers: NO_STORE_HEADERS },
  );
}

export async function consumeConsumerVerificationQuota(
  email: string,
  clientId: string,
): Promise<boolean> {
  return consumeEmailVerificationRateLimit(email, `client:${clientId}`, 300);
}

export async function sendConsumerVerificationIfNeeded(
  email: string,
  client: Pick<ConsumerClient, "appOrigin" | "appName">,
): Promise<void> {
  const subject = await findAccountByEmail(email);
  if (!subject || subject.status !== "active" || subject.emailVerifiedAt) return;
  const action = await issueEmailAction(subject.subjectId, "verify-email");
  if (action) {
    await sendVerificationEmail(action.email, action.token, {
      appOrigin: client.appOrigin,
      appName: client.appName,
    });
  }
}

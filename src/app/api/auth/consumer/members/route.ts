import { consumerProductPolicy, isConsumerResourceScope } from "@/lib/auth/consumer-policy";
import {
  consumerServiceError,
  requireConsumerJsonRequest,
  requireConsumerRequestContext,
} from "@/lib/auth/consumer-route";
import { isJsonObject, NO_STORE_HEADERS } from "@/lib/auth/http";
import { withApiRoutePerformance } from "@/lib/auth/performance";
import { isSentry8ConsumerClient } from "@/lib/auth/sentry8-consumer";
import { createConsumerMember, listConsumerMembers } from "@/lib/auth/service";

export const runtime = "nodejs";

export const GET = withApiRoutePerformance(
  "GET /api/auth/consumer/members",
  async function GET(request: Request) {
    const context = await requireConsumerRequestContext(request);
    if (context instanceof Response) return context;
    const params = new URL(request.url).searchParams;
    const scope = {
      organizationId: params.get("organizationId") ?? "",
      scopeKind: params.get("scopeKind") ?? "",
      resourceId: params.get("resourceId") ?? "",
    };
    if (!isConsumerResourceScope(scope)) {
      return Response.json(
        { error: "Provide organizationId, scopeKind, and resourceId." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    try {
      const members = await listConsumerMembers(
        context.current.subject.subjectId,
        context.client.productId,
        {
          ...scope,
          scopeKind: scope.scopeKind as "workspace" | "project",
          productId: context.client.productId,
        },
      );
      return Response.json({ members }, { headers: NO_STORE_HEADERS });
    } catch (error) {
      return consumerServiceError(error, "Member service is temporarily unavailable.");
    }
  },
);

export const POST = withApiRoutePerformance(
  "POST /api/auth/consumer/members",
  async function POST(request: Request) {
    const parsed = await requireConsumerJsonRequest(request, 16 * 1024);
    if (parsed instanceof Response) return parsed;
    const { body, ...context } = parsed;
    const policy = consumerProductPolicy(context.client.productId);
    if (
      !isJsonObject(body) ||
      !isConsumerResourceScope(body) ||
      !policy ||
      typeof body.role !== "string" ||
      body.role.length > 32 ||
      (body.email !== undefined && typeof body.email !== "string") ||
      (body.username !== undefined && typeof body.username !== "string") ||
      (body.password !== undefined && typeof body.password !== "string") ||
      (body.firstName !== undefined && typeof body.firstName !== "string") ||
      (body.lastName !== undefined && typeof body.lastName !== "string") ||
      (body.requirePasswordChange !== undefined && typeof body.requirePasswordChange !== "boolean")
    ) {
      return Response.json(
        { error: "Provide a valid resource scope, role, and email or username." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    if (body.requirePasswordChange === true && !isSentry8ConsumerClient(context.client.clientId, context.client.productId)) {
      return Response.json({ error: "This password setup option is not available." }, { status: 403, headers: NO_STORE_HEADERS });
    }
    try {
      const result = await createConsumerMember(
        context.current.subject.subjectId,
        context.client.productId,
        {
          organizationId: body.organizationId as string,
          productId: context.client.productId,
          scopeKind: body.scopeKind as "workspace" | "project",
          resourceId: body.resourceId as string,
          email: body.email as string | undefined,
          username: body.username as string | undefined,
          password: body.password as string | undefined,
          firstName: body.firstName as string | undefined,
          lastName: body.lastName as string | undefined,
          requirePasswordChange: body.requirePasswordChange === true,
          role: body.role,
        },
      );
      return Response.json(
        { member: result.member, accountCreated: result.created },
        { status: result.created ? 201 : 200, headers: NO_STORE_HEADERS },
      );
    } catch (error) {
      return consumerServiceError(error, "Member service is temporarily unavailable.");
    }
  },
);

import {
  consumerMemberScopeInput,
  consumerProductPolicy,
  isConsumerResourceScope,
} from "@/lib/auth/consumer-policy";
import { consumerServiceError, requireConsumerJsonObjectRequest } from "@/lib/auth/consumer-route";
import { NO_STORE_HEADERS } from "@/lib/auth/http";
import { withApiRoutePerformance } from "@/lib/auth/performance";
import { removeConsumerMember, updateConsumerMember } from "@/lib/auth/service";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ subjectId: string }> };

export const PATCH = withApiRoutePerformance(
  "PATCH /api/auth/consumer/members/[subjectId]",
  async function PATCH(request: Request, context: RouteContext) {
    const parsed = await requireConsumerJsonObjectRequest(
      request,
      16 * 1024,
      "Provide a valid resource scope and member update.",
    );
    if (parsed instanceof Response) return parsed;
    const { body, ...auth } = parsed;
    const policy = consumerProductPolicy(auth.client.productId);
    if (
      !isConsumerResourceScope(body) ||
      !policy ||
      (body.role !== undefined && typeof body.role !== "string") ||
      (body.status !== undefined && body.status !== "active" && body.status !== "disabled") ||
      (body.password !== undefined && typeof body.password !== "string") ||
      (body.firstName !== undefined && typeof body.firstName !== "string") ||
      (body.lastName !== undefined && typeof body.lastName !== "string") ||
      (body.email !== undefined && typeof body.email !== "string") ||
      (typeof body.firstName === "string" && body.firstName.length > 80) ||
      (typeof body.lastName === "string" && body.lastName.length > 80) ||
      (typeof body.email === "string" && body.email.length > 254) ||
      (body.role === undefined &&
        body.status === undefined &&
        body.password === undefined &&
        body.firstName === undefined &&
        body.lastName === undefined &&
        body.email === undefined)
    ) {
      return Response.json(
        { error: "Provide a valid resource scope and member update." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    const { subjectId } = await context.params;
    try {
      await updateConsumerMember(auth.current.subject.subjectId, auth.client.productId, subjectId, {
        ...consumerMemberScopeInput(body, auth.client.productId),
        ...(typeof body.role === "string" ? { role: body.role } : {}),
        ...(body.status === "active" || body.status === "disabled" ? { status: body.status } : {}),
        ...(typeof body.password === "string" ? { password: body.password } : {}),
        ...(typeof body.firstName === "string" ? { firstName: body.firstName } : {}),
        ...(typeof body.lastName === "string" ? { lastName: body.lastName } : {}),
        ...(typeof body.email === "string" ? { email: body.email } : {}),
      });
      return Response.json({ updated: true }, { headers: NO_STORE_HEADERS });
    } catch (error) {
      return consumerServiceError(error, "Member service is temporarily unavailable.");
    }
  },
);

export const DELETE = withApiRoutePerformance(
  "DELETE /api/auth/consumer/members/[subjectId]",
  async function DELETE(request: Request, context: RouteContext) {
    const parsed = await requireConsumerJsonObjectRequest(
      request,
      16 * 1024,
      "Provide a valid resource scope.",
    );
    if (parsed instanceof Response) return parsed;
    const { body, ...auth } = parsed;
    const policy = consumerProductPolicy(auth.client.productId);
    if (!isConsumerResourceScope(body) || !policy) {
      return Response.json(
        { error: "Provide a valid resource scope." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    const { subjectId } = await context.params;
    try {
      await removeConsumerMember(auth.current.subject.subjectId, auth.client.productId, subjectId, {
        ...consumerMemberScopeInput(body, auth.client.productId),
      });
      return Response.json({ removed: true }, { headers: NO_STORE_HEADERS });
    } catch (error) {
      return consumerServiceError(error, "Member service is temporarily unavailable.");
    }
  },
);

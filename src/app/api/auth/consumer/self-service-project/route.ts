import { createHash } from "node:crypto";
import { consumerRequestContext } from "@/lib/auth/consumer-route";
import { NO_STORE_HEADERS } from "@/lib/auth/http";
import { withApiRoutePerformance } from "@/lib/auth/performance";
import { sentry8SelfServiceSignupsOpen } from "@/lib/auth/sentry8-self-service";
import {
  bootstrapPersonalProjectAdmin,
  getConsumerClientRecord,
  hasPersonalProjectAdminGrant,
} from "@/lib/auth/service";

export const runtime = "nodejs";

export const POST = withApiRoutePerformance(
  "POST /api/auth/consumer/self-service-project",
  async function POST(request: Request) {
    const context = await consumerRequestContext(request);
    if (context instanceof Response) return context;
    if (!context) {
      return Response.json(
        { error: "authentication_required" },
        { status: 401, headers: NO_STORE_HEADERS },
      );
    }
    if (context.client.productId.trim().toLowerCase() !== "sentry8") {
      return Response.json(
        { error: "self_service_unavailable" },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }
    if (!context.client.selfRegistrationEnabled) {
      return Response.json(
        { error: "self_registration_disabled" },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }
    if (!context.current.subject.emailVerifiedAt && !context.current.subject.emailVerificationExempt) {
      return Response.json(
        { error: "email_verification_required" },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }

    try {
      const clientRecord = await getConsumerClientRecord(context.client.clientId);
      const organizationId = clientRecord?.organizationId;
      if (!organizationId || clientRecord?.productId !== context.client.productId) {
        return Response.json(
          { error: "self_service_unavailable" },
          { status: 503, headers: NO_STORE_HEADERS },
        );
      }
      const suffix = createHash("sha256")
        .update(context.current.subject.subjectId)
        .digest("hex")
        .slice(0, 24);
      const resourceId = `sentry8-personal-${suffix}`;
      const signupOpen = await sentry8SelfServiceSignupsOpen();
      if (!signupOpen) {
        const alreadyProvisioned = await hasPersonalProjectAdminGrant(
          context.current.subject.subjectId,
          context.client.productId,
          organizationId,
          resourceId,
        );
        if (!alreadyProvisioned) {
          return Response.json(
            { error: "self_service_signups_paused" },
            { status: 403, headers: NO_STORE_HEADERS },
          );
        }
      } else {
        await bootstrapPersonalProjectAdmin(
          context.current.subject.subjectId,
          context.client.productId,
          organizationId,
          resourceId,
        );
      }
      return Response.json(
        {
          organizationId,
          productId: context.client.productId,
          resourceId,
        },
        { headers: NO_STORE_HEADERS },
      );
    } catch {
      return Response.json(
        { error: "self_service_unavailable" },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }
  },
);

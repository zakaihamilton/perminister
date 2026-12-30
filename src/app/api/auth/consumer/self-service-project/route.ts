import { consumerRequestContext } from "@/lib/auth/consumer-route";
import { NO_STORE_HEADERS } from "@/lib/auth/http";
import { withApiRoutePerformance } from "@/lib/auth/performance";
import { consumerSignupStatus, personalProjectId } from "@/lib/auth/self-service";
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
    if (!context.client.selfRegistrationEnabled || !context.client.selfServiceProjectEnabled) {
      return Response.json(
        { error: "self_service_unavailable" },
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
      if (!organizationId || clientRecord?.status !== "active" ||
        !clientRecord.selfRegistrationEnabled || !clientRecord.selfServiceProjectEnabled ||
        clientRecord.productId !== context.client.productId) {
        return Response.json(
          { error: "self_service_unavailable" },
          { status: 503, headers: NO_STORE_HEADERS },
        );
      }
      const resourceId = personalProjectId(context.client.productId, context.current.subject.subjectId);
      const { open: signupOpen } = await consumerSignupStatus(context.client.clientId);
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
          context.current.session.mfaVerifiedAt,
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

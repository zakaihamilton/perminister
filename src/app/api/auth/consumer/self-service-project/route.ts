import { consumerProductPolicy } from "@/lib/auth/consumer-policy";
import { consumerRequestContext } from "@/lib/auth/consumer-route";
import { NO_STORE_HEADERS } from "@/lib/auth/http";
import { withApiRoutePerformance } from "@/lib/auth/performance";
import {
  selfServiceProjectResourceId,
  selfServiceProjectSignupsOpen,
} from "@/lib/auth/self-service-project";
import {
  bootstrapSelfServiceProjectAdmin,
  getConsumerClientRecord,
  hasSelfServiceProjectAdminGrant,
  SelfServiceProjectGrantUnavailableError,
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
    const productId = context.client.productId.trim().toLowerCase();
    const policy = consumerProductPolicy(productId)?.selfServiceProject;
    if (!policy) {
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
      if (
        !organizationId ||
        clientRecord?.productId.trim().toLowerCase() !== productId
      ) {
        return Response.json(
          { error: "self_service_unavailable" },
          { status: 503, headers: NO_STORE_HEADERS },
        );
      }
      const resourceId = selfServiceProjectResourceId(policy, context.current.subject.subjectId);
      const signupOpen = await selfServiceProjectSignupsOpen(policy);
      if (!signupOpen) {
        const alreadyProvisioned = await hasSelfServiceProjectAdminGrant(
          context.current.subject.subjectId,
          productId,
          organizationId,
        );
        if (!alreadyProvisioned) {
          return Response.json(
            { error: "self_service_signups_paused" },
            { status: 403, headers: NO_STORE_HEADERS },
          );
        }
      } else {
        await bootstrapSelfServiceProjectAdmin(
          context.current.subject.subjectId,
          productId,
          organizationId,
        );
      }
      return Response.json(
        {
          organizationId,
          productId,
          resourceId,
        },
        { headers: NO_STORE_HEADERS },
      );
    } catch (error) {
      if (error instanceof SelfServiceProjectGrantUnavailableError) {
        return Response.json(
          { error: "self_service_unavailable" },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }
      return Response.json(
        { error: "self_service_unavailable" },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }
  },
);

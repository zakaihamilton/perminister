import {
  passwordRecoveryRequesterKey,
  consumePasswordRecoveryRateLimit,
} from "@/lib/auth/coordination";
import { requireConsumerClientJsonObjectBody } from "@/lib/auth/consumer-route";
import { isJsonObject, NO_STORE_HEADERS } from "@/lib/auth/http";
import { withApiRoutePerformance } from "@/lib/auth/performance";
import { isConsumerPasswordProxyClient } from "@/lib/auth/consumer-password-proxy";
import { completeRequiredPasswordChange, createConsumerSession } from "@/lib/auth/service";

export const runtime = "nodejs";

export const POST = withApiRoutePerformance(
  "POST /api/auth/consumer/password/setup",
  async function POST(request: Request) {
    const parsed = await requireConsumerClientJsonObjectBody(
      request,
      8 * 1024,
      "Provide an email address and current and new passwords.",
    );
    if (parsed instanceof Response) return parsed;
    const { body, client } = parsed;
    if (!isConsumerPasswordProxyClient(client.clientId)) {
      return Response.json({ error: "Not found." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    if (
      !isJsonObject(body) ||
      typeof body.email !== "string" ||
      body.email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email) ||
      typeof body.currentPassword !== "string" ||
      body.currentPassword.length < 1 ||
      body.currentPassword.length > 256 ||
      typeof body.newPassword !== "string" ||
      body.newPassword.length < 8 ||
      body.newPassword.length > 256
    ) {
      return Response.json(
        { error: "Provide an email address and passwords within the allowed length." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    try {
      const requesterKey = passwordRecoveryRequesterKey(request.headers);
      if (!(await consumePasswordRecoveryRateLimit(body.email, `setup:${client.clientId}:${requesterKey ?? "unattributed"}`, 10))) {
        return Response.json({ error: "too_many_attempts" }, { status: 429, headers: NO_STORE_HEADERS });
      }
      const subject = await completeRequiredPasswordChange(
        body.email,
        body.currentPassword,
        body.newPassword,
        { minimumLength: 8 },
      );
      const created = await createConsumerSession(
        subject.subjectId,
        client.clientId,
        client.productId,
        client.sessionLifetimeMs,
      );
      return Response.json(
        {
          passwordChanged: true,
          sessionToken: created.token,
          session: { expiresAt: created.session.expiresAt },
        },
        { headers: NO_STORE_HEADERS },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const status =
        message === "Current password is incorrect."
          ? 403
          : message === "Required password setup is not pending."
            ? 409
            : message === "Choose a different password from your current one."
              ? 400
              : message.includes("authorized to use the application")
                ? 403
                : 503;
      return Response.json(
        {
          error:
            status === 403 && message === "Current password is incorrect."
              ? "current_password_incorrect"
              : status === 409
                ? "setup_not_required"
                : status === 400
                  ? "same_password"
                  : status === 403
                    ? "access_denied"
                    : "Password setup is temporarily unavailable.",
        },
        { status, headers: NO_STORE_HEADERS },
      );
    }
  },
);

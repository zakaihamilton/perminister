import { assertOpaqueId } from "@/lib/auth/domain";
import { isJsonObject, noStoreJsonResponse, readBoundedJson } from "@/lib/auth/http";
import { authMutationQueue } from "@/lib/auth/mutation-queue";
import { isSecurityRecoveryOperator } from "@/lib/auth/security/operator";
import { loadRecord, persistRecord, store } from "@/lib/auth/service/persistence";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  if (!isSecurityRecoveryOperator(request)) return noStoreJsonResponse({ error: "Forbidden." }, 403);
  try {
    const body = await readBoundedJson(request, 1024);
    if (!isJsonObject(body) || typeof body.subjectId !== "string") {
      return noStoreJsonResponse({ error: "Provide a subjectId." }, 400);
    }
    assertOpaqueId(body.subjectId);
    const subjectId = body.subjectId;
    await authMutationQueue.run(async () => {
      const found = await loadRecord("subject", subjectId);
      if (!found) throw new Error("Account unavailable.");
      await persistRecord(
        { ...found.record, authVersion: found.record.authVersion + 1, updatedAt: new Date().toISOString() },
        "identity.mfa-reset", { kind: "system" },
      );
      await store().deleteSecurityState("mfa/factors/" + subjectId + ".json");
      for (const path of await store().listSecurityStatePaths()) {
        if (!path.startsWith("mfa/enrollments/")) continue;
        const pending = await store().readSecurityState<{ subjectId: string }>(path);
        if (pending?.subjectId === subjectId) await store().deleteSecurityState(path);
      }
    });
    return noStoreJsonResponse({ reset: true, sessionsRevoked: true });
  } catch {
    return noStoreJsonResponse({ error: "MFA reset failed. Keep the service in maintenance mode and review before retrying." }, 503);
  }
}

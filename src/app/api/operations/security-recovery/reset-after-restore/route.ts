import { noStoreJsonResponse } from "@/lib/auth/http";
import { authMutationQueue } from "@/lib/auth/mutation-queue";
import { isSecurityRecoveryOperator } from "@/lib/auth/security/operator";
import { persistRecord, store } from "@/lib/auth/service/persistence";

export const runtime = "nodejs";
export const maxDuration = 300;

/** Run only on an isolated writer while all normal traffic and writers are stopped. */
export async function POST(request: Request): Promise<Response> {
  if (!isSecurityRecoveryOperator(request)) return noStoreJsonResponse({ error: "Forbidden." }, 403);
  try {
    const result = await authMutationQueue.run(async () => {
      let subjects = 0;
      for (const { record } of await store().listRecords("subject")) {
        await persistRecord(
          { ...record, authVersion: record.authVersion + 1, updatedAt: new Date().toISOString() },
          "identity.restore-session-reset", { kind: "system" },
        );
        subjects += 1;
      }
      let mfaRecords = 0;
      for (const path of await store().listSecurityStatePaths()) {
        if (!path.startsWith("mfa/")) continue;
        await store().deleteSecurityState(path);
        mfaRecords += 1;
      }
      return { subjects, mfaRecords };
    });
    return noStoreJsonResponse(result);
  } catch {
    return noStoreJsonResponse({ error: "Reset failed. Keep all traffic stopped and retry after investigation." }, 503);
  }
}

import { noStoreJsonResponse } from "@/lib/auth/http";
import { authMutationQueue } from "@/lib/auth/mutation-queue";
import { isSecurityRecoveryOperator } from "@/lib/auth/security/operator";
import { securitySnapshots, setSecurityReconciliation } from "@/lib/auth/security/record-ledger";
import { store } from "@/lib/auth/service/persistence";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: Request): Promise<Response> {
  if (!isSecurityRecoveryOperator(request)) return noStoreJsonResponse({ error: "Forbidden." }, 403);
  try {
    let restored = 0;
    await authMutationQueue.run(async () => {
      await setSecurityReconciliation(true);
      // A failure leaves authentication blocked until an operator retries.
      // Authenticate the entire ledger before deleting any obsolete objects.
      for await (const _record of securitySnapshots()) { /* validation only */ }
      await store().prepareSecurityReconciliation();
      for await (const record of securitySnapshots()) {
        await store().restoreSecuritySnapshot(record);
        restored += 1;
      }
      for await (const record of securitySnapshots()) {
        await store().verifyRestoredSecuritySnapshot(record);
      }
      await setSecurityReconciliation(false);
    });
    return noStoreJsonResponse({ restored });
  } catch {
    return noStoreJsonResponse({ error: "Reconciliation failed. Keep the service in maintenance mode." }, 503);
  }
}

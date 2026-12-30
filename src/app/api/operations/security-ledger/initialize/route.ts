import { isSameOriginBrowserRequest, noStoreJsonResponse } from "@/lib/auth/http";
import { authMutationQueue } from "@/lib/auth/mutation-queue";
import { initializeSecurityRecords } from "@/lib/auth/security/record-ledger";
import { getCurrentSession } from "@/lib/auth/service";
import { requireAdministrator, store } from "@/lib/auth/service/persistence";
import type { AuthRecordKind } from "@/lib/auth/domain";

export const runtime = "nodejs";
export const maxDuration = 300;

const kinds: AuthRecordKind[] = [
  "organization", "organization-membership", "product", "organization-invitation",
  "subject", "service-principal", "api-key", "consumer-client",
  "oauth-client-registration", "consumer-authorization-code", "session", "email-action",
];

async function* currentRecords() {
  for (const kind of kinds) {
    for (const { record } of await store().listRecords(kind)) yield record;
  }
  // Verify legacy grants are embedded in their parent membership records.
  await store().listRecords("membership", true);
}

export async function POST(request: Request): Promise<Response> {
  if (!isSameOriginBrowserRequest(request)) return noStoreJsonResponse({ error: "Forbidden." }, 403);
  const current = await getCurrentSession();
  if (!current) return noStoreJsonResponse({ error: "Sign in required." }, 401);
  try {
    await authMutationQueue.run(async () => {
      await requireAdministrator(current.subject.subjectId);
      await initializeSecurityRecords(currentRecords());
    });
    return noStoreJsonResponse({ initialized: true });
  } catch {
    return noStoreJsonResponse({ error: "Security ledger initialization failed." }, 503);
  }
}

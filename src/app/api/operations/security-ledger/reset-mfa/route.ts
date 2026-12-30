import { assertOpaqueId } from "@/lib/auth/domain";
import { isJsonObject, noStoreJsonResponse, readBoundedJson } from "@/lib/auth/http";
import { authMutationQueue } from "@/lib/auth/mutation-queue";
import { assertSecurityLedgerAvailable, securityDatabase, securityLedgerInitialized } from "@/lib/auth/security/database";
import { isSecurityRecoveryOperator } from "@/lib/auth/security/operator";
import { loadRecord, persistRecord } from "@/lib/auth/service/persistence";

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
    const database = securityDatabase();
    if (!database || !(await securityLedgerInitialized())) throw new Error("Security ledger unavailable.");
    await authMutationQueue.run(async () => {
      await assertSecurityLedgerAvailable();
      const found = await loadRecord("subject", subjectId);
      if (!found) throw new Error("Account unavailable.");
      // Invalidate every existing session and authorization code before removing the factor.
      await persistRecord(
        { ...found.record, authVersion: found.record.authVersion + 1, updatedAt: new Date().toISOString() },
        "identity.mfa-reset", { kind: "system" },
      );
      const client = await database.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [subjectId]);
        await client.query("DELETE FROM perminister_security_factors WHERE subject_id = $1", [subjectId]);
        await client.query("DELETE FROM perminister_security_enrollments WHERE subject_id = $1", [subjectId]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    });
    return noStoreJsonResponse({ reset: true, sessionsRevoked: true });
  } catch {
    return noStoreJsonResponse({ error: "MFA reset failed. Review the security records before retrying." }, 503);
  }
}

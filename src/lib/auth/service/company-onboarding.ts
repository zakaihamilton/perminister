import "server-only";

import { assertOpaqueId, type SubjectId } from "../domain";
import { authMutationQueue } from "../mutation-queue";
import { companyLockDatabase, securityDatabase, securityLedgerInitialized } from "../security/database";
import { getClientSecurityPolicy, isFreshMfa } from "../security/mfa";
import type { AuthenticatedSession } from "./sessions";
import { createOrganization } from "./organizations";
import { organizationApprovalStatus, requireVerifiedActiveSubject } from "./validators";
import { loadApprovedOrganizationUnlocked, loadRecord, loadSubjectUnlocked, requireOrganizationRoleUnlocked, store } from "./persistence";

async function withCompanyBindingLock<T>(clientId: string, externalId: string, operation: () => Promise<T>): Promise<T> {
  const client = await companyLockDatabase().connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 1))", [`${clientId}:${externalId}`]);
    const result = await operation();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Create an organization request and bind its external ID for an opted-in client. */
export async function requestClientCompany(
  clientId: string, current: AuthenticatedSession, externalId: string, name: string,
) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(externalId)) throw new Error("Invalid company identifier.");
  const database = securityDatabase();
  const policy = await getClientSecurityPolicy(clientId);
  if (!database || !(await securityLedgerInitialized()) || policy.onboarding !== "integration" ||
    ((policy.requireMfa || policy.sensitiveActions.includes("company:register")) &&
      !isFreshMfa(current.session.mfaVerifiedAt, policy.freshSeconds))) {
    throw new Error("Integration onboarding is unavailable.");
  }
  return withCompanyBindingLock(clientId, externalId, async () => {
    const existing = await database.query<{ organization_id: string }>(
      "SELECT organization_id FROM perminister_company_bindings WHERE client_id = $1 AND external_id = $2",
      [clientId, externalId],
    );
    if (existing.rows[0]) {
      const result = await authMutationQueue.read(async () => {
        const [subject, organization, membership] = await Promise.all([
          loadSubjectUnlocked(current.subject.subjectId),
          loadRecord("organization", existing.rows[0].organization_id),
          store().readOrganizationMembership(existing.rows[0].organization_id, current.subject.subjectId),
        ]);
        requireVerifiedActiveSubject(subject);
        if (!organization || membership?.status !== "active" ||
          (membership.role !== "owner" && membership.role !== "admin")) throw new Error("Company unavailable.");
        return { organizationId: organization.record.organizationId, externalId, status: organizationApprovalStatus(organization.record) };
      });
      return result;
    }
    const organization = await createOrganization(current.subject.subjectId, name);
    await database.query(
      "INSERT INTO perminister_company_bindings (client_id, external_id, organization_id) VALUES ($1, $2, $3)",
      [clientId, externalId, organization.organizationId],
    );
    return { organizationId: organization.organizationId, externalId, status: "pending" as const };
  });
}

export async function registerClientCompany(
  clientId: string,
  productId: string,
  current: AuthenticatedSession,
  organizationId: string,
  externalId: string,
) {
  assertOpaqueId(organizationId);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(externalId)) {
    throw new Error("Invalid company identifier.");
  }
  const database = securityDatabase();
  const policy = await getClientSecurityPolicy(clientId);
  if (!database || !(await securityLedgerInitialized()) || policy.onboarding !== "integration") {
    throw new Error("Integration onboarding is unavailable.");
  }
  if (policy.sensitiveActions.includes("company:register") &&
    !isFreshMfa(current.session.mfaVerifiedAt, policy.freshSeconds)) {
    throw new Error("Fresh verification is required.");
  }
  return withCompanyBindingLock(clientId, externalId, () => authMutationQueue.run(async () => {
    await requireOrganizationRoleUnlocked(current.subject.subjectId as SubjectId, organizationId, ["owner", "admin"]);
    const [organization, product] = await Promise.all([
      loadApprovedOrganizationUnlocked(organizationId),
      store().readProduct(organizationId, productId),
    ]);
    if (!organization || !product || product.archivedAt) throw new Error("Company is unavailable.");
    await database.query(
      `INSERT INTO perminister_company_bindings (client_id, external_id, organization_id)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [clientId, externalId, organizationId],
    );
    const result = await database.query<{ organization_id: string }>(
      "SELECT organization_id FROM perminister_company_bindings WHERE client_id = $1 AND external_id = $2",
      [clientId, externalId],
    );
    if (result.rows[0]?.organization_id !== organizationId) throw new Error("Company identifier conflict.");
    return { organizationId, externalId, subjectId: current.subject.subjectId, status: "approved" as const };
  }));
}

export async function getClientCompany(
  clientId: string, productId: string, subjectId: SubjectId, externalId: string,
) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(externalId)) return null;
  const database = securityDatabase();
  const policy = await getClientSecurityPolicy(clientId);
  if (!database || policy.onboarding !== "integration" || !(await securityLedgerInitialized())) return null;
  const result = await database.query<{ organization_id: string }>(
    "SELECT organization_id FROM perminister_company_bindings WHERE client_id = $1 AND external_id = $2",
    [clientId, externalId],
  );
  const organizationId = result.rows[0]?.organization_id;
  if (!organizationId) return null;
  return authMutationQueue.read(async () => {
    const [organization, product, membership, catalogMembership] = await Promise.all([
      loadRecord("organization", organizationId),
      store().readProduct(organizationId, productId),
      store().readOrganizationMembership(organizationId, subjectId, productId),
      store().readOrganizationMembership(organizationId, subjectId),
    ]);
    if (!organization) return null;
    const catalogManager = catalogMembership?.status === "active" &&
      (catalogMembership.role === "owner" || catalogMembership.role === "admin");
    const productMember = membership?.status === "active" && product && !product.archivedAt;
    if (!catalogManager && !productMember) return null;
    const status = organizationApprovalStatus(organization.record);
    return {
      organizationId, externalId, subjectId,
      status: status === "approved" && (!product || product.archivedAt) ? "setup_required" as const : status,
      ...(productMember ? { role: membership.role } : {}),
    };
  });
}

import "server-only";

import { createHash } from "node:crypto";
import { assertOpaqueId, newOrganizationId, type OrganizationId, type SubjectId } from "../domain";
import { authMutationQueue } from "../mutation-queue";
import { getClientSecurityPolicy, isFreshMfa } from "../security/mfa";
import type { AuthenticatedSession } from "./sessions";
import { assertCanRequestOrganizationUnlocked, createOrganizationUnlocked } from "./organizations";
import { organizationApprovalStatus, organizationName, requireVerifiedActiveSubject } from "./validators";
import { loadApprovedOrganizationUnlocked, loadRecord, loadSubjectUnlocked, requireOrganizationRoleUnlocked, store } from "./persistence";

type Bindings = Record<string, string>;
type CompanyReservation = { organizationId: OrganizationId; subjectId: SubjectId; name: string };

function bindingPath(clientId: string): string {
  assertOpaqueId(clientId);
  return "companies/" + clientId + ".json";
}

function validExternalId(externalId: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(externalId);
}

function bindingKey(externalId: string): string {
  return createHash("sha256").update(externalId).digest("hex");
}

function reservationPath(clientId: string, key: string): string {
  assertOpaqueId(clientId);
  return `companies/pending-${clientId}-${key}.json`;
}

async function bindings(clientId: string): Promise<Bindings> {
  return await store().readSecurityState<Bindings>(bindingPath(clientId)) ?? {};
}

/** Create a pending organization and bind its external ID for an opted-in client. */
export async function requestClientCompany(
  clientId: string, current: AuthenticatedSession, externalId: string, name: string,
) {
  if (!validExternalId(externalId)) throw new Error("Invalid company identifier.");
  return authMutationQueue.run(async () => {
    const policy = await getClientSecurityPolicy(clientId, true);
    if (policy.onboarding !== "integration" ||
      ((policy.requireMfa || policy.sensitiveActions.includes("company:register")) &&
        !isFreshMfa(current.session.mfaVerifiedAt, policy.freshSeconds))) {
      throw new Error("Integration onboarding is unavailable.");
    }
    const entries = await bindings(clientId);
    const key = bindingKey(externalId);
    const existing = entries[key];
    if (existing) {
      const [subject, organization, membership] = await Promise.all([
        loadSubjectUnlocked(current.subject.subjectId), loadRecord("organization", existing),
        store().readOrganizationMembership(existing, current.subject.subjectId),
      ]);
      requireVerifiedActiveSubject(subject);
      if (!organization || membership?.status !== "active" ||
        (membership.role !== "owner" && membership.role !== "admin")) throw new Error("Company unavailable.");
      return { organizationId: organization.record.organizationId, externalId, status: organizationApprovalStatus(organization.record) };
    }
    const subjectId = current.subject.subjectId;
    const normalizedName = organizationName(name);
    const path = reservationPath(clientId, key);
    let reservation = await store().readSecurityState<CompanyReservation>(path);
    if (reservation) {
      assertOpaqueId(reservation.organizationId);
      if (reservation.subjectId !== subjectId || reservation.name !== normalizedName) {
        throw new Error("Company identifier conflict.");
      }
    } else {
      await assertCanRequestOrganizationUnlocked(subjectId, normalizedName);
      reservation = { organizationId: newOrganizationId(), subjectId, name: normalizedName };
      // Reserve the ID first so a retry can complete any interrupted writes.
      await store().writeSecurityState(path, reservation);
    }
    const organization = await createOrganizationUnlocked(subjectId, reservation.name, reservation.organizationId);
    await store().writeSecurityState(bindingPath(clientId), { ...entries, [key]: organization.organizationId });
    await store().deleteSecurityState(path).catch(() => { /* The binding is already committed. */ });
    return { organizationId: organization.organizationId, externalId, status: organizationApprovalStatus(organization) };
  });
}

export async function registerClientCompany(
  clientId: string, productId: string, current: AuthenticatedSession, organizationId: string, externalId: string,
) {
  assertOpaqueId(organizationId);
  if (!validExternalId(externalId)) throw new Error("Invalid company identifier.");
  return authMutationQueue.run(async () => {
    const policy = await getClientSecurityPolicy(clientId, true);
    if (policy.onboarding !== "integration") throw new Error("Integration onboarding is unavailable.");
    if ((policy.requireMfa || policy.sensitiveActions.includes("company:register")) &&
      !isFreshMfa(current.session.mfaVerifiedAt, policy.freshSeconds)) throw new Error("Fresh verification is required.");
    await requireOrganizationRoleUnlocked(current.subject.subjectId as SubjectId, organizationId, ["owner", "admin"]);
    const [organization, product] = await Promise.all([
      loadApprovedOrganizationUnlocked(organizationId), store().readProduct(organizationId, productId),
    ]);
    if (!organization || !product || product.archivedAt) throw new Error("Company is unavailable.");
    const entries = await bindings(clientId);
    const key = bindingKey(externalId);
    const reservation = await store().readSecurityState<CompanyReservation>(reservationPath(clientId, key));
    if ((entries[key] && entries[key] !== organizationId) ||
      (reservation && reservation.organizationId !== organizationId) ||
      Object.entries(entries).some(([other, id]) => other !== key && id === organizationId)) {
      throw new Error("Company identifier conflict.");
    }
    await store().writeSecurityState(bindingPath(clientId), { ...entries, [key]: organizationId });
    return { organizationId, externalId, subjectId: current.subject.subjectId, status: "approved" as const };
  });
}

export async function getClientCompany(
  clientId: string, productId: string, subjectId: SubjectId, externalId: string,
) {
  if (!validExternalId(externalId)) return null;
  const policy = await getClientSecurityPolicy(clientId);
  if (policy.onboarding !== "integration") return null;
  return authMutationQueue.read(async () => {
    const organizationId = (await bindings(clientId))[bindingKey(externalId)];
    if (!organizationId) return null;
    const [organization, product, membership, catalogMembership] = await Promise.all([
      loadRecord("organization", organizationId), store().readProduct(organizationId, productId),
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

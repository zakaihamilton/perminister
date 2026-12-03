import "server-only";

import { randomBytes } from "node:crypto";
import type { ProductAccessRole } from "../access-roles";
import { withOrganizationMutationLock } from "../coordination";
import { sameEmailIdentity } from "../email-identity";
import {
  assertOpaqueId,
  type MembershipRecord,
  newInvitationId,
  newMembershipId,
  newOrganizationMembershipId,
  type OrganizationId,
  type OrganizationInvitationRecord,
  type OrganizationMembershipRecord,
  type ProductRecord,
  type ResourceScope,
  type SubjectId,
} from "../domain";
import { authMutationQueue } from "../mutation-queue";
import { isSystemConceptsProductRole, SYSTEM_CONCEPTS_PRODUCT_ID } from "../system-concepts-roles";
import { requireProductRoleUnlocked } from "./core";
import { equalHex, hashHex } from "./passwords";
import {
  appendRecordActivityEvent,
  listRecordsWithRecovery,
  loadApprovedOrganizationUnlocked,
  loadRecord,
  loadSubjectByEmailUnlocked,
  loadSubjectUnlocked,
  organizationMembershipUnlocked,
  persistRecord,
  requireOrganizationRoleUnlocked,
  store,
} from "./persistence";
import { accessRoleSnapshot, canonicalEmail, validateActions, validateScope } from "./validators";

const ORGANIZATION_INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

function createInvitationDraft(
  actorId: SubjectId,
  organizationId: string,
  email: string,
  role: OrganizationInvitationRecord["role"],
  productId?: string,
  accessRoleId?: string,
): { invitation: OrganizationInvitationRecord; token: string } {
  const invitationId = newInvitationId();
  const token = `${invitationId}.${randomBytes(32).toString("base64url")}`;
  const now = new Date();
  return {
    token,
    invitation: {
      kind: "organization-invitation",
      schemaVersion: 1,
      invitationId,
      organizationId: organizationId as OrganizationId,
      ...(productId ? { productId } : {}),
      ...(productId && accessRoleId ? { accessRoleId } : {}),
      email,
      role,
      verifierDigestHex: hashHex(token),
      createdBySubjectId: actorId,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + ORGANIZATION_INVITATION_LIFETIME_MS).toISOString(),
      consumedAt: null,
      revokedAt: null,
    },
  };
}

function activeInvitationsForScope(
  invitations: OrganizationInvitationRecord[],
  organizationId: string,
  productId?: string,
): OrganizationInvitationRecord[] {
  return invitations
    .filter(
      (invite) =>
        invite.organizationId === organizationId &&
        (productId === undefined ? !invite.productId : invite.productId === productId) &&
        !invite.consumedAt &&
        !invite.revokedAt &&
        Date.parse(invite.expiresAt) > Date.now(),
    )
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export async function createOrganizationInvitation(
  actorId: SubjectId,
  organizationId: string,
  emailInput: string,
  role: "admin",
): Promise<{ invitation: OrganizationInvitationRecord; token: string; organizationName: string }> {
  const email = canonicalEmail(emailInput);
  return authMutationQueue.run(() =>
    withOrganizationMutationLock(organizationId, async () => {
      const actorMembership = await requireOrganizationRoleUnlocked(actorId, organizationId, [
        "owner",
        "admin",
      ]);
      if (actorMembership.role !== "owner") {
        throw new Error("Only an organization owner can invite an administrator.");
      }
      const organization = await loadRecord("organization", organizationId);
      if (!organization) throw new Error("Organization not found.");
      const target = await loadSubjectByEmailUnlocked(email);
      if (target && (await organizationMembershipUnlocked(organizationId, target.subjectId))) {
        throw new Error("This person is already a catalog manager.");
      }
      const invites = (await listRecordsWithRecovery("organization-invitation")).map(
        (item) => item.record,
      );
      for (const previous of invites.filter(
        (item) =>
          item.organizationId === organizationId &&
          sameEmailIdentity(item.email, email) &&
          !item.consumedAt &&
          !item.revokedAt,
      )) {
        await persistRecord(
          { ...previous, revokedAt: new Date().toISOString() },
          "organization.invitation-replaced",
          { kind: "subject", subjectId: actorId },
        );
      }
      const { invitation, token } = createInvitationDraft(actorId, organizationId, email, role);
      await persistRecord(
        invitation,
        "organization.invitation-created",
        {
          kind: "subject",
          subjectId: actorId,
        },
        {
          invitationRole: invitation.role,
          invitationExpiresAt: invitation.expiresAt,
        },
      );
      return { invitation, token, organizationName: organization.record.name };
    }),
  );
}

export async function prepareOrganizationInvitationResend(
  actorId: SubjectId,
  organizationId: string,
  invitationId: string,
): Promise<{ invitation: OrganizationInvitationRecord; token: string; organizationName: string }> {
  assertOpaqueId(invitationId);
  return authMutationQueue.run(() =>
    withOrganizationMutationLock(organizationId, async () => {
      const actorMembership = await requireOrganizationRoleUnlocked(actorId, organizationId, [
        "owner",
      ]);
      const current = await loadRecord("organization-invitation", invitationId);
      if (
        !current ||
        current.record.organizationId !== organizationId ||
        current.record.productId ||
        current.record.consumedAt ||
        current.record.revokedAt ||
        Date.parse(current.record.expiresAt) <= Date.now()
      ) {
        throw new Error("Invitation not found.");
      }

      const organization = await loadRecord("organization", organizationId);
      if (!organization) throw new Error("Organization not found.");
      const target = await loadSubjectByEmailUnlocked(current.record.email);
      if (target && (await organizationMembershipUnlocked(organizationId, target.subjectId))) {
        throw new Error("This person is already a catalog manager.");
      }

      const { invitation, token } = createInvitationDraft(
        actorMembership.subjectId,
        organizationId,
        current.record.email,
        current.record.role,
      );
      await persistRecord(
        invitation,
        "organization.invitation-created",
        { kind: "subject", subjectId: actorMembership.subjectId },
        {
          invitationRole: invitation.role,
          invitationExpiresAt: invitation.expiresAt,
          resendOfInvitationId: current.record.invitationId,
        },
      );
      return { invitation, token, organizationName: organization.record.name };
    }),
  );
}

export async function completeOrganizationInvitationResend(
  actorId: SubjectId,
  organizationId: string,
  invitationId: string,
  resentInvitationId: string,
): Promise<void> {
  assertOpaqueId(invitationId);
  assertOpaqueId(resentInvitationId);
  await authMutationQueue.run(() =>
    withOrganizationMutationLock(organizationId, async () => {
      const actorMembership = await requireOrganizationRoleUnlocked(actorId, organizationId, [
        "owner",
      ]);
      const resent = await loadRecord("organization-invitation", resentInvitationId);
      const previous = await loadRecord("organization-invitation", invitationId);
      if (
        !resent ||
        resent.record.organizationId !== organizationId ||
        resent.record.productId ||
        resent.record.createdBySubjectId !== actorMembership.subjectId ||
        resent.record.consumedAt ||
        resent.record.revokedAt ||
        Date.parse(resent.record.expiresAt) <= Date.now()
      ) {
        throw new Error("Invitation not found.");
      }
      if (
        !previous ||
        previous.record.organizationId !== organizationId ||
        previous.record.productId ||
        !sameEmailIdentity(previous.record.email, resent.record.email)
      ) {
        throw new Error("Invitation not found.");
      }

      const invites = (await listRecordsWithRecovery("organization-invitation")).map(
        (item) => item.record,
      );
      for (const item of invites.filter(
        (entry) =>
          entry.organizationId === organizationId &&
          !entry.productId &&
          sameEmailIdentity(entry.email, resent.record.email) &&
          entry.invitationId !== resentInvitationId &&
          !entry.consumedAt &&
          !entry.revokedAt,
      )) {
        await persistRecord(
          { ...item, revokedAt: new Date().toISOString() },
          "organization.invitation-replaced",
          { kind: "subject", subjectId: actorMembership.subjectId },
        );
      }
    }),
  );
}

export async function createProductInvitation(
  actorId: SubjectId,
  organizationId: string,
  productId: string,
  emailInput: string,
  role: "admin" | "member",
  accessRoleIdInput?: string,
): Promise<{ invitation: OrganizationInvitationRecord; token: string; productName: string }> {
  const email = canonicalEmail(emailInput);
  return authMutationQueue.run(() =>
    withOrganizationMutationLock(organizationId, async () => {
      const actor = await requireProductRoleUnlocked(actorId, organizationId, productId, [
        "owner",
        "admin",
      ]);
      if (role === "admin" && actor.role !== "owner") {
        throw new Error("Only a product owner can invite a product administrator.");
      }
      const product = await store().readProduct(organizationId, productId);
      if (!product) throw new Error("Product not found.");
      const accessRoleId = accessRoleIdInput?.trim();
      if (accessRoleId) productRoleForInvitation(product, accessRoleId, productId);
      const target = await loadSubjectByEmailUnlocked(email);
      if (target) {
        const existing = await store().readOrganizationMembership(
          organizationId,
          target.subjectId,
          productId,
        );
        if (existing?.status === "active")
          throw new Error("This person is already a product member.");
        if (existing?.status === "disabled")
          throw new Error("This person's product membership is disabled. Reactivate it in Perminister before inviting them.");
      }
      const invitations = (await listRecordsWithRecovery("organization-invitation"))
        .map((entry) => entry.record)
        .filter(
          (invite) =>
            invite.organizationId === organizationId &&
            invite.productId === productId &&
            sameEmailIdentity(invite.email, email) &&
            !invite.consumedAt &&
            !invite.revokedAt,
        );
      for (const previous of invitations) {
        await persistRecord(
          { ...previous, revokedAt: new Date().toISOString() },
          "product.invitation-replaced",
          { kind: "subject", subjectId: actorId },
        );
      }
      const { invitation, token } = createInvitationDraft(
        actorId,
        organizationId,
        email,
        role,
        productId,
        accessRoleId,
      );
      await persistRecord(
        invitation,
        "product.invitation-created",
        {
          kind: "subject",
          subjectId: actorId,
        },
        {
          invitationRole: invitation.role,
          invitationExpiresAt: invitation.expiresAt,
        },
      );
      return { invitation, token, productName: product.name };
    }),
  );
}

function productRoleForInvitation(product: ProductRecord, accessRoleId: string, productId: string) {
  if (!/^role-[0-9a-f]{32}$/.test(accessRoleId)) {
    throw new Error("Choose a valid product access role.");
  }
  const role = product.accessRoles?.find((item) => item.id === accessRoleId);
  if (!role) throw new Error("Choose an access role configured for this product.");
  if (role.deprecated) {
    throw new Error("This product permission set has been retired and cannot be assigned.");
  }
  if (role.scopeKinds && !role.scopeKinds.includes("product")) {
    throw new Error("Choose a permission set that supports product access.");
  }
  if (
    productId === SYSTEM_CONCEPTS_PRODUCT_ID &&
    !isSystemConceptsProductRole(product.accessRoles, accessRoleId, productId)
  ) {
    throw new Error("Choose a supported System Concepts product role.");
  }
  return { role, actions: validateActions(role.actions) };
}

export async function updateProductInvitationAccessRole(
  actorId: SubjectId,
  organizationId: string,
  productId: string,
  invitationId: string,
  accessRoleId: string,
): Promise<void> {
  assertOpaqueId(invitationId);
  await authMutationQueue.run(() =>
    withOrganizationMutationLock(organizationId, async () => {
      const actor = await requireProductRoleUnlocked(actorId, organizationId, productId, [
        "owner",
        "admin",
      ]);
      const [current, product] = await Promise.all([
        loadRecord("organization-invitation", invitationId),
        store().readProduct(organizationId, productId),
      ]);
      if (
        !current ||
        current.record.organizationId !== organizationId ||
        current.record.productId !== productId ||
        current.record.consumedAt ||
        current.record.revokedAt ||
        Date.parse(current.record.expiresAt) <= Date.now()
      ) {
        throw new Error("Invitation not found.");
      }
      if (!product) throw new Error("Product not found.");
      const { role } = productRoleForInvitation(product, accessRoleId, productId);
      if (current.record.accessRoleId === role.id) return;
      await persistRecord(
        { ...current.record, accessRoleId: role.id },
        "product.invitation-access-role-updated",
        { kind: "subject", subjectId: actor.subjectId },
        { accessRoleName: role.name },
      );
    }),
  );
}

function productGrantUpdates(
  membership: OrganizationMembershipRecord,
  scope: ResourceScope,
  role: ProductAccessRole,
  actions: string[],
): { membership: OrganizationMembershipRecord; assigned: MembershipRecord } {
  const now = new Date().toISOString();
  const grants = membership.permissionGrants ?? [];
  const matching = grants.filter(
    (grant) =>
      grant.scope.kind === "product" &&
      grant.scope.organizationId === scope.organizationId &&
      grant.scope.productId === scope.productId,
  );
  const selected = matching.find((grant) => grant.accessRole?.id === role.id) ?? matching[0];
  const assigned: MembershipRecord = {
    ...(selected ?? {
      kind: "membership" as const,
      schemaVersion: 1 as const,
      membershipId: newMembershipId(),
      subjectId: membership.subjectId,
      scope,
      grants: [],
      status: "active" as const,
      createdAt: now,
      updatedAt: now,
    }),
    scope,
    grants: [{ scope, actions }],
    accessRole: accessRoleSnapshot(role),
    status: "active",
    updatedAt: now,
  };
  const nextGrants = grants
    .filter((grant) => !matching.some((item) => item.membershipId === grant.membershipId))
    .concat(
      assigned,
      matching
        .filter((grant) => grant.membershipId !== assigned.membershipId)
        .map((grant) => ({ ...grant, status: "disabled" as const, updatedAt: now })),
    );
  return {
    membership: { ...membership, permissionGrants: nextGrants, updatedAt: now },
    assigned,
  };
}

export async function listOrganizationInvitations(
  actorId: SubjectId,
  organizationId: string,
): Promise<OrganizationInvitationRecord[]> {
  return authMutationQueue.run(async () => {
    await requireOrganizationRoleUnlocked(actorId, organizationId, ["owner", "admin"]);
    const invitations = (await listRecordsWithRecovery("organization-invitation")).map(
      (item) => item.record,
    );
    return activeInvitationsForScope(invitations, organizationId);
  });
}

export async function listProductInvitations(
  actorId: SubjectId,
  organizationId: string,
  productId: string,
): Promise<OrganizationInvitationRecord[]> {
  return authMutationQueue.run(async () => {
    await requireProductRoleUnlocked(actorId, organizationId, productId, ["owner", "admin"]);
    const invitations = (await listRecordsWithRecovery("organization-invitation")).map(
      (item) => item.record,
    );
    return activeInvitationsForScope(invitations, organizationId, productId);
  });
}

export async function revokeOrganizationInvitation(
  actorId: SubjectId,
  organizationId: string,
  invitationId: string,
): Promise<void> {
  assertOpaqueId(invitationId);
  await authMutationQueue.run(() =>
    withOrganizationMutationLock(organizationId, async () => {
      const actorMembership = await requireOrganizationRoleUnlocked(actorId, organizationId, [
        "owner",
        "admin",
      ]);
      const current = await loadRecord("organization-invitation", invitationId);
      if (!current || current.record.organizationId !== organizationId)
        throw new Error("Invitation not found.");
      if (current.record.productId) throw new Error("Invitation not found.");
      if (current.record.consumedAt || current.record.revokedAt) return;
      await persistRecord(
        { ...current.record, revokedAt: new Date().toISOString() },
        "organization.invitation-revoked",
        { kind: "subject", subjectId: actorMembership.subjectId },
      );
    }),
  );
}

export async function revokeProductInvitation(
  actorId: SubjectId,
  organizationId: string,
  productId: string,
  invitationId: string,
): Promise<void> {
  assertOpaqueId(invitationId);
  await authMutationQueue.run(() =>
    withOrganizationMutationLock(organizationId, async () => {
      const actor = await requireProductRoleUnlocked(actorId, organizationId, productId, [
        "owner",
        "admin",
      ]);
      const current = await loadRecord("organization-invitation", invitationId);
      if (
        !current ||
        current.record.organizationId !== organizationId ||
        current.record.productId !== productId
      ) {
        throw new Error("Invitation not found.");
      }
      if (current.record.consumedAt || current.record.revokedAt) return;
      await persistRecord(
        { ...current.record, revokedAt: new Date().toISOString() },
        "product.invitation-revoked",
        { kind: "subject", subjectId: actor.subjectId },
      );
    }),
  );
}

export async function acceptOrganizationInvitation(
  subjectId: SubjectId,
  token: string,
): Promise<OrganizationId> {
  const match = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/i.exec(token);
  if (!match) throw new Error("This invitation is invalid or expired.");
  assertOpaqueId(match[1]);
  return authMutationQueue.run(async () => {
    const initial = await loadRecord("organization-invitation", match[1]);
    if (!initial) throw new Error("This invitation is invalid or expired.");
    return withOrganizationMutationLock(initial.record.organizationId, async () => {
      const subject = await loadSubjectUnlocked(subjectId);
      if (!subject || subject.status !== "active" || !subject.primaryEmail)
        throw new Error("An active account is required to accept an invitation.");
      const current = await loadRecord("organization-invitation", match[1]);
      if (
        !current ||
        current.record.consumedAt ||
        current.record.revokedAt ||
        Date.parse(current.record.expiresAt) <= Date.now() ||
        !sameEmailIdentity(current.record.email, subject.primaryEmail) ||
        !equalHex(current.record.verifierDigestHex, hashHex(token))
      ) {
        throw new Error(
          "This invitation is invalid or expired, or it was sent to another email address.",
        );
      }
      if (!(await loadApprovedOrganizationUnlocked(current.record.organizationId))) {
        throw new Error(
          "This invitation is invalid or expired, or it was sent to another email address.",
        );
      }
      let product: ProductRecord | null = null;
      if (current.record.productId) {
        product = await store().readProduct(
          current.record.organizationId,
          current.record.productId,
        );
        if (!product || product.archivedAt) {
          throw new Error(
            "This invitation is invalid or expired, or it was sent to another email address.",
          );
        }
      }
      const existing = await store().readOrganizationMembership(
        current.record.organizationId,
        subjectId,
        current.record.productId,
      );
		if (current.record.productId) {
			if (existing?.status === "disabled" && existing.role !== "member") {
				throw new Error("A product owner must reactivate this administrator in Perminister before they can accept an invitation.");
			}
			const now = new Date().toISOString();
			const appRole = current.record.accessRoleId
				? productRoleForInvitation(product!, current.record.accessRoleId, current.record.productId)
				: null;
			const needsActivation = !existing || existing.status !== "active";
			let membership: OrganizationMembershipRecord = existing
				? {
						...existing,
						productId: current.record.productId,
						...(needsActivation
							? { role: current.record.role, status: "active" as const, updatedAt: now }
							: {}),
						permissionGrants: existing.permissionGrants ?? [],
					}
				: {
						kind: "organization-membership",
						schemaVersion: 1,
						organizationMembershipId: newOrganizationMembershipId(),
						organizationId: current.record.organizationId,
						productId: current.record.productId,
						subjectId,
						role: current.record.role,
						status: "active",
						permissionGrants: [],
						createdAt: now,
						updatedAt: now,
					};
			let assignedGrant: MembershipRecord | null = null;
			if (appRole) {
				const scope = validateScope({
					kind: "product",
					organizationId: current.record.organizationId,
					productId: current.record.productId,
				});
				const updated = productGrantUpdates(membership, scope, appRole.role, appRole.actions);
				membership = updated.membership;
				assignedGrant = updated.assigned;
			}
			if (needsActivation || assignedGrant) {
				await persistRecord(
					membership,
					"product.invitation-accepted",
					{ kind: "subject", subjectId },
					appRole ? { accessRoleName: appRole.role.name } : {},
				);
			}
			if (assignedGrant && appRole) {
				await appendRecordActivityEvent(
					assignedGrant,
					"permission.granted",
					{ kind: "subject", subjectId },
					{
						accessRoleName: appRole.role.name,
						changes: [{ field: "actions", before: [], after: appRole.actions }],
					},
				);
			}
		} else if (!existing || existing.status !== "active") {
        const now = new Date().toISOString();
        const membership: OrganizationMembershipRecord = existing
          ? {
              ...existing,
              role: "admin",
              status: "active",
              updatedAt: now,
            }
          : {
              kind: "organization-membership",
              schemaVersion: 1,
              organizationMembershipId: newOrganizationMembershipId(),
              organizationId: current.record.organizationId,
              subjectId,
              role: "admin",
              status: "active",
              createdAt: now,
              updatedAt: now,
            };
        await persistRecord(
          membership,
          "organization.catalog-manager-invitation-accepted",
          {
            kind: "subject",
            subjectId,
          },
        );
      }
      if (!subject.emailVerifiedAt) {
        await persistRecord(
          {
            ...subject,
            emailVerifiedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          "identity.email-verified-by-invitation",
          { kind: "subject", subjectId },
        );
      }
      await persistRecord(
        { ...current.record, consumedAt: new Date().toISOString() },
        "organization.invitation-consumed",
        { kind: "subject", subjectId },
      );
      return current.record.organizationId;
    });
  });
}

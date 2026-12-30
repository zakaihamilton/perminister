import "server-only";

import { randomBytes } from "node:crypto";
import type { ProductAccessRole } from "../access-roles";
import { withOrganizationMutationLock } from "../coordination";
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
import { sameEmailIdentity } from "../email-identity";
import { authMutationQueue } from "../mutation-queue";
import { getMfaProof, isFreshMfa } from "../security/mfa";
import { getProductMfaRequirement } from "./product-security";
import { requireProductRoleUnlocked } from "./core";
import { consumeInvitationTicketUnlocked, resolveInvitationReferenceUnlocked } from "./invitation-preverification";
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
import { resolveConsumerProductRole } from "./product-roles";
import { accessRoleSnapshot, canonicalEmail, validateScope } from "./validators";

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
  completion?: OrganizationInvitationRecord["completion"],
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
      if (accessRoleId) resolveConsumerProductRole(product, accessRoleId, productId);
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
      const draft = createInvitationDraft(
        actorId,
        organizationId,
        email,
        role,
        productId,
        accessRoleId,
      );
      const { token } = draft;
      const invitation = completion ? { ...draft.invitation, completion } : draft.invitation;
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

async function productInvitationForMutation(
  actorId: SubjectId,
  organizationId: string,
  productId: string,
  invitationId: string,
) {
  assertOpaqueId(invitationId);
  const actor = await requireProductRoleUnlocked(
    actorId,
    organizationId,
    productId,
    ["owner", "admin"],
  );
  const current = await loadRecord("organization-invitation", invitationId);
  if (
    !current ||
    current.record.organizationId !== organizationId ||
    current.record.productId !== productId
  ) {
    throw new Error("Invitation not found.");
  }
  return { actor, current };
}

export async function updateProductInvitationAccessRole(
  actorId: SubjectId,
  organizationId: string,
  productId: string,
  invitationId: string,
  accessRoleId: string,
): Promise<void> {
  await authMutationQueue.run(() =>
    withOrganizationMutationLock(organizationId, async () => {
      const { actor, current } = await productInvitationForMutation(
        actorId,
        organizationId,
        productId,
        invitationId,
      );
      const product = await store().readProduct(organizationId, productId);
      if (
        current.record.consumedAt ||
        current.record.revokedAt ||
        Date.parse(current.record.expiresAt) <= Date.now()
      ) {
        throw new Error("Invitation not found.");
      }
      if (!product) throw new Error("Product not found.");
      const { role } = resolveConsumerProductRole(product, accessRoleId, productId);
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
  await authMutationQueue.run(() =>
    withOrganizationMutationLock(organizationId, async () => {
      const { actor, current } = await productInvitationForMutation(
        actorId,
        organizationId,
        productId,
        invitationId,
      );
      if (current.record.consumedAt || current.record.revokedAt) return;
      await persistRecord(
        { ...current.record, revokedAt: new Date().toISOString() },
        "product.invitation-revoked",
        { kind: "subject", subjectId: actor.subjectId },
      );
    }),
  );
}

export async function hasActiveInvitationForEmail(
  token: string,
  emailInput: string,
): Promise<boolean> {
  const match = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/i.exec(token.trim());
  if (!match) return false;
  let email: string;
  try {
    assertOpaqueId(match[1]);
    email = canonicalEmail(emailInput);
  } catch {
    return false;
  }
  return authMutationQueue.read(async () => {
    const current = await loadRecord("organization-invitation", match[1]);
    return Boolean(
      current &&
        !current.record.consumedAt &&
        !current.record.revokedAt &&
        Date.parse(current.record.expiresAt) > Date.now() &&
        sameEmailIdentity(current.record.email, email) &&
        equalHex(current.record.verifierDigestHex, hashHex(token.trim())),
    );
  });
}

export class InvitationMfaRequiredError extends Error {
  constructor() {
    super("Fresh multifactor verification is required to accept this invitation.");
  }
}

/** Return verification requirements only for a valid invitation addressed to this account. */
export async function getInvitationVerification(subjectId: SubjectId, token: string) {
  return authMutationQueue.read(async () => {
    const reference = await resolveInvitationReferenceUnlocked(subjectId, token);
    if (!reference) return null;
    const [invitation, subject] = await Promise.all([
      loadRecord("organization-invitation", reference.invitationId), loadSubjectUnlocked(subjectId),
    ]);
    const record = invitation?.record;
    if (!record?.productId || !subject?.primaryEmail || subject.status !== "active" ||
      record.consumedAt || record.revokedAt || Date.parse(record.expiresAt) <= Date.now() ||
      !sameEmailIdentity(record.email, subject.primaryEmail) ||
      (!reference.ticketPath && !equalHex(record.verifierDigestHex, hashHex(token)))) return null;
    const product = await store().readProduct(record.organizationId, record.productId);
    if (!product) return null;
    return getProductMfaRequirement(record.productId, product.sharedProductRef?.sourceOrganizationId ?? record.organizationId);
  });
}

export async function acceptOrganizationInvitation(
  subjectId: SubjectId,
  token: string,
  browserSessionId?: string,
): Promise<OrganizationId> {
  return authMutationQueue.run(async () => {
    const reference = await resolveInvitationReferenceUnlocked(subjectId, token);
    if (!reference) throw new Error("This invitation is invalid or expired.");
    const initial = await loadRecord("organization-invitation", reference.invitationId);
    if (!initial) throw new Error("This invitation is invalid or expired.");
    return withOrganizationMutationLock(initial.record.organizationId, async () => {
      const subject = await loadSubjectUnlocked(subjectId);
      if (!subject || subject.status !== "active" || !subject.primaryEmail)
        throw new Error("An active account is required to accept an invitation.");
      const current = await loadRecord("organization-invitation", reference.invitationId);
      if (
        !current ||
        current.record.consumedAt ||
        current.record.revokedAt ||
        Date.parse(current.record.expiresAt) <= Date.now() ||
        !sameEmailIdentity(current.record.email, subject.primaryEmail) ||
        (current.record.completion?.verificationUri && !reference.ticketPath) ||
        (!reference.ticketPath && !equalHex(current.record.verifierDigestHex, hashHex(token)))
      ) {
        throw new Error(
          "This invitation is invalid or expired, or it was sent to another email address.",
        );
      }
      if (current.record.productId) {
        const invitedProduct = await store().readProduct(current.record.organizationId, current.record.productId);
        const policy = invitedProduct
          ? await getProductMfaRequirement(
              current.record.productId,
              invitedProduct.sharedProductRef?.sourceOrganizationId ?? current.record.organizationId,
            )
          : null;
        if (policy) {
          const proof = browserSessionId ? await getMfaProof(browserSessionId, policy.clientId) : null;
          if (!isFreshMfa(proof, policy.freshSeconds)) throw new InvitationMfaRequiredError();
        }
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
      await consumeInvitationTicketUnlocked(reference);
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
				? resolveConsumerProductRole(product!, current.record.accessRoleId, current.record.productId)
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

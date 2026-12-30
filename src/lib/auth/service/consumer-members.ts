import "server-only";

import { mapWithConcurrency } from "../concurrency";
import { consumerProductPolicy, consumerRoleActions, scopeResourceId } from "../consumer-policy";
import { withOrganizationMutationLock } from "../coordination";
import {
  assertOpaqueId,
  type MembershipRecord,
  newMembershipId,
  newOrganizationMembershipId,
  type OrganizationId,
  type OrganizationMembershipRecord,
  type ResourceScope,
  type SubjectId,
  type SubjectRecord,
} from "../domain";
import { emailIdentityKey } from "../email-identity";
import { personalProjectId } from "../self-service";
import { authMutationQueue } from "../mutation-queue";
import { createAdminProvisionedSubject } from "./core";
import { createRoleMembershipRecord } from "./membership-record";
import { createPasswordCredential } from "./passwords";
import { assertProductEnrollmentAllowed } from "./product-security";
import {
  listRecordsWithRecovery,
  loadApprovedOrganizationUnlocked,
  loadRecord,
  loadSubjectByEmailUnlocked,
  loadSubjectByUsernameUnlocked,
  loadSubjectUnlocked,
  persistRecord,
  requireAdministrator,
  requireOrganizationProductUnlocked,
  requireOrganizationRoleUnlocked,
  store,
} from "./persistence";
import {
  canonicalEmail,
  configuredAdministrators,
  consumerProductState,
  normalizedPersonName,
  normalizeProductUsername,
  productMembershipHasPermission,
  requireVerifiedActiveSubject,
  scopeMatchesGrant,
  updateConsumerProductState,
  validatePassword,
  validateProductId,
  validateScope,
} from "./validators";

export interface ConsumerMemberScopeInput {
  organizationId: string;
  productId: string;
  scopeKind: "workspace" | "project";
  resourceId: string;
}

type ConsumerResourceScope = Extract<ResourceScope, { kind: "workspace" | "project" }>;

export interface ConsumerScopedMemberView {
  subjectId: SubjectId;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  username: string | null;
  emailVerified: boolean;
  active: boolean;
  role: string;
  setupPending: boolean;
}

export interface ConsumerAccountView {
  subjectId: SubjectId;
  email: string | null;
  username: string;
  status: "active" | "disabled";
  platformAdmin: boolean;
}

function consumerResourceScope(
  authenticatedProductId: string,
  input: ConsumerMemberScopeInput,
): ConsumerResourceScope {
  const normalizedProductId = validateProductId(authenticatedProductId);
  if (validateProductId(input.productId) !== normalizedProductId) {
    throw new Error("This application does not manage that product.");
  }
  if (!consumerProductPolicy(normalizedProductId)) {
    throw new Error("This application does not manage that resource type.");
  }
  const scope = validateScope(
    input.scopeKind === "workspace"
      ? {
          kind: "workspace",
          organizationId: input.organizationId as OrganizationId,
          productId: normalizedProductId,
          workspaceId: input.resourceId,
        }
      : {
          kind: "project",
          organizationId: input.organizationId as OrganizationId,
          productId: normalizedProductId,
          projectId: input.resourceId,
        },
  );
  if (scope.kind === "product") {
    throw new Error("Choose a workspace or project.");
  }
  return scope;
}

function sameResourceScope(left: ResourceScope, right: ResourceScope): boolean {
  return (
    left.organizationId === right.organizationId &&
    left.productId === right.productId &&
    left.kind === right.kind &&
    scopeResourceId(left) === scopeResourceId(right)
  );
}

function sameConsumerMemberScope(
  grantScope: ResourceScope,
  requestedScope: ResourceScope,
): boolean {
  if (sameResourceScope(grantScope, requestedScope)) return true;
  return (
    requestedScope.kind === "project" &&
    grantScope.kind === "workspace" &&
    grantScope.organizationId.toLowerCase() === requestedScope.organizationId.toLowerCase() &&
    grantScope.productId.toLowerCase() === requestedScope.productId.toLowerCase() &&
    grantScope.workspaceId.toLowerCase() === requestedScope.projectId.toLowerCase()
  );
}

function roleGrant(
  authenticatedProductId: string,
  subjectId: SubjectId,
  scope: ResourceScope,
  role: string,
  actions: readonly string[],
  existing?: MembershipRecord,
): MembershipRecord {
  return createRoleMembershipRecord(
    authenticatedProductId,
    subjectId,
    scope,
    role,
    actions,
    existing,
  );
}

async function requireConsumerScopeManagerUnlocked(
  actorId: SubjectId,
  authenticatedProductId: string,
  scope: ResourceScope,
): Promise<OrganizationMembershipRecord> {
  const policy = consumerProductPolicy(authenticatedProductId);
  const actor = await loadSubjectUnlocked(actorId);
  if (!actor || actor.status !== "active") {
    throw new Error("An active account is required.");
  }
  // Active account status and the scoped member-management grant below are
  // sufficient; email verification is not an authorization signal here.
  if (consumerProductState(actor, scope.productId).status !== "active") {
    throw new Error("This account is disabled for the application.");
  }
  if (!policy || !(await loadApprovedOrganizationUnlocked(scope.organizationId))) {
    throw new Error("Resource not found.");
  }
  await requireOrganizationProductUnlocked(scope.organizationId, scope.productId, true);
  const membership = await store().readOrganizationMembership(
    scope.organizationId,
    actorId,
    scope.productId,
  );
  if (
    !membership ||
    membership.status !== "active" ||
    !membership.permissionGrants?.some(
      (grant) =>
        grant.status === "active" &&
        (scopeMatchesGrant(grant.scope, scope) || sameConsumerMemberScope(grant.scope, scope)) &&
        grant.grants.some(
          (permission) =>
            (scopeMatchesGrant(permission.scope, scope) ||
              sameConsumerMemberScope(permission.scope, scope)) &&
            permission.actions.includes(policy.memberManagementAction),
        ),
    )
  ) {
    throw new Error("You do not have permission to manage this resource's members.");
  }
  return membership;
}

function hasConsumerPlatformPermission(
  productMembership: OrganizationMembershipRecord,
  action: string,
): boolean {
  const productScope: ResourceScope = {
    kind: "product",
    organizationId: productMembership.organizationId,
    productId: productMembership.productId ?? "",
  };
  return productMembershipHasPermission(productMembership, productScope, action);
}

async function requireVerifiedActiveConsumerInOrganizationUnlocked(
  actorId: SubjectId,
  productId: string,
  organizationId: string,
  organizationUnavailableMessage: string,
): Promise<SubjectRecord> {
  const actor = await loadSubjectUnlocked(actorId);
  requireVerifiedActiveSubject(actor);
  if (consumerProductState(actor, productId).status !== "active") {
    throw new Error("This account is disabled for the application.");
  }
  if (!(await loadApprovedOrganizationUnlocked(organizationId))) {
    throw new Error(organizationUnavailableMessage);
  }
  return actor;
}

async function requireConsumerAccountManagerUnlocked(
  actorId: SubjectId,
  authenticatedProductId: string,
  organizationId: string,
  productId: string,
): Promise<OrganizationMembershipRecord> {
  const normalizedProductId = validateProductId(authenticatedProductId);
  if (normalizedProductId !== validateProductId(productId)) {
    throw new Error("This application does not manage that product.");
  }
  const policy = consumerProductPolicy(normalizedProductId);
  if (!policy?.accountManagementAction) {
    throw new Error("This application does not expose global account management.");
  }
  const actor = await requireVerifiedActiveConsumerInOrganizationUnlocked(
    actorId,
    productId,
    organizationId,
    "Organization not found.",
  );
  await requireOrganizationProductUnlocked(organizationId, productId, true);
  const membership = await store().readOrganizationMembership(organizationId, actorId, productId);
  if (
    !membership ||
    membership.status !== "active" ||
    !hasConsumerPlatformPermission(membership, policy.accountManagementAction)
  ) {
    throw new Error("Platform administrator access is required.");
  }
  return membership;
}

function consumerMemberGrant(
  membership: OrganizationMembershipRecord,
  scope: ResourceScope,
): MembershipRecord | null {
  const grants = membership.permissionGrants ?? [];
  return (
    grants.find((grant) => sameResourceScope(grant.scope, scope)) ??
    grants.find((grant) => sameConsumerMemberScope(grant.scope, scope)) ??
    null
  );
}

function usernameForProduct(subject: SubjectRecord, productId: string): string | null {
  return (
    subject.loginIdentifiers?.find(
      (identifier) => identifier.kind === "username" && identifier.productId === productId,
    )?.value ?? null
  );
}

function consumerScopedMemberView(
  subject: SubjectRecord,
  membership: OrganizationMembershipRecord,
  grant: MembershipRecord,
  productId: string,
  roleFallback = "",
): ConsumerScopedMemberView {
  return {
    subjectId: subject.subjectId,
    email: subject.primaryEmail,
    firstName: subject.firstName ?? null,
    lastName: subject.lastName ?? null,
    username: usernameForProduct(subject, productId),
    emailVerified: !!subject.emailVerifiedAt,
    active:
      subject.status === "active" &&
      consumerProductState(subject, productId).status === "active" &&
      membership.status === "active" &&
      grant.status === "active",
    role: grant.accessRole?.name ?? roleFallback,
    setupPending: subject.passwordChangeRequired === true,
  };
}

export async function listConsumerMembers(
  actorId: SubjectId,
  authenticatedProductId: string,
  input: ConsumerMemberScopeInput,
): Promise<ConsumerScopedMemberView[]> {
  const scope = consumerResourceScope(authenticatedProductId, input);
  return authMutationQueue.run(async () => {
    await requireConsumerScopeManagerUnlocked(actorId, authenticatedProductId, scope);
    const rows = (
      await store().listOrganizationMemberships(scope.organizationId, scope.productId)
    ).filter(
      (membership) =>
        membership.productId === scope.productId &&
        membership.permissionGrants?.some((grant) => sameConsumerMemberScope(grant.scope, scope)),
    );
    const members = await mapWithConcurrency(rows, async (membership) => {
      const grant = consumerMemberGrant(membership, scope);
      if (!grant) return null;
      const subject = await loadSubjectUnlocked(membership.subjectId);
      if (!subject) return null;
      return consumerScopedMemberView(subject, membership, grant, scope.productId);
    });
    return members
      .filter((member): member is ConsumerScopedMemberView => member !== null)
      .sort((left, right) =>
        (left.email ?? left.username ?? "").localeCompare(right.email ?? right.username ?? ""),
      );
  });
}

async function findConsumerSubjectUnlocked(
  productId: string,
  emailInput?: string,
  usernameInput?: string,
): Promise<{ subject: SubjectRecord | null; email: string | null; username: string | null }> {
  const email = emailInput === undefined ? null : canonicalEmail(emailInput);
  const username = usernameInput === undefined ? null : normalizeProductUsername(usernameInput);
  const byEmail = email ? await loadSubjectByEmailUnlocked(email) : null;
  const byUsername = username ? await loadSubjectByUsernameUnlocked(productId, username) : null;
  if (byEmail && byUsername && byEmail.subjectId !== byUsername.subjectId) {
    throw new Error("The email and username belong to different accounts.");
  }
  return { subject: byEmail ?? byUsername, email, username };
}

async function ensureConsumerUsernameUnlocked(
  subject: SubjectRecord,
  productId: string,
  username: string,
): Promise<SubjectRecord> {
  const currentUsernameId = await store().findSubjectIdByUsername(productId, username);
  if (currentUsernameId && currentUsernameId !== subject.subjectId) {
    throw new Error("That username is already in use.");
  }
  const current = subject.loginIdentifiers ?? [];
  if (
    current.some(
      (identifier) =>
        identifier.kind === "username" &&
        identifier.productId === productId &&
        identifier.normalizedValue === username,
    )
  ) {
    return subject;
  }
  const next: SubjectRecord = {
    ...subject,
    loginIdentifiers: [
      ...current,
      { kind: "username", productId, value: username, normalizedValue: username },
    ],
    updatedAt: new Date().toISOString(),
  };
  await persistRecord(next, "identity.login-identifier-added", {
    kind: "subject",
    subjectId: subject.subjectId,
  });
  return next;
}

async function ensureConsumerProductMembershipUnlocked(
  subject: SubjectRecord,
  organizationId: string,
  productId: string,
  mfaVerifiedAt?: string,
): Promise<OrganizationMembershipRecord> {
  await assertProductEnrollmentAllowed(organizationId, productId, subject.subjectId, mfaVerifiedAt);
  const existing = await store().readOrganizationMembership(
    organizationId,
    subject.subjectId,
    productId,
  );
  if (existing) {
    if (existing.status === "active") return existing;
    const next = { ...existing, status: "active" as const, updatedAt: new Date().toISOString() };
    await persistRecord(next, "product.member-reactivated", {
      kind: "subject",
      subjectId: subject.subjectId,
    });
    return next;
  }
  const now = new Date().toISOString();
  const membership: OrganizationMembershipRecord = {
    kind: "organization-membership",
    schemaVersion: 1,
    organizationMembershipId: newOrganizationMembershipId(),
    organizationId: organizationId as OrganizationId,
    productId,
    subjectId: subject.subjectId,
    role: "member",
    status: "active",
    permissionGrants: [],
    createdAt: now,
    updatedAt: now,
  };
  await persistRecord(
    membership,
    "product.member-added",
    {
      kind: "subject",
      subjectId: subject.subjectId,
    },
    {
      changes: [{ field: "role", before: "None", after: membership.role }],
    },
  );
  return membership;
}

async function setConsumerMemberRoleUnlocked(
  actorId: SubjectId,
  authenticatedProductId: string,
  subjectId: SubjectId,
  scope: ConsumerResourceScope,
  role: string,
  existing?: MembershipRecord,
): Promise<MembershipRecord> {
  const actions = consumerRoleActions(authenticatedProductId, role, scope.kind);
  if (!actions) throw new Error("Choose a role supported by this application.");
  const membership = await store().readOrganizationMembership(
    scope.organizationId,
    subjectId,
    scope.productId,
  );
  if (!membership || membership.status !== "active") {
    throw new Error("The account is not an active member of this product.");
  }
  const grant = roleGrant(authenticatedProductId, subjectId, scope, role, actions, existing);
  await persistRecord(
    grant,
    "consumer.member-role-updated",
    { kind: "subject", subjectId: actorId },
    {
      changes: [
        {
          field: "role",
          before: existing?.accessRole?.name ?? "None",
          after: grant.accessRole?.name ?? role,
        },
      ],
    },
  );
  return grant;
}

async function isConsumerPlatformAdminUnlocked(
  actorId: SubjectId,
  authenticatedProductId: string,
  organizationId: string,
  productId: string,
): Promise<boolean> {
  const policy = consumerProductPolicy(authenticatedProductId);
  if (!policy?.accountManagementAction) return false;
  const membership = await store().readOrganizationMembership(organizationId, actorId, productId);
  return (
    !!membership &&
    membership.status === "active" &&
    hasConsumerPlatformPermission(membership, policy.accountManagementAction)
  );
}

type ManagedResourceKind = "workspace" | "project";
type ResourceManagementContext = {
  organizationId: string;
  resourceId: string;
  productId: string;
  scope: Extract<ResourceScope, { kind: ManagedResourceKind }>;
};

async function withConsumerResourceManagement<T>(
  actorId: SubjectId,
  productIdInput: string,
  organizationIdInput: string,
  resourceIdInput: string,
  resourceKind: ManagedResourceKind,
  operation: (context: ResourceManagementContext) => Promise<T>,
): Promise<T> {
  const productId = validateProductId(productIdInput);
  const organizationId = organizationIdInput.trim().toLowerCase();
  const resourceId = resourceIdInput.trim().toLowerCase();
  assertOpaqueId(organizationId);
  const scope = validateScope(
    resourceKind === "workspace"
      ? {
          kind: "workspace",
          organizationId: organizationId as OrganizationId,
          productId,
          workspaceId: resourceId,
        }
      : {
          kind: "project",
          organizationId: organizationId as OrganizationId,
          productId,
          projectId: resourceId,
        },
  ) as Extract<ResourceScope, { kind: ManagedResourceKind }>;
  if (resourceKind === "workspace") assertOpaqueId(resourceId);

  return authMutationQueue.run(() =>
    withOrganizationMutationLock(organizationId, async () => {
      await requireOrganizationRoleUnlocked(actorId, organizationId, ["owner", "admin"]);
      await requireOrganizationProductUnlocked(organizationId, productId);
      return operation({ organizationId, resourceId, productId, scope });
    }),
  );
}

type ConsumerResourceAction = "bootstrap" | "revoke";
type ConsumerResourceAdminOperation = (
  actorId: SubjectId,
  productId: string,
  organizationId: string,
  resourceId: string,
  mfaVerifiedAt?: string,
) => Promise<void>;

async function manageConsumerResourceAdmin(
  action: ConsumerResourceAction,
  actorId: SubjectId,
  productId: string,
  organizationId: string,
  resourceId: string,
  resourceKind: ManagedResourceKind,
  mfaVerifiedAt?: string,
): Promise<void> {
  await withConsumerResourceManagement(
    actorId,
    productId,
    organizationId,
    resourceId,
    resourceKind,
    async ({ organizationId: normalizedOrganizationId, productId: normalizedProductId, scope }) => {
      if (action === "bootstrap") {
        const actor = await loadSubjectUnlocked(actorId);
        requireVerifiedActiveSubject(actor);
        if (consumerProductState(actor, normalizedProductId).status !== "active") {
          throw new Error("This account is disabled for the application.");
        }

        const existingMembership = await store().readOrganizationMembership(
          normalizedOrganizationId,
          actorId,
          normalizedProductId,
        );
        if (existingMembership?.status === "disabled") {
          throw new Error("This account is disabled for the application.");
        }
        await assertProductEnrollmentAllowed(normalizedOrganizationId, normalizedProductId, actorId, mfaVerifiedAt);
        const membership =
          existingMembership ??
          (await ensureConsumerProductMembershipUnlocked(
            actor,
            normalizedOrganizationId,
            normalizedProductId,
            mfaVerifiedAt,
          ));
        const actions = consumerRoleActions(normalizedProductId, "admin", resourceKind);
        if (!actions) throw new Error(`${resourceKind} administration is unavailable.`);
        const currentGrant = consumerMemberGrant(membership, scope);
        const grant = roleGrant(
          normalizedProductId,
          actorId,
          scope,
          "admin",
          actions,
          currentGrant ?? undefined,
        );
        const event =
          resourceKind === "workspace"
            ? "consumer.workspace-admin-bootstrapped"
            : "consumer.project-admin-bootstrapped";
        await persistRecord(grant, event, { kind: "subject", subjectId: actorId });
        return;
      }

      const memberships = await store().listOrganizationMemberships(
        normalizedOrganizationId,
        normalizedProductId,
      );
      for (const membership of memberships) {
        if (membership.productId !== normalizedProductId) continue;
        for (const grant of membership.permissionGrants ?? []) {
          if (!sameResourceScope(grant.scope, scope) || grant.status !== "active") continue;
          const event =
            resourceKind === "workspace"
              ? "consumer.workspace-access-revoked"
              : "consumer.project-access-revoked";
          await persistRecord(
            { ...grant, status: "disabled", updatedAt: new Date().toISOString() },
            event,
            { kind: "subject", subjectId: actorId },
          );
        }
      }
    },
  );
}

function consumerResourceAdminOperation(
  action: ConsumerResourceAction,
  resourceKind: ManagedResourceKind,
): ConsumerResourceAdminOperation {
  return (actorId, productId, organizationId, resourceId, mfaVerifiedAt) =>
    manageConsumerResourceAdmin(
      action,
      actorId,
      productId,
      organizationId,
      resourceId,
      resourceKind,
      mfaVerifiedAt,
    );
}

export const bootstrapWorkspaceAdmin = consumerResourceAdminOperation("bootstrap", "workspace");
export const revokeWorkspaceGrants = consumerResourceAdminOperation("revoke", "workspace");
export const bootstrapProjectAdmin = consumerResourceAdminOperation("bootstrap", "project");
export const revokeProjectGrants = consumerResourceAdminOperation("revoke", "project");

/** Grant a verified consumer only their deterministic personal project. */
export async function bootstrapPersonalProjectAdmin(
  actorId: SubjectId,
  productIdInput: string,
  organizationIdInput: string,
  resourceIdInput: string,
  mfaVerifiedAt?: string,
): Promise<void> {
  const productId = validateProductId(productIdInput);
  const organizationId = organizationIdInput.trim().toLowerCase() as OrganizationId;
  const resourceId = resourceIdInput.trim().toLowerCase();
  assertOpaqueId(organizationId);
  if (resourceId !== personalProjectId(productId, actorId)) {
    throw new Error("Personal project access is unavailable.");
  }
  const scope = validateScope({
    kind: "project",
    organizationId,
    productId,
    projectId: resourceId,
  });
  if (scope.kind !== "project" || !consumerProductPolicy(productId)) {
    throw new Error("Personal project access is unavailable.");
  }

  await authMutationQueue.run(() =>
    withOrganizationMutationLock(organizationId, async () => {
      const actor = await requireVerifiedActiveConsumerInOrganizationUnlocked(
        actorId,
        productId,
        organizationId,
        "The personal project organization is unavailable.",
      );
      await requireOrganizationProductUnlocked(organizationId, productId);
      const existing = await store().readOrganizationMembership(
        organizationId,
        actorId,
        productId,
      );
      if (existing?.status === "disabled") {
        throw new Error("This account is disabled for the application.");
      }
      await assertProductEnrollmentAllowed(organizationId, productId, actorId, mfaVerifiedAt);
      const membership =
        existing ??
        (await ensureConsumerProductMembershipUnlocked(actor, organizationId, productId, mfaVerifiedAt));
      const actions = consumerRoleActions(productId, "admin", "project");
      if (!actions) throw new Error("Personal project administration is unavailable.");
      const currentGrant = consumerMemberGrant(membership, scope);
      if (currentGrant) {
        if (currentGrant.status !== "active" || currentGrant.accessRole?.name !== "admin") {
          throw new Error("Personal project access has been changed.");
        }
        return;
      }
      const grant = roleGrant(
        productId,
        actorId,
        scope,
        "admin",
        actions,
        currentGrant ?? undefined,
      );
      await persistRecord(grant, "consumer.personal-project-bootstrapped", {
        kind: "subject",
        subjectId: actorId,
      });
    }),
  );
}

export async function hasPersonalProjectAdminGrant(
  actorId: SubjectId,
  productIdInput: string,
  organizationIdInput: string,
  resourceIdInput: string,
): Promise<boolean> {
  const productId = validateProductId(productIdInput);
  if (resourceIdInput.trim().toLowerCase() !== personalProjectId(productId, actorId)) return false;
  const organizationId = organizationIdInput.trim().toLowerCase();
  const resourceId = resourceIdInput.trim().toLowerCase();
  const scope = validateScope({
    kind: "project",
    organizationId: organizationId as OrganizationId,
    productId,
    projectId: resourceId,
  });
  const membership = await store().readOrganizationMembership(
    organizationId,
    actorId,
    productId,
  );
  const grant = membership && consumerMemberGrant(membership, scope);
  return Boolean(
    membership?.status === "active" &&
      grant?.status === "active" &&
      grant.accessRole?.name === "admin",
  );
}

async function setConsumerPlatformAdminUnlocked(
  actorId: SubjectId,
  authenticatedProductId: string,
  subject: SubjectRecord,
  organizationId: string,
  productId: string,
  enabled: boolean,
): Promise<void> {
  const policy = consumerProductPolicy(authenticatedProductId);
  if (!policy?.accountManagementAction || !policy.platformAdminActions) {
    throw new Error("This application does not expose platform administrator management.");
  }
  const productMembership = await ensureConsumerProductMembershipUnlocked(
    subject,
    organizationId,
    productId,
  );
  const productScope: ResourceScope = {
    kind: "product",
    organizationId: organizationId as OrganizationId,
    productId,
  };
  const currentGrant = consumerMemberGrant(productMembership, productScope);
  if (enabled) {
    const nextGrant = roleGrant(
      authenticatedProductId,
      subject.subjectId,
      productScope,
      "platform-admin",
      policy.platformAdminActions,
      currentGrant ?? undefined,
    );
    await persistRecord(nextGrant, "consumer.platform-admin-enabled", {
      kind: "subject",
      subjectId: actorId,
    });
  } else if (currentGrant?.accessRole?.name === "platform-admin") {
    await persistRecord(
      { ...currentGrant, status: "disabled", updatedAt: new Date().toISOString() },
      "consumer.platform-admin-disabled",
      { kind: "subject", subjectId: actorId },
    );
  }
}

async function isConsumerIdentitySharedAcrossProductsUnlocked(
  subject: SubjectRecord,
  authenticatedProductId: string,
  productId: string,
): Promise<boolean> {
  const normalizedProductId = authenticatedProductId.toLowerCase();
  if (
    subject.loginIdentifiers?.some((identifier) => identifier.productId !== productId) ||
    subject.consumerProductStates?.some((state) => state.productId !== productId) ||
    subject.legacySources?.some((source) => source.source !== normalizedProductId)
  ) {
    return true;
  }
  const productMemberships = await store().listMembershipsForSubject(subject.subjectId);
  return productMemberships.some(
    (membership) => !!membership.productId && membership.productId !== productId,
  );
}

async function protectLastResourceAdminUnlocked(
  targetId: SubjectId,
  scope: ResourceScope,
  currentGrant: MembershipRecord,
  nextRole: string | null,
  nextStatus: "active" | "disabled",
): Promise<void> {
  if (
    (scope.kind !== "workspace" && scope.kind !== "project") ||
    currentGrant.status !== "active" ||
    currentGrant.accessRole?.name !== "admin" ||
    (nextRole === "admin" && nextStatus === "active")
  ) {
    return;
  }
  const memberships = await store().listOrganizationMemberships(
    scope.organizationId,
    scope.productId,
  );
  for (const membership of memberships) {
    const hasActiveAdminGrant =
      membership.productId === scope.productId &&
      membership.status === "active" &&
      membership.permissionGrants?.some(
        (grant) =>
          sameConsumerMemberScope(grant.scope, scope) &&
          grant.status === "active" &&
          grant.accessRole?.name === "admin" &&
          grant.subjectId !== targetId,
      );
    if (hasActiveAdminGrant) {
      const subject = await loadSubjectUnlocked(membership.subjectId);
      if (subject?.status === "active") return;
    }
  }
  throw new Error("This project or workspace must keep an active administrator.");
}

export async function createConsumerMember(
  actorId: SubjectId,
  authenticatedProductId: string,
  input: ConsumerMemberScopeInput & {
    email?: string;
    username?: string;
    password?: string;
    firstName?: string;
    lastName?: string;
    requirePasswordChange?: boolean;
    role: string;
  },
): Promise<{ member: ConsumerScopedMemberView; created: boolean }> {
  const scope = consumerResourceScope(authenticatedProductId, input);
  if (!consumerRoleActions(authenticatedProductId, input.role, scope.kind)) {
    throw new Error("Choose a role supported by this application.");
  }
  const email = input.email === undefined ? null : canonicalEmail(input.email);
  const username = input.username === undefined ? null : normalizeProductUsername(input.username);
  if (!email && !username) throw new Error("Provide an email address or username.");
  if (input.password !== undefined) validatePassword(input.password);
  const firstName = input.firstName === undefined ? undefined : normalizedPersonName(input.firstName, "First");
  const lastName = input.lastName === undefined ? undefined : normalizedPersonName(input.lastName, "Last");
  return authMutationQueue.run(() =>
    withOrganizationMutationLock(scope.organizationId, async () => {
      const actorMembership = await requireConsumerScopeManagerUnlocked(
        actorId,
        authenticatedProductId,
        scope,
      );
      let subject = (
        await findConsumerSubjectUnlocked(input.productId, input.email, input.username)
      ).subject;
      const created = !subject;
      await assertProductEnrollmentAllowed(scope.organizationId, scope.productId, subject?.subjectId);
      const platformAdmin = await isConsumerPlatformAdminUnlocked(
        actorId,
        authenticatedProductId,
        scope.organizationId,
        scope.productId,
      );
      if (!subject) {
        if (!input.password) throw new Error("Provide an initial password for the new account.");
        if (username && !platformAdmin) {
          throw new Error("A platform administrator must assign the account username.");
        }
        subject = await createAdminProvisionedSubject(
          email,
          input.password,
          actorMembership.subjectId,
          {
            ...(firstName ? { firstName } : {}),
            ...(lastName ? { lastName } : {}),
            ...(input.requirePasswordChange ? { requirePasswordChange: true } : {}),
          },
        );
      }
      if (
        subject.status !== "active" ||
        consumerProductState(subject, scope.productId).status !== "active"
      ) {
        throw new Error("The account is disabled.");
      }
      if (username) {
        const alreadyLinked = usernameForProduct(subject, input.productId) === username;
        if (!alreadyLinked && !platformAdmin) {
          throw new Error("A platform administrator must assign a new username.");
        }
        subject = await ensureConsumerUsernameUnlocked(subject, input.productId, username);
      }
      const productMembership = await ensureConsumerProductMembershipUnlocked(
        subject,
        scope.organizationId,
        scope.productId,
      );
      const priorGrant = consumerMemberGrant(productMembership, scope);
      const grant = await setConsumerMemberRoleUnlocked(
        actorMembership.subjectId,
        authenticatedProductId,
        subject.subjectId,
        scope,
        input.role,
        priorGrant ?? undefined,
      );
      return {
        created,
        member: consumerScopedMemberView(subject, productMembership, grant, scope.productId, input.role),
      };
    }),
  );
}

export async function updateConsumerMember(
  actorId: SubjectId,
  authenticatedProductId: string,
  subjectIdInput: string,
  input: ConsumerMemberScopeInput & {
    role?: string;
    status?: "active" | "disabled";
    password?: string;
    firstName?: string;
    lastName?: string;
    email?: string;
  },
): Promise<void> {
  assertOpaqueId(subjectIdInput);
  const subjectId = subjectIdInput as SubjectId;
  const scope = consumerResourceScope(authenticatedProductId, input);
  if (
    input.role !== undefined &&
    !consumerRoleActions(authenticatedProductId, input.role, scope.kind)
  ) {
    throw new Error("Choose a role supported by this application.");
  }
  const profileRequested =
    input.firstName !== undefined ||
    input.lastName !== undefined ||
    input.email !== undefined;
  if (
    input.status === undefined &&
    input.role === undefined &&
    input.password === undefined &&
    !profileRequested
  ) {
    throw new Error("Provide a role, status, password, or profile change.");
  }
  if (input.password !== undefined) validatePassword(input.password);
  const firstName =
    input.firstName === undefined
      ? undefined
      : normalizedPersonName(input.firstName, "First");
  const lastName =
    input.lastName === undefined
      ? undefined
      : normalizedPersonName(input.lastName, "Last");
  const email = input.email === undefined ? undefined : canonicalEmail(input.email);
  await authMutationQueue.run(() =>
    withOrganizationMutationLock(scope.organizationId, async () => {
      await requireConsumerScopeManagerUnlocked(actorId, authenticatedProductId, scope);
      const platformAdmin = await isConsumerPlatformAdminUnlocked(
        actorId,
        authenticatedProductId,
        scope.organizationId,
        scope.productId,
      );
      if (
        actorId === subjectId &&
        !platformAdmin &&
        (input.role !== undefined || input.status !== undefined || input.password !== undefined)
      ) {
        throw new Error("Ask another administrator to change your account.");
      }
      const productMembership = await store().readOrganizationMembership(
        scope.organizationId,
        subjectId,
        scope.productId,
      );
      const currentGrant = productMembership ? consumerMemberGrant(productMembership, scope) : null;
      if (!productMembership || !currentGrant) throw new Error("Member not found.");
      if (input.status === "active" && productMembership.status !== "active") {
        await assertProductEnrollmentAllowed(scope.organizationId, scope.productId, subjectId);
      }
      const subject = profileRequested || input.password !== undefined
        ? await loadSubjectUnlocked(subjectId)
        : null;
      if (
        (profileRequested || input.password !== undefined) &&
        (!subject || (input.password !== undefined && subject.status !== "active"))
      ) {
        throw new Error("Member not found.");
      }
      const emailChanged =
        email !== undefined && email !== subject?.primaryEmail;
      const identityShared = subject
        ? await isConsumerIdentitySharedAcrossProductsUnlocked(
          subject,
          authenticatedProductId,
          scope.productId,
        )
        : false;
      if (identityShared && input.password !== undefined) {
        throw new Error(
          "An administrator cannot reset shared credentials across products; the account owner must.",
        );
      }
      if (identityShared && emailChanged) {
        throw new Error(
          "This email is shared with another application and cannot be changed from this project.",
        );
      }
      const nextRole = input.role ?? currentGrant.accessRole?.name ?? null;
      const nextStatus = input.status ?? currentGrant.status;
      await protectLastResourceAdminUnlocked(subjectId, scope, currentGrant, nextRole, nextStatus);
      let nextGrant = currentGrant;
      if (input.status === "active" && productMembership.status !== "active") {
        await persistRecord(
          { ...productMembership, status: "active", updatedAt: new Date().toISOString() },
          "product.member-reactivated",
          { kind: "subject", subjectId: actorId },
        );
      }
      if (input.role !== undefined) {
        nextGrant = await setConsumerMemberRoleUnlocked(
          actorId,
          authenticatedProductId,
          subjectId,
          scope,
          input.role,
          currentGrant,
        );
      }
      if (input.status !== undefined && input.status !== nextGrant.status) {
        await persistRecord(
          { ...nextGrant, status: input.status, updatedAt: new Date().toISOString() },
          input.status === "disabled" ? "consumer.member-disabled" : "consumer.member-enabled",
          { kind: "subject", subjectId: actorId },
        );
      }
      let profileUpdatedSubject: SubjectRecord | null = null;
      if (profileRequested && subject) {
        const primaryEmail = email ?? subject.primaryEmail;
        if (emailChanged) {
          if (
            subject.primaryEmail &&
            configuredAdministrators().has(emailIdentityKey(subject.primaryEmail)) &&
            (!primaryEmail ||
              !configuredAdministrators().has(emailIdentityKey(primaryEmail)))
          ) {
            throw new Error(
              "Add the new administrator address to PERMINISTER_ADMIN_EMAILS before changing this email address.",
            );
          }
          if (primaryEmail) {
            const existing = await loadSubjectByEmailUnlocked(primaryEmail);
            if (existing && existing.subjectId !== subject.subjectId) {
              throw new Error("An account with this email address already exists.");
            }
          }
        }
        const nextFirstName = firstName === undefined ? subject.firstName : firstName;
        const nextLastName = lastName === undefined ? subject.lastName : lastName;
        const profileChanged =
          nextFirstName !== subject.firstName ||
          nextLastName !== subject.lastName ||
          primaryEmail !== subject.primaryEmail;
        if (profileChanged) {
          let loginIdentifiers = subject.loginIdentifiers;
          if (
            emailChanged &&
            subject.primaryEmail &&
            loginIdentifiers?.some(
              (identifier) =>
                identifier.kind === "username" &&
                identifier.productId === scope.productId &&
                identifier.normalizedValue === subject.primaryEmail,
            )
          ) {
            const usernameOwner = await store().findSubjectIdByUsername(
              scope.productId,
              primaryEmail!,
            );
            if (usernameOwner && usernameOwner !== subject.subjectId) {
              throw new Error("That username is already in use.");
            }
            loginIdentifiers = loginIdentifiers.map((identifier) =>
              identifier.kind === "username" &&
              identifier.productId === scope.productId &&
              identifier.normalizedValue === subject.primaryEmail
                ? {
                    ...identifier,
                    value: primaryEmail!,
                    normalizedValue: primaryEmail!,
                  }
                : identifier,
            );
          }
          const nextSubject: SubjectRecord = {
            ...subject,
            firstName: nextFirstName,
            lastName: nextLastName,
            primaryEmail,
            ...(emailChanged
              ? {
                  emailVerifiedAt: null,
                  emailVerificationExempt: false,
                  emailVerificationExemptProducts: (
                    subject.emailVerificationExemptProducts ?? []
                  ).filter((productId) => productId !== scope.productId),
                  authVersion: subject.authVersion + 1,
                  ...(loginIdentifiers ? { loginIdentifiers } : {}),
                }
              : {}),
            updatedAt: new Date().toISOString(),
          };
          profileUpdatedSubject = nextSubject;
          await persistRecord(nextSubject, "identity.consumer-profile-updated", {
            kind: "subject",
            subjectId: actorId,
          });
          if (emailChanged && subject.primaryEmail) {
            await store().deleteSubjectEmailLookupIndexes(subject);
          }
        }
      }
      if (input.password !== undefined) {
        const passwordSubject = profileUpdatedSubject ?? subject!;
        await persistRecord(
          {
            ...passwordSubject,
            passwordCredential: await createPasswordCredential(input.password),
            authVersion: passwordSubject.authVersion + 1,
            updatedAt: new Date().toISOString(),
          },
          "credential.admin-reset",
          { kind: "subject", subjectId: actorId },
        );
      }
      const updatedMembership = await store().readOrganizationMembership(
        scope.organizationId,
        subjectId,
        scope.productId,
      );
      if (updatedMembership && updatedMembership.role !== "owner") {
        const hasActiveGrant = (updatedMembership.permissionGrants ?? []).some(
          (grant) => grant.status === "active",
        );
        const nextMembershipStatus = hasActiveGrant &&
          (updatedMembership.status === "active" || input.status === "active") ? "active" : "disabled";
        if (updatedMembership.status !== nextMembershipStatus) {
          await persistRecord(
            {
              ...updatedMembership,
              status: nextMembershipStatus,
              updatedAt: new Date().toISOString(),
            },
            nextMembershipStatus === "active"
              ? "product.member-reactivated"
              : "product.member-removed",
            { kind: "subject", subjectId: actorId },
          );
        }
      }
    }),
  );
}

export async function removeConsumerMember(
  actorId: SubjectId,
  authenticatedProductId: string,
  subjectId: string,
  input: ConsumerMemberScopeInput,
): Promise<void> {
  return updateConsumerMember(actorId, authenticatedProductId, subjectId, {
    ...input,
    status: "disabled",
  });
}

export async function listConsumerAccounts(
  actorId: SubjectId,
  authenticatedProductId: string,
  organizationId: string,
  productId: string,
): Promise<ConsumerAccountView[]> {
  if (validateProductId(authenticatedProductId) !== validateProductId(productId)) {
    throw new Error("This application does not manage that product.");
  }
  return authMutationQueue.run(async () => {
    await requireConsumerAccountManagerUnlocked(
      actorId,
      authenticatedProductId,
      organizationId,
      productId,
    );
    const policy = consumerProductPolicy(authenticatedProductId)!;
    const subjects = (await listRecordsWithRecovery("subject")).map((item) => item.record);
    const organizationMemberships = await store().listOrganizationMemberships(
      organizationId,
      productId,
    );
    const membershipsBySubject = new Map(
      organizationMemberships
        .filter((membership) => membership.productId === productId)
        .map((membership) => [membership.subjectId, membership]),
    );
    const result: ConsumerAccountView[] = [];
    for (const subject of subjects) {
      const username = usernameForProduct(subject, productId);
      const membership = membershipsBySubject.get(subject.subjectId);
      if (!username || !membership) continue;
      result.push({
        subjectId: subject.subjectId,
        email: subject.primaryEmail,
        username,
        status: consumerProductState(subject, productId).status,
        platformAdmin: hasConsumerPlatformPermission(membership, policy.accountManagementAction),
      });
    }
    return result.sort((left, right) => left.username.localeCompare(right.username));
  });
}

export async function createConsumerAccount(
  actorId: SubjectId,
  authenticatedProductId: string,
  input: {
    organizationId: string;
    productId: string;
    username: string;
    email?: string;
    password: string;
    platformAdmin?: boolean;
  },
): Promise<{ account: ConsumerAccountView; created: boolean }> {
  if (validateProductId(authenticatedProductId) !== validateProductId(input.productId)) {
    throw new Error("This application does not manage that product.");
  }
  const policy = consumerProductPolicy(validateProductId(authenticatedProductId));
  if (!policy?.accountManagementAction) {
    throw new Error("This application does not expose global account provisioning.");
  }
  const accountManagementAction = policy.accountManagementAction;
  const username = normalizeProductUsername(input.username);
  const email = input.email === undefined ? null : canonicalEmail(input.email);
  validatePassword(input.password);
  return authMutationQueue.run(() =>
    withOrganizationMutationLock(input.organizationId, async () => {
      await requireConsumerAccountManagerUnlocked(
        actorId,
        authenticatedProductId,
        input.organizationId,
        input.productId,
      );
      const byUsername = await loadSubjectByUsernameUnlocked(input.productId, username);
      const byEmail = email ? await loadSubjectByEmailUnlocked(email) : null;
      if (byUsername && byEmail && byUsername.subjectId !== byEmail.subjectId) {
        throw new Error("The email and username belong to different accounts.");
      }
      let subject = byEmail ?? byUsername;
      const created = !subject;
      await assertProductEnrollmentAllowed(input.organizationId, input.productId, subject?.subjectId);
      if (!subject) {
        subject = await createAdminProvisionedSubject(email, input.password, actorId);
      }
      if (
        subject.status !== "active" ||
        consumerProductState(subject, input.productId).status !== "active"
      ) {
        throw new Error("The account is disabled.");
      }
      subject = await ensureConsumerUsernameUnlocked(subject, input.productId, username);
      await ensureConsumerProductMembershipUnlocked(subject, input.organizationId, input.productId);
      if (input.platformAdmin === true) {
        await setConsumerPlatformAdminUnlocked(
          actorId,
          authenticatedProductId,
          subject,
          input.organizationId,
          input.productId,
          true,
        );
      }
      const updatedMembership = await store().readOrganizationMembership(
        input.organizationId,
        subject.subjectId,
        input.productId,
      );
      const hasPlatformRole =
        !!updatedMembership &&
        hasConsumerPlatformPermission(updatedMembership, accountManagementAction);
      return {
        created,
        account: {
          subjectId: subject.subjectId,
          email: subject.primaryEmail,
          username,
          status: consumerProductState(subject, input.productId).status,
          platformAdmin: hasPlatformRole,
        },
      };
    }),
  );
}

export async function updateConsumerAccount(
  actorId: SubjectId,
  authenticatedProductId: string,
  subjectIdInput: string,
  input: {
    organizationId: string;
    productId: string;
    status?: "active" | "disabled";
    password?: string;
    revokeSessions?: boolean;
    platformAdmin?: boolean;
  },
): Promise<void> {
  assertOpaqueId(subjectIdInput);
  if (validateProductId(authenticatedProductId) !== validateProductId(input.productId)) {
    throw new Error("This application does not manage that product.");
  }
  if (actorId === subjectIdInput) throw new Error("You cannot change your own account here.");
  if (
    input.status === undefined &&
    input.password === undefined &&
    !input.revokeSessions &&
    input.platformAdmin === undefined
  ) {
    throw new Error("Provide a status, password, platform role, or session revocation change.");
  }
  if (input.password !== undefined) validatePassword(input.password);
  await authMutationQueue.run(() =>
    withOrganizationMutationLock(input.organizationId, async () => {
      await requireConsumerAccountManagerUnlocked(
        actorId,
        authenticatedProductId,
        input.organizationId,
        input.productId,
      );
      // Session versions are product-wide, even when the manager belongs to one organization.
      if (input.revokeSessions || input.status !== undefined) await requireAdministrator(actorId);
      const current = await loadSubjectUnlocked(subjectIdInput);
      const organizationMembership = await store().readOrganizationMembership(
        input.organizationId,
        subjectIdInput as SubjectId,
        input.productId,
      );
      if (!current || !usernameForProduct(current, input.productId) || !organizationMembership) {
        throw new Error("Account not found.");
      }
      const currentProductState = consumerProductState(current, input.productId);
      if (
        input.password !== undefined &&
        (await isConsumerIdentitySharedAcrossProductsUnlocked(
          current,
          authenticatedProductId,
          input.productId,
        ))
      ) {
        throw new Error(
          "An administrator cannot reset shared credentials across products; the account owner must.",
        );
      }
      if (input.platformAdmin !== undefined) {
        await setConsumerPlatformAdminUnlocked(
          actorId,
          authenticatedProductId,
          current,
          input.organizationId,
          input.productId,
          input.platformAdmin,
        );
      }
      const nextStatus = input.status ?? currentProductState.status;
      const statusChanged = nextStatus !== currentProductState.status;
      const nextCredential = input.password
        ? await createPasswordCredential(input.password)
        : current.passwordCredential;
      if (!statusChanged && !input.password && !input.revokeSessions) {
        return;
      }
      const consumerProductStates =
        statusChanged || input.revokeSessions
          ? updateConsumerProductState(current, input.productId, nextStatus, input.revokeSessions)
          : current.consumerProductStates;
      await persistRecord(
        {
          ...current,
          consumerProductStates,
          passwordCredential: nextCredential,
          authVersion: current.authVersion + (input.password ? 1 : 0),
          updatedAt: new Date().toISOString(),
        },
        input.password
          ? "credential.admin-reset"
          : input.revokeSessions
            ? "session.account-revoked"
            : nextStatus === "disabled"
              ? "consumer.account-disabled"
              : "consumer.account-enabled",
        { kind: "subject", subjectId: actorId },
      );
    }),
  );
}

/** Revoke a specific product session or all product sessions without requiring a username. */
export async function revokeConsumerSubjectSessions(
  actorId: SubjectId, productId: string, organizationId: string, subjectId: string, sessionId?: string,
): Promise<void> {
  assertOpaqueId(subjectId);
  if (sessionId !== undefined) assertOpaqueId(sessionId);
  if (actorId === subjectId) throw new Error("Use the session endpoint to sign out.");
  const normalized = validateProductId(productId);
  await authMutationQueue.run(async () => {
    await requireConsumerAccountManagerUnlocked(actorId, normalized, organizationId, normalized);
    await requireAdministrator(actorId);
    const [subject, membership] = await Promise.all([
      loadSubjectUnlocked(subjectId),
      store().readOrganizationMembership(organizationId, subjectId as SubjectId, normalized),
    ]);
    if (!subject || !membership) throw new Error("Account not found.");
    if (sessionId !== undefined) {
      const session = await loadRecord("session", sessionId);
      if (!session || session.record.subjectId !== subjectId || session.record.productId !== normalized) {
        throw new Error("Session not found.");
      }
      if (!session.record.revokedAt) {
        await persistRecord(
          { ...session.record, revokedAt: new Date().toISOString() }, "session.revoked",
          { kind: "subject", subjectId: actorId },
        );
      }
    } else {
      const state = consumerProductState(subject, normalized);
      await persistRecord(
        { ...subject, consumerProductStates: updateConsumerProductState(subject, normalized, state.status, true),
          updatedAt: new Date().toISOString() },
        "session.account-revoked", { kind: "subject", subjectId: actorId },
      );
    }
  });
}

import "server-only";

import type { ProductAccessRole } from "../access-roles";
import { withOrganizationMutationLock } from "../coordination";
import {
  assertOpaqueId,
  type MembershipRecord,
  newMembershipId,
  newOrganizationMembershipId,
  type OrganizationId,
  type OrganizationMembershipRecord,
  type OrganizationRole,
  type ResourceScope,
  type SubjectId,
} from "../domain";
import { authMutationQueue } from "../mutation-queue";
import { isSystemConceptsProductRole, SYSTEM_CONCEPTS_PRODUCT_ID } from "../system-concepts-roles";
import { requireProductRoleUnlocked } from "./core";
import {
  appendRecordActivityEvent,
  listRecordsWithRecovery,
  loadSubjectByEmailUnlocked,
  loadSubjectUnlocked,
  mapMembershipsToSubjectContact,
  persistRecord,
  requireOrganizationRoleUnlocked,
  store,
} from "./persistence";
import type { ProductMemberView } from "./products";
import {
  accessRoleSnapshot,
  canonicalEmail,
  isEmailVerifiedOrExemptForProduct,
  validateActions,
  validateScope,
} from "./validators";

const LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID = "system-concepts";
const MAX_SYSTEM_CONCEPTS_REPAIR_MEMBERSHIPS = 27;
const MAX_SYSTEM_CONCEPTS_REPAIR_SCOPES = 27;

function rebindSystemConceptsScope(
  scope: ResourceScope,
  organizationId: string,
): { scope: ResourceScope; changed: boolean } {
  if (
    scope.productId !== SYSTEM_CONCEPTS_PRODUCT_ID ||
    scope.organizationId === organizationId
  ) {
    return { scope, changed: false };
  }
  return {
    scope: { ...scope, organizationId: organizationId as OrganizationId },
    changed: true,
  };
}

function hasSystemConceptsAdminGrant(membership: OrganizationMembershipRecord): boolean {
  return (membership.permissionGrants ?? []).some(
    (grant) =>
      grant.status === "active" &&
      grant.scope.productId === SYSTEM_CONCEPTS_PRODUCT_ID &&
      (grant.accessRole?.role === "admin" ||
        grant.grants.some((permission) =>
          permission.actions.includes(`${SYSTEM_CONCEPTS_PRODUCT_ID}:access:admin`),
        )),
  );
}

/**
 * Repairs System Concepts grant scopes left cross-bound by the legacy product merge.
 * A disabled product owner is restored only when the matching legacy tombstone and merge
 * activity record prove that this merge disabled the canonical membership.
 */
export async function repairSystemConceptsProductAccess(
  actorId: SubjectId,
  organizationId: string,
): Promise<{ changedMemberships: number; repairedScopes: number; ownerRestored: boolean }> {
  assertOpaqueId(organizationId);
  return authMutationQueue.run(() =>
    withOrganizationMutationLock(organizationId, async () => {
      await requireOrganizationRoleUnlocked(actorId, organizationId, ["owner"]);

      const [product, memberships, legacyMemberships, subjectRecord, events] = await Promise.all([
        store().readProduct(organizationId, SYSTEM_CONCEPTS_PRODUCT_ID),
        store().listOrganizationMemberships(organizationId, SYSTEM_CONCEPTS_PRODUCT_ID),
        store().listOrganizationMemberships(organizationId, LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID),
        loadSubjectUnlocked(actorId),
        store().listOrganizationEvents(organizationId, SYSTEM_CONCEPTS_PRODUCT_ID, 1000),
      ]);
      if (!product || product.productId !== SYSTEM_CONCEPTS_PRODUCT_ID) {
        throw new Error("System Concepts product not found.");
      }
      if (!subjectRecord || subjectRecord.status !== "active" || subjectRecord.deletedAt) {
        throw new Error("An active account is required to repair product access.");
      }

      const ownMemberships = memberships.filter((membership) => membership.subjectId === actorId);
      const legacyOwnMemberships = legacyMemberships.filter(
        (membership) => membership.subjectId === actorId,
      );
      if (ownMemberships.length !== 1 || legacyOwnMemberships.length !== 1) {
        throw new Error("The matching System Concepts memberships could not be verified.");
      }
      const ownMembership = ownMemberships[0]!;
      const legacyOwnMembership = legacyOwnMemberships[0]!;
      if (
        ownMembership.role !== "owner" ||
        !hasSystemConceptsAdminGrant(ownMembership) ||
        legacyOwnMembership.role !== "owner" ||
        legacyOwnMembership.status !== "disabled" ||
        (legacyOwnMembership.permissionGrants?.length ?? 0) !== 0
      ) {
        throw new Error("The System Concepts owner recovery conditions do not match.");
      }
      if (
        ownMembership.status === "disabled" &&
        !events.some(
          (event) =>
            event.type === "product.systemconcepts-access-merged" &&
            event.payload.subjectId === actorId &&
            event.payload.organizationId === organizationId,
        )
      ) {
        throw new Error("No matching legacy merge event was found for this owner membership.");
      }

      const now = new Date().toISOString();
      let repairedScopes = 0;
      const updates: Array<{
        previous: OrganizationMembershipRecord;
        next: OrganizationMembershipRecord;
      }> = [];

      for (const membership of memberships) {
        const restoringOwnOwner =
          membership.subjectId === actorId &&
          membership.role === "owner" &&
          membership.status === "disabled";
        if (membership.status !== "active" && !restoringOwnOwner) continue;

        let membershipChanged = restoringOwnOwner;
        const permissionGrants = (membership.permissionGrants ?? []).map((grant) => {
          if (grant.status !== "active") return grant;

          const grantScope = rebindSystemConceptsScope(grant.scope, membership.organizationId);
          let grantChanged = grantScope.changed;
          if (grantScope.changed) repairedScopes += 1;

          const permissions = grant.grants.map((permission) => {
            const permissionScope = rebindSystemConceptsScope(
              permission.scope,
              membership.organizationId,
            );
            if (permissionScope.changed) {
              repairedScopes += 1;
              grantChanged = true;
            }
            return permissionScope.changed
              ? { ...permission, scope: permissionScope.scope }
              : permission;
          });

          if (!grantChanged) return grant;
          membershipChanged = true;
          return {
            ...grant,
            scope: grantScope.scope,
            grants: permissions,
            updatedAt: now,
          };
        });

        if (!membershipChanged) continue;
        updates.push({
          previous: membership,
          next: {
            ...membership,
            status: restoringOwnOwner ? "active" : membership.status,
            permissionGrants,
            updatedAt: now,
          },
        });
      }

      if (
        updates.length > MAX_SYSTEM_CONCEPTS_REPAIR_MEMBERSHIPS ||
        repairedScopes > MAX_SYSTEM_CONCEPTS_REPAIR_SCOPES
      ) {
        throw new Error("The repair plan exceeds the approved System Concepts access changes.");
      }

      for (const update of updates) {
        const current = await store().readOrganizationMembership(
          organizationId,
          update.previous.subjectId,
          SYSTEM_CONCEPTS_PRODUCT_ID,
        );
        if (JSON.stringify(current) !== JSON.stringify(update.previous)) {
          throw new Error("A product membership changed while access repair was being prepared.");
        }
      }

      for (const update of updates) {
        await persistRecord(
          update.next,
          "product.systemconcepts-access-repaired",
          { kind: "subject", subjectId: actorId },
          { repairedScopes: repairedScopes },
        );
      }

      return {
        changedMemberships: updates.length,
        repairedScopes,
        ownerRestored: ownMembership.status === "disabled",
      };
    }),
  );
}

export async function listProductMembers(
  actorId: SubjectId,
  organizationId: string,
  productId: string,
  options: { includeDisabled?: boolean } = {},
): Promise<ProductMemberView[]> {
  return authMutationQueue.run(async () => {
    await requireProductRoleUnlocked(actorId, organizationId, productId, ["owner", "admin"]);
    const memberships = (await store().listOrganizationMemberships(organizationId, productId))
      .filter(
        (record) =>
          record.productId === productId && (options.includeDisabled || record.status === "active"),
      )
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    return mapMembershipsToSubjectContact(memberships);
  });
}

async function productMemberMutationContextUnlocked(
  actorId: SubjectId,
  organizationId: string,
  productId: string,
  subjectId: SubjectId,
  roles: readonly OrganizationRole[] = ["owner"],
) {
  const actor = await requireProductRoleUnlocked(actorId, organizationId, productId, roles);
  const current = await store().readOrganizationMembership(organizationId, subjectId, productId);
  return { actor, current };
}

type ProductMemberMutationContext = Awaited<
  ReturnType<typeof productMemberMutationContextUnlocked>
>;

async function withProductMemberMutation<Result>(
  actorId: SubjectId,
  organizationId: string,
  productId: string,
  subjectId: string,
  operation: (context: ProductMemberMutationContext) => Promise<Result>,
  roles: readonly OrganizationRole[] = ["owner"],
): Promise<Result> {
  assertOpaqueId(subjectId);
  return authMutationQueue.run(() =>
    withOrganizationMutationLock(organizationId, async () =>
      operation(
        await productMemberMutationContextUnlocked(
          actorId,
          organizationId,
          productId,
          subjectId as SubjectId,
          roles,
        ),
      ),
    ),
  );
}

export async function updateProductMemberRole(
  actorId: SubjectId,
  organizationId: string,
  productId: string,
  subjectId: string,
  role: OrganizationRole,
): Promise<void> {
  return withProductMemberMutation(
    actorId,
    organizationId,
    productId,
    subjectId,
    async ({ actor, current }) => {
      if (!current || current.status !== "active") throw new Error("Product member not found.");
      if (current.role === role) return;
      const members = await store().listOrganizationMemberships(organizationId, productId);
      const owners = members.filter(
        (membership) =>
          membership.productId === productId &&
          membership.role === "owner" &&
          membership.status === "active",
      );
      if (current.role === "owner" && role !== "owner" && owners.length <= 1) {
        throw new Error("A product must keep at least one owner.");
      }
      await persistRecord(
        { ...current, role, updatedAt: new Date().toISOString() },
        "product.member-role-updated",
        { kind: "subject", subjectId: actor.subjectId },
        { changes: [{ field: "role", before: current.role, after: role }] },
      );
    },
  );
}

export async function removeProductMember(
  actorId: SubjectId,
  organizationId: string,
  productId: string,
  subjectId: string,
): Promise<void> {
  return withProductMemberMutation(
    actorId,
    organizationId,
    productId,
    subjectId,
    async ({ actor, current }) => {
      if (!current) throw new Error("Product member not found.");
			if (actor.role === "admin" && current.role === "owner") {
				throw new Error("Only the product owner can remove another product owner.");
      }
      if (current.status === "active" && current.role === "owner") {
        const owners = (
          await store().listOrganizationMemberships(organizationId, productId)
        ).filter(
          (membership) =>
            membership.productId === productId &&
            membership.role === "owner" &&
            membership.status === "active",
        );
        if (owners.length <= 1) throw new Error("A product must keep at least one owner.");
      }
      if (current.status === "active") {
        const now = new Date().toISOString();
        const disabled = {
          ...current,
          status: "disabled" as const,
          permissionGrants: (current.permissionGrants ?? []).map((grant) => ({
            ...grant,
            status: "disabled" as const,
            updatedAt: now,
          })),
          updatedAt: now,
        };
        await persistRecord(disabled, "product.member-removed", {
          kind: "subject",
          subjectId: actor.subjectId,
        });
      }
      const keys = (await listRecordsWithRecovery("api-key"))
        .map((entry) => entry.record)
        .filter(
          (key) =>
            key.owner.kind === "subject" &&
            key.owner.subjectId === subjectId &&
            key.scope.organizationId === organizationId &&
            key.scope.productId === productId &&
            key.status === "active",
        );
      for (const key of keys) {
        await persistRecord(
          { ...key, status: "revoked", revokedAt: new Date().toISOString() },
          "product.member-keys-revoked",
          { kind: "subject", subjectId: actor.subjectId },
        );
      }
    },
    ["owner", "admin"],
  );
}

export async function addExistingProductMemberByEmail(
  actorId: SubjectId,
  organizationId: string,
  productId: string,
  emailInput: string,
  accessRoleIdInput: string,
  membershipRoleInput: string,
): Promise<"added" | "updated" | "already-assigned"> {
  const scope = validateScope({
    kind: "product",
    organizationId: organizationId as OrganizationId,
    productId,
  });
  const email = canonicalEmail(emailInput);
  const accessRoleId = accessRoleIdInput.trim();
  const membershipRole = membershipRoleInput.trim();
  if (!/^role-[0-9a-f]{32}$/.test(accessRoleId)) {
    throw new Error("Choose a valid product access role.");
  }
  if (membershipRole !== "admin" && membershipRole !== "member") {
    throw new Error("Choose a valid product membership role.");
  }

  return authMutationQueue.run(() =>
    withOrganizationMutationLock(scope.organizationId, async () => {
      const actorMembership = await requireProductRoleUnlocked(
        actorId,
        scope.organizationId,
        scope.productId,
        ["owner", "admin"],
      );
      if (membershipRole === "admin" && actorMembership.role !== "owner") {
        throw new Error("Only the product owner can add a product administrator.");
      }
      const product = await store().readProduct(scope.organizationId, scope.productId);
      if (!product) throw new Error("Choose a product in this organization.");
      if (product.archivedAt || product.deletionStartedAt || product.deletedAt) {
        throw new Error("This product is archived. Restore it before making changes.");
      }
      const role = product.accessRoles?.find((item) => item.id === accessRoleId);
      if (!role) throw new Error("Choose an access role configured for this product.");
      if (role.deprecated) {
        throw new Error("This product permission set has been retired and cannot be assigned.");
      }
      if (role.scopeKinds && !role.scopeKinds.includes("product")) {
        throw new Error("Choose a permission set that supports product access.");
      }
      const actions = validateActions(role.actions);
      const target = await loadSubjectByEmailUnlocked(email);
      if (
        !target ||
        target.status !== "active" ||
        !isEmailVerifiedOrExemptForProduct(target, scope.productId)
      ) {
        throw new Error("No active, verified Perminister account was found. No invitation was sent.");
      }

      const productMembership = await store().readOrganizationMembership(
        scope.organizationId,
        target.subjectId,
        scope.productId,
      );
      if (productMembership?.status === "disabled") {
        throw new Error("This person's product membership is disabled. Reactivate it before assigning a role.");
      }
      if (
        productMembership &&
        productMembership.role !== "owner" &&
        productMembership.role !== membershipRole &&
        actorMembership.role !== "owner"
      ) {
        throw new Error("Only the product owner can change a member's Perminister product role.");
      }

      const productGrants = (productMembership?.permissionGrants ?? []).filter(
        (grant) =>
          grant.scope.kind === "product" &&
          grant.scope.organizationId === scope.organizationId &&
          grant.scope.productId === scope.productId,
      );
      const activeProductGrants = productGrants.filter((grant) => grant.status === "active");
      if (activeProductGrants.length > 0) {
        if (!activeProductGrants.every((grant) => grant.accessRole?.id === role.id)) {
          throw new Error("This person already has a different product role. Review the existing permissions first.");
        }
      }
      if (activeProductGrants.length === 0 && productGrants.length > 0) {
        throw new Error("This person's product role is disabled. Restore it before assigning a role.");
      }

      const now = new Date().toISOString();
      const actor = { kind: "subject" as const, subjectId: actorMembership.subjectId };
      const grantExists = activeProductGrants.length > 0;
      if (!grantExists) {
        const permissionGrant: MembershipRecord = {
          kind: "membership",
          schemaVersion: 1,
          membershipId: newMembershipId(),
          subjectId: target.subjectId,
          scope,
          grants: [{ scope, actions }],
          accessRole: accessRoleSnapshot(role),
          status: "active",
          createdAt: now,
          updatedAt: now,
        };
        if (productMembership) {
          await persistRecord(permissionGrant, "permission.granted", actor, {
            accessRoleName: role.name,
            changes: [{ field: "actions", before: [], after: actions }],
          });
        } else {
          const membership: OrganizationMembershipRecord = {
            kind: "organization-membership",
            schemaVersion: 1,
            organizationMembershipId: newOrganizationMembershipId(),
            organizationId: scope.organizationId,
            productId: scope.productId,
            subjectId: target.subjectId,
            role: membershipRole,
            status: "active",
            permissionGrants: [permissionGrant],
            createdAt: now,
            updatedAt: now,
          };
          await persistRecord(membership, "product.member-added", actor, {
            accessRoleName: role.name,
            changes: [
              { field: "role", before: "None", after: membership.role },
              { field: "actions", before: [], after: actions },
            ],
          });
          await appendRecordActivityEvent(permissionGrant, "permission.granted", actor, {
            accessRoleName: role.name,
            changes: [{ field: "actions", before: [], after: actions }],
          });
        }
      }

      if (productMembership && productMembership.role !== "owner") {
        const updatedMembership = await store().readOrganizationMembership(
          scope.organizationId,
          target.subjectId,
          scope.productId,
        );
        if (!updatedMembership) throw new Error("Product membership not found.");
        const nextMembershipRole = membershipRole;
        if (updatedMembership.role !== nextMembershipRole) {
          await persistRecord(
            {
              ...updatedMembership,
              role: nextMembershipRole,
              updatedAt: new Date().toISOString(),
            },
            "product.member-role-updated",
            actor,
            {
              changes: [
                { field: "role", before: updatedMembership.role, after: nextMembershipRole },
              ],
            },
          );
          return grantExists ? "updated" : "added";
        }
      }
      return grantExists ? "already-assigned" : "added";
    }),
  );
}

function resolveConsumerProductRole(
  product: { accessRoles?: ProductAccessRole[] },
  accessRoleIdInput: string,
  productId: string,
): { role: ProductAccessRole; actions: string[] } {
  const accessRoleId = accessRoleIdInput.trim();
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

async function applyProductRoleToMembershipUnlocked(
  actorId: SubjectId,
  membership: OrganizationMembershipRecord,
  scope: ReturnType<typeof validateScope>,
  role: ProductAccessRole,
  actions: string[],
): Promise<"added" | "updated" | "already-assigned"> {
  const now = new Date().toISOString();
  const productGrants = (membership.permissionGrants ?? []).filter(
    (grant) =>
      grant.scope.kind === "product" &&
      grant.scope.organizationId === scope.organizationId &&
      grant.scope.productId === scope.productId,
  );
  const selected =
    productGrants.find((grant) => grant.accessRole?.id === role.id) ?? productGrants[0];
  if (!selected) {
    const permissionGrant: MembershipRecord = {
      kind: "membership",
      schemaVersion: 1,
      membershipId: newMembershipId(),
      subjectId: membership.subjectId,
      scope,
      grants: [{ scope, actions }],
      accessRole: accessRoleSnapshot(role),
      status: "active",
      createdAt: now,
      updatedAt: now,
    };
    await persistRecord(permissionGrant, "permission.granted", {
      kind: "subject",
      subjectId: actorId,
    }, {
      accessRoleName: role.name,
      changes: [{ field: "actions", before: [], after: actions }],
    });
    return "added";
  }

  const unchanged =
    selected.status === "active" &&
    selected.accessRole?.id === role.id &&
    productGrants.filter((grant) => grant.status === "active").length === 1 &&
    JSON.stringify(selected.grants.flatMap((grant) => grant.actions)) ===
      JSON.stringify(actions);
  if (unchanged) return "already-assigned";

  const updated: MembershipRecord = {
    ...selected,
    scope,
    grants: [{ scope, actions }],
    accessRole: accessRoleSnapshot(role),
    status: "active",
    updatedAt: now,
  };
  await persistRecord(updated, "permission.granted", {
    kind: "subject",
    subjectId: actorId,
  }, {
    accessRoleName: role.name,
    changes: [{ field: "actions", before: selected.grants.flatMap((grant) => grant.actions), after: actions }],
  });
  for (const grant of productGrants) {
    if (grant.membershipId === selected.membershipId || grant.status === "disabled") continue;
    await persistRecord(
      { ...grant, status: "disabled", updatedAt: now },
      "permission.revoked",
      { kind: "subject", subjectId: actorId },
      { changes: [{ field: "status", before: "active", after: "disabled" }] },
    );
  }
  return "updated";
}

export async function setProductMemberAccessRole(
  actorId: SubjectId,
  organizationId: string,
  productId: string,
  subjectId: string,
  accessRoleId: string,
): Promise<"added" | "updated" | "already-assigned"> {
  assertOpaqueId(subjectId);
  const scope = validateScope({
    kind: "product",
    organizationId: organizationId as OrganizationId,
    productId,
  });
  return authMutationQueue.run(() =>
    withOrganizationMutationLock(scope.organizationId, async () => {
      const actor = await requireProductRoleUnlocked(
        actorId,
        scope.organizationId,
        scope.productId,
        ["owner", "admin"],
      );
      const [product, membership] = await Promise.all([
        store().readProduct(scope.organizationId, scope.productId),
        store().readOrganizationMembership(scope.organizationId, subjectId as SubjectId, scope.productId),
      ]);
      if (!product || product.archivedAt || product.deletionStartedAt || product.deletedAt) {
        throw new Error("Choose a product in this organization.");
      }
      if (!membership || membership.status !== "active") {
        throw new Error("Product member not found.");
      }
      const { role, actions } = resolveConsumerProductRole(product, accessRoleId, productId);
      return applyProductRoleToMembershipUnlocked(actor.subjectId, membership, scope, role, actions);
    }),
  );
}

export async function assignProductRoleToExistingAccount(
  actorId: SubjectId,
  organizationId: string,
  productId: string,
  emailInput: string,
  accessRoleId: string,
): Promise<boolean> {
  const scope = validateScope({
    kind: "product",
    organizationId: organizationId as OrganizationId,
    productId,
  });
  const email = canonicalEmail(emailInput);
  return authMutationQueue.run(() =>
    withOrganizationMutationLock(scope.organizationId, async () => {
      const actor = await requireProductRoleUnlocked(
        actorId,
        scope.organizationId,
        scope.productId,
        ["owner", "admin"],
      );
      const product = await store().readProduct(scope.organizationId, scope.productId);
      if (!product || product.archivedAt || product.deletionStartedAt || product.deletedAt) {
        throw new Error("Choose a product in this organization.");
      }
      const { role, actions } = resolveConsumerProductRole(product, accessRoleId, productId);
      const target = await loadSubjectByEmailUnlocked(email);
      if (
        !target ||
        target.status !== "active" ||
        !isEmailVerifiedOrExemptForProduct(target, scope.productId)
      ) {
        return false;
      }
      const current = await store().readOrganizationMembership(
        scope.organizationId,
        target.subjectId,
        scope.productId,
      );
      if (current?.status === "disabled") {
        throw new Error("This person's product membership is disabled. Reactivate it before assigning a role.");
      }
      if (current?.status === "active") {
        await applyProductRoleToMembershipUnlocked(actor.subjectId, current, scope, role, actions);
        return true;
      }

      const now = new Date().toISOString();
      const permissionGrant: MembershipRecord = {
        kind: "membership",
        schemaVersion: 1,
        membershipId: newMembershipId(),
        subjectId: target.subjectId,
        scope,
        grants: [{ scope, actions }],
        accessRole: accessRoleSnapshot(role),
        status: "active",
        createdAt: now,
        updatedAt: now,
      };
      const membership: OrganizationMembershipRecord = {
        kind: "organization-membership",
        schemaVersion: 1,
        organizationMembershipId: newOrganizationMembershipId(),
        organizationId: scope.organizationId,
        productId: scope.productId,
        subjectId: target.subjectId,
        role: "member",
        status: "active",
        permissionGrants: [permissionGrant],
        createdAt: now,
        updatedAt: now,
      };
      const actorRecord = { kind: "subject" as const, subjectId: actor.subjectId };
      await persistRecord(membership, "product.member-added", actorRecord, {
        accessRoleName: role.name,
        changes: [
          { field: "role", before: "None", after: "member" },
          { field: "actions", before: [], after: actions },
        ],
      });
      await appendRecordActivityEvent(permissionGrant, "permission.granted", actorRecord, {
        accessRoleName: role.name,
        changes: [{ field: "actions", before: [], after: actions }],
      });
      return true;
    }),
  );
}

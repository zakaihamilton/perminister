import type { ProductAccessRole } from "./access-roles";
import type { OrganizationMembershipRecord } from "./domain";

export const SYSTEM_CONCEPTS_PRODUCT_ID = "systemconcepts";
export const SYSTEM_CONCEPTS_ROLE_IDS = [
  "visitor",
  "student",
  "upper",
  "teacher",
  "admin",
] as const;

export type SystemConceptsRoleId = (typeof SYSTEM_CONCEPTS_ROLE_IDS)[number];
export type SystemConceptsProductRole = ProductAccessRole & {
	role: SystemConceptsRoleId;
};

export function systemConceptsProductRoles(
  roles: readonly ProductAccessRole[] | undefined,
  productId = SYSTEM_CONCEPTS_PRODUCT_ID,
	): SystemConceptsProductRole[] {
  return (roles ?? []).filter(
		(role): role is SystemConceptsProductRole =>
      !role.deprecated &&
      role.scopeKinds?.includes("product") === true &&
      typeof role.role === "string" &&
      SYSTEM_CONCEPTS_ROLE_IDS.includes(role.role as SystemConceptsRoleId) &&
      role.actions.includes(`${productId}:access:${role.role}`),
  );
}

export function isSystemConceptsProductRole(
  roles: readonly ProductAccessRole[] | undefined,
  roleId: string,
  productId = SYSTEM_CONCEPTS_PRODUCT_ID,
): boolean {
  return systemConceptsProductRoles(roles, productId).some((role) => role.id === roleId);
}

export function systemConceptsEffectiveRole(
  membership: Pick<OrganizationMembershipRecord, "organizationId" | "permissionGrants"> | null,
  productId: string,
  roles: readonly SystemConceptsProductRole[],
): SystemConceptsProductRole | null {
  if (!membership) return null;
  const rolePriority = (role: SystemConceptsProductRole) =>
    SYSTEM_CONCEPTS_ROLE_IDS.indexOf(role.role);
  return (membership.permissionGrants ?? [])
    .flatMap((grant) => {
      const role = roles.find(
        (candidate) => candidate.id === grant.accessRole?.id,
      );
      if (
        grant.status !== "active" ||
        grant.scope.kind !== "product" ||
        grant.scope.organizationId !== membership.organizationId ||
        grant.scope.productId !== productId ||
        !role ||
        grant.accessRole?.role !== role.role ||
        !grant.grants.some(
          (entry) =>
            entry.scope.kind === "product" &&
            entry.scope.organizationId === membership.organizationId &&
            entry.scope.productId === productId &&
            entry.actions.includes(`${productId}:access:${role.role}`),
        )
      ) {
        return [];
      }
      return [role];
    })
    .sort((left, right) => rolePriority(right) - rolePriority(left))[0] ?? null;
}

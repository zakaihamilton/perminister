import type { ProductAccessRole } from "./access-roles";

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

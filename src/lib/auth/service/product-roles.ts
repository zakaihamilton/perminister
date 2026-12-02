import "server-only";

import type { ProductAccessRole } from "../access-roles";
import { isSystemConceptsProductRole, SYSTEM_CONCEPTS_PRODUCT_ID } from "../system-concepts-roles";
import { validateActions } from "./validators";

export function resolveConsumerProductRole(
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

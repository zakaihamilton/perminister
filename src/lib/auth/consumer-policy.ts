import type { ResourceScope } from "./domain";

export type ConsumerScopeKind = "workspace" | "project";

export interface ConsumerSelfServiceProjectPolicy {
  /** Stable product-specific namespace used to identify each user's personal project. */
  readonly resourceIdPrefix: string;
  /** Public JSON status endpoint; missing or unavailable configuration keeps signups closed. */
  readonly signupsStatusUrlEnvVar: string;
  /** Waitlist path resolved against the consumer app's registered origin. */
  readonly waitlistPath: string;
}

/** Products absent from this map keep the normal registration flow and cannot self-provision. */
const selfServiceProjectPolicies: Readonly<
  Record<string, Pick<ConsumerSelfServiceProjectPolicy, "waitlistPath">>
> = {
  sentry8: { waitlistPath: "/self-service-waitlist" },
};

const ORGANIZATION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RESOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export interface ConsumerProductPolicy {
  memberManagementAction: string;
  accountManagementAction: string;
  platformAdminActions: readonly string[];
  selfServiceProject: ConsumerSelfServiceProjectPolicy | null;
}

export function consumerProductPolicy(productId: string): ConsumerProductPolicy | null {
  const normalizedProductId = productId.trim().toLowerCase();
  if (!normalizedProductId) return null;
  return {
    memberManagementAction: normalizedProductId + ":members:manage",
    accountManagementAction: normalizedProductId + ":accounts:manage",
    platformAdminActions: [
      normalizedProductId + ":project:read",
      normalizedProductId + ":project:write",
      normalizedProductId + ":members:manage",
      normalizedProductId + ":accounts:manage",
    ],
    selfServiceProject: selfServiceProjectPolicies[normalizedProductId]
      ? {
          resourceIdPrefix: `${normalizedProductId}-personal`,
          signupsStatusUrlEnvVar: `${normalizedProductId.toUpperCase()}_SELF_SERVICE_STATUS_URL`,
          ...selfServiceProjectPolicies[normalizedProductId],
        }
      : null,
  };
}

export function consumerRoleActions(
  productId: string,
  role: string,
  scopeKind: ConsumerScopeKind,
): readonly string[] | null {
  const normalizedProductId = productId.trim().toLowerCase();
  if (!normalizedProductId) return null;
  const resourceActions =
    scopeKind === "workspace"
      ? [normalizedProductId + ":workspace:read"]
      : [normalizedProductId + ":project:read", normalizedProductId + ":project:write"];
  if (role === "viewer") return [resourceActions[0]];
  if (role === "editor" && scopeKind === "project") return resourceActions;
  if (role === "admin") {
    return [...resourceActions, normalizedProductId + ":members:manage"];
  }
  return null;
}

export function isOrganizationId(value: unknown): value is string {
  return typeof value === "string" && ORGANIZATION_ID_PATTERN.test(value);
}

export function isConsumerResourceId(value: unknown): value is string {
  return typeof value === "string" && RESOURCE_ID_PATTERN.test(value);
}

export function isConsumerResourceScope(value: Record<string, unknown>): boolean {
  return (
    isOrganizationId(value.organizationId) &&
    (value.scopeKind === "workspace" || value.scopeKind === "project") &&
    typeof value.resourceId === "string" &&
    RESOURCE_ID_PATTERN.test(value.resourceId)
  );
}

export function consumerMemberScopeInput(value: Record<string, unknown>, productId: string) {
  const resourceId = value.resourceId as string;
  return {
    organizationId: value.organizationId as string,
    productId,
    scopeKind: value.scopeKind as ConsumerScopeKind,
    resourceId:
      value.scopeKind === "project" || value.scopeKind === "workspace"
        ? resourceId.toLowerCase()
        : resourceId,
  };
}

export function scopeResourceId(scope: ResourceScope): string | null {
  if (scope.kind === "project") return scope.projectId.toLowerCase();
  if (scope.kind === "workspace") return scope.workspaceId.toLowerCase();
  return null;
}

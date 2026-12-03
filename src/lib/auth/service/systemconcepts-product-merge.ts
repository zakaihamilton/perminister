import "server-only";

import type { ProductAccessRole } from "../access-roles";
import type {
  ApiKeyRecord,
  AuthRecord,
  ConsumerAuthorizationCodeRecord,
  ConsumerClientRecord,
  MembershipRecord,
  OrganizationInvitationRecord,
  OrganizationMembershipRecord,
  ProductRecord,
  ServicePrincipalRecord,
  SessionRecord,
  SubjectRecord,
} from "../domain";
import { authMutationQueue } from "../mutation-queue";
import {
  SYSTEM_CONCEPTS_PRODUCT_ID,
  SYSTEM_CONCEPTS_ROLE_IDS,
} from "../system-concepts-roles";
import { appendRecordActivityEvent, listRecordsWithRecovery, store } from "./persistence";

export const LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID = "system-concepts";

type MergeConflict = {
  organizationId: string | null;
  recordKind: string;
  recordId: string;
  reason: string;
};

type AuditEntry = {
  productId: string;
  products: number;
  productAccounts: number;
  activeProductAccounts: number;
  disabledProductAccounts: number;
  memberships: number;
  activeMemberships: number;
  disabledMemberships: number;
  activeGrants: number;
  disabledGrants: number;
  invitations: number;
  clients: number;
  integrations: number;
  apiKeys: number;
};

export interface SystemConceptsProductMergeSummary {
  applied: boolean;
  organizationsScanned: number;
  productsRenamed: number;
  productsMerged: number;
  membershipsMoved: number;
  grantsMoved: number;
  invitationsMoved: number;
  clientsRebound: number;
  integrationsRebound: number;
  apiKeysRebound: number;
  sessionsRebound: number;
  authorizationCodesRebound: number;
  subjectsUpdated: number;
  unresolvedConflicts: MergeConflict[];
  audit: AuditEntry[];
}

type PlannedWrite = {
  next: AuthRecord;
  previous?: AuthRecord;
  movePath?: boolean;
  eventType: string;
  eventPayload?: Record<string, string | number | boolean | null>;
};

type RoleMapping = {
  byLegacyId: Map<string, ProductAccessRole>;
  bySemanticRole: Map<string, ProductAccessRole>;
  canonicalCatalogPresent: boolean;
};

const HUMAN_PRODUCT_IDS = ["systemconcepts", "sentry8", "visitoring", "postparticle", "nanogres"];
const nowIso = () => new Date().toISOString();

function actionForRole(role: string): string {
  return `${SYSTEM_CONCEPTS_PRODUCT_ID}:access:${role}`;
}

function rewriteAction(action: string): string {
  const prefix = `${LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID}:`;
  return action.startsWith(prefix)
    ? `${SYSTEM_CONCEPTS_PRODUCT_ID}:${action.slice(prefix.length)}`
    : action;
}

function rewriteActions(actions: readonly string[]): string[] {
  return Array.from(new Set(actions.map(rewriteAction)));
}

function rewriteScopeString(scope: string | null): string | null {
  if (scope === null) return null;
  return rewriteActions(scope.split(/\s+/).filter(Boolean)).join(" ");
}

function rewriteScope<T extends { productId: string }>(scope: T): T {
  return {
    ...scope,
    productId:
      scope.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID
        ? SYSTEM_CONCEPTS_PRODUCT_ID
        : scope.productId,
  };
}

function scopeKey(scope: MembershipRecord["scope"]): string {
  return [
    scope.kind,
    scope.organizationId,
    scope.productId,
    scope.kind === "project" ? scope.projectId : "",
    scope.kind === "workspace" ? scope.workspaceId : "",
  ].join("\0");
}

function sourceProduct(product: ProductRecord, productsById: Map<string, ProductRecord>): ProductRecord {
  if (!product.sharedProductRef) return product;
  return productsById.get(product.sharedProductRef.sourceProductRecordId) ?? product;
}

function canonicalRoleFromLegacy(
  legacyRole: ProductAccessRole,
  canonicalCatalog: readonly ProductAccessRole[] | undefined,
): ProductAccessRole | null {
  if (typeof legacyRole.role === "string") {
    const currentMatches = canonicalCatalog?.filter(
      (candidate) => candidate.role === legacyRole.role && !candidate.deprecated,
    ) ?? [];
    if (canonicalCatalog !== undefined) return currentMatches.length === 1 ? currentMatches[0]! : null;
    if (!SYSTEM_CONCEPTS_ROLE_IDS.includes(legacyRole.role as (typeof SYSTEM_CONCEPTS_ROLE_IDS)[number])) {
      return null;
    }
    return {
      ...legacyRole,
      id: `${SYSTEM_CONCEPTS_PRODUCT_ID}-${legacyRole.role}`,
      actions: [actionForRole(legacyRole.role)],
      scopeKinds: ["product"],
      catalogSource: legacyRole.catalogSource
        ? { ...legacyRole.catalogSource, roleId: `${SYSTEM_CONCEPTS_PRODUCT_ID}-${legacyRole.role}` }
        : undefined,
    };
  }

  if (canonicalCatalog !== undefined) {
    const sameId = canonicalCatalog.filter(
      (candidate) => candidate.id === legacyRole.id && !candidate.deprecated,
    );
    return sameId.length === 1 ? sameId[0]! : null;
  }
  return {
    ...legacyRole,
    id: legacyRole.id.replace(/^system-concepts-/, `${SYSTEM_CONCEPTS_PRODUCT_ID}-`),
    actions: rewriteActions(legacyRole.actions),
    catalogSource: legacyRole.catalogSource
      ? {
          ...legacyRole.catalogSource,
          roleId: legacyRole.catalogSource.roleId.replace(
            /^system-concepts-/,
            `${SYSTEM_CONCEPTS_PRODUCT_ID}-`,
          ),
        }
      : undefined,
  };
}

function roleMappings(
  legacyProduct: ProductRecord | undefined,
  canonicalProduct: ProductRecord | undefined,
  productsById: Map<string, ProductRecord>,
): RoleMapping {
  const oldCatalog = legacyProduct
    ? sourceProduct(legacyProduct, productsById).accessRoles
    : undefined;
  const canonicalSource = canonicalProduct
    ? sourceProduct(canonicalProduct, productsById)
    : undefined;
  const currentCatalog = canonicalSource?.productId === SYSTEM_CONCEPTS_PRODUCT_ID
    ? canonicalSource.accessRoles
    : undefined;
  const byLegacyId = new Map<string, ProductAccessRole>();
  const bySemanticRole = new Map<string, ProductAccessRole>();
  for (const legacyRole of oldCatalog ?? []) {
    const target = canonicalRoleFromLegacy(legacyRole, currentCatalog);
    if (!target) continue;
    byLegacyId.set(legacyRole.id, target);
    if (legacyRole.role) bySemanticRole.set(legacyRole.role, target);
  }
  for (const canonicalRole of currentCatalog ?? []) {
    if (canonicalRole.deprecated) continue;
    if (!byLegacyId.has(canonicalRole.id)) byLegacyId.set(canonicalRole.id, canonicalRole);
    const legacyId = canonicalRole.id.replace(/^systemconcepts-/, "system-concepts-");
    if (legacyId !== canonicalRole.id && !byLegacyId.has(legacyId)) {
      byLegacyId.set(legacyId, canonicalRole);
    }
    if (canonicalRole.role && !bySemanticRole.has(canonicalRole.role)) {
      const matchingRoles = currentCatalog?.filter(
        (candidate) => candidate.role === canonicalRole.role && !candidate.deprecated,
      ) ?? [];
      if (matchingRoles.length === 1) bySemanticRole.set(canonicalRole.role, canonicalRole);
    }
  }
  return {
    byLegacyId,
    bySemanticRole,
    canonicalCatalogPresent: currentCatalog !== undefined,
  };
}

function roleForGrant(
  grant: MembershipRecord,
  mappings: RoleMapping,
): ProductAccessRole | null {
  const semanticRole = grant.accessRole?.role;
  if (semanticRole) return mappings.bySemanticRole.get(semanticRole) ?? null;
  const legacyRoleId = grant.accessRole?.id;
  if (legacyRoleId) return mappings.byLegacyId.get(legacyRoleId) ?? null;
  const suffixes = new Set<string>();
  for (const permission of grant.grants) {
    for (const action of permission.actions) {
      const match = action.match(/^system-concepts:access:([a-z-]+)$/);
      if (match) suffixes.add(match[1]!);
    }
  }
  if (suffixes.size !== 1) return null;
  return mappings.bySemanticRole.get([...suffixes][0]!) ?? null;
}

function canonicalizeLegacyGrant(
  grant: MembershipRecord,
  mappings: RoleMapping,
  conflict: (kind: string, id: string, organizationId: string, reason: string) => void,
): MembershipRecord | null {
  const touchesLegacyProduct = grant.scope.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID ||
    grant.grants.some((permission) => permission.scope.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID);
  if (!touchesLegacyProduct) return grant;

  const accessRole = grant.accessRole ? roleForGrant(grant, mappings) : null;
  if (grant.accessRole && !accessRole) {
    conflict("membership", grant.membershipId, grant.scope.organizationId, "The legacy role does not map to one current System Concepts catalog role.");
    return null;
  }
  if (accessRole) {
    const scopes = [grant.scope, ...grant.grants.map((permission) => permission.scope)];
    if (accessRole.scopeKinds && scopes.some((scope) => !accessRole.scopeKinds!.includes(scope.kind))) {
      conflict("membership", grant.membershipId, grant.scope.organizationId, "The mapped catalog role does not allow the grant's resource scope.");
      return null;
    }
    const scope = rewriteScope(grant.scope);
    return {
      ...grant,
      scope,
      grants: grant.grants.map((permission) => ({
        scope: rewriteScope(permission.scope),
        actions: accessRole.actions,
      })),
      accessRole: {
        id: accessRole.id,
        name: accessRole.name,
        ...(accessRole.role ? { role: accessRole.role } : {}),
        ...(accessRole.catalogSource?.version ? { catalogVersion: accessRole.catalogSource.version } : {}),
      },
      updatedAt: nowIso(),
    };
  }
  return {
    ...grant,
    scope: rewriteScope(grant.scope),
    grants: grant.grants.map((permission) => ({
      scope: rewriteScope(permission.scope),
      actions: rewriteActions(permission.actions),
    })),
    updatedAt: nowIso(),
  };
}

function canonicalizeCatalog(roles: readonly ProductAccessRole[] | undefined): ProductAccessRole[] | undefined {
  if (roles === undefined) return undefined;
  return roles.map((role) => {
    const mapped = canonicalRoleFromLegacy(role, undefined);
    return mapped ?? {
      ...role,
      id: role.id.replace(/^system-concepts-/, `${SYSTEM_CONCEPTS_PRODUCT_ID}-`),
      actions: rewriteActions(role.actions),
      ...(role.catalogSource
        ? {
            catalogSource: {
              ...role.catalogSource,
              roleId: role.catalogSource.roleId.replace(
                /^system-concepts-/,
                `${SYSTEM_CONCEPTS_PRODUCT_ID}-`,
              ),
            },
          }
        : {}),
    };
  });
}

function canonicalizeStagedCatalog(product: ProductRecord["stagedAccessRoleCatalog"]): ProductRecord["stagedAccessRoleCatalog"] {
  if (!product) return product;
  return {
    ...product,
    catalog: {
      ...product.catalog,
      productId: SYSTEM_CONCEPTS_PRODUCT_ID,
      roles: product.catalog.roles.map((role) => ({
        ...role,
        id: role.id.replace(/^system-concepts-/, `${SYSTEM_CONCEPTS_PRODUCT_ID}-`),
        actions: rewriteActions(role.actions),
      })),
    },
  };
}

function canonicalizeProduct(product: ProductRecord, sourceProductRecordId?: string): ProductRecord {
  const sharedProductRef = product.sharedProductRef
    ? {
        ...product.sharedProductRef,
        sourceProductId:
          product.sharedProductRef.sourceProductId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID
            ? SYSTEM_CONCEPTS_PRODUCT_ID
            : product.sharedProductRef.sourceProductId,
        ...(sourceProductRecordId ? { sourceProductRecordId: sourceProductRecordId as never } : {}),
      }
    : undefined;
  return {
    ...product,
    productId: SYSTEM_CONCEPTS_PRODUCT_ID,
    ...(sharedProductRef ? { sharedProductRef } : {}),
    accessRoles: canonicalizeCatalog(product.accessRoles),
    stagedAccessRoleCatalog: canonicalizeStagedCatalog(product.stagedAccessRoleCatalog),
    updatedAt: nowIso(),
  };
}

function canonicalizeLegacyInvitation(
  invitation: OrganizationInvitationRecord,
  mapping: RoleMapping,
  conflict: (kind: string, id: string, organizationId: string, reason: string) => void,
): OrganizationInvitationRecord | null {
  if (invitation.productId !== LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID) return invitation;
  let accessRoleId = invitation.accessRoleId;
  if (accessRoleId) {
    const mapped = mapping.byLegacyId.get(accessRoleId);
    if (!mapped) {
      conflict("organization-invitation", invitation.invitationId, invitation.organizationId, "The invitation role does not map to one current System Concepts catalog role.");
      return null;
    }
    accessRoleId = mapped.id;
  }
  return {
    ...invitation,
    productId: SYSTEM_CONCEPTS_PRODUCT_ID,
    ...(accessRoleId ? { accessRoleId } : {}),
  };
}

function mergeProductRecords(
  current: ProductRecord,
  legacy: ProductRecord,
): ProductRecord {
  const legacyRoles = canonicalizeCatalog(legacy.accessRoles);
  const merged: ProductRecord = {
    ...legacy,
    ...current,
    productId: SYSTEM_CONCEPTS_PRODUCT_ID,
    accessRoles: current.accessRoles ?? legacyRoles,
    stagedAccessRoleCatalog:
      current.stagedAccessRoleCatalog ?? canonicalizeStagedCatalog(legacy.stagedAccessRoleCatalog),
    roleCatalogVersion: current.roleCatalogVersion ?? legacy.roleCatalogVersion,
    roleCatalogImportedAt: current.roleCatalogImportedAt ?? legacy.roleCatalogImportedAt,
    visibility: current.visibility ?? legacy.visibility,
    archivedAt: current.archivedAt ?? legacy.archivedAt,
    ...(current.sharedProductRef ?? legacy.sharedProductRef
      ? { sharedProductRef: current.sharedProductRef ?? legacy.sharedProductRef }
      : {}),
    createdAt: current.createdAt < legacy.createdAt ? current.createdAt : legacy.createdAt,
    updatedAt: nowIso(),
  };
  return canonicalizeProduct(merged);
}

function mergeProductMemberships(
  legacy: OrganizationMembershipRecord,
  current: OrganizationMembershipRecord | undefined,
  mappings: RoleMapping,
  conflict: (kind: string, id: string, organizationId: string, reason: string) => void,
): { current: OrganizationMembershipRecord; legacyTombstone?: OrganizationMembershipRecord } | null {
  const mappedLegacyGrants: MembershipRecord[] = [];
  for (const grant of legacy.permissionGrants ?? []) {
    const mapped = canonicalizeLegacyGrant(grant, mappings, conflict);
    if (!mapped) return null;
    mappedLegacyGrants.push(mapped);
  }
  const legacyCanonical: OrganizationMembershipRecord = {
    ...legacy,
    productId: SYSTEM_CONCEPTS_PRODUCT_ID,
    permissionGrants: mappedLegacyGrants,
    updatedAt: nowIso(),
  };
  const legacyGrantIds = new Set<string>();
  for (const grant of mappedLegacyGrants) {
    if (legacyGrantIds.has(grant.membershipId)) {
      conflict("membership", grant.membershipId, legacy.organizationId, "A legacy product membership contains duplicate permission grant record IDs.");
      return null;
    }
    legacyGrantIds.add(grant.membershipId);
  }

  const legacyGrantsByScope = new Map<string, MembershipRecord[]>();
  for (const grant of mappedLegacyGrants) {
    const key = scopeKey(grant.scope);
    const list = legacyGrantsByScope.get(key) ?? [];
    list.push(grant);
    legacyGrantsByScope.set(key, list);
  }
  for (const grants of legacyGrantsByScope.values()) {
    const active = grants.filter((grant) => grant.status === "active");
    if (active.length > 1) {
      for (const grant of active.slice(1)) {
        conflict("membership", grant.membershipId, legacy.organizationId, "Multiple active legacy grants overlap the same resource scope.");
      }
      return null;
    }
  }

  if (!current) return { current: legacyCanonical };

  const currentGrants = current.permissionGrants ?? [];
  const currentGrantIds = new Set(currentGrants.map((grant) => grant.membershipId));
  for (const grant of mappedLegacyGrants) {
    if (currentGrantIds.has(grant.membershipId)) {
      conflict("membership", grant.membershipId, legacy.organizationId, "A legacy and canonical permission grant share the same record ID.");
      return null;
    }
  }
  const currentWithLegacyConflictResolved = currentGrants.map((grant) => {
    const legacyAtScope = legacyGrantsByScope.get(scopeKey(grant.scope));
    if (!legacyAtScope || grant.status !== "active") return grant;
    return { ...grant, status: "disabled" as const, updatedAt: nowIso() };
  });
  return {
    current: {
      ...current,
      role: legacy.role,
      status: legacy.status,
      permissionGrants: [...currentWithLegacyConflictResolved, ...mappedLegacyGrants],
      createdAt: current.createdAt < legacy.createdAt ? current.createdAt : legacy.createdAt,
      updatedAt: nowIso(),
    },
    legacyTombstone: {
      ...legacy,
      status: "disabled",
      permissionGrants: [],
      updatedAt: nowIso(),
    },
  };
}

function mergeSubject(subject: SubjectRecord): {
  record: SubjectRecord;
  removedUsernames: Array<{ productId: string; username: string; subjectId: string }>;
} | null {
  const oldIdentifiers = (subject.loginIdentifiers ?? []).filter(
    (identifier) => identifier.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID,
  );
  const currentIdentifiers = (subject.loginIdentifiers ?? []).filter(
    (identifier) => identifier.productId === SYSTEM_CONCEPTS_PRODUCT_ID,
  );
  const selectedIdentifier = oldIdentifiers[0];
  if (oldIdentifiers.some((identifier) => identifier.normalizedValue !== selectedIdentifier?.normalizedValue)) {
    return null;
  }
  const unrelatedIdentifiers = (subject.loginIdentifiers ?? []).filter(
    (identifier) =>
      identifier.productId !== LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID &&
      identifier.productId !== SYSTEM_CONCEPTS_PRODUCT_ID,
  );
  const mergedIdentifier = selectedIdentifier
    ? {
        ...selectedIdentifier,
        productId: SYSTEM_CONCEPTS_PRODUCT_ID,
      }
    : currentIdentifiers[0];
  const loginIdentifiers = [
    ...unrelatedIdentifiers,
    ...(mergedIdentifier ? [mergedIdentifier] : []),
  ];
  const emailVerificationExemptProducts = Array.from(
    new Set(
      (subject.emailVerificationExemptProducts ?? []).map((productId) =>
        productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID ? SYSTEM_CONCEPTS_PRODUCT_ID : productId,
      ),
    ),
  );
  const legacyStates = (subject.consumerProductStates ?? []).filter(
    (state) => state.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID,
  );
  const currentStates = (subject.consumerProductStates ?? []).filter(
    (state) => state.productId === SYSTEM_CONCEPTS_PRODUCT_ID,
  );
  if (legacyStates.length > 1 || currentStates.length > 1) return null;
  const legacyState = legacyStates[0];
  const currentState = currentStates[0];
  const mergedState = legacyState
    ? {
        ...legacyState,
        productId: SYSTEM_CONCEPTS_PRODUCT_ID,
        sessionVersion: Math.max(legacyState.sessionVersion, currentState?.sessionVersion ?? 0),
      }
    : currentState;
  const unrelatedStates = (subject.consumerProductStates ?? []).filter(
    (state) =>
      state.productId !== LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID &&
      state.productId !== SYSTEM_CONCEPTS_PRODUCT_ID,
  );
  const oldCredentials = (subject.legacyProductPasswordCredentials ?? []).filter(
    (credential) => credential.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID,
  );
  const currentCredentials = (subject.legacyProductPasswordCredentials ?? []).filter(
    (credential) => credential.productId === SYSTEM_CONCEPTS_PRODUCT_ID,
  );
  if (oldCredentials.length > 1 || currentCredentials.length > 1) return null;
  const mergedCredential = oldCredentials[0]
    ? { ...oldCredentials[0], productId: SYSTEM_CONCEPTS_PRODUCT_ID }
    : currentCredentials[0];
  const unrelatedCredentials = (subject.legacyProductPasswordCredentials ?? []).filter(
    (credential) =>
      credential.productId !== LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID &&
      credential.productId !== SYSTEM_CONCEPTS_PRODUCT_ID,
  );
  return {
    record: {
      ...subject,
      loginIdentifiers,
      emailVerificationExemptProducts,
      consumerProductStates: [...unrelatedStates, ...(mergedState ? [mergedState] : [])],
      legacyProductPasswordCredentials: [
        ...unrelatedCredentials,
        ...(mergedCredential ? [mergedCredential] : []),
      ],
      updatedAt: nowIso(),
    },
    removedUsernames: [
      ...oldIdentifiers.map((identifier) => ({
        productId: identifier.productId,
        username: identifier.normalizedValue,
        subjectId: subject.subjectId,
      })),
      ...currentIdentifiers
        .filter((identifier) => identifier.normalizedValue !== mergedIdentifier?.normalizedValue)
        .map((identifier) => ({
          productId: identifier.productId,
          username: identifier.normalizedValue,
          subjectId: subject.subjectId,
        })),
    ],
  };
}

function planAudit(records: AuthRecord[]): AuditEntry[] {
  return HUMAN_PRODUCT_IDS.map((productId) => {
    const products = records.filter(
      (record): record is ProductRecord =>
        record.kind === "product" && record.productId === productId && !record.deletedAt,
    );
    const memberships = records.filter(
      (record): record is OrganizationMembershipRecord =>
        record.kind === "organization-membership" &&
        record.productId === productId,
    );
    const grants = memberships.flatMap((membership) => membership.permissionGrants ?? []);
    const subjects = records.filter((record): record is SubjectRecord => record.kind === "subject");
    const accountIds = new Set<string>(memberships.map((membership) => membership.subjectId));
    for (const subject of subjects) {
      if (
        subject.loginIdentifiers?.some((identifier) => identifier.productId === productId) ||
        subject.emailVerificationExemptProducts?.includes(productId) ||
        subject.consumerProductStates?.some((state) => state.productId === productId) ||
        subject.legacyProductPasswordCredentials?.some((credential) => credential.productId === productId)
      ) {
        accountIds.add(subject.subjectId);
      }
    }
    const productAccounts = [...accountIds].flatMap((subjectId) => {
      const subject = subjects.find((candidate) => candidate.subjectId === subjectId);
      if (!subject) return [];
      const productState = subject.consumerProductStates?.find((state) => state.productId === productId);
      return [{ active: subject.status === "active" && !subject.deletedAt && productState?.status !== "disabled" }];
    });
    return {
      productId,
      products: products.length,
      productAccounts: productAccounts.length,
      activeProductAccounts: productAccounts.filter((account) => account.active).length,
      disabledProductAccounts: productAccounts.filter((account) => !account.active).length,
      memberships: memberships.length,
      activeMemberships: memberships.filter((membership) => membership.status === "active").length,
      disabledMemberships: memberships.filter((membership) => membership.status === "disabled").length,
      activeGrants: grants.filter((grant) => grant.status === "active").length,
      disabledGrants: grants.filter((grant) => grant.status === "disabled").length,
      invitations: records.filter(
        (record) =>
          record.kind === "organization-invitation" &&
          record.productId === productId &&
          !record.revokedAt &&
          !record.consumedAt,
      ).length,
      clients: records.filter(
        (record): record is ConsumerClientRecord =>
          record.kind === "consumer-client" && record.productId === productId && record.status === "active",
      ).length,
      // The requested Nanogres audit is human-only; exclude workload identities and their keys.
      integrations: records.filter(
        (record): record is ServicePrincipalRecord =>
          productId !== "nanogres" &&
          record.kind === "service-principal" &&
          record.productId === productId &&
          record.status === "active",
      ).length,
      apiKeys: records.filter(
        (record): record is ApiKeyRecord =>
          record.kind === "api-key" &&
          record.scope.productId === productId &&
          record.status === "active" &&
          !(productId === "nanogres" && record.owner.kind === "service"),
      ).length,
    };
  });
}

async function mergeUnlocked(apply: boolean): Promise<SystemConceptsProductMergeSummary> {
  const kinds = [
    "product",
    "organization-membership",
    "organization-invitation",
    "subject",
    "service-principal",
    "api-key",
    "consumer-client",
    "consumer-authorization-code",
    "session",
  ] as const;
  const recordSets = await Promise.all(kinds.map((kind) => listRecordsWithRecovery(kind)));
  const records = recordSets.flatMap((set) => set.map((entry) => entry.record)) as AuthRecord[];
  const products = records.filter((record): record is ProductRecord => record.kind === "product");
  const productsById = new Map(products.map((product) => [product.productRecordId, product]));
  const conflicts: MergeConflict[] = [];
  const conflict = (recordKind: string, recordId: string, organizationId: string, reason: string) => {
    conflicts.push({ organizationId, recordKind, recordId, reason });
  };
  const writes: PlannedWrite[] = [];
  const productIdMap = new Map<string, string>();
  const roleMapsByOrganization = new Map<string, RoleMapping>();
  const activeLegacyProducts = products.filter(
    (product) => product.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID && !product.deletedAt,
  );
  const canonicalProducts = products.filter(
    (product) => product.productId === SYSTEM_CONCEPTS_PRODUCT_ID && !product.deletedAt,
  );
  const orgIds = new Set(activeLegacyProducts.map((product) => product.organizationId));
  for (const membership of records.filter(
    (record): record is OrganizationMembershipRecord =>
      record.kind === "organization-membership" &&
      record.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID,
  )) {
    orgIds.add(membership.organizationId);
  }
  for (const invitation of records.filter(
    (record): record is OrganizationInvitationRecord =>
      record.kind === "organization-invitation" &&
      record.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID,
  )) {
    orgIds.add(invitation.organizationId);
  }

  for (const organizationId of orgIds) {
    const legacyProduct = activeLegacyProducts.find((product) => product.organizationId === organizationId);
    const canonicalProduct = canonicalProducts.find((product) => product.organizationId === organizationId);
    roleMapsByOrganization.set(
      organizationId,
      roleMappings(legacyProduct, canonicalProduct, productsById),
    );
  }

  const canonicalPublicPublishers = canonicalProducts.filter(
    (product) => !product.sharedProductRef && product.visibility === "public",
  );
  const publicCanonicalPublisher = canonicalPublicPublishers[0];
  const publicLegacyPublishers = activeLegacyProducts.filter(
    (product) => !product.sharedProductRef && product.visibility === "public",
  );
  if (publicLegacyPublishers.length > 1) {
    for (const product of publicLegacyPublishers.slice(1)) {
      conflict("product", product.productRecordId, product.organizationId, "Multiple legacy public publishers cannot be merged into one canonical publisher automatically.");
    }
  }
  if (canonicalPublicPublishers.length > 1 && publicLegacyPublishers.length > 0) {
    for (const product of publicLegacyPublishers) {
      if (!canonicalProducts.some((candidate) => candidate.organizationId === product.organizationId)) {
        conflict("product", product.productRecordId, product.organizationId, "Multiple canonical public publishers make legacy product sharing references ambiguous.");
      }
    }
  }

  const oldProductIdsByOrg = new Map<string, ProductRecord[]>();
  for (const product of activeLegacyProducts) {
    const key = product.organizationId;
    const list = oldProductIdsByOrg.get(key) ?? [];
    list.push(product);
    oldProductIdsByOrg.set(key, list);
  }
  for (const [organizationId, list] of oldProductIdsByOrg) {
    if (list.length > 1) {
      for (const product of list.slice(1)) {
        conflict("product", product.productRecordId, organizationId, "Multiple active legacy product records exist in one organization.");
      }
    }
  }
  const canonicalProductsByOrg = new Map<string, ProductRecord[]>();
  for (const product of canonicalProducts) {
    const list = canonicalProductsByOrg.get(product.organizationId) ?? [];
    list.push(product);
    canonicalProductsByOrg.set(product.organizationId, list);
  }
  for (const [organizationId, list] of canonicalProductsByOrg) {
    if (list.length > 1 && oldProductIdsByOrg.has(organizationId)) {
      for (const product of list.slice(1)) {
        conflict("product", product.productRecordId, organizationId, "Multiple active canonical product records exist in one organization, so the legacy record has no unambiguous merge target.");
      }
    }
  }

  // Establish product-record ID remaps before rewriting shared-product references.
  for (const product of activeLegacyProducts) {
    const canonical = canonicalProducts.find((candidate) => candidate.organizationId === product.organizationId);
    if (canonical) {
      productIdMap.set(product.productRecordId, canonical.productRecordId);
    } else if (
      !product.sharedProductRef &&
      publicCanonicalPublisher &&
      publicCanonicalPublisher.productRecordId !== product.productRecordId &&
      product.visibility === "public"
    ) {
      productIdMap.set(product.productRecordId, publicCanonicalPublisher.productRecordId);
    } else {
      productIdMap.set(product.productRecordId, product.productRecordId);
    }
  }

  const productWrites = new Set<string>();
  for (const product of activeLegacyProducts) {
    const canonical = canonicalProducts.find((candidate) => candidate.organizationId === product.organizationId);
    const mapping = roleMapsByOrganization.get(product.organizationId);
    if (canonical) {
      if (
        !product.sharedProductRef &&
        product.visibility === "public" &&
        (canonical.sharedProductRef || canonical.visibility !== "public")
      ) {
        conflict("product", product.productRecordId, product.organizationId, "A legacy public publisher cannot be merged into a private canonical product or installation while preserving its existing installations.");
      }
      let merged = mergeProductRecords(canonical, product);
      if (merged.sharedProductRef) {
        const mappedSourceId = productIdMap.get(merged.sharedProductRef.sourceProductRecordId) ??
          merged.sharedProductRef.sourceProductRecordId;
        const source = products.find((candidate) => candidate.productRecordId === mappedSourceId);
        if (!source || source.deletedAt || source.visibility !== "public" || source.sharedProductRef) {
          conflict("product", product.productRecordId, product.organizationId, "The merged installation references a missing, non-public, or non-publisher canonical product.");
        }
        merged = canonicalizeProduct(merged, mappedSourceId);
      }
      writes.push({
        previous: canonical,
        next: merged,
        eventType: "product.systemconcepts-id-merged",
        eventPayload: { legacyProductId: LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID },
      });
      const tombstone: ProductRecord = {
        ...product,
        archivedAt: product.archivedAt ?? nowIso(),
        deletedAt: nowIso(),
        updatedAt: nowIso(),
      };
      writes.push({
        previous: product,
        next: tombstone,
        eventType: "product.systemconcepts-id-retired",
        eventPayload: { canonicalProductId: SYSTEM_CONCEPTS_PRODUCT_ID },
      });
      productWrites.add(product.productRecordId);
      productWrites.add(canonical.productRecordId);
    } else {
      let next = canonicalizeProduct(product);
      if (product.sharedProductRef) {
        const mappedSourceId = productIdMap.get(product.sharedProductRef.sourceProductRecordId) ??
          product.sharedProductRef.sourceProductRecordId;
        const canonicalSource = products.find((candidate) => candidate.productRecordId === mappedSourceId);
        if (
          !canonicalSource ||
          canonicalSource.deletedAt ||
          canonicalSource.visibility !== "public" ||
          canonicalSource.sharedProductRef
        ) {
          conflict("product", product.productRecordId, product.organizationId, "The shared product source is missing or is not a public canonical publisher.");
        }
        next = canonicalizeProduct(product, mappedSourceId);
      } else if (
        product.visibility === "public" &&
        publicCanonicalPublisher &&
        publicCanonicalPublisher.productRecordId !== product.productRecordId
      ) {
        next = {
          ...next,
          visibility: undefined,
          sharedProductRef: {
            sourceOrganizationId: publicCanonicalPublisher.organizationId,
            sourceProductRecordId: publicCanonicalPublisher.productRecordId,
            sourceProductId: SYSTEM_CONCEPTS_PRODUCT_ID,
          },
        };
      }
      if (!mapping?.canonicalCatalogPresent && product.accessRoles) {
        next.accessRoles = canonicalizeCatalog(product.accessRoles);
      }
      writes.push({
        previous: product,
        next,
        movePath: true,
        eventType: "product.systemconcepts-id-merged",
        eventPayload: { legacyProductId: LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID },
      });
      productWrites.add(product.productRecordId);
    }
  }

  // Rewrite shared references from either product ID after source IDs are known.
  for (const product of products) {
    if (product.deletedAt || productWrites.has(product.productRecordId)) continue;
    const oldProductId = product.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID;
    const oldSourceProductId = product.sharedProductRef?.sourceProductId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID;
    const mappedSourceId = product.sharedProductRef
      ? productIdMap.get(product.sharedProductRef.sourceProductRecordId)
      : undefined;
    if (!oldProductId && !oldSourceProductId && !mappedSourceId) continue;
    if (product.sharedProductRef) {
      const source = products.find(
        (candidate) => candidate.productRecordId === (mappedSourceId ?? product.sharedProductRef!.sourceProductRecordId),
      );
      if (!source || source.deletedAt || source.visibility !== "public" || source.sharedProductRef) {
        conflict("product", product.productRecordId, product.organizationId, "The shared product source is missing or is not a public canonical publisher.");
      }
    }
    const next = {
      ...product,
      ...(oldProductId ? { productId: SYSTEM_CONCEPTS_PRODUCT_ID } : {}),
      ...(product.sharedProductRef
        ? {
            sharedProductRef: {
              ...product.sharedProductRef,
              sourceProductId: SYSTEM_CONCEPTS_PRODUCT_ID,
              ...(mappedSourceId ? { sourceProductRecordId: mappedSourceId as never } : {}),
            },
          }
        : {}),
      updatedAt: nowIso(),
    };
    writes.push({
      previous: product,
      next,
      movePath: oldProductId,
      eventType: "product.systemconcepts-id-reference-updated",
      eventPayload: { canonicalProductId: SYSTEM_CONCEPTS_PRODUCT_ID },
    });
    productWrites.add(product.productRecordId);
  }

  const memberships = records.filter(
    (record): record is OrganizationMembershipRecord => record.kind === "organization-membership",
  );
  const legacyMemberships = memberships.filter(
    (membership) => membership.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID,
  );
  const legacyMembershipsToMerge = legacyMemberships.filter(
    (membership) =>
      membership.status !== "disabled" || (membership.permissionGrants?.length ?? 0) > 0,
  );
  const currentMemberships = new Map(
    memberships
      .filter((membership) => membership.productId === SYSTEM_CONCEPTS_PRODUCT_ID)
      .map((membership) => [`${membership.organizationId}:${membership.subjectId}`, membership]),
  );
  const membershipsByProductSubject = new Map<string, OrganizationMembershipRecord[]>();
  for (const membership of memberships) {
    if (membership.productId !== LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID && membership.productId !== SYSTEM_CONCEPTS_PRODUCT_ID) continue;
    if (
      membership.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID &&
      membership.status === "disabled" &&
      (membership.permissionGrants?.length ?? 0) === 0
    ) {
      continue;
    }
    const key = `${membership.productId}:${membership.organizationId}:${membership.subjectId}`;
    const list = membershipsByProductSubject.get(key) ?? [];
    list.push(membership);
    membershipsByProductSubject.set(key, list);
  }
  for (const [key, list] of membershipsByProductSubject) {
    if (list.length > 1) {
      const [productId, organizationId] = key.split(":");
      if (productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID || productId === SYSTEM_CONCEPTS_PRODUCT_ID) {
        for (const membership of list.slice(1)) {
          conflict("organization-membership", membership.organizationMembershipId, organizationId ?? membership.organizationId, "Multiple product memberships exist for the same person and product; the merge cannot choose one safely.");
        }
      }
    }
  }
  for (const legacyMembership of legacyMembershipsToMerge) {
    const key = `${legacyMembership.organizationId}:${legacyMembership.subjectId}`;
    const current = currentMemberships.get(key);
    const mapping = roleMapsByOrganization.get(legacyMembership.organizationId) ??
      roleMappings(undefined, undefined, productsById);
    const merged = mergeProductMemberships(legacyMembership, current, mapping, conflict);
    if (!merged) continue;
    if (current) {
      writes.push({
        previous: current,
        next: merged.current,
        eventType: "product.systemconcepts-access-merged",
        eventPayload: { legacyProductId: LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID },
      });
      if (merged.legacyTombstone) {
        writes.push({
          previous: legacyMembership,
          next: merged.legacyTombstone,
          eventType: "product.systemconcepts-access-retired",
          eventPayload: { canonicalProductId: SYSTEM_CONCEPTS_PRODUCT_ID },
        });
      }
    } else {
      writes.push({
        previous: legacyMembership,
        next: merged.current,
        movePath: true,
        eventType: "product.systemconcepts-access-merged",
        eventPayload: { legacyProductId: LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID },
      });
    }
  }

  const invitationRecords = records.filter(
    (record): record is OrganizationInvitationRecord => record.kind === "organization-invitation",
  );
  for (const invitation of invitationRecords) {
    if (invitation.productId !== LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID) continue;
    const mapping = roleMapsByOrganization.get(invitation.organizationId) ??
      roleMappings(undefined, undefined, productsById);
    const next = canonicalizeLegacyInvitation(invitation, mapping, conflict);
    if (!next) continue;
    writes.push({
      previous: invitation,
      next,
      movePath: true,
      eventType: "invitation.systemconcepts-product-rebound",
      eventPayload: { canonicalProductId: SYSTEM_CONCEPTS_PRODUCT_ID },
    });
  }

  const subjectRecords = records.filter((record): record is SubjectRecord => record.kind === "subject");
  const updatedSubjects = new Set<string>();
  const mergedSubjectsById = new Map<string, SubjectRecord>();
  const usernameIndexCleanup: Array<{ productId: string; username: string; subjectId: string }> = [];
  for (const subject of subjectRecords) {
    const hasLegacyReference =
      subject.loginIdentifiers?.some((identifier) => identifier.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID) ||
      subject.emailVerificationExemptProducts?.includes(LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID) ||
      subject.consumerProductStates?.some((state) => state.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID) ||
      subject.legacyProductPasswordCredentials?.some((credential) => credential.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID);
    const canonicalIdentifiers = (subject.loginIdentifiers ?? []).filter(
      (identifier) => identifier.productId === SYSTEM_CONCEPTS_PRODUCT_ID,
    );
    usernameIndexCleanup.push(
      ...canonicalIdentifiers.map((identifier) => ({
        productId: LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID,
        username: identifier.normalizedValue,
        subjectId: subject.subjectId,
      })),
    );
    if (!hasLegacyReference) continue;
    const merged = mergeSubject(subject);
    if (!merged) {
      conflict("subject", subject.subjectId, "", "The account has duplicate or conflicting legacy System Concepts identity or state records.");
      continue;
    }
    for (const identifier of merged.record.loginIdentifiers ?? []) {
      if (identifier.productId !== SYSTEM_CONCEPTS_PRODUCT_ID) continue;
      const existingSubjectId = await store().findSubjectIdByUsername(
        SYSTEM_CONCEPTS_PRODUCT_ID,
        identifier.normalizedValue,
      );
      if (existingSubjectId && existingSubjectId !== subject.subjectId) {
        conflict("subject", subject.subjectId, "", "The canonical System Concepts username already belongs to another account.");
      }
    }
    writes.push({
      previous: subject,
      next: merged.record,
      eventType: "identity.systemconcepts-product-rebound",
      eventPayload: { canonicalProductId: SYSTEM_CONCEPTS_PRODUCT_ID },
    });
    usernameIndexCleanup.push(...merged.removedUsernames);
    mergedSubjectsById.set(subject.subjectId, merged.record);
    updatedSubjects.add(subject.subjectId);
  }

  const legacyClientIds = new Set(
    records
      .filter((record): record is ConsumerClientRecord =>
        record.kind === "consumer-client" && record.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID,
      )
      .map((client) => client.consumerClientId),
  );
  const directRecordUpdaters: Array<{
    kind: "consumer-client" | "service-principal" | "api-key" | "consumer-authorization-code" | "session";
    transform: (record: AuthRecord) => AuthRecord | null;
    eventType: string;
  }> = [
    {
      kind: "consumer-client",
      transform: (record) => {
        const client = record as ConsumerClientRecord;
        if (client.productId !== LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID) return null;
        return {
          ...client,
          productId: SYSTEM_CONCEPTS_PRODUCT_ID,
          oauthScopes: client.oauthScopes ? rewriteActions(client.oauthScopes) : undefined,
          updatedAt: nowIso(),
        };
      },
      eventType: "consumer-client.systemconcepts-product-rebound",
    },
    {
      kind: "service-principal",
      transform: (record) => {
        const principal = record as ServicePrincipalRecord;
        return principal.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID
          ? { ...principal, productId: SYSTEM_CONCEPTS_PRODUCT_ID, updatedAt: nowIso() }
          : null;
      },
      eventType: "service-principal.systemconcepts-product-rebound",
    },
    {
      kind: "api-key",
      transform: (record) => {
        const key = record as ApiKeyRecord;
        if (key.scope.productId !== LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID) return null;
        return {
          ...key,
          scope: rewriteScope(key.scope),
          actions: rewriteActions(key.actions),
        };
      },
      eventType: "api-key.systemconcepts-product-rebound",
    },
    {
      kind: "consumer-authorization-code",
      transform: (record) => {
        const code = record as ConsumerAuthorizationCodeRecord;
        if (!legacyClientIds.has(code.consumerClientId)) return null;
        const subject = mergedSubjectsById.get(code.subjectId) ??
          subjectRecords.find((item) => item.subjectId === code.subjectId);
        const state = subject?.consumerProductStates?.find(
          (item) => item.productId === SYSTEM_CONCEPTS_PRODUCT_ID,
        );
        return {
          ...code,
          scope: rewriteScopeString(code.scope),
          ...(state ? { productSessionVersion: state.sessionVersion } : {}),
        };
      },
      eventType: "consumer-authorization-code.systemconcepts-product-rebound",
    },
    {
      kind: "session",
      transform: (record) => {
        const session = record as SessionRecord;
        if (session.productId !== LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID) return null;
        const subject = mergedSubjectsById.get(session.subjectId) ??
          subjectRecords.find((item) => item.subjectId === session.subjectId);
        const state = subject?.consumerProductStates?.find(
          (item) => item.productId === SYSTEM_CONCEPTS_PRODUCT_ID,
        );
        return {
          ...session,
          productId: SYSTEM_CONCEPTS_PRODUCT_ID,
          ...(state ? { productSessionVersion: state.sessionVersion } : {}),
          ...(session.oauthScopes ? { oauthScopes: rewriteActions(session.oauthScopes) } : {}),
          ...(session.oauthGrantScope ? { oauthGrantScope: rewriteAction(session.oauthGrantScope) } : {}),
        };
      },
      eventType: "session.systemconcepts-product-rebound",
    },
  ];
  for (const updater of directRecordUpdaters) {
    const items = records.filter((record) => record.kind === updater.kind);
    for (const record of items) {
      const next = updater.transform(record);
      if (!next) continue;
      writes.push({ previous: record, next, eventType: updater.eventType });
    }
  }

  const auditRecords = records.map((record) => {
    const write = writes.find((candidate) =>
      candidate.previous &&
      candidate.previous.kind === record.kind &&
      JSON.stringify(candidate.previous) === JSON.stringify(record),
    );
    return write?.next ?? record;
  });
  const summary: SystemConceptsProductMergeSummary = {
    applied: false,
    organizationsScanned: orgIds.size,
    productsRenamed: activeLegacyProducts.filter((product) =>
      !canonicalProducts.some((candidate) => candidate.organizationId === product.organizationId),
    ).length,
    productsMerged: activeLegacyProducts.filter((product) =>
      canonicalProducts.some((candidate) => candidate.organizationId === product.organizationId),
    ).length,
    membershipsMoved: legacyMembershipsToMerge.length,
    grantsMoved: legacyMembershipsToMerge
      .reduce((count, membership) => count + (membership.permissionGrants?.length ?? 0), 0),
    invitationsMoved: invitationRecords.filter((item) => item.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID).length,
    clientsRebound: records.filter((record) => record.kind === "consumer-client" && record.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID).length,
    integrationsRebound: records.filter((record) => record.kind === "service-principal" && record.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID).length,
    apiKeysRebound: records.filter((record) => record.kind === "api-key" && record.scope.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID).length,
    sessionsRebound: records.filter((record) => record.kind === "session" && record.productId === LEGACY_SYSTEM_CONCEPTS_PRODUCT_ID).length,
    authorizationCodesRebound: records.filter(
      (record) => record.kind === "consumer-authorization-code" && legacyClientIds.has(record.consumerClientId),
    ).length,
    subjectsUpdated: updatedSubjects.size,
    unresolvedConflicts: conflicts,
    audit: planAudit(auditRecords),
  };

  if (!apply || conflicts.length > 0) return summary;

  for (const write of writes) {
    if (write.movePath && write.previous) {
      await store().moveRecord(write.previous, write.next);
    } else {
      await store().writeRecord(write.next);
    }
    await appendRecordActivityEvent(write.next, write.eventType, { kind: "system" }, write.eventPayload);
  }
  for (const oldUsername of usernameIndexCleanup) {
    await store().removeProductUsernameLookupIndex(
      oldUsername.productId,
      oldUsername.username,
      oldUsername.subjectId as never,
    );
  }
  summary.applied = true;
  return summary;
}

export function mergeSystemConceptsLegacyProduct(
  apply: boolean,
): Promise<SystemConceptsProductMergeSummary> {
  return apply
    ? authMutationQueue.run(() => mergeUnlocked(true))
    : authMutationQueue.read(() => mergeUnlocked(false));
}

import { randomUUID } from "node:crypto";
import type { ProductAccessRole, StagedProductRoleCatalog } from "./access-roles";

type BrandedId<Name extends string> = string & { readonly __brand: Name };

export type SubjectId = BrandedId<"SubjectId">;
export type MembershipId = BrandedId<"MembershipId">;
export type ApiKeyId = BrandedId<"ApiKeyId">;
export type ConsumerClientId = BrandedId<"ConsumerClientId">;
export type ConsumerAuthorizationCodeId = BrandedId<"ConsumerAuthorizationCodeId">;
export type ServicePrincipalId = BrandedId<"ServicePrincipalId">;
export type EventId = BrandedId<"EventId">;
export type SessionId = BrandedId<"SessionId">;
export type EmailActionId = BrandedId<"EmailActionId">;
export type DirectoryId = BrandedId<"DirectoryId">;
export type OrganizationId = BrandedId<"OrganizationId">;
export type OrganizationMembershipId = BrandedId<"OrganizationMembershipId">;
export type ProductRecordId = BrandedId<"ProductRecordId">;
export type InvitationId = BrandedId<"InvitationId">;

export const MIN_CONSUMER_SESSION_LIFETIME_MS = 5 * 60 * 1000;
export const MAX_CONSUMER_SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
export const DEFAULT_OAUTH_DCR_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MIN_OAUTH_DCR_TTL_MS = 60 * 60 * 1000;
const MAX_OAUTH_DCR_TTL_MS = 365 * 24 * 60 * 60 * 1000;

export function oauthDcrLifetimeMs(): number {
  const configured = Number(process.env.PERMINISTER_OAUTH_DCR_TTL_MS);
  if (!Number.isFinite(configured) || configured <= 0) {
    return DEFAULT_OAUTH_DCR_TTL_MS;
  }
  return Math.min(MAX_OAUTH_DCR_TTL_MS, Math.max(MIN_OAUTH_DCR_TTL_MS, Math.floor(configured)));
}

export function isOAuthClientRegistrationExpired(
  record: Pick<OAuthClientRegistrationRecord, "createdAt" | "lastUsedAt" | "expiresAt">,
  nowMs = Date.now(),
): boolean {
  if (record.expiresAt) {
    const expiresAtMs = Date.parse(record.expiresAt);
    return !Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs;
  }
  const anchorMs = Date.parse(record.lastUsedAt ?? record.createdAt);
  if (!Number.isFinite(anchorMs)) return true;
  return anchorMs + oauthDcrLifetimeMs() <= nowMs;
}

export function isOAuthClientRegistrationActive(
  record: Pick<OAuthClientRegistrationRecord, "status" | "createdAt" | "lastUsedAt" | "expiresAt">,
  nowMs = Date.now(),
): boolean {
  return record.status === "active" && !isOAuthClientRegistrationExpired(record, nowMs);
}
const DEFAULT_CONSUMER_SESSION_LIFETIME_MS = MAX_CONSUMER_SESSION_LIFETIME_MS;

export function effectiveConsumerSessionLifetimeMs(value: number): number {
  if (!Number.isSafeInteger(value)) return DEFAULT_CONSUMER_SESSION_LIFETIME_MS;
  return Math.min(
    MAX_CONSUMER_SESSION_LIFETIME_MS,
    Math.max(MIN_CONSUMER_SESSION_LIFETIME_MS, value),
  );
}

export type OrganizationApprovalStatus = "pending" | "approved" | "rejected";

export const newSubjectId = (): SubjectId => randomUUID() as SubjectId;
export const newMembershipId = (): MembershipId => randomUUID() as MembershipId;
export const newApiKeyId = (): ApiKeyId => randomUUID() as ApiKeyId;
export const newConsumerClientId = (): ConsumerClientId => randomUUID() as ConsumerClientId;
export const newConsumerAuthorizationCodeId = (): ConsumerAuthorizationCodeId =>
  randomUUID() as ConsumerAuthorizationCodeId;
export const newServicePrincipalId = (): ServicePrincipalId => randomUUID() as ServicePrincipalId;
export const newEventId = (): EventId => randomUUID() as EventId;
export const newSessionId = (): SessionId => randomUUID() as SessionId;
export const newEmailActionId = (): EmailActionId => randomUUID() as EmailActionId;
export const newOrganizationId = (): OrganizationId => randomUUID() as OrganizationId;
export const newOrganizationMembershipId = (): OrganizationMembershipId =>
  randomUUID() as OrganizationMembershipId;
export const newProductRecordId = (): ProductRecordId => randomUUID() as ProductRecordId;
export const newInvitationId = (): InvitationId => randomUUID() as InvitationId;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function assertOpaqueId(value: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new Error("Perminister object identifiers must be UUIDs");
  }
}

/** Open product identifier so Perminister stays independent of consumer catalogs. */
export type ProductId = string;

export type ResourceScope =
  | { kind: "product"; organizationId: OrganizationId; productId: ProductId }
  | {
      kind: "project";
      organizationId: OrganizationId;
      productId: ProductId;
      projectId: string;
    }
  | {
      kind: "workspace";
      organizationId: OrganizationId;
      productId: ProductId;
      workspaceId: string;
    };

export interface OrganizationRecord {
  kind: "organization";
  schemaVersion: 1;
  organizationId: OrganizationId;
  name: string;
  /** Missing on records created before platform approval was introduced. */
  approvalStatus?: OrganizationApprovalStatus;
  createdBySubjectId: SubjectId;
  createdAt: string;
  updatedAt: string;
}

export type OrganizationRole = "owner" | "admin" | "member";
export type ProductVisibility = "private" | "public";

export interface SharedProductReference {
  sourceOrganizationId: OrganizationId;
  sourceProductRecordId: ProductRecordId;
  sourceProductId: ProductId;
  /** Set when the publisher makes the product private; the local row remains as an audit tombstone. */
  detachedAt?: string | null;
}

export interface PendingProductMove {
  sourceOrganizationId: OrganizationId;
  destinationOrganizationId: OrganizationId;
  initiatedBySubjectId: SubjectId;
  initiatedAt: string;
}

export interface OrganizationMembershipRecord {
  kind: "organization-membership";
  schemaVersion: 1;
  organizationMembershipId: OrganizationMembershipId;
  organizationId: OrganizationId;
  /** Absent for an organization catalog manager; present for a product member. */
  productId?: ProductId;
  subjectId: SubjectId;
  role: OrganizationRole;
  status: "active" | "disabled";
  /** Product permission grants are embedded in the product member document. */
  permissionGrants?: MembershipRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface ProductRecord {
  kind: "product";
  schemaVersion: 1;
  productRecordId: ProductRecordId;
  organizationId: OrganizationId;
  productId: ProductId;
  name: string;
  description: string;
  websiteUrl: string;
  iconUrl: string;
  /** Missing visibility on older records means private. */
  visibility?: ProductVisibility;
  /** Keeps existing access live while removing the product from discovery and platform controls. */
  archivedAt?: string;
  /** Set before cascading removal so retries can finish cleanup safely. */
  deletionStartedAt?: string;
  /** Logical deletion tombstone; product IDs remain reserved in this organization. */
  deletedAt?: string;
  /** Present only for an organization-local installation of a public product. */
  sharedProductRef?: SharedProductReference;
  /** Durable checkpoint used while a private product and its organization-scoped data move. */
  pendingMove?: PendingProductMove;
  /** Action bundles are publisher-owned for shared products. */
  accessRoles?: ProductAccessRole[];
  /** A client security policy has been installed or is being installed for this publisher. */
  hasManagedClientSecurityPolicy?: true;
  /** Most recently fetched catalog, waiting for an explicit administrator review. */
  stagedAccessRoleCatalog?: StagedProductRoleCatalog;
  /** Last product-published role catalog version approved by an administrator. */
  roleCatalogVersion?: string;
  roleCatalogImportedAt?: string;
  createdBySubjectId: SubjectId;
  createdAt: string;
  updatedAt: string;
}

export interface OrganizationInvitationRecord {
  kind: "organization-invitation";
  schemaVersion: 1;
  invitationId: InvitationId;
  organizationId: OrganizationId;
  /** Product-scoped invitations are the only invitations created by the current service. */
  productId?: ProductId;
  /** Product catalog role to apply when the invitee accepts. */
  accessRoleId?: string;
  /** Optional, exact callback captured when an integration creates this invitation. */
  completion?: { clientId: string; uri?: string; verificationUri?: string; state: string };
  email: string;
  role: Exclude<OrganizationRole, "owner">;
  verifierDigestHex: string;
  createdBySubjectId: SubjectId;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
  revokedAt: string | null;
}

export interface PermissionGrant {
  scope: ResourceScope;
  actions: readonly string[];
}

export type PasswordHashAlgorithm = "argon2id" | "scrypt" | "bcrypt";

export interface ConsumerLoginIdentifier {
  kind: "username";
  productId: ProductId;
  value: string;
  normalizedValue: string;
}

export interface LegacyIdentitySource {
  source: string;
  accountId: string;
}

export interface ExternalIdentity {
  /** Stable provider key; OIDC providers use an issuer-derived identifier. */
  provider: string;
  /** Stable provider subject; use this instead of the provider's mutable email claim. */
  subject: string;
}

export interface ConsumerProductState {
  productId: ProductId;
  status: "active" | "disabled";
  /** Incremented when this product's sessions are revoked or its access is disabled. */
  sessionVersion: number;
}

export interface PasswordCredential {
  algorithm: PasswordHashAlgorithm;
  /** Identifies legacy encodings where an algorithm has more than one wire format. */
  format?: "perminister-scrypt-v1" | "legacy-scrypt-salt-hex-v1" | "argon2id-phc" | "legacy-bcrypt-v1";
  /** Encoded one-way verifier, including any salt and parameters required by the algorithm. */
  encodedVerifier: string;
  updatedAt: string;
}

export interface ProductPasswordCredential {
  productId: string;
  source: string;
  passwordCredential: PasswordCredential;
}

export interface SubjectRecord {
  kind: "subject";
  schemaVersion: 1;
  subjectId: SubjectId;
  status: "active" | "disabled";
  /** Set when the account's sign-in data and profile have been permanently removed. */
  deletedAt?: string;
  /** Optional for accounts created before profile names were collected. */
  firstName?: string;
  /** Optional for accounts created before profile names were collected. */
  lastName?: string;
  primaryEmail: string | null;
  emailVerifiedAt: string | null;
  /** Allows imported or admin-provisioned legacy accounts to retain their prior login behavior. */
  emailVerificationExempt?: boolean;
  /** Product-scoped legacy login exemptions that do not claim the email itself is verified. */
  emailVerificationExemptProducts?: string[];
  /** Product-scoped usernames, used by consumer apps that do not use email as the login ID. */
  loginIdentifiers?: ConsumerLoginIdentifier[];
  /** Stable references used to make legacy imports idempotent and auditable. */
  legacySources?: LegacyIdentitySource[];
  /** Federated sign-in identities linked to this account. */
  externalIdentities?: ExternalIdentity[];
  /** Provisioned consumer accounts must choose a password before creating consumer sessions. */
  passwordChangeRequired?: boolean;
  /** Source reference selected as the authoritative password during a conflict resolution. */
  legacyCredentialSource?: string;
  /** App-specific account state; shared identity status remains independent across products. */
  consumerProductStates?: ConsumerProductState[];
  passwordCredential: PasswordCredential | null;
  /** Product-scoped migration credentials preserve an existing account password. */
  legacyProductPasswordCredentials?: ProductPasswordCredential[];
  /** Incremented after credential changes to invalidate every older session. */
  authVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface MembershipRecord {
  kind: "membership";
  schemaVersion: 1;
  membershipId: MembershipId;
  subjectId: SubjectId;
  scope: ResourceScope;
  grants: readonly PermissionGrant[];
  /** Optional display snapshot for grants created from a product-published access role. */
  accessRole?: {
    id: string;
    name: string;
    role?: string;
    catalogVersion?: string;
  };
  status: "active" | "disabled";
  createdAt: string;
  updatedAt: string;
}

export interface ServicePrincipalRecord {
  kind: "service-principal";
  schemaVersion: 1;
  servicePrincipalId: ServicePrincipalId;
  organizationId: OrganizationId;
  productId: ProductId;
  name: string;
  status: "active" | "disabled";
  createdBySubjectId: SubjectId;
  createdAt: string;
  updatedAt: string;
}

export type ApiKeyOwner =
  | { kind: "subject"; subjectId: SubjectId }
  | { kind: "service"; servicePrincipalId: ServicePrincipalId };

export interface ApiKeyRecord {
  kind: "api-key";
  schemaVersion: 1;
  apiKeyId: ApiKeyId;
  keyClass: "project" | "user" | "tool" | "gateway" | "integration";
  owner: ApiKeyOwner;
  scope: ResourceScope;
  actions: readonly string[];
  /** Hash of a high-entropy secret. The plaintext secret is never part of a record. */
  verifier: { algorithm: "sha256"; digestHex: string };
  status: "active" | "revoked";
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  rotatedFromApiKeyId: ApiKeyId | null;
}

export interface ConsumerClientRecord {
  kind: "consumer-client";
  schemaVersion: 1;
  consumerClientId: ConsumerClientId;
  /**
   * Organization currently associated with this credential. Public product clients are managed
   * by the publisher.
   */
  organizationId?: OrganizationId;
  productId: ProductId;
  appName: string;
  appOrigin: string | null;
  /** Exact OAuth callback allowlist. Older clients fall back to appOrigin + the legacy callback. */
  redirectUris?: readonly string[];
  /** Resource audiences and permission scopes this client may request. */
  resourceUris?: readonly string[];
  oauthScopes?: readonly string[];
  sessionLifetimeMs: number;
  selfRegistrationEnabled: boolean;
  /** Explicit opt-in to deterministic personal project provisioning. */
  selfServiceProjectEnabled?: boolean;
  /** This client has security policy stored in the primary store. */
  securityPolicyManaged?: true;
  /** First policy installation is incomplete. Access fails closed until it is saved. */
  securityPolicyPending?: true;
  /** Hash of a high-entropy app credential. The plaintext secret is returned only once. */
  verifier: { algorithm: "sha256"; digestHex: string };
  status: "active" | "revoked";
  createdBySubjectId: SubjectId;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
}

/** Public OAuth clients registered through RFC 7591 dynamic client registration. */
export interface OAuthClientRegistrationRecord {
  kind: "oauth-client-registration";
  schemaVersion: 1;
  oauthClientId: ConsumerClientId;
  clientName: string;
  redirectUris: readonly string[];
  /** Optional scope ceiling declared during registration. */
  scopes?: readonly string[];
  createdAt: string;
  updatedAt: string;
  /** Last time this client completed an OAuth token exchange. */
  lastUsedAt?: string | null;
  /** Expiry timestamp for unused dynamically registered public clients. */
  expiresAt?: string | null;
  status: "active" | "revoked";
  revokedAt: string | null;
}

export interface SessionRecord {
  kind: "session";
  schemaVersion: 1;
  sessionId: SessionId;
  subjectId: SubjectId;
  /** Digest of the browser-held random session secret. */
  verifierDigestHex: string;
  authVersion: number;
  /** Time of the primary authentication, when the provider supplied a verified time. */
  authenticatedAt?: string;
  /** Present when this session was created for a consumer application. */
  applicationClientId?: string;
  /** OAuth client identity when a public client was dynamically registered. */
  oauthClientId?: string;
  /** Product audience for consumer application sessions. */
  productId?: ProductId;
  /** Product-local revocation version for consumer sessions. */
  productSessionVersion?: number;
  /** Time of the second factor check used when this session was issued. */
  mfaVerifiedAt?: string;
  /** OAuth resource audience and granted OAuth scopes, when issued for a protected resource. */
  resource?: string;
  oauthScopes?: readonly string[];
  oauthGrantScope?: string;
  createdAt: string;
  /** Recorded on first-party browser sessions to enforce idle timeout alongside absolute expiry. */
  lastActivityAt?: string;
  expiresAt: string;
  revokedAt: string | null;
}

export interface ConsumerAuthorizationCodeRecord {
  kind: "consumer-authorization-code";
  schemaVersion: 1;
  consumerAuthorizationCodeId: ConsumerAuthorizationCodeId;
  consumerClientId: ConsumerClientId;
  /** Present when an authorization code belongs to a dynamically registered public client. */
  oauthClientId?: ConsumerClientId;
  subjectId: SubjectId;
  authVersion: number;
  authenticatedAt?: string;
  productSessionVersion: number;
  mfaVerifiedAt?: string;
  /** Digest of the one-time authorization code; the code itself is never persisted. */
  codeDigestHex: string;
  codeChallenge: string;
  nonce: string | null;
  redirectUri: string;
  resource?: string;
  scope: string | null;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
}

export interface EmailActionRecord {
  kind: "email-action";
  schemaVersion: 1;
  actionId: EmailActionId;
  subjectId: SubjectId;
  purpose: "verify-email" | "recover-password";
  /** Digest of the one-time token. The token itself is never persisted. */
  verifierDigestHex: string;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
}

export type AuthRecord =
  | OrganizationRecord
  | OrganizationMembershipRecord
  | ProductRecord
  | OrganizationInvitationRecord
  | SubjectRecord
  | MembershipRecord
  | ServicePrincipalRecord
  | ApiKeyRecord
  | ConsumerClientRecord
  | OAuthClientRegistrationRecord
  | ConsumerAuthorizationCodeRecord
  | SessionRecord
  | EmailActionRecord;
export type AuthRecordKind = AuthRecord["kind"];
export type AuthRecordFor<Kind extends AuthRecordKind> = Extract<AuthRecord, { kind: Kind }>;

export function authRecordId(record: AuthRecord): string {
  switch (record.kind) {
    case "organization":
      return record.organizationId;
    case "organization-membership":
      return record.organizationMembershipId;
    case "product":
      return record.productRecordId;
    case "organization-invitation":
      return record.invitationId;
    case "subject":
      return record.subjectId;
    case "membership":
      return record.membershipId;
    case "service-principal":
      return record.servicePrincipalId;
    case "api-key":
      return record.apiKeyId;
    case "consumer-client":
      return record.consumerClientId;
    case "oauth-client-registration":
      return record.oauthClientId;
    case "consumer-authorization-code":
      return record.consumerAuthorizationCodeId;
    case "session":
      return record.sessionId;
    case "email-action":
      return record.actionId;
  }
}

export type AuthAggregate =
  | { kind: "organization"; id: OrganizationId }
  | { kind: "organization-membership"; id: OrganizationMembershipId }
  | { kind: "product"; id: ProductRecordId }
  | { kind: "organization-invitation"; id: InvitationId }
  | { kind: "subject"; id: SubjectId }
  | { kind: "membership"; id: MembershipId }
  | { kind: "service-principal"; id: ServicePrincipalId }
  | { kind: "api-key"; id: ApiKeyId }
  | { kind: "consumer-client"; id: ConsumerClientId }
  | { kind: "oauth-client-registration"; id: ConsumerClientId }
  | { kind: "consumer-authorization-code"; id: ConsumerAuthorizationCodeId }
  | { kind: "session"; id: SessionId }
  | { kind: "email-action"; id: EmailActionId }
  | { kind: "directory"; id: DirectoryId };

export type AuthActor =
  | { kind: "subject"; subjectId: SubjectId }
  | { kind: "service"; servicePrincipalId: ServicePrincipalId }
  | { kind: "system" };

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface AuthEvent {
  schemaVersion: 1;
  eventId: EventId;
  aggregate: AuthAggregate;
  aggregateVersion: number;
  occurredAt: string;
  actor: AuthActor;
  type: string;
  payload: { [key: string]: JsonValue };
}

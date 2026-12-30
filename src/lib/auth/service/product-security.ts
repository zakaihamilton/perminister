import "server-only";

import type { ProductRecord, SubjectId } from "../domain";
import { getClientSecurityPolicy, getMfaProof, isFreshMfa } from "../security/mfa";
import { store } from "./persistence";

/** Resolve policies from current publisher-owned clients, including after a transfer. */
async function productSecurityPolicies(productId: string, publisherId: string) {
  const clients = (await store().listRecords("consumer-client")).map(({ record }) => record).filter(
    (client) => client.status === "active" && client.productId === productId &&
      client.organizationId === publisherId && (client.securityPolicyManaged || client.securityPolicyPending),
  ).sort((a, b) => a.consumerClientId.localeCompare(b.consumerClientId));
  // A managed client must never silently fall back to the default policy when
  // the independent database or its policy row is missing.
  return Promise.all(clients.map(async (client) => ({
    clientId: client.consumerClientId,
    policy: await getClientSecurityPolicy(client.consumerClientId, true),
  })));
}

export async function getProductMfaRequirement(productId: string, publisherId: string) {
  const required = (await productSecurityPolicies(productId, publisherId)).filter(({ policy }) => policy.requireMfa);
  if (!required.length) return null;
  return {
    clientId: required[0].clientId,
    freshSeconds: Math.min(...required.map(({ policy }) => policy.freshSeconds)),
  };
}

export async function isProductSensitiveAction(product: ProductRecord, action: string) {
  let publisher = product;
  const reference = product.sharedProductRef;
  if (reference) {
    const source = await store().readProduct(reference.sourceOrganizationId, reference.sourceProductId);
    if (!source || source.productRecordId !== reference.sourceProductRecordId || source.sharedProductRef) {
      throw new Error("The product publisher is unavailable.");
    }
    publisher = source;
  }
  if (!publisher.hasManagedClientSecurityPolicy) return false;
  return (await productSecurityPolicies(publisher.productId, publisher.organizationId))
    .some(({ policy }) => policy.sensitiveActions.includes(action));
}

export async function getOrganizationProductMfaRequirement(organizationId: string, productId: string) {
  const product = await store().readProduct(organizationId, productId);
  if (!product) throw new Error("Product unavailable.");
  return getProductMfaRequirement(productId, product.sharedProductRef?.sourceOrganizationId ?? organizationId);
}

export async function assertProductEnrollmentAllowed(
  organizationId: string, productId: string, subjectId?: string, verifiedAt?: string | null,
): Promise<void> {
  const membership = subjectId
    ? await store().readOrganizationMembership(organizationId, subjectId as SubjectId, productId)
    : null;
  if (membership?.status === "active") return;
  const requirement = await getOrganizationProductMfaRequirement(organizationId, productId);
  if (requirement && !isFreshMfa(verifiedAt, requirement.freshSeconds)) {
    throw new Error("This product requires an invitation with fresh multifactor verification.");
  }
}

export class ProductMfaRequiredError extends Error {
  constructor(public readonly clientId: string) {
    super("Verify your identity before becoming the product owner.");
  }
}

export async function requireProductOwnerVerification(
  productId: string, publisherId: string, browserSessionId?: string,
): Promise<void> {
  const requirement = await getProductMfaRequirement(productId, publisherId);
  if (!requirement) return;
  const proof = browserSessionId ? await getMfaProof(browserSessionId, requirement.clientId) : null;
  if (!isFreshMfa(proof, requirement.freshSeconds)) throw new ProductMfaRequiredError(requirement.clientId);
}

import "server-only";

import { randomBytes } from "node:crypto";
import { assertOpaqueId, type SubjectId } from "../domain";
import { sameEmailIdentity } from "../email-identity";
import { authMutationQueue } from "../mutation-queue";
import { getClientSecurityPolicy } from "../security/mfa";
import { requireProductRoleUnlocked } from "./core";
import { createProductInvitation, revokeProductInvitation } from "./invitations";
import { resolveInvitationReferenceUnlocked } from "./invitation-preverification";
import { hashHex, equalHex } from "./passwords";
import { loadRecord, loadSubjectUnlocked, store } from "./persistence";

type InvitationRequest = {
  fingerprint: string;
  status: "pending" | "sent" | "failed";
  invitationId?: string;
};

type Completion = {
  clientId: string; productId: string; organizationId: string; subjectId: SubjectId;
  invitationId: string; uri: string; expiresAt: number; consumed: boolean;
};

export class InvitationRequestConflict extends Error {}

export async function createIntegrationInvitation(input: {
  actorId: SubjectId; clientId: string; productId: string; organizationId: string;
  requestId: string; email: string; role: "admin" | "member"; accessRoleId?: string; state?: string;
}, send: (email: string, token: string, productName: string, role: "admin" | "member") => Promise<void>) {
  const { actorId, clientId, productId, organizationId, requestId, email, role, accessRoleId, state } = input;
  assertOpaqueId(clientId);
  assertOpaqueId(requestId);
  const path = `invitation-requests/${clientId}-${requestId}.json`;
  const fingerprint = hashHex(JSON.stringify([actorId, organizationId, productId, email, role, accessRoleId ?? null, state ?? null]));
  const reservation = await authMutationQueue.run(async () => {
    const [product, client] = await Promise.all([
      store().readProduct(organizationId, productId), loadRecord("consumer-client", clientId),
    ]);
    const publisherId = product?.sharedProductRef?.sourceOrganizationId ?? product?.organizationId;
    if (!product || !publisherId || !client || client.record.status !== "active" ||
      client.record.productId !== productId || client.record.organizationId !== publisherId) {
      throw new Error("The application does not manage this product.");
    }
    const policy = await getClientSecurityPolicy(clientId, true);
    if (!policy.invitationApiEnabled || ((policy.invitationCallbackUri || policy.invitationVerificationUri) && !/^[A-Za-z0-9_-]{32,128}$/.test(state ?? ""))) {
      throw new Error("Invitation integration is not enabled or state is invalid.");
    }
    const actor = await requireProductRoleUnlocked(actorId, organizationId, productId, ["owner", "admin"]);
    if (role === "admin" && actor.role !== "owner") throw new Error("Only owners can invite administrators.");
    const previous = await store().readSecurityState<InvitationRequest>(path);
    if (previous) {
      if (previous.fingerprint !== fingerprint || previous.status !== "sent" || !previous.invitationId) {
        throw new InvitationRequestConflict("This request is pending, failed or has different parameters.");
      }
      return { previous, callback: undefined };
    }
    await store().writeSecurityState(path, { fingerprint, status: "pending" } satisfies InvitationRequest);
    return { previous: null, callback: policy.invitationCallbackUri || policy.invitationVerificationUri
      ? { clientId, uri: policy.invitationCallbackUri, verificationUri: policy.invitationVerificationUri, state: state! } : undefined };
  });
  if (reservation.previous) return { status: "invited" as const, invitationId: reservation.previous.invitationId! };

  let invitationId: string | undefined;
  try {
    const created = await createProductInvitation(actorId, organizationId, productId, email, role, accessRoleId, reservation.callback);
    invitationId = created.invitation.invitationId;
    await send(created.invitation.email, created.token, created.productName, role);
    await authMutationQueue.run(() => store().writeSecurityState(path, { fingerprint, status: "sent", invitationId } satisfies InvitationRequest));
    return { status: "invited" as const, invitationId };
  } catch (error) {
    // Delivery may have succeeded before a timeout. Revocation makes any delivered link unusable.
    if (invitationId) {
      try { await revokeProductInvitation(actorId, organizationId, productId, invitationId); }
      catch { throw new InvitationRequestConflict("Invitation delivery requires operator reconciliation."); }
    }
    await authMutationQueue.run(() => store().writeSecurityState(path, { fingerprint, status: "failed", invitationId } satisfies InvitationRequest));
    throw error;
  }
}

/** Called only after the normal invitation acceptance transaction succeeds. */
export async function invitationCompletionRedirect(token: string, subjectId: SubjectId): Promise<string | null> {
  return authMutationQueue.run(async () => {
    const reference = await resolveInvitationReferenceUnlocked(subjectId, token, true);
    if (!reference) return null;
    const invitation = (await loadRecord("organization-invitation", reference.invitationId))?.record;
    const subject = await loadSubjectUnlocked(subjectId);
    const callback = invitation?.completion;
    if (!invitation?.consumedAt || !invitation.productId || !callback?.uri || !subject?.primaryEmail ||
      !sameEmailIdentity(subject.primaryEmail, invitation.email) ||
      (!reference.ticketPath && !equalHex(invitation.verifierDigestHex, hashHex(token)))) return null;
    const client = (await loadRecord("consumer-client", callback.clientId))?.record;
    if (!client || client.status !== "active" || client.productId !== invitation.productId) return null;
    const policy = await getClientSecurityPolicy(callback.clientId, true);
    if (!policy.invitationApiEnabled || policy.invitationCallbackUri !== callback.uri) return null;
    const membership = await store().readOrganizationMembership(invitation.organizationId, subjectId, invitation.productId);
    if (membership?.status !== "active") return null;
    const code = randomBytes(32).toString("base64url");
    const completion: Completion = {
      clientId: callback.clientId, productId: invitation.productId, organizationId: invitation.organizationId,
      subjectId, invitationId: invitation.invitationId, uri: callback.uri, expiresAt: Date.now() + 5 * 60_000, consumed: false,
    };
    await store().writeSecurityState(`invitation-completions/${hashHex(code)}.json`, completion);
    const destination = new URL(callback.uri);
    destination.searchParams.set("code", code);
    destination.searchParams.set("state", callback.state);
    return destination.toString();
  });
}

export async function redeemInvitationCompletion(clientId: string, productId: string, code: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(code)) return null;
  return authMutationQueue.run(async () => {
    const path = `invitation-completions/${hashHex(code)}.json`;
    const completion = await store().readSecurityState<Completion>(path);
    if (!completion || completion.clientId !== clientId || completion.productId !== productId ||
      completion.consumed || completion.expiresAt <= Date.now()) return null;
    const policy = await getClientSecurityPolicy(clientId, true);
    const membership = await store().readOrganizationMembership(completion.organizationId, completion.subjectId, productId);
    const subject = await loadSubjectUnlocked(completion.subjectId);
    const invitation = (await loadRecord("organization-invitation", completion.invitationId))?.record;
    if (!policy.invitationApiEnabled || policy.invitationCallbackUri !== completion.uri || membership?.status !== "active" ||
      subject?.status !== "active" || !invitation?.consumedAt || invitation.revokedAt ||
      invitation.invitationId !== completion.invitationId || invitation.organizationId !== completion.organizationId ||
      invitation.productId !== productId || invitation.completion?.clientId !== clientId ||
      invitation.completion.uri !== completion.uri) return null;
    const accessRoleIds = [...new Set((membership.permissionGrants ?? []).flatMap((grant) =>
      grant.status === "active" && grant.scope.kind === "product" &&
      grant.scope.organizationId === completion.organizationId && grant.scope.productId === productId && grant.accessRole?.id
        ? [grant.accessRole.id] : []))];
    // Consume before returning any identity information.
    await store().writeSecurityState(path, { ...completion, consumed: true });
    return { subjectId: completion.subjectId, organizationId: completion.organizationId, productId,
      invitationId: completion.invitationId, role: membership.role, accessRoleIds };
  });
}

export async function tryInvitationCompletionRedirect(token: string, subjectId: SubjectId): Promise<string | null> {
  try { return await invitationCompletionRedirect(token, subjectId); }
  catch {
    // Membership has already been committed. The user can still open the product normally.
    return null;
  }
}

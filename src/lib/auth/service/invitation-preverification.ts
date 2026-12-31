import "server-only";

import { randomBytes } from "node:crypto";
import { type OrganizationInvitationRecord, type SubjectId, assertOpaqueId } from "../domain";
import { sameEmailIdentity } from "../email-identity";
import { authMutationQueue } from "../mutation-queue";
import { getClientSecurityPolicy } from "../security/mfa";
import { equalHex, hashHex } from "./passwords";
import { loadRecord, loadSubjectUnlocked, store } from "./persistence";

type Verification = {
  invitationId: string; clientId: string; productId: string; organizationId: string;
  subjectId: SubjectId; uri: string; expiresAt: number; consumed: boolean;
};

function originalId(token: string): string | null {
  const match = /^([0-9a-f-]{36})\.[A-Za-z0-9_-]{43}$/i.exec(token);
  if (!match) return null;
  try { assertOpaqueId(match[1]); } catch { return null; }
  return match[1];
}

function ticketPath(kind: "checks" | "tickets", token: string) {
  return `invitation-${kind}/${hashHex(token)}.json`;
}

/** Resolve the only external origin this invitation form may redirect to. Reads only. */
export async function invitationFormActionOrigin(token: string): Promise<string | null> {
  const id = originalId(token);
  let invitation: OrganizationInvitationRecord | null = null;
  if (id) {
    invitation = (await loadRecord("organization-invitation", id))?.record ?? null;
    if (!invitation || !equalHex(invitation.verifierDigestHex, hashHex(token))) return null;
  } else {
    if (!/^iv\.[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const ticket = await store().readSecurityState<Verification>(ticketPath("tickets", token));
    if (!ticket) return null;
    invitation = (await validVerification(ticket, ticket.subjectId))?.record ?? null;
  }
  if (!invitation?.productId || !invitation.completion || invitation.consumedAt || invitation.revokedAt ||
    !(Date.parse(invitation.expiresAt) > Date.now())) return null;
  const { clientId, uri, verificationUri } = invitation.completion;
  const [client, policy] = await Promise.all([
    loadRecord("consumer-client", clientId), getClientSecurityPolicy(clientId, true),
  ]);
  if (client?.record.status !== "active" || client.record.productId !== invitation.productId ||
    !policy.invitationApiEnabled || policy.invitationCallbackUri !== uri ||
    policy.invitationVerificationUri !== verificationUri) return null;
  const destination = id && verificationUri ? verificationUri : uri;
  if (!destination) return null;
  const origin = new URL(destination).origin;
  // CSP source expressions must never contain wildcards, whitespace or directive separators.
  return /^https?:\/\/(?:[a-z0-9.-]+|\[[0-9a-f:]+\])(?::\d{1,5})?$/i.test(origin) ? origin : null;
}

async function validVerification(value: Verification, subjectId?: SubjectId, allowAccepted = false) {
  if ((!allowAccepted && value.consumed) || value.expiresAt <= Date.now() || (subjectId && value.subjectId !== subjectId)) return null;
  const [invitation, subject, client, policy] = await Promise.all([
    loadRecord("organization-invitation", value.invitationId), loadSubjectUnlocked(value.subjectId),
    loadRecord("consumer-client", value.clientId), getClientSecurityPolicy(value.clientId, true),
  ]);
  const record = invitation?.record;
  if (!record || (allowAccepted ? !record.consumedAt || !value.consumed : !!record.consumedAt) || record.revokedAt || Date.parse(record.expiresAt) <= Date.now() ||
    record.productId !== value.productId || record.organizationId !== value.organizationId ||
    record.completion?.clientId !== value.clientId || record.completion.verificationUri !== value.uri ||
    client?.record.status !== "active" || client.record.productId !== value.productId ||
    !policy.invitationApiEnabled || policy.invitationVerificationUri !== value.uri ||
    subject?.status !== "active" || !subject.primaryEmail || !sameEmailIdentity(subject.primaryEmail, record.email)) return null;
  return { record, email: subject.primaryEmail };
}

/** Redirect an authenticated invitee to the product without granting membership. */
export async function beginInvitationPreverification(token: string, subjectId: SubjectId): Promise<string | null> {
  const id = originalId(token);
  if (!id) return null;
  return authMutationQueue.run(async () => {
    const record = (await loadRecord("organization-invitation", id))?.record;
    const callback = record?.completion;
    if (!record?.productId || !callback?.verificationUri) return null;
    if (!equalHex(record.verifierDigestHex, hashHex(token))) throw new Error("Invalid invitation.");
    const value: Verification = {
      invitationId: id, clientId: callback.clientId, productId: record.productId,
      organizationId: record.organizationId, subjectId, uri: callback.verificationUri,
      expiresAt: Date.now() + 5 * 60_000, consumed: false,
    };
    if (!(await validVerification(value, subjectId))) throw new Error("Invalid invitation.");
    const code = randomBytes(32).toString("base64url");
    await store().writeSecurityState(ticketPath("checks", code), value);
    const destination = new URL(callback.verificationUri);
    destination.searchParams.set("code", code);
    destination.searchParams.set("state", callback.state);
    return destination.toString();
  });
}

/** The confidential product inspects the identity, then approves after its own verification. */
export async function exchangeInvitationPreverification(clientId: string, productId: string, code: string, approve: boolean) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(code)) return null;
  return authMutationQueue.run(async () => {
    const path = ticketPath("checks", code);
    const value = await store().readSecurityState<Verification>(path);
    if (!value || value.clientId !== clientId || value.productId !== productId) return null;
    const valid = await validVerification(value);
    if (!valid) return null;
    if (!approve) return { kind: "identity" as const, subjectId: value.subjectId, email: valid.email,
      organizationId: value.organizationId, invitationId: value.invitationId };
    await store().writeSecurityState(path, { ...value, consumed: true });
    const ticket = `iv.${randomBytes(32).toString("base64url")}`;
    await store().writeSecurityState(ticketPath("tickets", ticket), { ...value, expiresAt: Date.now() + 5 * 60_000 });
    return { kind: "approved" as const, ticket };
  });
}

/** Resolve a reference while holding the authentication queue. The caller validates the invitation. */
export async function resolveInvitationReferenceUnlocked(subjectId: SubjectId, token: string, allowConsumed = false) {
  const id = originalId(token);
  if (id) return { invitationId: id, ticketPath: undefined };
  if (!/^iv\.[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const path = ticketPath("tickets", token);
  const value = await store().readSecurityState<Verification>(path);
  if (!value || value.subjectId !== subjectId || value.expiresAt <= Date.now()) return null;
  const valid = await validVerification(value, subjectId, allowConsumed);
  if (!valid) return null;
  return { invitationId: value.invitationId, ticketPath: path, value };
}

export async function consumeInvitationTicketUnlocked(reference: Awaited<ReturnType<typeof resolveInvitationReferenceUnlocked>>) {
  if (reference?.ticketPath && "value" in reference && reference.value) {
    await store().writeSecurityState(reference.ticketPath, { ...reference.value, consumed: true });
  }
}

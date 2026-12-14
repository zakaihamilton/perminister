import "server-only";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  clearSessionCookie,
  deleteAccountForAdministrator,
  getCurrentSession,
  issueEmailAction,
  markAccountEmailVerifiedForAdministrator,
  retireLegacyAccess,
  revokeExpiredOAuthClientRegistrationsForAdministrator,
  revokeOAuthClientRegistrationForAdministrator,
  revokeSession,
  updateAccountDetailsForAdministrator,
  updateAccountProfile,
  updateAccountStatus,
} from "@/lib/auth/service";
import {
  browserOriginFromHeaders,
  isMailDeliveryConfigured,
  sendVerificationEmail,
} from "@/lib/auth/mail";
import { assertOpaqueId, type SubjectId } from "@/lib/auth/domain";
import { operationsHref } from "@/lib/operations-navigation";
import {
  dashboardReturnTo,
  firstValue,
  requireOperationsAdministratorContext,
} from "./shared";

export async function updateAccountProfileAction(formData: FormData): Promise<void> {
  const current = await getCurrentSession();
  if (!current) redirect("/login");
  const returnTo = dashboardReturnTo(formData);
  try {
    await updateAccountProfile(current.subject.subjectId, {
      firstName: firstValue(formData, "firstName"),
      lastName: firstValue(formData, "lastName"),
    });
  } catch {
    redirect(`${returnTo}?error=profile`);
  }
  redirect(`${returnTo}?notice=profile-saved`);
}

export async function retireLegacyAccessAction(formData: FormData): Promise<void> {
  const { current, organizationId: operationsOrganizationId } =
    await requireOperationsAdministratorContext(formData);
  let retired: { grants: number; keys: number };
  try {
    retired = await retireLegacyAccess(current.subject.subjectId);
  } catch {
    redirect(
      operationsHref(
        "/dashboard/operations/legacy-access?error=migration",
        operationsOrganizationId,
      ),
    );
  }
  revalidatePath("/dashboard/operations/legacy-access");
  redirect(
    operationsHref(
      `/dashboard/operations/legacy-access?retired=${retired.grants},${retired.keys}`,
      operationsOrganizationId,
    ),
  );
}

export async function updateAccountDetailsAction(formData: FormData): Promise<void> {
  const { current, organizationId: operationsOrganizationId } =
    await requireOperationsAdministratorContext(formData, "/dashboard?notice=admin-required");
  const subjectId = firstValue(formData, "subjectId");
  let result: Awaited<ReturnType<typeof updateAccountDetailsForAdministrator>>;
  try {
    result = await updateAccountDetailsForAdministrator(current.subject.subjectId, subjectId, {
      firstName: firstValue(formData, "firstName"),
      lastName: firstValue(formData, "lastName"),
      email: firstValue(formData, "primaryEmail"),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const errorCode = message.startsWith("An account with this email address already exists.")
      ? "account-details-email-in-use"
      : message.startsWith("Enter a valid email address.") ||
          message.startsWith("First name must") ||
          message.startsWith("Last name must")
        ? "account-details-invalid"
        : message.startsWith("Add the new administrator address")
          ? "account-details-admin-email-managed"
          : "account-details-update-failed";
    redirect(
      operationsHref(
        `/dashboard/operations/accounts?error=${errorCode}`,
        operationsOrganizationId,
      ),
    );
  }

  revalidatePath("/dashboard/operations/accounts");
  revalidatePath(
    `/dashboard/operations/accounts/${encodeURIComponent(result.subjectId)}/edit`,
  );
  const accountsPath = "/dashboard/operations/accounts";
  if (result.emailChanged && isMailDeliveryConfigured()) {
    let verificationSent = false;
    let verificationFailed = false;
    try {
      const verification = await issueEmailAction(result.subjectId, "verify-email");
      if (verification) {
        const origin = browserOriginFromHeaders(await headers());
        await sendVerificationEmail(verification.email, verification.token, { origin });
        verificationSent = true;
      }
    } catch {
      verificationFailed = true;
    }
    if (verificationFailed) {
      redirect(
        operationsHref(
          `${accountsPath}?notice=account-email-verification-failed`,
          operationsOrganizationId,
        ),
      );
    }
    if (verificationSent) {
      redirect(
        operationsHref(
          `${accountsPath}?notice=account-email-verification-sent`,
          operationsOrganizationId,
        ),
      );
    }
  }
  if (result.emailChanged && !isMailDeliveryConfigured()) {
    redirect(
      operationsHref(
        `${accountsPath}?notice=account-email-verification-needed`,
        operationsOrganizationId,
      ),
    );
  }
  redirect(
    operationsHref(`${accountsPath}?notice=account-details-updated`, operationsOrganizationId),
  );
}

export async function markAccountEmailVerifiedAction(formData: FormData): Promise<void> {
  const { current, organizationId: operationsOrganizationId } =
    await requireOperationsAdministratorContext(formData, "/dashboard?notice=admin-required");
  const subjectId = firstValue(formData, "subjectId");
  try {
    await markAccountEmailVerifiedForAdministrator(current.subject.subjectId, subjectId);
  } catch {
    redirect(
      operationsHref(
        "/dashboard/operations/accounts?error=account-email-verification-failed",
        operationsOrganizationId,
      ),
    );
  }
  revalidatePath("/dashboard/operations/accounts");
  revalidatePath(
    `/dashboard/operations/accounts/${encodeURIComponent(subjectId)}/edit`,
  );
  redirect(
    operationsHref(
      "/dashboard/operations/accounts?notice=account-email-verified",
      operationsOrganizationId,
    ),
  );
}

export async function resendAccountEmailVerificationAction(formData: FormData): Promise<void> {
  const { organizationId: operationsOrganizationId } =
    await requireOperationsAdministratorContext(formData, "/dashboard?notice=admin-required");
  const subjectId = firstValue(formData, "subjectId");
  const accountsPath = "/dashboard/operations/accounts";

  if (!isMailDeliveryConfigured()) {
    redirect(
      operationsHref(
        `${accountsPath}?error=account-email-verification-mail-not-configured`,
        operationsOrganizationId,
      ),
    );
  }

  let verification: { email: string; token: string } | null = null;
  try {
    assertOpaqueId(subjectId);
    verification = await issueEmailAction(subjectId as SubjectId, "verify-email");
  } catch {
    redirect(
      operationsHref(
        `${accountsPath}?error=account-email-verification-issue-failed`,
        operationsOrganizationId,
      ),
    );
  }
  if (!verification) {
    redirect(
      operationsHref(
        `${accountsPath}?error=account-email-verification-unavailable`,
        operationsOrganizationId,
      ),
    );
  }

  try {
    const origin = browserOriginFromHeaders(await headers());
    await sendVerificationEmail(verification.email, verification.token, { origin });
  } catch {
    redirect(
      operationsHref(
        `${accountsPath}?error=account-email-verification-delivery-failed`,
        operationsOrganizationId,
      ),
    );
  }

  revalidatePath(accountsPath);
  revalidatePath(
    `/dashboard/operations/accounts/${encodeURIComponent(subjectId)}/edit`,
  );
  redirect(
    operationsHref(
      `${accountsPath}?notice=account-email-verification-resent`,
      operationsOrganizationId,
    ),
  );
}

export async function updateAccountStatusAction(formData: FormData): Promise<void> {
  const { current, organizationId: operationsOrganizationId } =
    await requireOperationsAdministratorContext(formData, "/dashboard?notice=admin-required");
  const status = firstValue(formData, "status");
  if (status !== "active" && status !== "disabled")
    redirect(
      operationsHref(
        "/dashboard/operations/accounts?error=account-update-failed",
        operationsOrganizationId,
      ),
    );
  try {
    await updateAccountStatus(current.subject.subjectId, firstValue(formData, "subjectId"), status);
  } catch {
    redirect(
      operationsHref(
        "/dashboard/operations/accounts?error=account-update-failed",
        operationsOrganizationId,
      ),
    );
  }
  revalidatePath("/dashboard/operations/accounts");
  redirect(
    operationsHref("/dashboard/operations/accounts?notice=account-updated", operationsOrganizationId),
  );
}

export async function deleteAccountAction(formData: FormData): Promise<void> {
  const { current, organizationId: operationsOrganizationId } =
    await requireOperationsAdministratorContext(formData, "/dashboard?notice=admin-required");
  try {
    await deleteAccountForAdministrator(
      current.subject.subjectId,
      firstValue(formData, "subjectId"),
    );
  } catch (error) {
    const errorCode =
      error instanceof Error && error.message.startsWith("Transfer organization and product")
        ? "account-delete-owner"
        : "account-delete-failed";
    redirect(
      operationsHref(
        `/dashboard/operations/accounts?error=${errorCode}`,
        operationsOrganizationId,
      ),
    );
  }
  revalidatePath("/dashboard/operations/accounts");
  redirect(
    operationsHref("/dashboard/operations/accounts?notice=account-deleted", operationsOrganizationId),
  );
}

export async function revokeSessionAction(formData: FormData): Promise<void> {
  const current = await getCurrentSession();
  if (!current) redirect("/login");
  try {
    const sessionId = firstValue(formData, "sessionId");
    await revokeSession(sessionId, current.subject.subjectId);
    if (sessionId === current.session.sessionId) await clearSessionCookie();
  } catch {
    redirect(`${dashboardReturnTo(formData)}?notice=session-revoke-failed`);
  }
  redirect(`${dashboardReturnTo(formData)}?notice=session-revoked`);
}

export async function revokeOAuthClientRegistrationAction(formData: FormData): Promise<void> {
  const { current, organizationId } = await requireOperationsAdministratorContext(formData);
  const oauthClientId = firstValue(formData, "oauthClientId");
  try {
    await revokeOAuthClientRegistrationForAdministrator(current.subject.subjectId, oauthClientId);
  } catch {
    redirect(
      operationsHref(
        "/dashboard/operations/oauth-clients?error=oauth-client-revoke-failed",
        organizationId,
      ),
    );
  }
  revalidatePath("/dashboard/operations/oauth-clients");
  redirect(
    operationsHref(
      "/dashboard/operations/oauth-clients?notice=oauth-client-revoked",
      organizationId,
    ),
  );
}

export async function pruneExpiredOAuthClientRegistrationsAction(
  formData: FormData,
): Promise<void> {
  const { current, organizationId } = await requireOperationsAdministratorContext(formData);
  let revokedCount = 0;
  try {
    const result = await revokeExpiredOAuthClientRegistrationsForAdministrator(
      current.subject.subjectId,
    );
    revokedCount = result.revokedCount;
  } catch {
    redirect(
      operationsHref(
        "/dashboard/operations/oauth-clients?error=oauth-client-prune-failed",
        organizationId,
      ),
    );
  }
  revalidatePath("/dashboard/operations/oauth-clients");
  redirect(
    operationsHref(
      `/dashboard/operations/oauth-clients?pruned=${revokedCount}`,
      organizationId,
    ),
  );
}

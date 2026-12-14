import { DashboardNotice } from "@/components/dashboard-shell";
import type { OperationsQuery } from "./operations-types";

const productTransferErrors = new Set([
  "Only a public publisher product can be transferred.",
  "Choose a different destination organization.",
  "Choose an approved destination organization.",
  "The destination already has a product with this product ID.",
  "This product has an incomplete transfer. Resume it at its existing destination first.",
  "The previous transfer cannot be resumed safely.",
]);

export function OperationsFeedback({ query }: { query: OperationsQuery }) {
  return (
    <>
      {query.error === "migration" ? (
        <DashboardNotice
          message="Older access could not be removed. Check storage and try again."
          kind="error"
        />
      ) : null}
      {query.retired ? (
        <DashboardNotice
          message={`Older access removed: disabled ${query.retired.split(",")[0]} permissions and revoked ${query.retired.split(",")[1] ?? 0} API keys not linked to an organization.`}
          kind="success"
        />
      ) : null}
      {query.notice === "account-updated" ? (
        <DashboardNotice message="Account status updated." kind="success" />
      ) : null}
      {query.notice === "account-email-verified" ? (
        <DashboardNotice
          message="Email address marked verified by a platform administrator."
          kind="success"
        />
      ) : null}
      {query.error === "account-email-verification-failed" ? (
        <DashboardNotice
          message="That email address could not be marked verified. Check the account and try again."
          kind="error"
        />
      ) : null}
      {query.notice === "account-details-updated" ? (
        <DashboardNotice message="Account details updated." kind="success" />
      ) : null}
      {query.notice === "account-email-verification-resent" ? (
        <DashboardNotice
          message="A verification email was sent to the account’s primary email address."
          kind="success"
        />
      ) : null}
      {query.error === "account-email-verification-mail-not-configured" ? (
        <DashboardNotice
          message="Email delivery is not configured, so no verification email was sent."
          kind="error"
        />
      ) : null}
      {query.error === "account-email-verification-issue-failed" ? (
        <DashboardNotice
          message="A verification link could not be created. Check the account and try again."
          kind="error"
        />
      ) : null}
      {query.error === "account-email-verification-unavailable" ? (
        <DashboardNotice
          message="A verification email can be sent only for an active account with an unverified email address."
          kind="error"
        />
      ) : null}
      {query.error === "account-email-verification-delivery-failed" ? (
        <DashboardNotice
          message="The verification email could not be sent. Check email delivery and try again."
          kind="error"
        />
      ) : null}
      {query.notice === "account-email-verification-sent" ? (
        <DashboardNotice
          message="Account email updated. A verification link was sent to the new address."
          kind="success"
        />
      ) : null}
      {query.notice === "account-email-verification-needed" ? (
        <DashboardNotice
          message="Account email updated, but email delivery is not configured. Configure mail delivery and send a verification link before the new address can be used for verified account access."
          kind="error"
        />
      ) : null}
      {query.notice === "account-email-verification-failed" ? (
        <DashboardNotice
          message="Account email updated, but we could not send its verification link. Try again from the account profile."
          kind="error"
        />
      ) : null}
      {query.notice === "account-deleted" ? (
        <DashboardNotice message="Account deleted." kind="success" />
      ) : null}
      {query.error === "account-update-failed" ? (
        <DashboardNotice message="Account status could not be updated." kind="error" />
      ) : null}
      {query.error === "account-details-email-in-use" ? (
        <DashboardNotice
          message="That email address is already assigned to another account."
          kind="error"
        />
      ) : null}
      {query.error === "account-details-invalid" ? (
        <DashboardNotice
          message="Enter a valid email address and names of no more than 80 characters."
          kind="error"
        />
      ) : null}
      {query.error === "account-details-admin-email-managed" ? (
        <DashboardNotice
          message="Add the new platform administrator address to PERMINISTER_ADMIN_EMAILS before changing this account’s email."
          kind="error"
        />
      ) : null}
      {query.error === "account-details-update-failed" ? (
        <DashboardNotice
          message="Account details could not be updated. Check storage and retry."
          kind="error"
        />
      ) : null}
      {query.error === "account-delete-owner" ? (
        <DashboardNotice
          message="Transfer this account’s organization and product ownership to another active owner before deleting it."
          kind="error"
        />
      ) : null}
      {query.error === "account-delete-failed" ? (
        <DashboardNotice
          message="Account could not be deleted. Check storage and retry."
          kind="error"
        />
      ) : null}
      {query.error === "organization-review" ? (
        <DashboardNotice
          message="That organization request could not be reviewed. It may already have a decision."
          kind="error"
        />
      ) : null}
      {query.notice === "organization-approved" ? (
        <DashboardNotice message="Organization approved." kind="success" />
      ) : null}
      {query.notice === "organization-rejected" ? (
        <DashboardNotice message="Organization request rejected." kind="success" />
      ) : null}
      {query.notice === "product-transferred" ? (
        <DashboardNotice
          message="Shared product transferred to its new publisher."
          kind="success"
        />
      ) : null}
      {query.notice === "oauth-client-revoked" ? (
        <DashboardNotice message="Registered OAuth client revoked." kind="success" />
      ) : null}
      {query.pruned ? (
        <DashboardNotice
          message={`Revoked ${query.pruned} expired dynamic OAuth client registration${query.pruned === "1" ? "" : "s"}.`}
          kind="success"
        />
      ) : null}
      {query.error === "oauth-client-revoke-failed" ? (
        <DashboardNotice
          message="The registered OAuth client could not be revoked. Check storage and try again."
          kind="error"
        />
      ) : null}
      {query.error === "oauth-client-prune-failed" ? (
        <DashboardNotice
          message="Expired OAuth clients could not be revoked. Check storage and try again."
          kind="error"
        />
      ) : null}
      {query.error === "product-transfer" ? (
        <DashboardNotice
          message={
            query.reason && productTransferErrors.has(query.reason)
              ? query.reason === "Only a public publisher product can be transferred."
                ? "Only a shared product can be transferred."
                : query.reason
              : "Could not transfer the shared product to a new publisher."
          }
          kind="error"
        />
      ) : null}
    </>
  );
}

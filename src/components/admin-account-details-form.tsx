import Link from "next/link";
import type { PublicAccount } from "@/lib/auth/service";
import { operationsHref } from "@/lib/operations-navigation";

export function AdminAccountDetailsForm({
  account,
  operationsOrganizationId,
}: {
  account: PublicAccount;
  operationsOrganizationId?: string;
}) {
  const accountsHref = operationsHref(
    "/dashboard/operations/accounts",
    operationsOrganizationId,
  );

  return (
    <section className="dashboard-card admin-account-details-card">
      <div className="dashboard-card-heading">
        <div>
          <h2>Personal details</h2>
          <p>Update the name and email used across this account and its memberships.</p>
        </div>
      </div>
      <dl className="profile-details">
        <div>
          <dt>Account status</dt>
          <dd>{account.status === "active" ? "Active" : "Disabled"}</dd>
        </div>
        <div>
          <dt>Email verification</dt>
          <dd>{account.emailVerified ? "Verified" : "Not verified"}</dd>
        </div>
        <div>
          <dt>Account created</dt>
          <dd>{new Date(account.createdAt).toLocaleDateString()}</dd>
        </div>
      </dl>
      {!account.emailVerified && account.email ? (
        <div>
          <p className="form-hint admin-account-details-note">
            A platform administrator can confirm this address manually. No email link is sent.
          </p>
          <form action="/actions/markAccountEmailVerifiedAction" method="post">
            <input type="hidden" name="subjectId" value={account.subjectId} />
            {operationsOrganizationId ? (
              <input
                type="hidden"
                name="operationsOrganizationId"
                value={operationsOrganizationId}
              />
            ) : null}
            <button className="button button-secondary" type="submit">
              Mark email verified
            </button>
          </form>
        </div>
      ) : null}
      <form
        action="/actions/updateAccountDetailsAction"
        method="post"
        className="auth-form admin-account-details-form"
      >
        <input type="hidden" name="subjectId" value={account.subjectId} />
        {operationsOrganizationId ? (
          <input
            type="hidden"
            name="operationsOrganizationId"
            value={operationsOrganizationId}
          />
        ) : null}
        <label>
          First name
          <input
            autoComplete="given-name"
            maxLength={80}
            name="firstName"
            type="text"
            defaultValue={account.firstName ?? ""}
          />
        </label>
        <label>
          Last name
          <input
            autoComplete="family-name"
            maxLength={80}
            name="lastName"
            type="text"
            defaultValue={account.lastName ?? ""}
          />
        </label>
        <div className="admin-account-details-email-row">
          <label className="admin-account-details-email">
            Primary email
            <input
              autoComplete="email"
              maxLength={254}
              name="primaryEmail"
              type="email"
              required={account.email !== null}
              defaultValue={account.email ?? ""}
            />
          </label>
          {!account.emailVerified && account.email ? (
            <>
              <button
                className="button button-secondary"
                formAction="/actions/markAccountEmailVerifiedAction"
                formNoValidate
                type="submit"
              >
                Mark email verified
              </button>
              <button
                className="button button-secondary"
                formAction="/actions/resendAccountEmailVerificationAction"
                formNoValidate
                type="submit"
              >
                Resend verification email
              </button>
            </>
          ) : null}
        </div>
        {!account.emailVerified && account.email ? (
          <p className="form-hint admin-account-details-note admin-account-verification-note">
            Marking the address verified sends no email. Resending sends a link to the address currently on the account.
          </p>
        ) : null}
        <p className="form-hint admin-account-details-note">
          Changing the email signs out this account and requires email verification before the new
          address can be used for verified account access.
        </p>
        {account.administrator ? (
          <p className="form-hint admin-account-details-note">
            To change a platform administrator’s email, add the new address to
            PERMINISTER_ADMIN_EMAILS first. Administrator access resumes after verification.
          </p>
        ) : null}
        <div className="admin-account-details-form-actions">
          <Link className="button button-secondary" href={accountsHref}>
            Cancel
          </Link>
          <button className="button button-primary" type="submit">
            Save details
          </button>
        </div>
      </form>
    </section>
  );
}

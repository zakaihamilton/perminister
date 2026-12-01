"use client";

import { AlertDialog } from "panel-frame-ui";
import { useModalDialog } from "@/components/use-modal-dialog";

export function AdminAccountActions({
  subjectId,
  email,
  firstName,
  lastName,
  status,
  administrator,
  operationsOrganizationId,
}: {
  subjectId: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  status: "active" | "disabled";
  administrator: boolean;
  operationsOrganizationId?: string;
}) {
  const { isOpen, openDialog, closeDialog } = useModalDialog();

  return (
    <div className="admin-account-actions">
      <details className="admin-account-edit">
        <summary className="button button-secondary">Edit details</summary>
        <form
          action="/actions/updateAccountDetailsAction"
          method="post"
          className="auth-form admin-account-edit-form"
        >
          <input type="hidden" name="subjectId" value={subjectId} />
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
              defaultValue={firstName ?? ""}
            />
          </label>
          <label>
            Last name
            <input
              autoComplete="family-name"
              maxLength={80}
              name="lastName"
              type="text"
              defaultValue={lastName ?? ""}
            />
          </label>
          <label className="admin-account-edit-email">
            Primary email
            <input
              autoComplete="email"
              maxLength={254}
              name="primaryEmail"
              type="email"
              required={email !== null}
              defaultValue={email ?? ""}
            />
          </label>
          <p className="form-hint admin-account-edit-note">
            Changing the email signs out this account and requires email verification before the
            new address can be used for verified account access.
          </p>
          {administrator ? (
            <p className="form-hint admin-account-edit-note">
              To change a platform administrator’s email, add the new address to
              PERMINISTER_ADMIN_EMAILS first. Administrator access resumes after verification.
            </p>
          ) : null}
          <button className="button button-primary" type="submit">
            Save details
          </button>
        </form>
      </details>
      {administrator ? (
        <span className="record-badge active">Platform administrator</span>
      ) : (
        <>
          <form action="/actions/updateAccountStatusAction" method="post">
            <input type="hidden" name="subjectId" value={subjectId} />
            {operationsOrganizationId ? (
              <input
                type="hidden"
                name="operationsOrganizationId"
                value={operationsOrganizationId}
              />
            ) : null}
            <input
              type="hidden"
              name="status"
              value={status === "active" ? "disabled" : "active"}
            />
            <button className="button button-secondary" type="submit">
              {status === "active" ? "Disable account" : "Enable account"}
            </button>
          </form>
          {status === "disabled" ? (
            <>
              <button className="button button-danger" type="button" onClick={openDialog}>
                Delete account
              </button>
              <AlertDialog
                description={
                  "This permanently removes the account’s personal details and sign-in access. Its organization and product memberships will be removed, and its API keys will be revoked. Activity history remains available. Transfer ownership first if this is the only active owner of an organization or product."
                }
                onOpenChange={(open) => {
                  if (!open) closeDialog();
                }}
                open={isOpen}
                title={`Delete ${email ?? "this account"}?`}
              >
                <div className="product-privacy-dialog-actions">
                  <button className="button button-secondary" type="button" onClick={closeDialog}>
                    Cancel
                  </button>
                  <form action="/actions/deleteAccountAction" method="post">
                    <input type="hidden" name="subjectId" value={subjectId} />
                    {operationsOrganizationId ? (
                      <input
                        type="hidden"
                        name="operationsOrganizationId"
                        value={operationsOrganizationId}
                      />
                    ) : null}
                    <button className="button button-danger" type="submit">
                      Permanently delete account
                    </button>
                  </form>
                </div>
              </AlertDialog>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

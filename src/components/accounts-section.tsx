import { AdminAccountActions } from "@/components/admin-account-actions";
import { operationsHref } from "@/lib/operations-navigation";
import type { PublicAccount } from "@/lib/auth/service";

export function AccountsSection({
  accounts,
  operationsOrganizationId,
}: {
  accounts: PublicAccount[];
  operationsOrganizationId?: string;
}) {
  return (
    <section className="dashboard-card operations-accounts">
      <div className="dashboard-card-heading">
        <div>
          <h2>Accounts</h2>
          <p>{accounts.length} registered accounts</p>
        </div>
      </div>
      <div className="record-list">
        {accounts.map((account) => (
          <article className="record-item admin-account-row" key={account.subjectId}>
            <p>
              <strong>
                {[account.firstName, account.lastName].filter(Boolean).join(" ") ||
                  account.email ||
                  "Account without a name"}
              </strong>
              <span>
                {account.firstName || account.lastName ? `${account.email ?? "No email"} · ` : ""}
                {account.status === "active" ? "Account active" : "Account disabled"} ·{" "}
                {account.emailVerified ? "Email verified" : "Email not verified"}
                {account.administrator ? " · Platform administrator" : ""}
              </span>
            </p>
            <AdminAccountActions
              subjectId={account.subjectId}
              editHref={operationsHref(
                `/dashboard/operations/accounts/${encodeURIComponent(account.subjectId)}/edit`,
                operationsOrganizationId,
              )}
              email={account.email}
              status={account.status}
              administrator={account.administrator}
              operationsOrganizationId={operationsOrganizationId}
            />
          </article>
        ))}
      </div>
    </section>
  );
}

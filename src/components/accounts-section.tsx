import { AdminAccountActions } from "@/components/admin-account-actions";
import { operationsHref } from "@/lib/operations-navigation";
import type { PublicAccount } from "@/lib/auth/service";

const accountNameCollator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

function accountName(account: PublicAccount): string {
  return (
    [account.firstName, account.lastName].filter(Boolean).join(" ") ||
    account.email ||
    "Account without a name"
  );
}

function compareAccountsByName(left: PublicAccount, right: PublicAccount): number {
  return (
    accountNameCollator.compare(accountName(left), accountName(right)) ||
    accountNameCollator.compare(left.email ?? "", right.email ?? "") ||
    left.subjectId.localeCompare(right.subjectId)
  );
}

export function AccountsSection({
  accounts,
  operationsOrganizationId,
}: {
  accounts: PublicAccount[];
  operationsOrganizationId?: string;
}) {
  const sortedAccounts = [...accounts].sort(compareAccountsByName);

  return (
    <section className="dashboard-card operations-accounts">
      <div className="dashboard-card-heading">
        <div>
          <h2>Accounts</h2>
          <p>{accounts.length} registered accounts</p>
        </div>
      </div>
      <div className="record-list">
        {sortedAccounts.map((account) => (
          <article className="record-item admin-account-row" key={account.subjectId}>
            <p>
              <strong>{accountName(account)}</strong>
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

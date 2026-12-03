"use client";

import { useMemo, useState } from "react";
import { AdminAccountActions } from "@/components/admin-account-actions";
import { ListFilterInput } from "@/components/list-filter-input";
import type { PublicAccount } from "@/lib/auth/service";
import { operationsHref } from "@/lib/operations-navigation";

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

function accountMatchesQuery(account: PublicAccount, query: string): boolean {
  const searchableText = [
    accountName(account),
    account.email ?? "",
    account.status === "active" ? "account active active" : "account disabled disabled",
    account.emailVerified ? "email verified verified" : "email not verified unverified",
    account.administrator ? "platform administrator administrator" : "",
  ]
    .join(" ")
    .toLowerCase();

  return searchableText.includes(query);
}

export function AccountsSection({
  accounts,
  operationsOrganizationId,
}: {
  accounts: PublicAccount[];
  operationsOrganizationId?: string;
}) {
  const [filterQuery, setFilterQuery] = useState("");
  const sortedAccounts = useMemo(() => [...accounts].sort(compareAccountsByName), [accounts]);
  const normalizedQuery = filterQuery.trim().toLowerCase();
  const filteredAccounts = normalizedQuery
    ? sortedAccounts.filter((account) => accountMatchesQuery(account, normalizedQuery))
    : sortedAccounts;

  return (
    <section className="dashboard-card operations-accounts">
      <div className="dashboard-card-heading">
        <div>
          <h2>Accounts</h2>
          <p>
            {normalizedQuery
              ? `${filteredAccounts.length} of ${accounts.length} registered accounts`
              : `${accounts.length} registered accounts`}
          </p>
        </div>
      </div>
      {accounts.length > 0 ? (
        <ListFilterInput
          value={filterQuery}
          onChange={setFilterQuery}
          placeholder="Filter accounts by name, email, or status..."
          ariaLabel="Filter accounts"
        />
      ) : null}
      <div className="record-list">
        {filteredAccounts.length > 0 ? (
          filteredAccounts.map((account) => (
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
          ))
        ) : (
          <div className="filter-empty-message" role="status">
            {accounts.length > 0 ? "No accounts match your filter." : "No registered accounts."}
          </div>
        )}
      </div>
    </section>
  );
}

import { notFound } from "next/navigation";
import { AdminAccountDetailsForm } from "@/components/admin-account-details-form";
import { DashboardHeading } from "@/components/dashboard-shell";
import { OperationsShell } from "@/components/operations-shell";
import type { OperationsQuery } from "@/components/operations-types";
import { getOperationsPageContext } from "@/lib/auth/operations-page-context";
import { getAccountForAdministrator } from "@/lib/auth/service";
import { operationsHref, organizationDashboardHref } from "@/lib/operations-navigation";

export default async function EditPlatformAccountPage({
  params,
  searchParams,
}: {
  params: Promise<{ subjectId: string }>;
  searchParams: Promise<OperationsQuery>;
}) {
  const [{ subjectId }, query] = await Promise.all([params, searchParams]);
  const context = await getOperationsPageContext(query.organizationId);
  const account = await getAccountForAdministrator(context.current.subject.subjectId, subjectId);
  if (!account) notFound();

  return (
    <OperationsShell
      context={context}
      breadcrumbs={[
        { label: "Dashboard", href: organizationDashboardHref(context.organizationId) },
        {
          label: "Platform admin",
          href: operationsHref("/dashboard/operations", context.organizationId),
        },
        {
          label: "Accounts",
          href: operationsHref("/dashboard/operations/accounts", context.organizationId),
        },
        { label: "Edit account details" },
      ]}
    >
      <DashboardHeading description="Change the name or email address shown across this account and its memberships." />
      <AdminAccountDetailsForm
        account={account}
        operationsOrganizationId={context.organizationId}
      />
    </OperationsShell>
  );
}

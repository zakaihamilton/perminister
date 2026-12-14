import { DashboardHeading } from "@/components/dashboard-shell";
import { OAuthClientsSection, OperationsFeedback } from "@/components/operations-sections";
import { OperationsShell } from "@/components/operations-shell";
import type { OperationsQuery } from "@/components/operations-types";
import { getOperationsPageContext } from "@/lib/auth/operations-page-context";
import { listOAuthClientRegistrationsForAdministrator } from "@/lib/auth/service";
import { operationsBreadcrumbs } from "@/lib/operations-navigation";

export default async function PlatformOAuthClientsPage({
  searchParams,
}: {
  searchParams: Promise<OperationsQuery>;
}) {
  const query = await searchParams;
  const context = await getOperationsPageContext(query.organizationId);
  const clients = await listOAuthClientRegistrationsForAdministrator(context.current.subject.subjectId);

  return (
    <OperationsShell
      context={context}
      breadcrumbs={operationsBreadcrumbs(context.organizationId, "Registered OAuth clients")}
    >
      <DashboardHeading description="Inspect and revoke dynamically registered public OAuth clients." />
      <OperationsFeedback query={query} />
      <OAuthClientsSection clients={clients} operationsOrganizationId={context.organizationId} />
    </OperationsShell>
  );
}

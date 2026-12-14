import { AccountsSection } from "@/components/accounts-section";
import { AdminAccountDetailsForm } from "@/components/admin-account-details-form";
import { ActivityFeed } from "@/components/activity-feed";
import { ActivityPagination } from "@/components/activity-pagination";
import { DashboardHeading } from "@/components/dashboard-shell";
import { LegacyAccessSection } from "@/components/legacy-access-section";
import { OAuthClientsSection } from "@/components/oauth-clients-section";
import { OrganizationRequestsSection } from "@/components/organization-requests-section";
import { PlatformAdminSectionLinks } from "@/components/platform-admin-section-links";
import { PublicProductsSection } from "@/components/public-products-section";
import type { OrganizationActivityEntry } from "@/lib/auth/service";
import { accounts, type PreviewContext, products, requests } from "./fixtures";

export function OperationsPreviewScreens({ context }: { context: PreviewContext }) {
  const { screen, empty } = context;

  return (
    <>
      {screen === "operations" && (
        <>
          <DashboardHeading description="Manage shared products, organization requests, older access, accounts, and platform activity." />
          <PlatformAdminSectionLinks />
        </>
      )}
      {screen === "operations-accounts" && (
        <>
          <DashboardHeading description="View registered accounts and manage their details, status, or access." />
          <AccountsSection accounts={empty ? [] : accounts} />
        </>
      )}
      {screen === "operations-account-edit" ? (
        <>
          <DashboardHeading description="Change the name or email address shown across this account and its memberships." />
          <AdminAccountDetailsForm account={accounts[0]} />
        </>
      ) : null}
      {screen === "operations-requests" && (
        <>
          <DashboardHeading description="Review pending requests to create an organization." />
          <OrganizationRequestsSection organizations={empty ? [] : requests} />
        </>
      )}
      {screen === "operations-legacy-access" && (
        <>
          <DashboardHeading description="Review and remove permissions and API keys that are not linked to an organization." />
          <LegacyAccessSection legacy={empty ? { grants: 0, keys: 0 } : { grants: 3, keys: 2 }} />
        </>
      )}
      {screen === "operations-oauth-clients" && (
        <>
          <DashboardHeading description="Inspect and revoke dynamically registered public OAuth clients." />
          <OAuthClientsSection
            clients={
              empty
                ? []
                : [
                    {
                      oauthClientId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                      clientName: "MCP Desktop Assistant",
                      redirectUris: ["http://127.0.0.1:4321/callback"],
                      scopes: ["field-notes:project:read"],
                      createdAt: "2026-10-01T10:00:00Z",
                      updatedAt: "2026-10-12T10:00:00Z",
                      lastUsedAt: "2026-10-12T10:00:00Z",
                      expiresAt: "2027-01-10T10:00:00Z",
                      status: "active",
                      expired: false,
                      revokedAt: null,
                    },
                    {
                      oauthClientId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                      clientName: "Old CLI Client",
                      redirectUris: ["https://cli.example.test/oauth/callback"],
                      scopes: [],
                      createdAt: "2026-01-01T10:00:00Z",
                      updatedAt: "2026-01-01T10:00:00Z",
                      lastUsedAt: null,
                      expiresAt: "2026-04-01T10:00:00Z",
                      status: "active",
                      expired: true,
                      revokedAt: null,
                    },
                  ]
            }
          />
        </>
      )}
      {screen === "operations-shared-products" && (
        <>
          <DashboardHeading description="Change the approved organization that publishes a shared product." />
          <PublicProductsSection
            products={
              empty
                ? []
                : [
                    {
                      product: products[0],
                      publisherOrganizationName: "Example Studio",
                      adopterCount: 2,
                      destinations: [
                        { organizationId: "preview-destination", name: "Another Studio" },
                      ],
                    },
                  ]
            }
          />
        </>
      )}
      {screen === "operations-activity" && (
        <>
          <ActivityFeed
            entries={
              empty
                ? []
                : [
                    {
                      eventId: "platform-event" as OrganizationActivityEntry["eventId"],
                      type: "member.added",
                      summary: "Added a member",
                      occurredAt: "2026-10-23T09:00:00Z",
                      actor: "alex@example.test",
                      target: "sam@example.test",
                      affectedUser: "sam@example.test",
                      aggregateKind: "membership",
                      details: [],
                    },
                  ]
            }
            emptyMessage="No platform activity has been recorded yet."
            showPlatformContext
            title="Activity history"
            description="Recent events across Perminister, including legacy access history."
          />
          <ActivityPagination page={1} totalPages={2} hrefBase="/dashboard/operations/activity" />
        </>
      )}
    </>
  );
}

import { ConfirmationActionControl } from "@/components/confirmation-action-control";
import type { AdministratorOAuthClientRegistrationSummary } from "@/lib/auth/service";

function formatShortDate(iso: string | null): string {
  if (!iso) return "Never";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "Unknown";
  return new Date(parsed).toISOString().slice(0, 10);
}

export function OAuthClientsSection({
  clients,
  operationsOrganizationId,
}: {
  clients: AdministratorOAuthClientRegistrationSummary[];
  operationsOrganizationId?: string;
}) {
  const expiredActiveCount = clients.filter(
    (client) => client.status === "active" && client.expired,
  ).length;
  const organizationField = operationsOrganizationId
    ? [{ name: "operationsOrganizationId", value: operationsOrganizationId }]
    : [];

  return (
    <section className="dashboard-card operations-accounts operations-oauth-clients">
      <div className="dashboard-card-heading">
        <div>
          <h2>Dynamically registered OAuth clients</h2>
          <p>
            Public OAuth clients created through dynamic client registration. Revoking a client
            immediately invalidates its active sessions and blocks new authorization grants.
          </p>
        </div>
        {expiredActiveCount > 0 ? (
          <ConfirmationActionControl
            action="/actions/pruneExpiredOAuthClientRegistrationsAction"
            fields={organizationField}
            triggerLabel={`Revoke ${expiredActiveCount} expired`}
            triggerClassName="button button-secondary"
            title="Revoke expired OAuth clients?"
            description={`This will mark ${expiredActiveCount} expired dynamic OAuth client registration${expiredActiveCount === 1 ? "" : "s"} as revoked.`}
            confirmLabel="Revoke expired clients"
          />
        ) : null}
      </div>

      <div className="record-list">
        {clients.length > 0 ? (
          clients.map((client) => {
            const statusLabel =
              client.status === "revoked"
                ? "Revoked"
                : client.expired
                  ? "Expired"
                  : "Active";
            return (
              <article className="record-item admin-account-row" key={client.oauthClientId}>
                <p>
                  <strong>{client.clientName}</strong>
                  <span>
                    {statusLabel} · Client ID {client.oauthClientId} · Redirects{" "}
                    {client.redirectUris.join(", ")}
                    {client.scopes.length > 0 ? ` · Scopes ${client.scopes.join(" ")}` : ""} ·
                    Created {formatShortDate(client.createdAt)} · Last used{" "}
                    {formatShortDate(client.lastUsedAt)} · Expires{" "}
                    {formatShortDate(client.expiresAt)}
                  </span>
                </p>
                {client.status === "active" ? (
                  <ConfirmationActionControl
                    action="/actions/revokeOAuthClientRegistrationAction"
                    fields={[
                      { name: "oauthClientId", value: client.oauthClientId },
                      ...organizationField,
                    ]}
                    triggerLabel="Revoke"
                    triggerClassName="button button-danger"
                    title={`Revoke ${client.clientName}?`}
                    description="Existing sessions issued to this OAuth client will stop working immediately and new authorization requests will be rejected."
                    confirmLabel="Revoke client"
                  />
                ) : null}
              </article>
            );
          })
        ) : (
          <div className="filter-empty-message" role="status">
            No dynamically registered OAuth clients exist yet.
          </div>
        )}
      </div>
    </section>
  );
}

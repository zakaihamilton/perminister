"use client";

import { type FormEvent, useEffect, useState } from "react";
import { CustomDropdown } from "@/components/custom-dropdown";
import { postSecurityJson } from "@/components/security-request";
import type { ClientSecurityPolicy } from "@/lib/auth/security/mfa";

const initial: ClientSecurityPolicy = {
  requireMfa: false, selectAccountOnSignIn: false, sensitiveActions: [], freshSeconds: 300, onboarding: "manual",
};

export function ClientSecurityPolicyForm({
  organizationId, productId, clientId, preview = false,
}: { organizationId: string; productId: string; clientId: string; preview?: boolean }) {
  const [policy, setPolicy] = useState<ClientSecurityPolicy>(initial);
  const [actions, setActions] = useState("");
  const [message, setMessage] = useState("");
  const [loaded, setLoaded] = useState(preview);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (preview) return;
    let active = true;
    void fetch("/api/security/client-policy", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId, productId, clientId }),
    }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not load security settings.");
      if (active) {
        setPolicy(result.policy);
        setActions(result.policy.sensitiveActions.join("\n"));
        setLoaded(true);
      }
    }).catch(() => { if (active) setMessage("Security settings are unavailable."); });
    return () => { active = false; };
  }, [organizationId, productId, clientId, preview]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (preview) return;
    const form = new FormData(event.currentTarget);
    setPending(true);
    setMessage("");
    const next: ClientSecurityPolicy = {
      ...policy, sensitiveActions: actions.split(/\s+/).filter(Boolean),
    };
    try {
      const result = await postSecurityJson("/api/security/client-policy", {
          organizationId, productId, clientId, policy: next,
          password: form.get("password"), code: form.get("code"),
      }, "Could not save security settings.");
      setPolicy(result.policy);
      setMessage("Security settings saved.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save security settings.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="dashboard-card">
      <div className="dashboard-card-heading">
        <div><h2>Security and onboarding</h2>
          <p>These settings apply to this app client.</p></div>
      </div>
      <form className="auth-form security-policy-form" onSubmit={save}>
        <div className="form-grid">
          <label className="security-mfa-field">
            <input type="checkbox" checked={policy.requireMfa}
              onChange={(event) => setPolicy({ ...policy, requireMfa: event.target.checked })} />
            Require multifactor verification for app access
          </label>
          <label className="security-mfa-field">
            <input type="checkbox" checked={policy.selectAccountOnSignIn ?? false}
              onChange={(event) => setPolicy({ ...policy, selectAccountOnSignIn: event.target.checked })} />
            Show account selection on sign-in
          </label>
          <label className="security-mfa-field">
            <input type="checkbox" checked={policy.invitationApiEnabled ?? false}
              onChange={(event) => setPolicy({ ...policy, invitationApiEnabled: event.target.checked,
                invitationCallbackUri: event.target.checked ? policy.invitationCallbackUri : undefined,
                invitationVerificationUri: event.target.checked ? policy.invitationVerificationUri : undefined })} />
            Enable the product invitation API
          </label>
          {policy.invitationApiEnabled ? <label>Invitation completion callback URI (optional)
            <input type="url" value={policy.invitationCallbackUri ?? ""}
              onChange={(event) => setPolicy({ ...policy, invitationCallbackUri: event.target.value || undefined })}
              placeholder="https://app.example.com/invitations/complete" />
          </label> : null}
          {policy.invitationApiEnabled ? <label>API invitation verification URI (optional)
            <input type="url" value={policy.invitationVerificationUri ?? ""}
              onChange={(event) => setPolicy({ ...policy, invitationVerificationUri: event.target.value || undefined })}
              placeholder="https://app.example.com/invitations/verify" />
          </label> : null}
          <label>Actions requiring fresh verification
            <textarea value={actions} onChange={(event) => setActions(event.target.value)}
              placeholder="One action per line" />
          </label>
          <label>Verification lifetime in seconds
            <input type="number" min={60} max={3600} required value={policy.freshSeconds}
              onChange={(event) => setPolicy({ ...policy, freshSeconds: Number(event.target.value) })} />
          </label>
          <label htmlFor="app-client-company-onboarding">Company onboarding
            <CustomDropdown id="app-client-company-onboarding" aria-label="Company onboarding"
              value={policy.onboarding}
              onValueChange={(value) => setPolicy({ ...policy, onboarding: value as ClientSecurityPolicy["onboarding"] })}
              options={[
                { value: "manual", label: "Manual" },
                { value: "integration", label: "Integration registration" },
              ]} />
          </label>
          <label>Confirm your password
            <input name="password" type="password" autoComplete="current-password" required />
          </label>
          <label>Authenticator or recovery code, if enrolled
            <input name="code" autoComplete="one-time-code" maxLength={32} />
          </label>
        </div>
        <div className="consumer-client-edit-actions">
          <button className="button button-primary" disabled={!loaded || pending}>Save security settings</button>
        </div>
        {message ? <p role="status">{message}</p> : null}
      </form>
    </section>
  );
}

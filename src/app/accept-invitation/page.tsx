import type { Metadata } from "next";
import { InvitationView } from "@/components/invitation-view";
import { MfaVerificationForm } from "@/components/mfa-verification-form";
import { getMfaProof, isFreshMfa } from "@/lib/auth/security/mfa";
import { getInvitationVerification } from "@/lib/auth/service/invitations";
import { hasMfaFactor } from "@/lib/auth/security/mfa";
import { getCurrentSession } from "@/lib/auth/service";

export const metadata: Metadata = {
  title: "Accept your invitation",
  description: "Join your organization in Perminister.",
  robots: { index: false, follow: false },
};

export default async function AcceptInvitationPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; error?: string }>;
}) {
  const [current, query] = await Promise.all([getCurrentSession(), searchParams]);
  const token = query.token ?? "";
  const hasToken = /^(?:[0-9a-f-]{36}|iv)\.[A-Za-z0-9_-]{43}$/i.test(token);
  if (current && hasToken) {
    const requirement = await getInvitationVerification(current.subject.subjectId, token);
    if (requirement) {
      const proof = await getMfaProof(current.session.sessionId, requirement.clientId);
      if (!isFreshMfa(proof, requirement.freshSeconds)) {
        return (
          <main className="auth-page">
            <MfaVerificationForm
              clientId={requirement.clientId}
              appName="your invitation"
              next={`/accept-invitation?token=${encodeURIComponent(token)}`}
              enrolled={await hasMfaFactor(current.subject.subjectId)}
            />
          </main>
        );
      }
    }
  }
  return <InvitationView token={token} hasToken={hasToken} current={current} error={query.error} />;
}

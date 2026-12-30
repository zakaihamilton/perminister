import { redirect } from "next/navigation";
import { MfaVerificationForm } from "@/components/mfa-verification-form";
import { getConsumerOAuthAuthorizationClient } from "@/lib/auth/consumer-oauth-client";
import { legacyConsumerAuthorizationEnabled, parseConsumerAuthorizationRequest, safeConsumerAuthorizationReturnTo } from "@/lib/auth/consumer-sso";
import { hasMfaFactor } from "@/lib/auth/security/mfa";
import { getCurrentSession } from "@/lib/auth/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function VerifyPage({
  searchParams,
}: { searchParams: Promise<{ next?: string | string[] }> }) {
  const values = await searchParams;
  const next = typeof values.next === "string" ? safeConsumerAuthorizationReturnTo(values.next) : null;
  if (!next) redirect("/dashboard");
  const current = await getCurrentSession();
  if (!current) redirect(`/login?next=${encodeURIComponent(next)}`);
  const params = new URL(next, "https://perminister.invalid").searchParams;
  const client = await getConsumerOAuthAuthorizationClient(params.get("client_id") ?? "", params.get("resource"));
  if (!parseConsumerAuthorizationRequest(params, client, { allowLegacy: legacyConsumerAuthorizationEnabled() }) || !client) {
    redirect("/dashboard");
  }
  const enrolled = await hasMfaFactor(current.subject.subjectId);
  return (
    <main className="auth-page">
      <MfaVerificationForm
        clientId={client.profile.consumerClientId}
        appName={client.clientName}
        next={next}
        enrolled={enrolled}
      />
    </main>
  );
}

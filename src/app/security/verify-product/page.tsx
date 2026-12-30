import { redirect } from "next/navigation";
import { MfaVerificationForm } from "@/components/mfa-verification-form";
import { assertOpaqueId } from "@/lib/auth/domain";
import { authMutationQueue } from "@/lib/auth/mutation-queue";
import { hasMfaFactor } from "@/lib/auth/security/mfa";
import { getCurrentSession } from "@/lib/auth/service";
import { getConsumerClientRecord } from "@/lib/auth/service/consumer-clients";
import { requireOrganizationRoleUnlocked } from "@/lib/auth/service/persistence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function VerifyProductPage({
  searchParams,
}: { searchParams: Promise<{ clientId?: string | string[]; organizationId?: string | string[] }> }) {
  const { clientId, organizationId } = await searchParams;
  if (typeof clientId !== "string" || typeof organizationId !== "string") redirect("/dashboard");
  try {
    assertOpaqueId(clientId);
    assertOpaqueId(organizationId);
  } catch {
    redirect("/dashboard");
  }
  const current = await getCurrentSession();
  if (!current) redirect("/login");
  const client = await getConsumerClientRecord(clientId);
  if (!client || client.status !== "active") redirect("/dashboard");
  try {
    await authMutationQueue.read(() =>
      requireOrganizationRoleUnlocked(current.subject.subjectId, organizationId, ["owner", "admin"]),
    );
  } catch {
    redirect("/dashboard");
  }
  const enrolled = await hasMfaFactor(current.subject.subjectId);
  return (
    <main className="auth-page">
      <MfaVerificationForm clientId={clientId} appName={client.appName}
        next={`/dashboard/${organizationId}/products`} enrolled={enrolled} />
    </main>
  );
}

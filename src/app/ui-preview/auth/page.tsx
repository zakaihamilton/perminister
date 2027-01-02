import { notFound } from "next/navigation";
import { PreviewDropdown, PreviewToolbar } from "ui-preview-kit";
import { AuthorizationView } from "@/components/authorization-view";
import { AuthPageFrame } from "@/components/auth-page-frame";
import { getConsumerAuthPresentation } from "@/components/consumer-auth-presentation";
import { InvitationView } from "@/components/invitation-view";
import { MfaVerificationForm } from "@/components/mfa-verification-form";
import { PasswordField } from "@/components/password-field";
import { SignInForm } from "@/components/sign-in-form";
import { AuthorizationPageSkeleton, SitePageSkeleton } from "@/components/site-page-skeleton";
import { AuthCard } from "panel-frame-ui";
import { isUiPreviewAllowed } from "@/lib/ui-preview-access";
import { consumerAuthorization } from "../fixtures";
import { PreviewGuard } from "../preview-guard";

export default async function AuthPreview({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; state?: string; product?: string }>;
}) {
  if (!isUiPreviewAllowed()) notFound();
  const query = await searchParams;
  const view = query.view === "invitation" || query.view === "mfa" || query.view === "login"
    ? query.view : "authorization";
  const productIds = ["postparticle", "visitoring", "nanogres"] as const;
  const productId = productIds.find((id) => id === query.product) ?? null;
  const loading = query.state === "loading";
  const signingIn = query.state === "signing-in";
  const consent = query.state === "consent";
  const productNames = {
    postparticle: "PostParticle",
    visitoring: "Visitoring",
    nanogres: "Nanogres",
  } as const;
  const productQuery = productId ? `&product=${productId}` : "";
  const invalid = query.state === "invalid";
  const token = invalid
    ? "invalid-preview-token"
    : "00000000-0000-0000-0000-000000000000.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  return (
    <PreviewGuard>
      <PreviewToolbar
        subtitle="Synthetic data · no real authentication"
        utilitiesLabel="Authentication previews"
        utilities={
          <>
            <a href="/ui-preview">Back to gallery</a>
            <a href={`/ui-preview/auth?view=${view}&state=ready`}>Perminister</a>
            <a href={`/ui-preview/auth?view=${view}&state=ready&product=postparticle`}>PostParticle</a>
            <a href={`/ui-preview/auth?view=${view}&state=ready&product=visitoring`}>Visitoring</a>
            <a href={`/ui-preview/auth?view=${view}&state=ready&product=nanogres`}>Nanogres</a>
            <a href={`/ui-preview/auth?view=authorization&state=loading${productQuery}`}>Loading</a>
            <a href={`/ui-preview/auth?view=authorization&state=finishing${productQuery}`}>Returning to app</a>
            <a href={`/ui-preview/auth?view=authorization&state=consent${productQuery}`}>Consent</a>
            <a href={`/ui-preview/auth?view=authorization&state=accounts${productQuery}`}>Account selection</a>
            <a href={`/ui-preview/auth?view=login&state=signing-in${productQuery}`}>Signing in</a>
            <a href={`/ui-preview/auth?view=invitation${productQuery}`}>Invitation</a>
            <a href="/ui-preview/auth?view=mfa">MFA</a>
            <a href={`/ui-preview/auth?view=${view}&state=invalid${productQuery}`}>Invalid</a>
          </>
        }
        note="Forms and navigation outside the preview are disabled. Values are fictional and cannot authenticate."
      >
        <PreviewDropdown
          label="View"
          value={view}
          options={[
            {
              value: "authorization",
              label: "Authorization",
              href: `/ui-preview/auth?view=authorization&state=${loading ? "loading" : consent ? "consent" : invalid ? "invalid" : "ready"}${productQuery}`,
            },
            { value: "login", label: "Sign-in", href: `/ui-preview/auth?view=login&state=ready${productQuery}` },
            {
              value: "invitation",
              label: "Invitation",
              href: `/ui-preview/auth?view=invitation${productQuery}`,
            },
            { value: "mfa", label: "Multifactor verification", href: "/ui-preview/auth?view=mfa" },
          ]}
        />
      </PreviewToolbar>
      {view === "login" ? (
        <AuthPageFrame presentation={productId ? getConsumerAuthPresentation(productId) : null}>
          <header className="auth-heading login-heading">
            <p className="eyebrow">Account access</p>
            <h1>Sign in to Perminister</h1>
          </header>
          <AuthCard className="auth-card">
            <SignInForm action="/login/submit" label="Sign in" pending={signingIn} returningToApp>
              <label>
                {productId || signingIn ? "Email or username" : "Email address"}
                <input name="identifier" defaultValue={signingIn ? "alex@example.test" : ""} required />
              </label>
              <PasswordField label="Password" name="password" autoComplete="current-password" />
            </SignInForm>
          </AuthCard>
        </AuthPageFrame>
      ) : view === "authorization" && query.state === "finishing" ? (
        <AuthorizationPageSkeleton destination="/ui-preview/auth?view=authorization&state=ready" />
      ) : loading ? (
        <SitePageSkeleton variant="authorization" />
      ) : view === "mfa" ? (
        <main className="page-shell auth-page-shell">
          <div className="container auth-page">
            <nav aria-label="MFA scenarios">
              <a href="/ui-preview/auth?view=mfa">Enrollment</a>{" · "}
              <a href="/ui-preview/auth?view=mfa&state=enrolled">Verification</a>
            </nav>
            <MfaVerificationForm preview clientId="preview" appName="Example app"
              next="/ui-preview" enrolled={query.state === "enrolled"} />
          </div>
        </main>
      ) : view === "authorization" ? (
        invalid ? (
          <AuthorizationView error="" />
        ) : query.state === "accounts" ? (
          <AuthorizationView
            authorization={{ ...consumerAuthorization, resource: null }}
            error="" accountSelection signedInAs="alex@example.test" selectedSubjectId="preview-subject"
          />
        ) : consent ? (
          <AuthorizationView
            authorization={consumerAuthorization}
            error=""
            signedInAs="alex@example.test"
            selectedSubjectId="preview-subject"
          />
        ) : (
          <main className="page-shell auth-page-shell">
            <div className="container auth-page">
              <header className="auth-heading">
                <p className="eyebrow">Perminister identity</p>
                <h1>Authorization completes automatically</h1>
                <p>
                  After you sign in, Perminister returns you directly to{" "}
                  {productId ? productNames[productId] : "Example app"}.
                </p>
              </header>
            </div>
          </main>
        )
      ) : (
        <InvitationView
          token={token}
          hasToken={!invalid}
          current={{ subject: { primaryEmail: "alex@example.test" } }}
          error={invalid ? "invalid" : undefined}
        />
      )}
    </PreviewGuard>
  );
}

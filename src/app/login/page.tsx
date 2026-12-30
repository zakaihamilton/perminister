import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthCard } from "panel-frame-ui";
import { AuthPageFeedback } from "@/components/auth-page-feedback";
import { AuthPageFrame } from "@/components/auth-page-frame";
import { getConsumerAuthPresentation } from "@/components/consumer-auth-presentation";
import { PasswordField } from "@/components/password-field";
import { type AuthPageProps, authPageContext } from "@/lib/auth/auth-page-context";
import { postLoginDestination } from "@/lib/auth/login-redirect";
import { getCurrentSession } from "@/lib/auth/service";
import { federatedOidcLoginConfigured, federatedOidcLoginLabel } from "@/lib/auth/federated-oidc";

const errorText: Record<string, string> = {
  credentials: "Email or password is incorrect.",
  fresh_login: "The identity provider did not verify a recent sign-in. Use your Perminister password or sign in again with your provider.",
  throttled: "Too many sign-in requests. Please wait a while and try again.",
  request: "Your sign-in request could not be verified. Reload the page and try again.",
  unavailable: "Sign-in is unavailable right now. Check the storage configuration and try again.",
  sso: "This product sign-in request is invalid or has expired. Return to the product and try again.",
  google_cancelled: "Google sign-in was cancelled.",
  google_link_required:
    "This Google account could not be linked automatically. Sign in with the existing Perminister account, then try again.",
  google_account: "This Perminister account cannot sign in. Contact your organization administrator.",
  google_request: "Your Google sign-in request could not be verified. Start again from this page.",
  google_unavailable: "Google sign-in is unavailable right now. Try again later.",
  oidc_cancelled: "Organization sign-in was cancelled.",
  oidc_link_required:
    "This account needs to be linked first. Sign in with your Perminister password, then contact your administrator.",
  oidc_account: "This Perminister account cannot sign in. Contact your organization administrator.",
  oidc_request: "Your organization sign-in request could not be verified. Start again from this page.",
  oidc_unavailable: "Organization sign-in is unavailable right now. Try again later.",
};

const noticeText: Record<string, string> = {
  "email-verified": "Your email address is verified. You can sign in.",
  "password-reset": "Your password was changed. Sign in with the new password.",
  "account-created-mail-unconfigured":
    "Your account was created, but email delivery is not configured. You can sign in; verification and recovery links require a mail provider.",
  "verification-sent": "A verification link was sent. You can sign in while it is pending.",
  "verification-delivery-failed":
    "Your account was created, but the verification message could not be delivered. You can sign in and request another after checking mail settings.",
  "invitation-accepted-sign-in":
    "Your invitation was accepted. Sign in to continue to the organization.",
};

export default async function LoginPage({ searchParams }: AuthPageProps) {
  const { params, next, client, authorization } = await authPageContext(searchParams);
  const consumerLogin = Boolean(authorization && client);
  const presentation = consumerLogin && client ? getConsumerAuthPresentation(client.productId) : null;
  const current = await getCurrentSession();
  const prompt = next ? new URL(next, "https://perminister.invalid").searchParams.get("prompt") : null;
  const promptLogin = prompt === "login";
  const selectAccount = prompt === "select_account";
  if (current && !promptLogin && !selectAccount)
    redirect(postLoginDestination(next, params.invitationToken ?? ""));
  const invitationToken = params.invitationToken ?? "";
  const googleLoginEnabled = Boolean(process.env.GOOGLE_CLIENT_ID?.trim());
  const oidcLoginEnabled = federatedOidcLoginConfigured();
  const registerParams = new URLSearchParams();
  if (next) registerParams.set("next", next);
  if (invitationToken) registerParams.set("invitationToken", invitationToken);
  const googleLoginParams = new URLSearchParams();
  if (next) googleLoginParams.set("next", next);
  if (invitationToken) googleLoginParams.set("invitationToken", invitationToken);
  return (
    <AuthPageFrame presentation={presentation}>
      <header className="auth-heading login-heading">
        <p className="eyebrow">Account access</p>
        <h1 id="login-title">{selectAccount ? "Choose an account" : "Sign in to Perminister"}</h1>
        <p>{selectAccount ? "Sign in with the account you want to use for this product." : "Sign in to manage your organizations, products, and access."}</p>
      </header>
      <AuthCard className="auth-card" aria-labelledby="login-title">
        <AuthPageFeedback
          error={params.error}
          errorText={errorText}
          notice={params.notice}
          noticeText={noticeText}
          invitationMessage={
            invitationToken
              ? "Sign in with the email address that received your invitation."
              : undefined
          }
        />
        {selectAccount && authorization && current ? (
          <form action="/login/continue" method="post" className="auth-account-context">
            <input type="hidden" name="next" value={next ?? ""} />
            <input type="hidden" name="expected_subject_id" value={current.subject.subjectId} />
            <button className="button button-secondary" type="submit">
              Continue as {current.subject.primaryEmail ?? "your current account"}
            </button>
          </form>
        ) : null}
        <form action="/login/submit" method="post" className="auth-form">
          {next ? <input type="hidden" name="next" value={next} /> : null}
          {promptLogin ? <input type="hidden" name="prompt" value="login" /> : null}
          {invitationToken ? (
            <input type="hidden" name="invitationToken" value={invitationToken} />
          ) : null}
          <label>
            {consumerLogin ? "Email or username" : "Email address"}
            <input
              name={consumerLogin ? "identifier" : "email"}
              type={consumerLogin ? "text" : "email"}
              autoComplete="username"
              maxLength={consumerLogin ? 320 : 254}
              required
            />
          </label>
          <PasswordField label="Password" name="password" autoComplete="current-password" />
          <button className="button button-primary form-submit" type="submit">
            Sign in
          </button>
        </form>
        {googleLoginEnabled || oidcLoginEnabled ? (
          <div className="login-provider-options">
            <div className="login-divider" role="separator">
              <span>Or continue with</span>
            </div>
            {oidcLoginEnabled ? (
              <Link
                className="button button-secondary"
                href={`/auth/oidc/start${googleLoginParams.size ? `?${googleLoginParams}` : ""}`}
              >
                Continue with {federatedOidcLoginLabel()}
              </Link>
            ) : null}
            {googleLoginEnabled ? (
              <Link
                className="button button-secondary login-google-button"
                href={`/auth/google/start${googleLoginParams.size ? `?${googleLoginParams}` : ""}`}
              >
                Continue with Google
              </Link>
            ) : null}
            <p className="auth-footnote">
              Federated sign-in opens or creates a Perminister account. Access to app data and
              actions remains separately permission-controlled.
            </p>
          </div>
        ) : null}
        <div className="auth-links">
          <Link href="/forgot-password">Forgot password?</Link>
          <span>
            New here?{" "}
            <Link
              href={
                `/register${registerParams.size ? `?${registerParams.toString()}` : ""}`
              }
            >
              Create an account
            </Link>
          </span>
        </div>
      </AuthCard>
    </AuthPageFrame>
  );
}

"use client";

import { type ReactNode, useEffect, useState } from "react";

export function SignInProgress({ returningToApp = false }: { returningToApp?: boolean }) {
  return (
    <p className="sign-in-progress" role="status" aria-live="polite">
      {returningToApp
        ? "Signing you in and returning you to your app…"
        : "Signing you in…"}
    </p>
  );
}

export function SignInForm({
  action,
  children,
  label,
  returningToApp = false,
  pending: controlledPending,
  className = "auth-form",
  buttonClassName = "button button-primary form-submit",
}: {
  action: string;
  children: ReactNode;
  label: string;
  returningToApp?: boolean;
  pending?: boolean;
  className?: string;
  buttonClassName?: string;
}) {
  const [submitting, setSubmitting] = useState(false);
  const pending = controlledPending ?? submitting;

  useEffect(() => {
    function restoreForm() {
      setSubmitting(false);
    }
    window.addEventListener("pageshow", restoreForm);
    return () => window.removeEventListener("pageshow", restoreForm);
  }, []);

  return (
    <>
      <form
        action={action}
        method="post"
        className={className}
        onSubmit={() => setSubmitting(true)}
      >
        {children}
        <button className={buttonClassName} type="submit" disabled={pending}>
          {pending ? "Signing in…" : label}
        </button>
      </form>
      {pending ? <SignInProgress returningToApp={returningToApp} /> : null}
    </>
  );
}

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
  action: "/login/submit" | "/login/continue";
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

  const formContents = (
    <>
      {children}
      <button className={buttonClassName} type="submit" disabled={pending}>
        {pending ? "Signing in…" : label}
      </button>
    </>
  );
  const onSubmit = () => setSubmitting(true);

  return (
    <>
      {action === "/login/continue" ? (
        <form action="/login/continue" method="post" className={className} onSubmit={onSubmit}>
          {formContents}
        </form>
      ) : (
        <form action="/login/submit" method="post" className={className} onSubmit={onSubmit}>
          {formContents}
        </form>
      )}
      {pending ? <SignInProgress returningToApp={returningToApp} /> : null}
    </>
  );
}

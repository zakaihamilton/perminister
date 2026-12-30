"use client";

import { type FormEvent, useState } from "react";

export function MfaVerificationForm({
  clientId, appName, next, enrolled, preview = false,
}: { clientId: string; appName: string; next: string; enrolled: boolean; preview?: boolean }) {
  const [secret, setSecret] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>, operation: "begin" | "enroll" | "verify") {
    event.preventDefault();
    if (preview) return;
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/security/mfa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId, operation, password: form.get("password"), code: form.get("code"),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Verification failed.");
      if (result.secret) setSecret(result.secret);
      else if (result.recoveryCodes) {
        setSecret("");
        setCodes(result.recoveryCodes);
      } else window.location.assign(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Verification failed.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="auth-card">
      <h1>Verify your identity</h1>
      <p>Complete verification to continue to {appName}.</p>
      {codes.length ? (
        <>
          <p>Save these recovery codes somewhere secure. Each code works once.</p>
          <ul>{codes.map((code) => <li key={code}><code>{code}</code></li>)}</ul>
          <a className="button button-primary" href={next}>Continue</a>
        </>
      ) : !enrolled && !secret ? (
        <form className="auth-form" onSubmit={(event) => submit(event, "begin")}>
          <p>Confirm your Perminister password to enroll an authenticator.</p>
          <label>Password<input name="password" type="password" autoComplete="current-password" required maxLength={256} /></label>
          <button className="button button-primary" disabled={pending}>Set up authenticator</button>
        </form>
      ) : (
        <form className="auth-form" onSubmit={(event) => submit(event, secret ? "enroll" : "verify")}>
          {secret ? <p>Enter this setup key in your authenticator app, then enter its six digit code. <code>{secret}</code></p> :
            <p>Enter your authenticator code or a saved recovery code.</p>}
          <label>Verification code<input name="code" autoComplete="one-time-code" required maxLength={32} /></label>
          <button className="button button-primary" disabled={pending}>Verify</button>
        </form>
      )}
      {error ? <p role="alert" className="form-error">{error}</p> : null}
    </section>
  );
}

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SignInForm } from "@/components/sign-in-form";

afterEach(cleanup);

describe("sign-in progress", () => {
  it("shows progress while preserving the native form submission", () => {
    render(
      <SignInForm action="/login/submit" label="Sign in" returningToApp>
        <input name="identifier" defaultValue="alex@example.test" />
      </SignInForm>,
    );
    const form = screen.getByRole("button", { name: "Sign in" }).closest("form")!;
    expect(form.getAttribute("action")).toBe("/login/submit");
    expect(form.method).toBe("post");
    expect(fireEvent.submit(form)).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("returning you to your app");
    expect((screen.getByRole("button", { name: "Signing in…" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent(window, new Event("pageshow"));
    expect(screen.queryByRole("status")).toBeNull();
    expect((screen.getByRole("button", { name: "Sign in" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("uses general progress for account sign-in", () => {
    render(<SignInForm action="/login/submit" label="Sign in">Account</SignInForm>);
    fireEvent.submit(screen.getByRole("button").closest("form")!);
    expect(screen.getByRole("status").textContent).toBe("Signing you in…");
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AuthorizationProgress } from "@/components/site-page-skeleton";

describe("authorization progress", () => {
  it("shows a fallback link and automatically navigates to the validated callback", () => {
    const html = renderToStaticMarkup(
      <AuthorizationProgress destination="https://app.example.test/callback?code=abc&state=xyz" />,
    );
    expect(html).toContain('http-equiv="refresh" content="0;url=https://app.example.test/callback?code=abc&amp;state=xyz"');
    expect(html).toContain('href="https://app.example.test/callback?code=abc&amp;state=xyz"');
    expect(html).toContain("Checking your access");
    expect(html).not.toContain('aria-hidden="true" class="site-skeleton-authorization');
  });
});

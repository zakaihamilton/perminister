import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BreadcrumbBar } from "../src/components/dashboard-breadcrumbs";
import { buildDashboardBreadcrumbs } from "../src/lib/dashboard-breadcrumbs";

const context = {
  organizationId: "org-123",
  organizationName: "Example product",
  products: [{ productId: "workspaceapp", name: "WorkspaceApp" }],
};

describe("dashboard breadcrumbs", () => {
  it.each([
    ["/dashboard", [{ label: "Set up your organization" }]],
    ["/dashboard/org-123", [{ label: "Example product" }]],
    [
      "/dashboard/org-123/products",
      [{ label: "Example product", href: "/dashboard/org-123" }, { label: "Products" }],
    ],
    [
      "/dashboard/org-123/products/new",
      [
        { label: "Example product", href: "/dashboard/org-123" },
        { label: "Products", href: "/dashboard/org-123/products" },
        { label: "Create a product" },
      ],
    ],
    [
      "/dashboard/org-123/products/workspaceapp",
      [
        { label: "Example product", href: "/dashboard/org-123" },
        { label: "Products", href: "/dashboard/org-123/products" },
        { label: "WorkspaceApp" },
      ],
    ],
    [
      "/dashboard/org-123/products/workspaceapp/roles",
      [
        { label: "Example product", href: "/dashboard/org-123" },
        { label: "Products", href: "/dashboard/org-123/products" },
        { label: "WorkspaceApp", href: "/dashboard/org-123/products/workspaceapp" },
        { label: "Permission sets" },
      ],
    ],
    [
      "/dashboard/org-123/settings",
      [{ label: "Example product", href: "/dashboard/org-123" }, { label: "Settings" }],
    ],
    [
      "/dashboard/new-organization",
      [{ label: "Example product", href: "/dashboard/org-123" }, { label: "Your organization requests" }],
    ],
    [
      "/dashboard/new-organization/new",
      [
        { label: "Example product", href: "/dashboard/org-123" },
        { label: "Your organization requests", href: "/dashboard/new-organization" },
        { label: "Request an organization" },
      ],
    ],
    [
      "/dashboard/operations",
      [{ label: "Dashboard", href: "/dashboard" }, { label: "Platform admin" }],
    ],
    [
      "/dashboard/operations/shared-products",
      [
        { label: "Dashboard", href: "/dashboard" },
        { label: "Platform admin", href: "/dashboard/operations" },
        { label: "Shared products" },
      ],
    ],
    [
      "/dashboard/operations/organization-requests",
      [
        { label: "Dashboard", href: "/dashboard" },
        { label: "Platform admin", href: "/dashboard/operations" },
        { label: "Organization requests" },
      ],
    ],
    [
      "/dashboard/operations/legacy-access",
      [
        { label: "Dashboard", href: "/dashboard" },
        { label: "Platform admin", href: "/dashboard/operations" },
        { label: "Remove older access" },
      ],
    ],
    [
      "/dashboard/operations/accounts",
      [
        { label: "Dashboard", href: "/dashboard" },
        { label: "Platform admin", href: "/dashboard/operations" },
        { label: "Accounts" },
      ],
    ],
    [
      "/dashboard/operations/oauth-clients",
      [
        { label: "Dashboard", href: "/dashboard" },
        { label: "Platform admin", href: "/dashboard/operations" },
        { label: "Registered OAuth clients" },
      ],
    ],
    [
      "/dashboard/operations/activity",
      [
        { label: "Dashboard", href: "/dashboard" },
        { label: "Platform admin", href: "/dashboard/operations" },
        { label: "Activity history" },
      ],
    ],
    [
      "/dashboard/org-123/profile",
      [{ label: "Example product", href: "/dashboard/org-123" }, { label: "Account" }],
    ],
    [
      "/dashboard/org-123/sessions",
      [{ label: "Example product", href: "/dashboard/org-123" }, { label: "Signed-in devices" }],
    ],
    [
      "/dashboard/org-123/products/workspaceapp/clients",
      [
        { label: "Example product", href: "/dashboard/org-123" },
        { label: "Products", href: "/dashboard/org-123/products" },
        { label: "WorkspaceApp", href: "/dashboard/org-123/products/workspaceapp" },
        { label: "App clients" },
      ],
    ],
  ] as const)("maps %s to its hierarchy", (pathname, expected) => {
    expect(buildDashboardBreadcrumbs(pathname, context)).toEqual(expected);
  });

  it("uses the product ID when its readable name is unavailable", () => {
    expect(
      buildDashboardBreadcrumbs("/dashboard/org-123/products/unknown-product", {
        ...context,
        products: [],
      }).at(-1),
    ).toEqual({ label: "unknown-product" });
  });

  it("renders linked ancestors without repeating the current page in the breadcrumb", () => {
    const items = buildDashboardBreadcrumbs(
      "/dashboard/org-123/products/workspaceapp/roles",
      context,
    );
    const html = renderToStaticMarkup(createElement(BreadcrumbBar, { items }));

    expect(html).toContain('<nav aria-label="Breadcrumb"');
    expect(html).toContain('href="/dashboard/org-123/products/workspaceapp"');
    expect(html).toContain('<h1 class="dashboard-page-title">Permission sets</h1>');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('aria-current="page"');
    expect(html.match(/Permission sets/g)).toHaveLength(1);
    expect(html).not.toContain('<a href="/dashboard/org-123/products/workspaceapp/roles">');
  });

  it("omits an empty breadcrumb when the current page has no ancestors", () => {
    const html = renderToStaticMarkup(
      createElement(BreadcrumbBar, { items: [{ label: "Set up your organization" }] }),
    );

    expect(html).not.toContain('<nav aria-label="Breadcrumb"');
    expect(html).toContain('<h1 class="dashboard-page-title">Set up your organization</h1>');
  });
});

// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ProductPeopleMemberList } from "@/components/people-member-lists";
import type { MembershipRecord } from "@/lib/auth/domain";
import type { ProductMemberView } from "@/lib/auth/service";

const organizationId = "organization" as ProductMemberView["membership"]["organizationId"];
const productId = "product";
const subjectId = "subject" as ProductMemberView["membership"]["subjectId"];
const projectScope = {
  kind: "project",
  organizationId,
  productId,
  projectId: "private-project-id",
} as const;

afterEach(cleanup);

function grant(overrides: Partial<MembershipRecord> = {}): MembershipRecord {
  return {
    kind: "membership",
    schemaVersion: 1,
    membershipId: "grant" as MembershipRecord["membershipId"],
    subjectId,
    scope: projectScope,
    grants: [{ scope: projectScope, actions: ["read"] }],
    accessRole: { id: "role-admin", name: "Administrator" },
    status: "active",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    ...overrides,
  };
}

function member(permissionGrants: MembershipRecord[]): ProductMemberView {
  return {
    firstName: "Alex",
    lastName: "Example",
    email: "alex@example.test",
    emailVerified: true,
    membership: {
      kind: "organization-membership",
      schemaVersion: 1,
      organizationMembershipId:
        "membership" as ProductMemberView["membership"]["organizationMembershipId"],
      organizationId,
      productId,
      subjectId,
      role: "admin",
      status: "active",
      permissionGrants,
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    },
  };
}

describe("product member roles", () => {
  it("shows the membership access level and project role names without project IDs", () => {
    const members = [
      member([
        grant(),
        grant({ scope: { ...projectScope, projectId: "another-project-id" } }),
        grant({ status: "disabled", accessRole: { id: "disabled", name: "Disabled role" } }),
        grant({
          scope: { ...projectScope, productId: "other-product" },
          accessRole: { id: "other", name: "Other role" },
        }),
      ]),
    ];
    const { container } = render(
      <ProductPeopleMemberList
        accessRoles={[]}
        isOwner={false}
        members={members}
        organizationId={organizationId}
        productId={productId}
      />,
    );
    const row = screen.getByRole("article");
    expect(within(row).getByText(/Product access: Admin · Project role: Administrator/)).toBeTruthy();
    expect(within(row).queryByText(/Product role:/)).toBeNull();
    expect(container.textContent).not.toMatch(
      /private-project-id|another-project-id|role-admin|Disabled role|Other role/,
    );
  });

  it("shows product access and the product role together", () => {
    const productScope = { kind: "product", organizationId, productId } as const;
    render(
      <ProductPeopleMemberList
        accessRoles={[]}
        isOwner={false}
        members={[
          member([
            grant({ scope: productScope, accessRole: { id: "editor", name: "Editor" } }),
            grant(),
          ]),
        ]}
        organizationId={organizationId}
        productId={productId}
      />,
    );
    expect(
      screen.getByText("Product access: Admin · Product role: Editor · Project role: Administrator"),
    ).toBeTruthy();
  });
});

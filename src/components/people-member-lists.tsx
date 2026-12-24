"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ClientFilteredList } from "@/components/client-filtered-list";
import { ConfirmationActionControl } from "@/components/confirmation-action-control";
import { CustomDropdown } from "@/components/custom-dropdown";
import { ProductMemberRemoveControl } from "@/components/product-member-remove-control";
import type { ProductAccessRole } from "@/lib/auth/access-roles";
import type { OrganizationMemberView, ProductMemberView } from "@/lib/auth/service";

type SearchableMember = {
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  membership: { role: string };
};

const memberNameCollator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

function memberName(member: Pick<SearchableMember, "firstName" | "lastName">): string {
  return [member.firstName, member.lastName].filter(Boolean).join(" ");
}

function compareMembersByName(left: SearchableMember, right: SearchableMember): number {
  const leftName = memberName(left) || left.email || "Account unavailable";
  const rightName = memberName(right) || right.email || "Account unavailable";

  return (
    memberNameCollator.compare(leftName, rightName) ||
    memberNameCollator.compare(left.email ?? "", right.email ?? "")
  );
}

function memberMatchesQuery(member: SearchableMember, query: string): boolean {
  const email = member.email?.toLowerCase() ?? "";
  const name = memberName(member).toLowerCase();
  return (
    name.includes(query) || email.includes(query) || member.membership.role.toLowerCase().includes(query)
  );
}

function MemberSection<T extends SearchableMember>({
  heading,
  members,
  ariaLabel,
  emptyMessage,
  renderItem,
  sortByName = false,
}: {
  heading: string;
  members: readonly T[];
  ariaLabel: string;
  emptyMessage: string;
  renderItem: (member: T) => ReactNode;
  sortByName?: boolean;
}) {
  const items = sortByName ? [...members].sort(compareMembersByName) : members;

  return (
    <section className="dashboard-card people-card">
      <div className="dashboard-card-heading">
        <div>
          <h2>{heading}</h2>
          <p>
            {members.length} active {members.length === 1 ? "member" : "members"}
          </p>
        </div>
      </div>
      <div className="people-list">
        <ClientFilteredList
          items={items}
          placeholder="Filter members by name or email..."
          ariaLabel={ariaLabel}
          emptyMessage={emptyMessage}
          noItemsMessage={
            heading === "Product members"
              ? "No product members yet."
              : "No organization members yet."
          }
          filterFn={memberMatchesQuery}
          renderItem={renderItem}
        />
      </div>
    </section>
  );
}

function OrganizationMemberRow({
  currentSubjectId,
  member,
  organizationId,
  owner,
}: {
  currentSubjectId: string;
  member: OrganizationMemberView;
  organizationId: string;
  owner: boolean;
}) {
  const membershipId = member.membership.organizationMembershipId;
  const name = memberName(member);
  const memberLabel = name || member.email || "Account unavailable";

  return (
    <article className="people-row">
      <div className="people-avatar" aria-hidden="true">
        {(name || member.email || "?").slice(0, 1).toUpperCase()}
      </div>
      <div className="people-identity">
        <strong>{memberLabel}</strong>
        <small>
          {name && member.email ? `${member.email} · ` : ""}
          {member.emailVerified ? "Verified email" : "Email not verified"}
        </small>
      </div>
      {owner ? (
        <div className="people-row-actions">
          <form action="/actions/updateOrganizationMemberRoleAction" method="post">
            <input type="hidden" name="organizationId" value={organizationId} />
            <input type="hidden" name="membershipId" value={membershipId} />
            <label className="visually-hidden" htmlFor={`role-${membershipId}`}>
              Role for {memberLabel}
            </label>
            <CustomDropdown
              aria-label={`Role for ${memberLabel}`}
              id={`role-${membershipId}`}
              name="role"
              defaultValue={member.membership.role}
              className="people-role-dropdown"
              options={[
                { value: "owner", label: "Owner" },
                { value: "admin", label: "Admin" },
              ]}
            />
            <button className="button button-secondary" type="submit">
              Save role
            </button>
          </form>
          {member.membership.subjectId !== currentSubjectId ? (
            <ConfirmationActionControl
              action="/actions/removeOrganizationMemberAction"
              fields={[
                { name: "organizationId", value: organizationId },
                { name: "membershipId", value: membershipId },
              ]}
              triggerLabel="Remove member"
              title={`Remove ${memberLabel} from the organization?`}
              description="They will lose their organization membership and access through it. You can invite them again later."
              confirmLabel="Remove member"
            />
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function projectRoleLabel(grant: {
  accessRole?: { name: string; role?: string };
}): string {
  const role = grant.accessRole?.role?.trim() || grant.accessRole?.name?.trim();
  if (!role) return "Custom permissions";

  switch (role.toLowerCase()) {
    case "admin":
    case "administrator":
      return "Administrator";
    case "editor":
    case "manager":
      return "Manager";
    case "viewer":
      return "Viewer";
    default:
      return grant.accessRole?.name?.trim() || role;
  }
}

function ProductMemberRow({
  isOwner,
  accessRoles,
  member,
  organizationId,
  productId,
}: {
  isOwner: boolean;
  accessRoles: readonly ProductAccessRole[];
  member: ProductMemberView;
  organizationId: string;
  productId: string;
}) {
  const { membership, email, emailVerified } = member;
  const name = memberName(member);
  const memberLabel = name || email || "Account unavailable";
  const productGrant = membership.permissionGrants?.find(
    (grant) =>
      grant.status === "active" &&
      grant.scope.kind === "product" &&
      grant.scope.organizationId === organizationId &&
      grant.scope.productId === productId,
  );
  const productRoleName = productGrant?.accessRole?.id
    ? accessRoles.find((role) => role.id === productGrant.accessRole?.id)?.name
    : undefined;
  const productAccessLabel = productRoleName ?? productGrant?.accessRole?.name ??
    (productGrant ? "Custom permissions" : "Unassigned");
  const projectAccessLabels = (membership.permissionGrants ?? [])
    .flatMap((grant) => {
      if (
        grant.status !== "active" ||
        grant.scope.kind !== "project" ||
        grant.scope.organizationId !== organizationId ||
        grant.scope.productId !== productId
      ) {
        return [];
      }

      return [{ projectId: grant.scope.projectId, role: projectRoleLabel(grant) }];
    })
    .sort((left, right) => memberNameCollator.compare(left.projectId, right.projectId));
  const memberPath = `/dashboard/${encodeURIComponent(organizationId)}/products/${encodeURIComponent(productId)}/people/${encodeURIComponent(membership.subjectId)}`;

  return (
    <article className="people-row">
      <div className="people-avatar" aria-hidden="true">
        {(name || email || "?").slice(0, 1).toUpperCase()}
      </div>
      <div className="people-identity">
        <strong>
          <Link href={memberPath}>{memberLabel}</Link>
        </strong>
        <small>
          {name && email ? `${email} · ` : ""}
          {emailVerified ? "Verified email" : "Email not verified"} · Product access: {productAccessLabel}
        </small>
        {projectAccessLabels.length > 0 ? (
          <small>
            Project roles: {projectAccessLabels
              .map(({ projectId, role }) => `${projectId}: ${role}`)
              .join(" · ")}
          </small>
        ) : null}
      </div>
      {isOwner ? (
        <div className="people-row-actions">
          <form action="/actions/updateProductMemberRoleAction" method="post">
            <input type="hidden" name="organizationId" value={organizationId} />
            <input type="hidden" name="productId" value={productId} />
            <input type="hidden" name="subjectId" value={membership.subjectId} />
            <label className="visually-hidden" htmlFor={`product-role-${membership.subjectId}`}>
              Product role for {memberLabel}
            </label>
            <CustomDropdown
              aria-label={`Product role for ${memberLabel}`}
              id={`product-role-${membership.subjectId}`}
              name="role"
              defaultValue={membership.role}
              className="people-role-dropdown"
              options={[
                { value: "owner", label: "Owner" },
                { value: "admin", label: "Admin" },
                { value: "member", label: "Member" },
              ]}
            />
            <button className="button button-secondary" type="submit">
              Save role
            </button>
          </form>
          <ProductMemberRemoveControl
            organizationId={organizationId}
            productId={productId}
            subjectId={membership.subjectId}
            memberLabel={memberLabel}
          />
        </div>
      ) : null}
    </article>
  );
}

export function OrganizationPeopleMemberList({
  currentSubjectId,
  members,
  organizationId,
  owner,
}: {
  currentSubjectId: string;
  members: OrganizationMemberView[];
  organizationId: string;
  owner: boolean;
}) {
  return (
    <MemberSection
      heading="Organization members"
      members={members}
      ariaLabel="Filter organization members"
      emptyMessage="No members match your filter."
      renderItem={(member) => (
        <OrganizationMemberRow
          key={member.membership.organizationMembershipId}
          currentSubjectId={currentSubjectId}
          member={member}
          organizationId={organizationId}
          owner={owner}
        />
      )}
    />
  );
}

export function ProductPeopleMemberList({
  accessRoles,
  isOwner,
  members,
  organizationId,
  productId,
}: {
  accessRoles: readonly ProductAccessRole[];
  isOwner: boolean;
  members: ProductMemberView[];
  organizationId: string;
  productId: string;
}) {
  return (
    <MemberSection
      heading="Product members"
      members={members}
      ariaLabel="Filter product members"
      emptyMessage="No product members match your filter."
      sortByName
      renderItem={(member) => (
        <ProductMemberRow
          accessRoles={accessRoles}
          key={member.membership.organizationMembershipId}
          isOwner={isOwner}
          member={member}
          organizationId={organizationId}
          productId={productId}
        />
      )}
    />
  );
}

import { CustomDropdown } from "@/components/custom-dropdown";
import { DashboardNotice } from "@/components/dashboard-shell";
import type { ProductAccessRole } from "@/lib/auth/access-roles";
import type { ProductMemberView } from "@/lib/auth/service";

export function ProductMemberDetailsSection({
  accessRoles,
  error,
  member,
  notice,
  organizationId,
  productId,
}: {
  accessRoles: readonly ProductAccessRole[];
  error?: string;
  member: ProductMemberView;
  notice?: string;
  organizationId: string;
  productId: string;
}) {
  const displayName = [member.firstName, member.lastName].filter(Boolean).join(" ");
  const memberLabel = displayName || member.email || "Product member";
  const activeProductGrant = member.membership.permissionGrants?.find(
    (grant) =>
      grant.status === "active" &&
      grant.scope.kind === "product" &&
      grant.scope.organizationId === organizationId &&
      grant.scope.productId === productId,
  );
  const availableRoles = accessRoles.filter(
    (role) => !role.deprecated && (!role.scopeKinds || role.scopeKinds.includes("product")),
  );
  const assignedRoleId = activeProductGrant?.accessRole?.id ?? "";
  const assignedRoleName = accessRoles.find((role) => role.id === assignedRoleId)?.name;
  const assignedRole = assignedRoleName ?? activeProductGrant?.accessRole?.name ??
    (activeProductGrant ? "Custom permissions" : "Unassigned");

  return (
    <>
      {notice === "product-access-role-updated" ? (
        <DashboardNotice message="Product access role updated." kind="success" />
      ) : null}
      {error === "product-access-role-update" ? (
        <DashboardNotice
          message="Could not update this member's product access role. Choose a role that is available for this product."
          kind="error"
        />
      ) : null}

      <section className="dashboard-card member-detail-card">
        <div className="dashboard-card-heading">
          <div>
            <h2>{memberLabel}</h2>
            <p>{member.email ?? "No email address available"}</p>
          </div>
        </div>
        <dl className="member-detail-list">
          <div>
            <dt>Perminister product access</dt>
            <dd>{member.membership.role}</dd>
          </div>
          <div>
            <dt>Membership status</dt>
            <dd>{member.membership.status}</dd>
          </div>
          <div>
            <dt>Email</dt>
            <dd>{member.emailVerified ? "Verified" : "Not verified"}</dd>
          </div>
          <div>
            <dt>Product access role</dt>
            <dd>{assignedRole}</dd>
          </div>
        </dl>
      </section>

      <section className="dashboard-card member-role-card">
        <div className="dashboard-card-heading">
          <div>
            <h2>Product access role</h2>
            <p>
              Choose the role this member receives inside the product. This is separate from their
              Perminister product access level above.
            </p>
          </div>
        </div>
        {availableRoles.length > 0 ? (
          <form
            action="/actions/updateProductMemberAccessRoleAction"
            method="post"
            className="auth-form member-role-form"
          >
            <input type="hidden" name="organizationId" value={organizationId} />
            <input type="hidden" name="productId" value={productId} />
            <input type="hidden" name="subjectId" value={member.membership.subjectId} />
            <label htmlFor="member-product-access-role">
              Product access role
              <CustomDropdown
                aria-label={`Product access role for ${memberLabel}`}
                id="member-product-access-role"
                name="accessRoleId"
                defaultValue={assignedRoleId}
                placeholder="Choose a product role"
                options={availableRoles.map((role) => ({ value: role.id, label: role.name }))}
                required
              />
            </label>
            <button className="button button-primary" type="submit">
              Save product role
            </button>
          </form>
        ) : (
          <p className="role-help">
            No product access roles are available yet. Add a permission set for this product first.
          </p>
        )}
      </section>
    </>
  );
}

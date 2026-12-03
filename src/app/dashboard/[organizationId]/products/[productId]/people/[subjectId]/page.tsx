import Link from "next/link";
import { notFound } from "next/navigation";
import { DashboardHeading } from "@/components/dashboard-shell";
import { ProductMemberDetailsSection } from "@/components/product-member-details";
import { ProductPageNavigation } from "@/components/product-navigation";
import {
  getProductPageContext,
  type ProductPageRouteParams,
  requireProductManagerRole,
} from "@/lib/auth/product-page-context";
import { listProductMembers } from "@/lib/auth/service";

interface ProductMemberPageProps {
  params: Promise<ProductPageRouteParams & { subjectId: string }>;
  searchParams: Promise<{ error?: string; notice?: string }>;
}

export default async function ProductMemberPage({
  params,
  searchParams,
}: ProductMemberPageProps) {
  const [{ current, organizationId, productId, access }, routeParams, query] = await Promise.all([
    getProductPageContext(params),
    params,
    searchParams,
  ]);
  requireProductManagerRole(access.membership?.role, organizationId, productId);

  const members = await listProductMembers(current.subject.subjectId, organizationId, productId);
  const member = members.find((entry) => entry.membership.subjectId === routeParams.subjectId);
  if (!member) notFound();
  const displayName = [member.firstName, member.lastName].filter(Boolean).join(" ");
  const memberLabel = displayName || member.email || "Product member";
  const peoplePath = `/dashboard/${encodeURIComponent(organizationId)}/products/${encodeURIComponent(productId)}/people`;

  return (
    <>
      <DashboardHeading
        description={`Product member details for ${memberLabel}.`}
        action={
          <Link className="button button-secondary" href={peoplePath}>
            Back to members
          </Link>
        }
      />
      <ProductPageNavigation
        access={access}
        organizationId={organizationId}
        productId={productId}
      />
      <ProductMemberDetailsSection
        accessRoles={access.product.accessRoles ?? []}
        error={query.error}
        member={member}
        notice={query.notice}
        organizationId={organizationId}
        productId={productId}
      />
    </>
  );
}

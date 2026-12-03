import { Suspense } from "react";
import { DashboardHeading } from "@/components/dashboard-shell";
import {
  ProductDetailsCard,
  ProductOnboardingCard,
  ProductPageNotices,
} from "@/components/product-detail-sections";
import { ProductPageNavigation } from "@/components/product-navigation";
import { skeletonClasses } from "@/components/skeleton-classnames";
import type { ProductRecord, SubjectId } from "@/lib/auth/domain";
import { withRequestPerformance } from "@/lib/auth/performance";
import {
  getProductPageContext,
  type ProductPageWithSearchParams,
} from "@/lib/auth/product-page-context";
import {
  getOwnedProductMoveOptions,
  getOwnedPublicProductTransferOptions,
  getProductShareInfo,
  listConsumerClientsForProduct,
} from "@/lib/auth/service";
import { SYSTEM_CONCEPTS_PRODUCT_ID } from "@/lib/auth/system-concepts-roles";

export default async function ProductPage({ params, searchParams }: ProductPageWithSearchParams) {
  const [context, query] = await Promise.all([
    withRequestPerformance("dashboard.product-page-context", () => getProductPageContext(params)),
    searchParams,
  ]);
  const { current, organizationId, productId, access: productAccess } = context;
  const product = productAccess.product;
  const isSharedInstallation = Boolean(product.sharedProductRef);
  const isArchived = Boolean(product.archivedAt);
  const isMovePending = Boolean(product.pendingMove);
  const canManageLifecycle =
    !isMovePending &&
    productAccess.catalogManager &&
    (productAccess.catalogRole === "owner" || productAccess.catalogRole === "admin");
  const canManageDetails = canManageLifecycle && !isSharedInstallation && !isArchived;
  const canTransferPublisher =
    productAccess.catalogManager &&
    productAccess.catalogRole === "owner" &&
    !isSharedInstallation &&
    !isArchived;
  const canMoveProduct =
    productAccess.catalogManager &&
    productAccess.catalogRole === "owner" &&
    !isSharedInstallation &&
    !isArchived;
  const productRole = productAccess.membership?.role;
  const canManageProduct =
    !isArchived && !isMovePending && (productRole === "owner" || productRole === "admin");
  const canRecoverSystemConceptsAccess =
    productId === SYSTEM_CONCEPTS_PRODUCT_ID &&
    productAccess.catalogManager &&
    productAccess.catalogRole === "owner" &&
    !productAccess.membership &&
    !isArchived &&
    !isMovePending;

  return (
    <>
      <DashboardHeading
        description={
          product.description || "Manage this product, its members, and their permissions."
        }
      />
      {isArchived || isMovePending ? null : (
        <ProductPageNavigation
          access={productAccess}
          organizationId={organizationId}
          productId={productId}
        />
      )}
      <ProductPageNotices
        error={query.error}
        isArchived={isArchived}
        isSharedInstallation={isSharedInstallation}
        notice={query.notice}
        reason={query.reason}
      />
      {canRecoverSystemConceptsAccess ? (
        <section className="dashboard-card product-access-recovery-card">
          <div className="dashboard-card-heading">
            <div>
              <h2>Restore System Concepts access</h2>
              <p>
                Your organization owner account is missing its active product role. Repair the
                affected System Concepts member scopes and restore your existing owner access.
                Other disabled members will stay disabled.
              </p>
            </div>
          </div>
          <form action="/actions/repairSystemConceptsProductAccessAction" method="post">
            <input type="hidden" name="organizationId" value={organizationId} />
            <input type="hidden" name="productId" value={productId} />
            <button className="button button-primary" type="submit">
              Restore access and repair member scopes
            </button>
          </form>
        </section>
      ) : null}
      {canManageProduct ? (
        <Suspense fallback={<ProductPanelSkeleton label="Loading setup details" />}>
          <ProductOnboardingPanel
            isPublicPublisher={!isSharedInstallation && product.visibility === "public"}
            isSharedInstallation={isSharedInstallation}
            organizationId={organizationId}
            productId={productId}
            subjectId={current.subject.subjectId}
          />
        </Suspense>
      ) : null}
      <Suspense fallback={<ProductPanelSkeleton label="Loading product details" />}>
        <ProductDetailsPanel
          canManageDetails={canManageDetails}
          canManageLifecycle={canManageLifecycle}
          canTransferPublisher={canTransferPublisher}
          canMoveProduct={canMoveProduct}
          initialDialogOpen={query.error === "product-private-confirmation"}
          organizationId={organizationId}
          product={product}
          adopterOrganizations={[]}
          subjectId={current.subject.subjectId}
        />
      </Suspense>
    </>
  );
}

async function ProductOnboardingPanel({
  isPublicPublisher,
  isSharedInstallation,
  organizationId,
  productId,
  subjectId,
}: {
  isPublicPublisher: boolean;
  isSharedInstallation: boolean;
  organizationId: string;
  productId: string;
  subjectId: SubjectId;
}) {
  const productClients = await withRequestPerformance("dashboard.product-onboarding", () =>
    listConsumerClientsForProduct(subjectId, organizationId, productId),
  );
  return (
    <ProductOnboardingCard
      connectedClients={productClients.filter((client) => client.status === "active")}
      isSharedInstallation={isSharedInstallation}
      isPublicPublisher={isPublicPublisher}
      organizationId={organizationId}
      productId={productId}
    />
  );
}

async function ProductDetailsPanel({
  canManageDetails,
  canManageLifecycle,
  canTransferPublisher,
  canMoveProduct,
  initialDialogOpen,
  organizationId,
  product,
  adopterOrganizations,
  subjectId,
}: {
  canManageDetails: boolean;
  canManageLifecycle: boolean;
  canTransferPublisher: boolean;
  canMoveProduct: boolean;
  initialDialogOpen: boolean;
  organizationId: string;
  product: ProductRecord;
  adopterOrganizations: Array<{ organizationId: string; name: string }>;
  subjectId: SubjectId;
}) {
  const [shareInfo, transferOptions, moveOptions] = await Promise.all([
    canManageLifecycle && !product.sharedProductRef
      ? withRequestPerformance("dashboard.product-share-info", () =>
          getProductShareInfo(subjectId, organizationId, product.productRecordId),
        )
      : Promise.resolve(null),
    canTransferPublisher && !product.pendingMove
      ? withRequestPerformance("dashboard.product-transfer-options", () =>
          getOwnedPublicProductTransferOptions(subjectId, organizationId, product.productRecordId),
        )
      : Promise.resolve({ destinations: [] }),
    canMoveProduct
      ? withRequestPerformance("dashboard.product-move-options", () =>
          getOwnedProductMoveOptions(subjectId, organizationId, product.productRecordId),
        )
      : Promise.resolve({ sourceOrganizationId: organizationId, destinations: [] }),
  ]);
  return (
    <ProductDetailsCard
      canManageDetails={canManageDetails}
      canManageLifecycle={canManageLifecycle}
      adopterOrganizations={shareInfo?.adopterOrganizations ?? adopterOrganizations}
      initialDialogOpen={initialDialogOpen}
      organizationId={organizationId}
      product={product}
      shareInfo={shareInfo}
      canTransferPublisher={canTransferPublisher}
      transferOptions={transferOptions}
      canMoveProduct={canMoveProduct}
      moveOptions={moveOptions}
    />
  );
}

function ProductPanelSkeleton({ label }: { label: string }) {
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className={skeletonClasses("dashboard-skeleton-grid", "is-one-column")}
      role="status"
    >
      <span className="visually-hidden">{label}</span>
      <div aria-hidden="true" className={skeletonClasses("dashboard-skeleton-card")}>
        <span className={skeletonClasses("dashboard-skeleton-block", "is-card-title")} />
        <span className={skeletonClasses("dashboard-skeleton-block", "is-card-description")} />
        <div className={skeletonClasses("dashboard-skeleton-rows")}>
          {[0, 1, 2].map((row) => (
            <div className={skeletonClasses("dashboard-skeleton-row")} key={row}>
              <span className={skeletonClasses("dashboard-skeleton-block", "is-avatar")} />
              <div className={skeletonClasses("dashboard-skeleton-row-copy")}>
                <span className={skeletonClasses("dashboard-skeleton-block", "is-row-title")} />
                <span className={skeletonClasses("dashboard-skeleton-block", "is-row-detail")} />
              </div>
              <span className={skeletonClasses("dashboard-skeleton-block", "is-row-action")} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

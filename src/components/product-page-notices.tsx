import { DashboardNotice } from "@/components/dashboard-shell";

const productTransferErrorMessages = new Set([
  "Only a public publisher product can be transferred.",
  "Choose a different destination organization.",
  "Choose an approved destination organization.",
  "The destination already has a product with this product ID.",
  "This product has an incomplete transfer. Resume it at its existing destination first.",
  "The previous transfer cannot be resumed safely.",
  "You do not have permission to manage this organization.",
  "Only an active private product can be moved directly.",
  "A product with this ID already exists in the destination organization.",
  "The destination already has data for this product ID.",
  "Remove shared product installations before moving this product.",
  "Resume the product move to its existing destination.",
  "A product move is in progress. Resume it before making changes.",
  "This product ID is reserved by an incomplete move. Resume it first.",
  "The product move was interrupted. Resume it from this page.",
]);

export function ProductPageNotices({
  error,
  isArchived,
  isSharedInstallation,
  notice,
  reason,
}: {
  error?: string;
  isArchived: boolean;
  isSharedInstallation: boolean;
  notice?: string;
  reason?: string;
}) {
  return (
    <>
      {notice === "product-created" ? (
        <DashboardNotice
          message="Product created. Next, connect the app, invite product members, and assign permissions."
          kind="success"
        />
      ) : null}
      {notice === "product-updated" ? (
        <DashboardNotice message="Product details saved." kind="success" />
      ) : null}
      {notice === "product-added" ? (
        <DashboardNotice
          message="Shared product added. Manage its members, permissions, and credentials in this organization."
          kind="success"
        />
      ) : null}
      {notice === "product-visibility-updated" ? (
        <DashboardNotice message="Product availability updated." kind="success" />
      ) : null}
      {isArchived ? (
        <DashboardNotice message="This product is archived. Existing app access remains active; restore it before making changes." />
      ) : null}
      {notice === "product-transferred" ? (
        <DashboardNotice
          message="Publisher role transferred to this organization."
          kind="success"
        />
      ) : null}
      {notice === "product-moved" ? (
        <DashboardNotice
          message="Product moved. Its product-specific members, permissions, invitations, clients, integrations, and API keys moved with it."
          kind="success"
        />
      ) : null}
      {notice === "systemconcepts-access-repaired" ? (
        <DashboardNotice
          message="System Concepts member access was repaired and your product owner access was restored."
          kind="success"
        />
      ) : null}
      {notice === "systemconcepts-access-already-repaired" ? (
        <DashboardNotice message="System Concepts member access is already repaired." kind="success" />
      ) : null}
      {error === "systemconcepts-access-repair" ? (
        <DashboardNotice
          message="System Concepts access could not be repaired. No unrelated disabled memberships were changed."
          kind="error"
        />
      ) : null}
      {error === "product-visibility-invalid" ? (
        <DashboardNotice
          message="Choose whether this product should be public or private."
          kind="error"
        />
      ) : null}
      {error === "product-visibility-update" ? (
        <DashboardNotice message="Product availability could not be updated." kind="error" />
      ) : null}
      {error === "product-transfer" ? (
        <DashboardNotice
          message={
            reason && productTransferErrorMessages.has(reason)
              ? reason
              : "Could not transfer the publisher role. Make sure you own both organizations and the product is shared."
          }
          kind="error"
        />
      ) : null}
      {error === "product-move" ? (
        <DashboardNotice
          message={
            reason && productTransferErrorMessages.has(reason)
              ? reason
              : "Could not move the product. Make sure you own both organizations and choose an approved destination without this product ID."
          }
          kind="error"
        />
      ) : null}
      {isSharedInstallation ? (
        <DashboardNotice message="This shared product’s publisher controls its details and permission sets. Members, permissions, and credentials are specific to this organization." />
      ) : null}
    </>
  );
}

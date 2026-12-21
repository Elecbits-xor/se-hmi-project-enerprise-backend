import {
  OpenAPIRegistry,
  OpenApiGeneratorV3,
} from "@asteasolutions/zod-to-openapi";
import { registerAskAiDocs } from "../features/ask-ai/index.js";
import { registerAssemblyDocs } from "../features/assembly/assembly.docs.js";
import { registerAuthDocs } from "../features/auth/auth.docs.js";
import { registerBillingDocs } from "../features/billing/billing.docs.js";
import { registerBomDocs } from "../features/bom/bom.docs.js";
import { registerBoxBuildDocs } from "../features/boxbuild/boxbuild.docs.js";
import { registerBoxBuildClientQuoteDocs } from "../features/boxbuild/boxbuild.clientQuote.docs.js";
import { registerBoxBuildClientReportDocs } from "../features/boxbuild/boxbuild.clientReport.docs.js";
import { registerBoxBuildCostingDocs } from "../features/boxbuild/boxbuild.costing.docs.js";
import { registerBoxBuildFilesDocs } from "../features/boxbuild/boxbuild.files.docs.js";
import { registerBoxBuildIntakeDocs } from "../features/boxbuild/boxbuild.intake.docs.js";
import { registerBoxBuildProductionDocs } from "../features/boxbuild/boxbuild.production.docs.js";
import { registerBoxBuildQueriesDocs } from "../features/boxbuild/boxbuild.queries.docs.js";
import { registerBoxBuildQuotesDocs } from "../features/boxbuild/boxbuild.quotes.docs.js";
import { registerBoxBuildReviewsDocs } from "../features/boxbuild/boxbuild.reviews.docs.js";
import { registerBoxBuildSopDocs } from "../features/boxbuild/boxbuild.sop.docs.js";
import { registerBoxBuildTraceabilityDocs } from "../features/boxbuild/boxbuild.traceability.docs.js";
import { registerBoxBuildVendorRecordDocs } from "../features/boxbuild/boxbuild.vendorRecord.docs.js";
import { registerChatDocs } from "../features/chat/index.js";
import { registerSourcingDocs } from "../features/sourcing/sourcing.docs.js";
import { registerContainersDocs } from "../features/containers/index.js";
import {
  registerAdminDocumentsDocs,
  registerDocumentsDocs,
} from "../features/documents/index.js";
import { registerFabDocs } from "../features/fab/fab.docs.js";
import {
  registerFacilitiesDocs,
  registerStorageDocs,
  registerStorageRulesDocs,
} from "../features/facilities/index.js";
import { registerGerberDocs } from "../features/gerber/gerber.docs.js";
import { registerInventoryDocs } from "../features/inventory/index.js";
import {
  registerStockDemandDocs,
  registerStockDocs,
  registerStockReservationDocs,
} from "../features/stock/index.js";
import { registerGrnDocs } from "../features/grn/index.js";
import { registerInwardDocs } from "../features/inward/index.js";
import { registerIqcDocs } from "../features/iqc/index.js";
import { registerNcrDocs } from "../features/ncr/index.js";
import { registerCapaDocs } from "../features/capa/index.js";
import { registerInvitationsDocs } from "../features/invitations/invitations.docs.js";
import { registerMeDocs } from "../features/me/me.docs.js";
import { registerMembersDocs } from "../features/members/index.js";
import { registerMfaDocs } from "../features/mfa/index.js";
import { registerNotificationsDocs } from "../features/notifications/index.js";
import { registerFxDocs } from "../features/fx/fx.docs.js";
import { registerMpnDocs } from "../features/mpn/mpn.docs.js";
import { registerOrdersDocs } from "../features/orders/index.js";
import { registerOrgInvitesDocs } from "../features/org-invites/index.js";
import { registerOrganizationsDocs } from "../features/organizations/index.js";
import { registerPermissionsDocs } from "../features/permissions/index.js";
import { registerPaymentDocs } from "../features/payments/payment.docs.js";
import { registerPnpDocs } from "../features/pnp/pnp.docs.js";
import { registerProjectsDocs } from "../features/projects/projects.docs.js";
import { registerPoPiDocs } from "../features/po-pi/index.js";
import { registerRelationshipsDocs } from "../features/relationships/index.js";
import { registerProjectCopyDocs } from "../features/project-copy/index.js";
import { registerProjectReferenceDocs } from "../features/project-references/index.js";
import { registerProjectScheduleDocs } from "../features/project-schedule/index.js";
import { registerRfqDocs } from "../features/rfq/index.js";
import { registerSubmissionsDocs } from "../features/submissions/index.js";
import { registerCatalogueRequestDocs } from "../features/catalogue-requests/index.js";
import { registerMslDocs } from "../features/msl/index.js";
import { registerDocumentKindDocs } from "../features/document-kind/index.js";
import { registerOrgTermsDocs } from "../features/org-terms/index.js";
import { registerPackagingDocs } from "../features/packaging/index.js";
import { registerMaterialCategoriesDocs } from "../features/material-categories/index.js";
import { registerUomDocs } from "../features/uom/index.js";
import { registerUploadDocs } from "../features/uploads/upload.docs.js";
import { registerUsersDocs } from "../features/users/index.js";
import { registerVendorProfileDocs } from "../features/vendor-profile/index.js";
import { apiErrorSchema } from "./helpers.js";

// The `.openapi()` extension is applied via src/shared/zod.js, which the schema
// modules imported above all depend on — so it's active before we register here.

/**
 * Builds the OpenAPI document from the Zod schemas registered by each feature.
 * The doc is fully generated — request and response schemas come from the same
 * Zod definitions used at runtime, so there is no hand-written spec to maintain.
 * Adding an endpoint means adding its `registerPath` in the feature's `*.docs.ts`.
 */
export const buildOpenApiDocument = () => {
  const registry = new OpenAPIRegistry();

  // Shared error envelope, referenced by every feature (registered here so the
  // component exists even though features reference it via `.openapi()` metadata).
  registry.register("ErrorResponse", apiErrorSchema);
  registry.registerComponent("securitySchemes", "bearerAuth", {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
    description: "Cognito access token",
  });

  // Each feature registers its own paths (feature-based ownership).
  registerAuthDocs(registry);
  registerMeDocs(registry);
  registerMembersDocs(registry);
  registerNotificationsDocs(registry);
  registerPermissionsDocs(registry);
  registerMfaDocs(registry);
  registerBillingDocs(registry);
  registerProjectsDocs(registry);
  registerAskAiDocs(registry);
  registerSourcingDocs(registry);
  registerAssemblyDocs(registry);
  registerFabDocs(registry);
  registerBoxBuildDocs(registry);
  registerBoxBuildQuotesDocs(registry);
  registerBoxBuildCostingDocs(registry);
  registerBoxBuildSopDocs(registry);
  registerBoxBuildClientQuoteDocs(registry);
  registerBoxBuildClientReportDocs(registry);
  registerBoxBuildVendorRecordDocs(registry);
  registerBoxBuildTraceabilityDocs(registry);
  registerBoxBuildFilesDocs(registry);
  registerBoxBuildReviewsDocs(registry);
  registerBoxBuildQueriesDocs(registry);
  registerBoxBuildIntakeDocs(registry);
  registerBoxBuildProductionDocs(registry);
  registerInventoryDocs(registry);
  registerStockDemandDocs(registry);
  registerStockReservationDocs(registry);
  registerStockDocs(registry);
  registerUomDocs(registry);
  registerPackagingDocs(registry);
  registerMslDocs(registry);
  registerDocumentKindDocs(registry);
  registerOrgTermsDocs(registry);
  registerCatalogueRequestDocs(registry);
  registerFacilitiesDocs(registry);
  registerStorageDocs(registry);
  registerStorageRulesDocs(registry);
  registerMaterialCategoriesDocs(registry);
  registerContainersDocs(registry);
  registerInwardDocs(registry);
  registerGrnDocs(registry);
  registerIqcDocs(registry);
  registerNcrDocs(registry);
  registerCapaDocs(registry);
  registerInvitationsDocs(registry);
  registerUploadDocs(registry);
  registerBomDocs(registry);
  registerGerberDocs(registry);
  registerPnpDocs(registry);
  registerDocumentsDocs(registry);
  registerAdminDocumentsDocs(registry);
  registerMpnDocs(registry);
  registerFxDocs(registry);
  registerPaymentDocs(registry);
  registerOrdersDocs(registry);
  registerOrganizationsDocs(registry);
  registerUsersDocs(registry);
  registerSubmissionsDocs(registry);
  registerRelationshipsDocs(registry);
  registerRfqDocs(registry);
  registerProjectCopyDocs(registry);
  registerProjectReferenceDocs(registry);
  registerProjectScheduleDocs(registry);
  registerPoPiDocs(registry);
  registerChatDocs(registry);
  registerVendorProfileDocs(registry);
  registerOrgInvitesDocs(registry);

  return new OpenApiGeneratorV3(registry.definitions).generateDocument({
    openapi: "3.0.3",
    info: {
      title: "XOR for Enterprise — API",
      version: "0.1.0",
      description:
        "Multi-tenant B2B backend for the electronics manufacturing lifecycle.",
    },
    servers: [{ url: "/api/v1", description: "API v1" }],
  });
};

export type PortalDocKey = "platform" | "customer" | "vendor" | "neutral";

/**
 * The portal views of the API, for the Swagger UI switcher (its dropdown acts as Platform /
 * Customer / Vendor / Neutral tabs). Each is the full generated document filtered to one front
 * door's paths by URL prefix — so *within* a portal the endpoints still group by their feature
 * tag (Projects, BOM, …). The Neutral view holds everything that binds no portal: the pre-login
 * email-lookup and the provider-facing Razorpay webhook (mirrors routes/neutral).
 */
export const buildPortalDocuments = (
  full = buildOpenApiDocument(),
): Record<PortalDocKey, ReturnType<typeof buildOpenApiDocument>> => {
  const PORTAL_PREFIXES = ["/customer/", "/vendor/", "/platform/"];
  const isPortalScoped = (path: string): boolean =>
    PORTAL_PREFIXES.some((prefix) => path.startsWith(prefix));
  const view = (
    keep: (path: string) => boolean,
    title: string,
  ): ReturnType<typeof buildOpenApiDocument> => ({
    ...full,
    info: { ...full.info, title },
    paths: Object.fromEntries(
      Object.entries(full.paths ?? {}).filter(([path]) => keep(path)),
    ),
  });
  return {
    platform: view(
      (p) => p.startsWith("/platform/"),
      "XOR for Enterprise — Platform (admin) API",
    ),
    customer: view(
      (p) => p.startsWith("/customer/"),
      "XOR for Enterprise — Customer API",
    ),
    vendor: view(
      (p) => p.startsWith("/vendor/"),
      "XOR for Enterprise — Vendor API",
    ),
    // Everything that belongs to no single portal — the pre-login questions and the webhook.
    neutral: view(
      (p) => !isPortalScoped(p),
      "XOR for Enterprise — Neutral (pre-login) API",
    ),
  };
};

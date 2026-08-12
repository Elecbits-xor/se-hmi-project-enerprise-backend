import { OpenAPIRegistry, OpenApiGeneratorV3 } from '@asteasolutions/zod-to-openapi';
import { registerAssemblyDocs } from '../features/assembly/assembly.docs.js';
import { registerAuthDocs } from '../features/auth/auth.docs.js';
import { registerBillingDocs } from '../features/billing/billing.docs.js';
import { registerBomDocs } from '../features/bom/bom.docs.js';
import { registerComponentSourcingDocs } from '../features/component-sourcing/component-sourcing.docs.js';
import { registerFabDocs } from '../features/fab/fab.docs.js';
import { registerGerberDocs } from '../features/gerber/gerber.docs.js';
import { registerInvitationsDocs } from '../features/invitations/invitations.docs.js';
import { registerMeDocs } from '../features/me/me.docs.js';
import { registerMpnDocs } from '../features/mpn/mpn.docs.js';
import { registerOrganizationsDocs } from '../features/organizations/index.js';
import { registerPaymentDocs } from '../features/payments/payment.docs.js';
import { registerPnpDocs } from '../features/pnp/pnp.docs.js';
import { registerProjectsDocs } from '../features/projects/projects.docs.js';
import { registerUploadDocs } from '../features/uploads/upload.docs.js';
import { apiErrorSchema } from './helpers.js';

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
  registry.register('ErrorResponse', apiErrorSchema);
  registry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description: 'Cognito access token',
  });

  // Each feature registers its own paths (feature-based ownership).
  registerAuthDocs(registry);
  registerMeDocs(registry);
  registerBillingDocs(registry);
  registerProjectsDocs(registry);
  registerComponentSourcingDocs(registry);
  registerAssemblyDocs(registry);
  registerFabDocs(registry);
  registerInvitationsDocs(registry);
  registerUploadDocs(registry);
  registerBomDocs(registry);
  registerGerberDocs(registry);
  registerPnpDocs(registry);
  registerMpnDocs(registry);
  registerPaymentDocs(registry);
  registerOrganizationsDocs(registry);

  return new OpenApiGeneratorV3(registry.definitions).generateDocument({
    openapi: '3.0.3',
    info: {
      title: 'XOR for Enterprise — API',
      version: '0.1.0',
      description:
        'Multi-tenant B2B backend for the electronics manufacturing lifecycle.',
    },
    servers: [{ url: '/api/v1', description: 'API v1' }],
  });
};

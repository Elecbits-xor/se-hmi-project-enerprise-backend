import type { Express, Request, Response } from 'express';
import swaggerUi from 'swagger-ui-express';
import { buildOpenApiDocument, buildPortalDocuments } from './openapi.js';

/**
 * Mounts the API docs:
 *  - GET /docs                 Swagger UI with a Platform / Customer / Vendor / Neutral switcher
 *  - GET /docs.json            the full OpenAPI document (every portal)
 *  - GET /docs/{portal}.json   one portal's document (only that front door's paths)
 *
 * The three portal documents are the same generated spec filtered by URL prefix, so the UI's
 * top-right dropdown behaves like portal tabs while the feature tags group the endpoints
 * within each. Generated once at startup from the feature Zod schemas. Mounted before helmet
 * in app.ts so Swagger UI's inline assets aren't blocked by the API's strict CSP.
 */
export const mountDocs = (app: Express): void => {
  const full = buildOpenApiDocument();
  const portals = buildPortalDocuments(full);

  const sendJson =
    (doc: unknown) =>
    (_req: Request, res: Response): void => {
      res.json(doc);
    };

  // Raw specs, registered BEFORE the UI mount so the UI's fetches resolve to these routes
  // rather than swagger-ui's static asset handler under /docs.
  app.get('/docs.json', sendJson(full));
  app.get('/docs/platform.json', sendJson(portals.platform));
  app.get('/docs/customer.json', sendJson(portals.customer));
  app.get('/docs/vendor.json', sendJson(portals.vendor));
  app.get('/docs/neutral.json', sendJson(portals.neutral));

  // `explorer: true` renders the spec switcher; `urls` are the portal tabs. No inline doc is
  // passed — the UI loads whichever url is selected (the first by default).
  app.use(
    '/docs',
    swaggerUi.serve,
    swaggerUi.setup(undefined, {
      explorer: true,
      swaggerOptions: {
        urls: [
          { url: '/docs/platform.json', name: 'Platform' },
          { url: '/docs/customer.json', name: 'Customer' },
          { url: '/docs/vendor.json', name: 'Vendor' },
          { url: '/docs/neutral.json', name: 'Neutral' },
        ],
      },
    }),
  );
};

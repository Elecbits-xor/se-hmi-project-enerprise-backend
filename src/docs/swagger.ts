import type { Express, Request, Response } from 'express';
import swaggerUi from 'swagger-ui-express';
import { buildOpenApiDocument } from './openapi.js';

/**
 * Mounts the API docs:
 *  - GET /docs        Swagger UI (interactive)
 *  - GET /docs.json   the raw OpenAPI document
 *
 * The document is generated once at startup from the feature Zod schemas.
 * Mounted before helmet in app.ts so Swagger UI's inline assets aren't blocked
 * by the strict content-security-policy applied to the API.
 */
export const mountDocs = (app: Express): void => {
  const doc = buildOpenApiDocument() as unknown as swaggerUi.JsonObject;

  app.get('/docs.json', (_req: Request, res: Response) => {
    res.json(doc);
  });

  app.use('/docs', swaggerUi.serve, swaggerUi.setup(doc));
};

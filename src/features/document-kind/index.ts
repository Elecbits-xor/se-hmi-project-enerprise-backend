/**
 * Public surface of the document kind module: the neutral and platform routers, their OpenAPI
 * registration, and the service factory.
 *
 * The service is exported because the upload pipeline labels a file through it — `resolveUsable`
 * for a kind the caller picked, `findActive` for one the server chose.
 */
export { documentKindRoutes } from './document-kind.neutral.routes.js';
export { platformDocumentKindRoutes } from './document-kind.platform.routes.js';
export { registerDocumentKindDocs } from './document-kind.docs.js';
export { createDocumentKindService } from './document-kind.service.js';
export type { DocumentKindService } from './document-kind.service.js';
export { createDocumentKindRepository } from './document-kind.repository.js';
export { documentKindCodeOf } from './document-kind.code.js';
export { toDocumentKindSnapshot } from './document-kind.dto.js';
export type { DocumentKind, DocumentKindList } from './document-kind.types.js';

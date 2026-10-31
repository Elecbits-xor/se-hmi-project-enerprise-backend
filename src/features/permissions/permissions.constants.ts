import type { OrgFace } from '../../shared/constants/constants.js';
import type { RouteMap } from './permissions.dto.js';

/**
 * Static, generated facts about the permission catalogue that no table holds.
 *
 * The route lists here are INFORMATIONAL — the authoritative mapping is the
 * `checkPermission(key)` call in each route file, and this exists only so the admin UI can
 * tell an owner what ticking a permission actually covers. It is deliberately a constant and
 * not a table: a route that moved would leave a stale row nobody would notice, whereas a
 * constant moves in the same commit as the router and shows up in the diff.
 *
 * Generated from `docs/permissions/permission-hierarchy.{customer,vendor}.json`, which is the
 * same source as `route-permission-map.md`. Regenerate rather than hand-edit when routes move.
 */

/**
 * Group keys the access editor must not show as folders.
 *
 * `standard-access` is still in the hierarchy payload so a member who holds it expands to
 * ticks on the real folders (Documents, RFQ, …). Hiding the folder itself avoids a second
 * "everything" checkbox beside those groups.
 */
export const HIDDEN_GROUP_KEYS: ReadonlySet<string> = new Set(['standard-access']);

/**
 * Permission key -> the routes it gates, per face.
 *
 * Keyed by face and not by key alone because the two faces share 48 keys — `fab-quote:view`
 * is a customer reading quotes it received and a vendor reading quotes it sent, which are
 * different rows in `permissions` and different routes. One flat map would show a customer
 * the vendor's endpoints.
 */
const ROUTES_BY_FACE: Record<OrgFace, Readonly<Record<string, readonly string[]>>> = {
  customer: {
    'address:create': ['POST /api/v1/customer/orgs/:orgId/addresses'],
    'address:delete': ['DELETE /api/v1/customer/orgs/:orgId/addresses/:id'],
    'address:update': ['PATCH /api/v1/customer/orgs/:orgId/addresses/:id'],
    'address:view': [
      'GET /api/v1/customer/orgs/:orgId/addresses',
      'GET /api/v1/customer/orgs/:orgId/addresses/:id',
    ],
    'assembly-project:create': ['POST /api/v1/customer/orgs/:orgId/assembly/projects'],
    'assembly-project:view': [
      'GET /api/v1/customer/orgs/:orgId/assembly/projects/:id',
      'GET /api/v1/customer/orgs/:orgId/assembly/projects/:projectId/timeline',
    ],
    'assembly-quote:accept': [
      'PUT /api/v1/customer/orgs/:orgId/assembly/projects/:projectId/quotes/selection',
    ],
    'assembly-quote:view': [
      'GET /api/v1/customer/orgs/:orgId/assembly/projects/:projectId/quotes',
    ],
    'billing-profile:create': ['POST /api/v1/customer/orgs/:orgId/billing-profiles'],
    'billing-profile:delete': [
      'DELETE /api/v1/customer/orgs/:orgId/billing-profiles/:id',
    ],
    'billing-profile:update': ['PATCH /api/v1/customer/orgs/:orgId/billing-profiles/:id'],
    'billing-profile:view': [
      'GET /api/v1/customer/orgs/:orgId/billing-profiles',
      'GET /api/v1/customer/orgs/:orgId/billing-profiles/:id',
    ],
    'bom-file:update': ['PATCH /api/v1/customer/orgs/:orgId/bom-files/:id'],
    'bom-file:view': ['GET /api/v1/customer/orgs/:orgId/bom-files/:id'],
    'boxbuild-production:view': [
      'GET /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/dashboard',
    ],
    'boxbuild-project:create': ['POST /api/v1/customer/orgs/:orgId/boxbuild/projects'],
    'boxbuild-project:vendor-specs': [
      'PATCH /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/boards/:boardIndex/sections/:section/vendor-specs',
      'PATCH /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/sections/:section/vendor-specs',
    ],
    'boxbuild-project:view': ['GET /api/v1/customer/orgs/:orgId/boxbuild/projects/:id'],
    'boxbuild-quote:accept': [
      'PUT /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/client-quotes/:quoteId/feedback',
      'PUT /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/quotes/selection',
    ],
    'boxbuild-quote:view': [
      'GET /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/assembly-sops',
      'GET /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/client-quotes',
      'GET /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/quotes',
    ],
    'boxbuild-requirement:submit': [
      'POST /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/submit-requirements',
    ],
    'boxbuild-requirement:update': [
      'DELETE /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/slot-notes/:queryId',
      'PATCH /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/boards/:boardIndex/sections/:section',
      'PATCH /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/sections/:section',
      'POST /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/boards/:boardIndex/sections/:section/files',
      'POST /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/boards/:boardIndex/sections/:section/files/remove',
      'POST /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/queries/:queryId/answer',
      'POST /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/sections/:section/files',
      'POST /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/sections/:section/files/remove',
      'POST /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/sourcing-sections',
      'PUT /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/engagement',
      'PUT /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/firmware-boards',
      'PUT /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/slot-notes',
    ],
    'boxbuild-requirement:view': [
      'GET /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/boards/:boardIndex/sections/:section',
      'GET /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/firmware-boards',
      'GET /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/queries',
      'GET /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/sections',
      'GET /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/sections/:section',
    ],
    'boxbuild-review:view': [
      'GET /api/v1/customer/orgs/:orgId/boxbuild/projects/:projectId/reviews',
    ],
    'capa:close': ['POST /api/v1/customer/orgs/:orgId/capas/:id/close'],
    'capa:create': [
      'GET /api/v1/customer/orgs/:orgId/capas/eligible-ncrs',
      'POST /api/v1/customer/orgs/:orgId/capas',
    ],
    'capa:update': ['PATCH /api/v1/customer/orgs/:orgId/capas/:id'],
    'capa:view': [
      'GET /api/v1/customer/orgs/:orgId/capas',
      'GET /api/v1/customer/orgs/:orgId/capas/:id',
    ],
    'chat:send': ['POST /api/v1/customer/orgs/:orgId/projects/:projectId/chat/messages'],
    'chat:view': [
      'GET /api/v1/customer/orgs/:orgId/projects/:projectId/chat/threads',
      'GET /api/v1/customer/orgs/:orgId/projects/:projectId/chat/threads/:threadId/messages',
      'GET /api/v1/customer/orgs/:orgId/projects/:projectId/chat/unread-count',
      'POST /api/v1/customer/orgs/:orgId/projects/:projectId/chat/threads/:threadId/read',
    ],
    'container:create': ['POST /api/v1/customer/orgs/:orgId/containers'],
    'container:update': ['PATCH /api/v1/customer/orgs/:orgId/containers/:id'],
    'container:view': [
      'GET /api/v1/customer/orgs/:orgId/containers',
      'GET /api/v1/customer/orgs/:orgId/containers/:id',
    ],
    'document:revoke-share': [
      'DELETE /api/v1/customer/orgs/:orgId/documents/:id/shares/:shareId',
    ],
    'document:share': [
      'GET /api/v1/customer/orgs/:orgId/documents/:id/shares',
      'POST /api/v1/customer/orgs/:orgId/documents/:id/shares',
    ],
    'document:view': [
      'GET /api/v1/customer/orgs/:orgId/documents',
      'GET /api/v1/customer/orgs/:orgId/documents/:id',
    ],
    'fab-project:create': ['POST /api/v1/customer/orgs/:orgId/fab/projects'],
    'fab-project:view': [
      'GET /api/v1/customer/orgs/:orgId/fab/projects/:id',
      'GET /api/v1/customer/orgs/:orgId/fab/projects/:projectId/timeline',
    ],
    'fab-quote:accept': [
      'PUT /api/v1/customer/orgs/:orgId/fab/projects/:projectId/quotes/selection',
    ],
    'fab-quote:view': ['GET /api/v1/customer/orgs/:orgId/fab/projects/:projectId/quotes'],
    'facility-aisle:create': ['POST /api/v1/customer/orgs/:orgId/storage/aisles'],
    'facility-aisle:update': ['PATCH /api/v1/customer/orgs/:orgId/storage/aisles/:id'],
    'facility-aisle:view': [
      'GET /api/v1/customer/orgs/:orgId/storage/aisles',
      'GET /api/v1/customer/orgs/:orgId/storage/aisles/:id',
    ],
    'facility-bin:create': ['POST /api/v1/customer/orgs/:orgId/storage/bins'],
    'facility-bin:update': ['PATCH /api/v1/customer/orgs/:orgId/storage/bins/:id'],
    'facility-bin:view': [
      'GET /api/v1/customer/orgs/:orgId/storage/bins',
      'GET /api/v1/customer/orgs/:orgId/storage/bins/:id',
    ],
    'facility-plant:create': ['POST /api/v1/customer/orgs/:orgId/facilities/plants'],
    'facility-plant:update': ['PATCH /api/v1/customer/orgs/:orgId/facilities/plants/:id'],
    'facility-plant:view': [
      'GET /api/v1/customer/orgs/:orgId/facilities/plants',
      'GET /api/v1/customer/orgs/:orgId/facilities/plants/:id',
    ],
    'facility-rack:create': ['POST /api/v1/customer/orgs/:orgId/storage/racks'],
    'facility-rack:update': ['PATCH /api/v1/customer/orgs/:orgId/storage/racks/:id'],
    'facility-rack:view': [
      'GET /api/v1/customer/orgs/:orgId/storage/racks',
      'GET /api/v1/customer/orgs/:orgId/storage/racks/:id',
    ],
    'facility-shelve:create': ['POST /api/v1/customer/orgs/:orgId/storage/shelves'],
    'facility-shelve:update': ['PATCH /api/v1/customer/orgs/:orgId/storage/shelves/:id'],
    'facility-shelve:view': [
      'GET /api/v1/customer/orgs/:orgId/storage/shelves',
      'GET /api/v1/customer/orgs/:orgId/storage/shelves/:id',
    ],
    'facility-warehouse:create': [
      'POST /api/v1/customer/orgs/:orgId/facilities/warehouses',
    ],
    'facility-warehouse:update': [
      'PATCH /api/v1/customer/orgs/:orgId/facilities/warehouses/:id',
    ],
    'facility-warehouse:view': [
      'GET /api/v1/customer/orgs/:orgId/facilities/warehouses',
      'GET /api/v1/customer/orgs/:orgId/facilities/warehouses/:id',
    ],
    'facility-zone:create': ['POST /api/v1/customer/orgs/:orgId/storage/zones'],
    'facility-zone:update': ['PATCH /api/v1/customer/orgs/:orgId/storage/zones/:id'],
    'facility-zone:view': [
      'GET /api/v1/customer/orgs/:orgId/storage/zones',
      'GET /api/v1/customer/orgs/:orgId/storage/zones/:id',
    ],
    'fx-rate:view': ['GET /api/v1/fx/rates'],
    'gerber-file:view': ['GET /api/v1/customer/orgs/:orgId/gerber-files/:id'],
    'grn:cancel': ['POST /api/v1/customer/orgs/:orgId/grns/:id/cancel'],
    'grn:create': ['POST /api/v1/customer/orgs/:orgId/inwards/:id/grns'],
    'grn:issue': ['POST /api/v1/customer/orgs/:orgId/grns/:id/issue'],
    'grn:update': [
      'DELETE /api/v1/customer/orgs/:orgId/grns/:id/lines/:lineId',
      'PATCH /api/v1/customer/orgs/:orgId/grns/:id/lines/:lineId',
      'POST /api/v1/customer/orgs/:orgId/grns/:id/lines',
    ],
    'grn:view': [
      'GET /api/v1/customer/orgs/:orgId/grns',
      'GET /api/v1/customer/orgs/:orgId/grns/:id',
    ],
    'incoming-invite:accept': [
      'POST /api/v1/customer/orgs/:orgId/incoming-invites/:id/finalize',
    ],
    'incoming-invite:decline': [
      'POST /api/v1/customer/orgs/:orgId/incoming-invites/:id/decline',
    ],
    'incoming-invite:view': ['GET /api/v1/customer/orgs/:orgId/incoming-invites'],
    'inventory-item:create': [
      'POST /api/v1/customer/orgs/:orgId/inventory/items',
      'GET /api/v1/customer/orgs/:orgId/inventory/mpn-lookup',
    ],
    'inventory-item:update': ['PATCH /api/v1/customer/orgs/:orgId/inventory/items/:id'],
    'inventory-item:view': [
      'GET /api/v1/customer/orgs/:orgId/inventory/items',
      'GET /api/v1/customer/orgs/:orgId/inventory/items/:id',
    ],
    'inventory-packaging:create': [
      'POST /api/v1/customer/orgs/:orgId/inventory/items/:itemId/packagings',
    ],
    'inventory-packaging:delete': [
      'DELETE /api/v1/customer/orgs/:orgId/inventory/items/:itemId/packagings/:packagingId',
    ],
    'inventory-packaging:update': [
      'PATCH /api/v1/customer/orgs/:orgId/inventory/items/:itemId/packagings/:packagingId',
    ],
    'inward-discrepancy:create': [
      'POST /api/v1/customer/orgs/:orgId/inwards/:id/discrepancies',
    ],
    'inward-discrepancy:update': [
      'PATCH /api/v1/customer/orgs/:orgId/inwards/:id/discrepancies/:discrepancyId',
    ],
    'inward-discrepancy:view': [
      'GET /api/v1/customer/orgs/:orgId/inwards/:id/discrepancies',
    ],
    'inward:create': [
      'POST /api/v1/customer/orgs/:orgId/inwards',
      'POST /api/v1/customer/orgs/:orgId/inwards/from-order/:orderId',
    ],
    'inward:gate-entry': ['PATCH /api/v1/customer/orgs/:orgId/inwards/:id/gate-entry'],
    'inward:update': [
      'PATCH /api/v1/customer/orgs/:orgId/inwards/:id/lines/:lineId',
      'POST /api/v1/customer/orgs/:orgId/inwards/:id/lines',
    ],
    'inward:view': [
      'GET /api/v1/customer/orgs/:orgId/inwards',
      'GET /api/v1/customer/orgs/:orgId/inwards/:id',
    ],
    'iqc-aql-plan:create': ['POST /api/v1/customer/orgs/:orgId/iqc/aql-plans'],
    'iqc-aql-plan:delete': ['DELETE /api/v1/customer/orgs/:orgId/iqc/aql-plans/:id'],
    'iqc-aql-plan:update': ['PATCH /api/v1/customer/orgs/:orgId/iqc/aql-plans/:id'],
    'iqc-aql-plan:view': [
      'GET /api/v1/customer/orgs/:orgId/iqc/aql-plans',
      'GET /api/v1/customer/orgs/:orgId/iqc/aql-plans/:id',
      'GET /api/v1/customer/orgs/:orgId/iqc/aql-plans/:id/resolve',
      'GET /api/v1/customer/orgs/:orgId/iqc/aql-plans/:id/resolve-sampling',
    ],
    'iqc-audit-log:view': ['GET /api/v1/customer/orgs/:orgId/iqc/audit-logs'],
    'iqc-checklist:create': ['POST /api/v1/customer/orgs/:orgId/iqc/checklists'],
    'iqc-checklist:delete': ['DELETE /api/v1/customer/orgs/:orgId/iqc/checklists/:id'],
    'iqc-checklist:publish': [
      'POST /api/v1/customer/orgs/:orgId/iqc/checklists/:id/publish',
    ],
    'iqc-checklist:update': ['PATCH /api/v1/customer/orgs/:orgId/iqc/checklists/:id'],
    'iqc-checklist:view': [
      'GET /api/v1/customer/orgs/:orgId/iqc/checklists',
      'GET /api/v1/customer/orgs/:orgId/iqc/checklists/:id',
    ],
    'iqc-failure-reason:create': [
      'POST /api/v1/customer/orgs/:orgId/iqc/failure-reasons',
    ],
    'iqc-failure-reason:delete': [
      'DELETE /api/v1/customer/orgs/:orgId/iqc/failure-reasons/:id',
    ],
    'iqc-failure-reason:update': [
      'PATCH /api/v1/customer/orgs/:orgId/iqc/failure-reasons/:id',
      'PATCH /api/v1/customer/orgs/:orgId/iqc/failure-reasons/:id/toggle-active',
    ],
    'iqc-failure-reason:view': ['GET /api/v1/customer/orgs/:orgId/iqc/failure-reasons'],
    'iqc-setting:update': ['PATCH /api/v1/customer/orgs/:orgId/iqc/settings'],
    'iqc-setting:view': ['GET /api/v1/customer/orgs/:orgId/iqc/settings'],
    'iqc-task:approve': [
      'POST /api/v1/customer/orgs/:orgId/iqc/tasks/:id/approve',
      'POST /api/v1/customer/orgs/:orgId/iqc/tasks/:id/putaway',
    ],
    'iqc-task:assign': ['POST /api/v1/customer/orgs/:orgId/iqc/tasks/:id/assign'],
    'iqc-task:create': ['POST /api/v1/customer/orgs/:orgId/iqc/tasks/generate-from-grn'],
    'iqc-task:reject': ['POST /api/v1/customer/orgs/:orgId/iqc/tasks/:id/reject'],
    'iqc-task:request-reinspection': [
      'POST /api/v1/customer/orgs/:orgId/iqc/tasks/:id/request-reinspection',
    ],
    'iqc-task:start': [
      'PATCH /api/v1/customer/orgs/:orgId/iqc/tasks/:id/sample',
      'POST /api/v1/customer/orgs/:orgId/iqc/tasks/:id/start',
    ],
    'iqc-task:submit': ['POST /api/v1/customer/orgs/:orgId/iqc/tasks/:id/submit'],
    'iqc-task:view': [
      'GET /api/v1/customer/orgs/:orgId/iqc/tasks',
      'GET /api/v1/customer/orgs/:orgId/iqc/tasks/:id',
      'GET /api/v1/customer/orgs/:orgId/iqc/tasks/:id/timeline',
      'GET /api/v1/customer/orgs/:orgId/iqc/tasks/summary',
    ],
    'material-category:create': ['POST /api/v1/customer/orgs/:orgId/material-categories'],
    'material-category:update': [
      'PATCH /api/v1/customer/orgs/:orgId/material-categories/:id',
    ],
    'material-category:view': ['GET /api/v1/customer/orgs/:orgId/material-categories'],
    'member-invitation:create': ['POST /api/v1/customer/orgs/:orgId/invitations'],
    'member-invitation:revoke': [
      'POST /api/v1/customer/orgs/:orgId/invitations/:id/revoke',
    ],
    'member-invitation:view': ['GET /api/v1/customer/orgs/:orgId/invitations'],
    'member:remove': ['DELETE /api/v1/customer/orgs/:orgId/members/:membershipId'],
    'member:update': ['PATCH /api/v1/customer/orgs/:orgId/members/:membershipId'],
    'member:view': ['GET /api/v1/customer/orgs/:orgId/members'],
    'mpn:lookup': ['POST /api/v1/mpn/lookup'],
    'ncr-from-iqc:create': ['POST /api/v1/customer/orgs/:orgId/ncrs/from-iqc/:iqcTaskId'],
    'ncr-summary:view': ['GET /api/v1/customer/orgs/:orgId/ncrs/summary'],
    'ncr:close': ['POST /api/v1/customer/orgs/:orgId/ncrs/:id/close'],
    'ncr:create': [
      'GET /api/v1/customer/orgs/:orgId/ncrs/eligible-iqc-tasks',
      'POST /api/v1/customer/orgs/:orgId/ncrs',
    ],
    'ncr:disposition': ['POST /api/v1/customer/orgs/:orgId/ncrs/:id/disposition'],
    'ncr:update': ['PATCH /api/v1/customer/orgs/:orgId/ncrs/:id'],
    'ncr:view': [
      'GET /api/v1/customer/orgs/:orgId/ncrs',
      'GET /api/v1/customer/orgs/:orgId/ncrs/:id',
    ],
    'order:view': [
      'GET /api/v1/customer/orgs/:orgId/orders',
      'GET /api/v1/customer/orgs/:orgId/orders/:orderId',
    ],
    'org-term:create': ['POST /api/v1/customer/orgs/:orgId/terms'],
    'org-term:update': ['PATCH /api/v1/customer/orgs/:orgId/terms/:id'],
    'org-term:view': [
      'GET /api/v1/customer/orgs/:orgId/terms',
      'GET /api/v1/customer/orgs/:orgId/terms/:id',
    ],
    'organization:enable-face': ['POST /api/v1/customer/orgs/:orgId/enable-vendor-face'],
    'organization:update': ['PATCH /api/v1/customer/orgs/:orgId'],
    'organization:view': ['GET /api/v1/customer/orgs/:orgId'],
    'partner-invite:create': ['POST /api/v1/customer/orgs/:orgId/vendor-invites'],
    'partner-invite:revoke': [
      'POST /api/v1/customer/orgs/:orgId/vendor-invites/:id/revoke',
    ],
    'partner-invite:view': ['GET /api/v1/customer/orgs/:orgId/vendor-invites'],
    'payment:create': [
      'POST /api/v1/customer/orgs/:orgId/payments/checkout',
      'POST /api/v1/customer/orgs/:orgId/payments/installments/:installmentId/pay',
      'POST /api/v1/customer/orgs/:orgId/payments/verify',
    ],
    'payment:view': [
      'GET /api/v1/customer/orgs/:orgId/payments/:id',
      'GET /api/v1/customer/orgs/:orgId/payments/project/:projectId',
    ],
    'pi:respond': [
      'POST /api/v1/customer/orgs/:orgId/po/projects/:projectId/pi-response',
    ],
    'pnp-file:update': ['PATCH /api/v1/customer/orgs/:orgId/pnp-files/:id'],
    'pnp-file:view': ['GET /api/v1/customer/orgs/:orgId/pnp-files/:id'],
    'po:create': ['POST /api/v1/customer/orgs/:orgId/po/projects/:projectId'],
    'po:view': [
      'GET /api/v1/customer/orgs/:orgId/po',
      'GET /api/v1/customer/orgs/:orgId/po/projects/:projectId',
      'GET /api/v1/customer/orgs/:orgId/po/projects/:projectId/vendors/:vendorOrgId/documents/:kind',
    ],
    'project:view': ['GET /api/v1/customer/orgs/:orgId/projects'],
    'receipt:view': ['GET /api/v1/customer/orgs/:orgId/payments/receipts/:id'],
    'rfq:send': ['POST /api/v1/customer/orgs/:orgId/rfq/projects/:projectId/recipients'],
    'rfq:view': ['GET /api/v1/customer/orgs/:orgId/rfq/projects/:projectId/recipients'],
    'shipment:view': [
      'GET /api/v1/customer/orgs/:orgId/orders/:orderId/shipments/:shipmentId',
    ],
    'sourcing-project:create': [
      'PATCH /api/v1/customer/orgs/:orgId/component-sourcing/projects/:projectId',
      'PATCH /api/v1/customer/orgs/:orgId/sourcing/projects/:projectId',
      'POST /api/v1/customer/orgs/:orgId/component-sourcing/projects',
      'POST /api/v1/customer/orgs/:orgId/sourcing/projects',
      'PUT /api/v1/customer/orgs/:orgId/component-sourcing/lines/:lineId/category',
      'PUT /api/v1/customer/orgs/:orgId/sourcing/lines/:lineId/category',
    ],
    'sourcing-project:view': [
      'GET /api/v1/customer/orgs/:orgId/component-sourcing/projects/:id',
      'GET /api/v1/customer/orgs/:orgId/component-sourcing/projects/:projectId',
      'GET /api/v1/customer/orgs/:orgId/component-sourcing/projects/:projectId/timeline',
      'GET /api/v1/customer/orgs/:orgId/sourcing/projects/:id',
      'GET /api/v1/customer/orgs/:orgId/sourcing/projects/:projectId',
      'GET /api/v1/customer/orgs/:orgId/sourcing/projects/:projectId/timeline',
    ],
    'sourcing-quote:accept': [
      'PATCH /api/v1/customer/orgs/:orgId/sourcing/projects/:projectId/selections',
      'PATCH /api/v1/customer/orgs/:orgId/component-sourcing/projects/:projectId/selections',
    ],
    'sourcing-quote:view': [
      'GET /api/v1/customer/orgs/:orgId/sourcing/bom-files/:bomFileId/quotations',
      'GET /api/v1/customer/orgs/:orgId/component-sourcing/bom-files/:bomFileId/quotations',
      'GET /api/v1/customer/orgs/:orgId/sourcing/projects/:projectId/vendor-totals',
      'GET /api/v1/customer/orgs/:orgId/component-sourcing/projects/:projectId/vendor-totals',
    ],
    'stock:adjust': [
      'POST /api/v1/customer/orgs/:orgId/stock/add',
      'POST /api/v1/customer/orgs/:orgId/stock/adjust',
    ],
    'stock:putaway': ['POST /api/v1/customer/orgs/:orgId/stock/putaway'],
    'stock:view': [
      'GET /api/v1/customer/orgs/:orgId/stock/demand/projects/:projectId',
      'GET /api/v1/customer/orgs/:orgId/stock/demand/projects/:projectId/to-buy.xlsx',
      'GET /api/v1/customer/orgs/:orgId/stock/movements',
      'GET /api/v1/customer/orgs/:orgId/stock/positions',
      'GET /api/v1/customer/orgs/:orgId/stock/putaway/pending',
      'GET /api/v1/customer/orgs/:orgId/storage/putaway-suggestions',
    ],
    'storage-rule:update': [
      'POST /api/v1/customer/orgs/:orgId/storage/category-rules/preview',
      'PUT /api/v1/customer/orgs/:orgId/storage/category-rules',
    ],
    'storage-rule:view': ['GET /api/v1/customer/orgs/:orgId/storage/category-rules'],
    'submission:create': ['POST /api/v1/customer/orgs/:orgId/submissions'],
    'upload:delete': ['DELETE /api/v1/customer/orgs/:orgId/uploads/:fileType'],
    'upload:upload': ['POST /api/v1/customer/orgs/:orgId/uploads/:fileType'],
    'vendor-link:remove': ['POST /api/v1/customer/orgs/:orgId/vendors/:id/remove'],
    'vendor-link:view': [
      'GET /api/v1/customer/orgs/:orgId/vendors',
      'GET /api/v1/customer/orgs/:orgId/vendors/:vendorOrgId',
    ],
    'vendor-return-note:create': [
      'GET /api/v1/customer/orgs/:orgId/ncrs/return-notes/eligible-ncrs',
      'POST /api/v1/customer/orgs/:orgId/ncrs/return-notes',
    ],
    'vendor-return-note:view': [
      'GET /api/v1/customer/orgs/:orgId/ncrs/return-notes',
      'GET /api/v1/customer/orgs/:orgId/ncrs/return-notes/:id',
    ],
  },
  vendor: {
    'address:create': ['POST /api/v1/vendor/orgs/:orgId/addresses'],
    'address:delete': ['DELETE /api/v1/vendor/orgs/:orgId/addresses/:id'],
    'address:update': ['PATCH /api/v1/vendor/orgs/:orgId/addresses/:id'],
    'address:view': [
      'GET /api/v1/vendor/orgs/:orgId/addresses',
      'GET /api/v1/vendor/orgs/:orgId/addresses/:id',
    ],
    'ask-ai:manage': ['PUT /api/v1/vendor/orgs/:orgId/projects/:projectId/ask-ai'],
    'assembly-quote:create': [
      'POST /api/v1/vendor/orgs/:orgId/assembly/projects/:projectId/quotes',
    ],
    'assembly-quote:forward': [
      'PUT /api/v1/vendor/orgs/:orgId/assembly/projects/:projectId/quotes/selection',
    ],
    'assembly-quote:update': [
      'PUT /api/v1/vendor/orgs/:orgId/assembly/projects/:projectId/quotes/:offerId',
    ],
    'assembly-quote:view': [
      'GET /api/v1/vendor/orgs/:orgId/assembly/projects/:projectId/quotes',
    ],
    'billing-profile:create': ['POST /api/v1/vendor/orgs/:orgId/billing-profiles'],
    'billing-profile:delete': ['DELETE /api/v1/vendor/orgs/:orgId/billing-profiles/:id'],
    'billing-profile:update': ['PATCH /api/v1/vendor/orgs/:orgId/billing-profiles/:id'],
    'billing-profile:view': [
      'GET /api/v1/vendor/orgs/:orgId/billing-profiles',
      'GET /api/v1/vendor/orgs/:orgId/billing-profiles/:id',
    ],
    'boxbuild-production:update': [
      'DELETE /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/media/:mediaId',
      'PATCH /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/production',
      'PATCH /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/rework/:ticketId',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/media',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/stages/:stage/complete',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/stages/:stage/start',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/units',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/units/:unitId/runs',
      'PUT /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/stages/:stage/status',
    ],
    'boxbuild-production:view': [
      'GET /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/production',
    ],
    'boxbuild-project:view': [
      'GET /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/files/:documentId',
    ],
    'boxbuild-quote:create': [
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/costing-sheets',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/quotes',
    ],
    'boxbuild-quote:forward': [
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/assembly-sop/issue',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/assembly-sop/withdraw',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/client-quote/publish',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/client-quote/withdraw',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/costing-sheets/client-quote/send',
      'PUT /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/quotes/selection',
    ],
    'boxbuild-quote:update': [
      'DELETE /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/assembly-sop',
      'PUT /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/assembly-sop',
      'DELETE /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/client-quote',
      'PUT /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/client-quote',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/client-quote/approve',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/client-quote/import',
      'DELETE /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/costing-sheets/:sheetId',
      'PUT /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/costing-sheets/:sheetId',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/costing-sheets/:sheetId/check',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/costing-sheets/:sheetId/reopen',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/costing-sheets/:sheetId/submit',
      'PATCH /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/quotes/:offerId',
      'PUT /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/quotes/:offerId/lines/:lineKind',
    ],
    'boxbuild-quote:view': [
      'GET /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/assembly-sop',
      'GET /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/client-quote',
      'GET /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/costing-sheets',
      'GET /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/costing-sheets/:sheetId',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/costing-sheets/:sheetId/run-checks',
      'GET /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/costing-sheets/client-quote/preview',
      'GET /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/quotes',
    ],
    'boxbuild-review:approve': [
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/review/approve-all',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/approve',
    ],
    'boxbuild-review:reject': [
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/reject',
    ],
    'boxbuild-review:request-changes': [
      'DELETE /api/v1/vendor/orgs/:orgId/boxbuild/intake/projects/:projectId/queries/:queryId',
      'DELETE /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/change-requests/:requestId',
      'PATCH /api/v1/vendor/orgs/:orgId/boxbuild/intake/projects/:projectId/queries/:queryId',
      'PATCH /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/change-requests/:requestId',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/intake/projects/:projectId/queries',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/review/send-all-back',
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/request-changes',
    ],
    'boxbuild-review:reset': [
      'POST /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/reset',
    ],
    'boxbuild-review:view': [
      'GET /api/v1/vendor/orgs/:orgId/boxbuild/intake/projects',
      'GET /api/v1/vendor/orgs/:orgId/boxbuild/intake/projects/:projectId',
      'GET /api/v1/vendor/orgs/:orgId/boxbuild/intake/projects/:projectId/files/:documentId',
      'GET /api/v1/vendor/orgs/:orgId/boxbuild/projects/:projectId/review',
    ],
    'chat:send': ['POST /api/v1/vendor/orgs/:orgId/projects/:projectId/chat/messages'],
    'chat:view': [
      'GET /api/v1/vendor/orgs/:orgId/projects/:projectId/chat/threads',
      'GET /api/v1/vendor/orgs/:orgId/projects/:projectId/chat/threads/:threadId/messages',
      'GET /api/v1/vendor/orgs/:orgId/projects/:projectId/chat/unread-count',
      'POST /api/v1/vendor/orgs/:orgId/projects/:projectId/chat/threads/:threadId/read',
    ],
    'container:create': ['POST /api/v1/vendor/orgs/:orgId/containers'],
    'container:update': ['PATCH /api/v1/vendor/orgs/:orgId/containers/:id'],
    'container:view': [
      'GET /api/v1/vendor/orgs/:orgId/containers',
      'GET /api/v1/vendor/orgs/:orgId/containers/:id',
    ],
    'customer-link:view': ['GET /api/v1/vendor/orgs/:orgId/customers'],
    'document:revoke-share': [
      'DELETE /api/v1/vendor/orgs/:orgId/documents/:id/shares/:shareId',
    ],
    'document:share': [
      'GET /api/v1/vendor/orgs/:orgId/documents/:id/shares',
      'POST /api/v1/vendor/orgs/:orgId/documents/:id/shares',
    ],
    'document:view': [
      'GET /api/v1/vendor/orgs/:orgId/documents',
      'GET /api/v1/vendor/orgs/:orgId/documents/:id',
    ],
    'fab-quote:create': [
      'POST /api/v1/vendor/orgs/:orgId/fab/projects/:projectId/quotes',
      'POST /api/v1/vendor/orgs/:orgId/fab/projects/:projectId/quotes/refresh',
    ],
    'fab-quote:forward': [
      'PUT /api/v1/vendor/orgs/:orgId/fab/projects/:projectId/quotes/selection',
    ],
    'fab-quote:update': [
      'PUT /api/v1/vendor/orgs/:orgId/fab/projects/:projectId/quotes/:offerId',
    ],
    'fab-quote:view': ['GET /api/v1/vendor/orgs/:orgId/fab/projects/:projectId/quotes'],
    'facility-aisle:create': ['POST /api/v1/vendor/orgs/:orgId/storage/aisles'],
    'facility-aisle:update': ['PATCH /api/v1/vendor/orgs/:orgId/storage/aisles/:id'],
    'facility-aisle:view': [
      'GET /api/v1/vendor/orgs/:orgId/storage/aisles',
      'GET /api/v1/vendor/orgs/:orgId/storage/aisles/:id',
    ],
    'facility-bin:create': ['POST /api/v1/vendor/orgs/:orgId/storage/bins'],
    'facility-bin:update': ['PATCH /api/v1/vendor/orgs/:orgId/storage/bins/:id'],
    'facility-bin:view': [
      'GET /api/v1/vendor/orgs/:orgId/storage/bins',
      'GET /api/v1/vendor/orgs/:orgId/storage/bins/:id',
    ],
    'facility-plant:create': ['POST /api/v1/vendor/orgs/:orgId/facilities/plants'],
    'facility-plant:update': ['PATCH /api/v1/vendor/orgs/:orgId/facilities/plants/:id'],
    'facility-plant:view': [
      'GET /api/v1/vendor/orgs/:orgId/facilities/plants',
      'GET /api/v1/vendor/orgs/:orgId/facilities/plants/:id',
    ],
    'facility-rack:create': ['POST /api/v1/vendor/orgs/:orgId/storage/racks'],
    'facility-rack:update': ['PATCH /api/v1/vendor/orgs/:orgId/storage/racks/:id'],
    'facility-rack:view': [
      'GET /api/v1/vendor/orgs/:orgId/storage/racks',
      'GET /api/v1/vendor/orgs/:orgId/storage/racks/:id',
    ],
    'facility-shelve:create': ['POST /api/v1/vendor/orgs/:orgId/storage/shelves'],
    'facility-shelve:update': ['PATCH /api/v1/vendor/orgs/:orgId/storage/shelves/:id'],
    'facility-shelve:view': [
      'GET /api/v1/vendor/orgs/:orgId/storage/shelves',
      'GET /api/v1/vendor/orgs/:orgId/storage/shelves/:id',
    ],
    'facility-warehouse:create': [
      'POST /api/v1/vendor/orgs/:orgId/facilities/warehouses',
    ],
    'facility-warehouse:update': [
      'PATCH /api/v1/vendor/orgs/:orgId/facilities/warehouses/:id',
    ],
    'facility-warehouse:view': [
      'GET /api/v1/vendor/orgs/:orgId/facilities/warehouses',
      'GET /api/v1/vendor/orgs/:orgId/facilities/warehouses/:id',
    ],
    'facility-zone:create': ['POST /api/v1/vendor/orgs/:orgId/storage/zones'],
    'facility-zone:update': ['PATCH /api/v1/vendor/orgs/:orgId/storage/zones/:id'],
    'facility-zone:view': [
      'GET /api/v1/vendor/orgs/:orgId/storage/zones',
      'GET /api/v1/vendor/orgs/:orgId/storage/zones/:id',
    ],
    'fx-rate:view': ['GET /api/v1/fx/rates'],
    'incoming-invite:accept': [
      'POST /api/v1/vendor/orgs/:orgId/incoming-invites/:id/finalize',
    ],
    'incoming-invite:decline': [
      'POST /api/v1/vendor/orgs/:orgId/incoming-invites/:id/decline',
    ],
    'incoming-invite:view': ['GET /api/v1/vendor/orgs/:orgId/incoming-invites'],
    'inventory-item:create': [
      'POST /api/v1/vendor/orgs/:orgId/inventory/items',
      'GET /api/v1/vendor/orgs/:orgId/inventory/mpn-lookup',
    ],
    'inventory-item:update': ['PATCH /api/v1/vendor/orgs/:orgId/inventory/items/:id'],
    'inventory-item:view': [
      'GET /api/v1/vendor/orgs/:orgId/inventory/items',
      'GET /api/v1/vendor/orgs/:orgId/inventory/items/:id',
    ],
    'inventory-packaging:create': [
      'POST /api/v1/vendor/orgs/:orgId/inventory/items/:itemId/packagings',
    ],
    'inventory-packaging:delete': [
      'DELETE /api/v1/vendor/orgs/:orgId/inventory/items/:itemId/packagings/:packagingId',
    ],
    'inventory-packaging:update': [
      'PATCH /api/v1/vendor/orgs/:orgId/inventory/items/:itemId/packagings/:packagingId',
    ],
    'material-category:create': ['POST /api/v1/vendor/orgs/:orgId/material-categories'],
    'material-category:update': [
      'PATCH /api/v1/vendor/orgs/:orgId/material-categories/:id',
    ],
    'material-category:view': ['GET /api/v1/vendor/orgs/:orgId/material-categories'],
    'member-invitation:create': ['POST /api/v1/vendor/orgs/:orgId/invitations'],
    'member-invitation:revoke': [
      'POST /api/v1/vendor/orgs/:orgId/invitations/:id/revoke',
    ],
    'member-invitation:view': ['GET /api/v1/vendor/orgs/:orgId/invitations'],
    'member:remove': ['DELETE /api/v1/vendor/orgs/:orgId/members/:membershipId'],
    'member:update': ['PATCH /api/v1/vendor/orgs/:orgId/members/:membershipId'],
    'member:view': ['GET /api/v1/vendor/orgs/:orgId/members'],
    'mpn:lookup': ['POST /api/v1/mpn/lookup'],
    'order:view': [
      'GET /api/v1/vendor/orgs/:orgId/orders',
      'GET /api/v1/vendor/orgs/:orgId/orders/:orderId',
    ],
    'org-term:create': ['POST /api/v1/vendor/orgs/:orgId/terms'],
    'org-term:update': ['PATCH /api/v1/vendor/orgs/:orgId/terms/:id'],
    'org-term:view': [
      'GET /api/v1/vendor/orgs/:orgId/terms',
      'GET /api/v1/vendor/orgs/:orgId/terms/:id',
    ],
    'organization:enable-face': ['POST /api/v1/vendor/orgs/:orgId/enable-customer-face'],
    'organization:update': ['PATCH /api/v1/vendor/orgs/:orgId'],
    'organization:view': ['GET /api/v1/vendor/orgs/:orgId'],
    'partner-invite:create': ['POST /api/v1/vendor/orgs/:orgId/customer-invites'],
    'partner-invite:revoke': [
      'POST /api/v1/vendor/orgs/:orgId/customer-invites/:id/revoke',
    ],
    'partner-invite:view': ['GET /api/v1/vendor/orgs/:orgId/customer-invites'],
    'payment:view': ['GET /api/v1/vendor/orgs/:orgId/payments/project/:projectId'],
    'pi:create': ['POST /api/v1/vendor/orgs/:orgId/po/projects/:projectId/pi'],
    'po:respond': ['POST /api/v1/vendor/orgs/:orgId/po/projects/:projectId/po-response'],
    'po:view': [
      'GET /api/v1/vendor/orgs/:orgId/po',
      'GET /api/v1/vendor/orgs/:orgId/po/projects/:projectId',
      'GET /api/v1/vendor/orgs/:orgId/po/projects/:projectId/documents/:kind',
    ],
    'receipt:view': ['GET /api/v1/vendor/orgs/:orgId/payments/receipts/:id'],
    'rfq:view': [
      'GET /api/v1/vendor/orgs/:orgId/rfq',
      'GET /api/v1/vendor/orgs/:orgId/rfq/projects/:projectId',
      'GET /api/v1/vendor/orgs/:orgId/rfq/projects/:projectId/timeline',
      'GET /api/v1/vendor/orgs/:orgId/stock/demand',
      'GET /api/v1/vendor/orgs/:orgId/stock/demand/projects/:projectId',
      'GET /api/v1/vendor/orgs/:orgId/stock/demand/projects/:projectId/to-buy.xlsx',
      'POST /api/v1/vendor/orgs/:orgId/rfq/projects/:projectId/copy',
    ],
    'shipment:create': ['POST /api/v1/vendor/orgs/:orgId/orders/:orderId/shipments'],
    'shipment:transition': [
      'POST /api/v1/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/transition',
    ],
    'shipment:update': [
      'DELETE /api/v1/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/documents/:documentRowId',
      'PATCH /api/v1/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId',
      'PATCH /api/v1/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/tracking',
      'POST /api/v1/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/challan',
      'POST /api/v1/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/challan/cancel',
      'POST /api/v1/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/challan/document',
      'POST /api/v1/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/documents',
      'POST /api/v1/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/events',
    ],
    'shipment:view': [
      'GET /api/v1/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId',
    ],
    'sourcing-quote:create': [
      'POST /api/v1/vendor/orgs/:orgId/sourcing/projects/:projectId/quotes',
      'POST /api/v1/vendor/orgs/:orgId/component-sourcing/projects/:projectId/quotes',
    ],
    'sourcing-quote:forward': [
      'PUT /api/v1/vendor/orgs/:orgId/sourcing/projects/:projectId/quotes/selection',
      'PUT /api/v1/vendor/orgs/:orgId/component-sourcing/projects/:projectId/quotes/selection',
    ],
    'sourcing-quote:update': [
      'PUT /api/v1/vendor/orgs/:orgId/sourcing/projects/:projectId/quotes/:offerId',
      'PUT /api/v1/vendor/orgs/:orgId/component-sourcing/projects/:projectId/quotes/:offerId',
    ],
    'sourcing-quote:view': [
      'GET /api/v1/vendor/orgs/:orgId/sourcing/projects/:projectId/quotes',
      'GET /api/v1/vendor/orgs/:orgId/component-sourcing/projects/:projectId/quotes',
    ],
    'stock:adjust': [
      'POST /api/v1/vendor/orgs/:orgId/stock/add',
      'POST /api/v1/vendor/orgs/:orgId/stock/adjust',
    ],
    'stock:putaway': ['POST /api/v1/vendor/orgs/:orgId/stock/putaway'],
    'stock:view': [
      'GET /api/v1/vendor/orgs/:orgId/stock/movements',
      'GET /api/v1/vendor/orgs/:orgId/stock/positions',
      'GET /api/v1/vendor/orgs/:orgId/stock/putaway/pending',
      'GET /api/v1/vendor/orgs/:orgId/storage/putaway-suggestions',
    ],
    'storage-rule:update': [
      'POST /api/v1/vendor/orgs/:orgId/storage/category-rules/preview',
      'PUT /api/v1/vendor/orgs/:orgId/storage/category-rules',
    ],
    'storage-rule:view': ['GET /api/v1/vendor/orgs/:orgId/storage/category-rules'],
    'upload:delete': ['DELETE /api/v1/vendor/orgs/:orgId/uploads/:fileType'],
    'upload:upload': ['POST /api/v1/vendor/orgs/:orgId/uploads/:fileType'],
    'vendor-overview:view': ['GET /api/v1/vendor/orgs/:orgId/overview'],
    'vendor-profile:create': ['POST /api/v1/vendor/orgs/:orgId/profile'],
    'vendor-profile:update': ['PUT /api/v1/vendor/orgs/:orgId/profile'],
    'vendor-profile:view': ['GET /api/v1/vendor/orgs/:orgId/profile'],
  },
};

/**
 * The same data as a Map per face, built once at module load rather than per request.
 *
 * Spelled out face by face instead of derived from `ORG_FACES`: the annotation then checks
 * that every face has an entry, where a generated object would need a cast to claim the same
 * thing and would keep claiming it after a third face was added.
 */
const ROUTE_MAPS: Record<OrgFace, RouteMap> = {
  customer: new Map(Object.entries(ROUTES_BY_FACE.customer)),
  vendor: new Map(Object.entries(ROUTES_BY_FACE.vendor)),
};

/** The routes each of a face's permissions gates. Empty for a permission gating none yet. */
export const routeMapFor = (portalType: OrgFace): RouteMap => ROUTE_MAPS[portalType];

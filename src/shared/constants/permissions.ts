/**
 * Every permission key in the catalogue, as `PERMISSIONS.<RESOURCE>.<ACTION>`.
 *
 * Route files gate on these rather than string literals, so a typo is a compile error and not
 * a key that silently grants nothing. Mirrors `features/permissions/seed/permission-seed.json`;
 * `npm run validate:permissions` fails if the two drift apart.
 */
export const PERMISSIONS = {
  ADDRESS: {
    CREATE: 'address:create',
    DELETE: 'address:delete',
    UPDATE: 'address:update',
    VIEW: 'address:view',
  },
  ASSEMBLY_PROJECT: {
    CREATE: 'assembly-project:create',
    VIEW: 'assembly-project:view',
  },
  ASSEMBLY_QUOTE: {
    ACCEPT: 'assembly-quote:accept',
    CREATE: 'assembly-quote:create',
    FORWARD: 'assembly-quote:forward',
    UPDATE: 'assembly-quote:update',
    VIEW: 'assembly-quote:view',
  },
  BILLING_PROFILE: {
    CREATE: 'billing-profile:create',
    DELETE: 'billing-profile:delete',
    UPDATE: 'billing-profile:update',
    VIEW: 'billing-profile:view',
  },
  BOM_FILE: {
    UPDATE: 'bom-file:update',
    VIEW: 'bom-file:view',
  },
  BOXBUILD_PRODUCTION: {
    UPDATE: 'boxbuild-production:update',
    VIEW: 'boxbuild-production:view',
  },
  BOXBUILD_PROJECT: {
    CREATE: 'boxbuild-project:create',
    VENDOR_SPECS: 'boxbuild-project:vendor-specs',
    VIEW: 'boxbuild-project:view',
  },
  BOXBUILD_QUOTE: {
    ACCEPT: 'boxbuild-quote:accept',
    CREATE: 'boxbuild-quote:create',
    FORWARD: 'boxbuild-quote:forward',
    UPDATE: 'boxbuild-quote:update',
    VIEW: 'boxbuild-quote:view',
  },
  BOXBUILD_REQUIREMENT: {
    SUBMIT: 'boxbuild-requirement:submit',
    UPDATE: 'boxbuild-requirement:update',
    VIEW: 'boxbuild-requirement:view',
  },
  BOXBUILD_REVIEW: {
    APPROVE: 'boxbuild-review:approve',
    REJECT: 'boxbuild-review:reject',
    REQUEST_CHANGES: 'boxbuild-review:request-changes',
    RESET: 'boxbuild-review:reset',
    VIEW: 'boxbuild-review:view',
  },
  CAPA: {
    CLOSE: 'capa:close',
    CREATE: 'capa:create',
    UPDATE: 'capa:update',
    VIEW: 'capa:view',
  },
  CHAT: {
    SEND: 'chat:send',
    VIEW: 'chat:view',
  },
  CONTAINER: {
    CREATE: 'container:create',
    UPDATE: 'container:update',
    VIEW: 'container:view',
  },
  CUSTOMER_LINK: {
    VIEW: 'customer-link:view',
  },
  DOCUMENT: {
    REVOKE_SHARE: 'document:revoke-share',
    SHARE: 'document:share',
    VIEW: 'document:view',
  },
  FAB_PROJECT: {
    CREATE: 'fab-project:create',
    VIEW: 'fab-project:view',
  },
  FAB_QUOTE: {
    ACCEPT: 'fab-quote:accept',
    CREATE: 'fab-quote:create',
    FORWARD: 'fab-quote:forward',
    UPDATE: 'fab-quote:update',
    VIEW: 'fab-quote:view',
  },
  FACILITY_AISLE: {
    CREATE: 'facility-aisle:create',
    UPDATE: 'facility-aisle:update',
    VIEW: 'facility-aisle:view',
  },
  FACILITY_BIN: {
    CREATE: 'facility-bin:create',
    UPDATE: 'facility-bin:update',
    VIEW: 'facility-bin:view',
  },
  FACILITY_PLANT: {
    CREATE: 'facility-plant:create',
    UPDATE: 'facility-plant:update',
    VIEW: 'facility-plant:view',
  },
  FACILITY_RACK: {
    CREATE: 'facility-rack:create',
    UPDATE: 'facility-rack:update',
    VIEW: 'facility-rack:view',
  },
  FACILITY_SHELVE: {
    CREATE: 'facility-shelve:create',
    UPDATE: 'facility-shelve:update',
    VIEW: 'facility-shelve:view',
  },
  FACILITY_WAREHOUSE: {
    CREATE: 'facility-warehouse:create',
    UPDATE: 'facility-warehouse:update',
    VIEW: 'facility-warehouse:view',
  },
  FACILITY_ZONE: {
    CREATE: 'facility-zone:create',
    UPDATE: 'facility-zone:update',
    VIEW: 'facility-zone:view',
  },
  FX_RATE: {
    VIEW: 'fx-rate:view',
  },
  GERBER_FILE: {
    VIEW: 'gerber-file:view',
  },
  GRN: {
    CANCEL: 'grn:cancel',
    CREATE: 'grn:create',
    ISSUE: 'grn:issue',
    UPDATE: 'grn:update',
    VIEW: 'grn:view',
  },
  INCOMING_INVITE: {
    ACCEPT: 'incoming-invite:accept',
    DECLINE: 'incoming-invite:decline',
    VIEW: 'incoming-invite:view',
  },
  INVENTORY_ITEM: {
    CREATE: 'inventory-item:create',
    UPDATE: 'inventory-item:update',
    VIEW: 'inventory-item:view',
  },
  INVENTORY_PACKAGING: {
    CREATE: 'inventory-packaging:create',
    DELETE: 'inventory-packaging:delete',
    UPDATE: 'inventory-packaging:update',
  },
  INWARD: {
    CREATE: 'inward:create',
    GATE_ENTRY: 'inward:gate-entry',
    UPDATE: 'inward:update',
    VIEW: 'inward:view',
  },
  INWARD_DISCREPANCY: {
    CREATE: 'inward-discrepancy:create',
    UPDATE: 'inward-discrepancy:update',
    VIEW: 'inward-discrepancy:view',
  },
  IQC_AQL_PLAN: {
    CREATE: 'iqc-aql-plan:create',
    DELETE: 'iqc-aql-plan:delete',
    UPDATE: 'iqc-aql-plan:update',
    VIEW: 'iqc-aql-plan:view',
  },
  IQC_AUDIT_LOG: {
    VIEW: 'iqc-audit-log:view',
  },
  IQC_CHECKLIST: {
    CREATE: 'iqc-checklist:create',
    DELETE: 'iqc-checklist:delete',
    PUBLISH: 'iqc-checklist:publish',
    UPDATE: 'iqc-checklist:update',
    VIEW: 'iqc-checklist:view',
  },
  IQC_SETTING: {
    UPDATE: 'iqc-setting:update',
    VIEW: 'iqc-setting:view',
  },
  IQC_TASK: {
    APPROVE: 'iqc-task:approve',
    ASSIGN: 'iqc-task:assign',
    CREATE: 'iqc-task:create',
    REJECT: 'iqc-task:reject',
    REQUEST_REINSPECTION: 'iqc-task:request-reinspection',
    START: 'iqc-task:start',
    SUBMIT: 'iqc-task:submit',
    VIEW: 'iqc-task:view',
  },
  ITEM_TYPE: {
    CREATE: 'item-type:create',
    UPDATE: 'item-type:update',
    VIEW: 'item-type:view',
  },
  MATERIAL_CATEGORY: {
    CREATE: 'material-category:create',
    UPDATE: 'material-category:update',
    VIEW: 'material-category:view',
  },
  MEMBER: {
    REMOVE: 'member:remove',
    UPDATE: 'member:update',
    VIEW: 'member:view',
  },
  MEMBER_INVITATION: {
    CREATE: 'member-invitation:create',
    REVOKE: 'member-invitation:revoke',
    VIEW: 'member-invitation:view',
  },
  MPN: {
    LOOKUP: 'mpn:lookup',
  },
  NCR: {
    CLOSE: 'ncr:close',
    CREATE: 'ncr:create',
    DISPOSITION: 'ncr:disposition',
    UPDATE: 'ncr:update',
    VIEW: 'ncr:view',
  },
  NCR_FROM_IQC: {
    CREATE: 'ncr-from-iqc:create',
  },
  NCR_SUMMARY: {
    VIEW: 'ncr-summary:view',
  },
  NOTIFICATION: {
    VIEW: 'notification:view',
  },
  NOTIFICATION_READ: {
    CREATE: 'notification-read:create',
  },
  NOTIFICATION_READ_ALL: {
    CREATE: 'notification-read-all:create',
  },
  NOTIFICATION_UNREAD_COUNT: {
    VIEW: 'notification-unread-count:view',
  },
  ORDER: {
    VIEW: 'order:view',
  },
  ORGANIZATION: {
    ENABLE_FACE: 'organization:enable-face',
    UPDATE: 'organization:update',
    VIEW: 'organization:view',
  },
  ORG_TERM: {
    CREATE: 'org-term:create',
    UPDATE: 'org-term:update',
    VIEW: 'org-term:view',
  },
  PARTNER_INVITE: {
    CREATE: 'partner-invite:create',
    REVOKE: 'partner-invite:revoke',
    VIEW: 'partner-invite:view',
  },
  PAYMENT: {
    CREATE: 'payment:create',
    VIEW: 'payment:view',
  },
  PI: {
    CREATE: 'pi:create',
    RESPOND: 'pi:respond',
  },
  PNP_FILE: {
    UPDATE: 'pnp-file:update',
    VIEW: 'pnp-file:view',
  },
  PO: {
    CREATE: 'po:create',
    RESPOND: 'po:respond',
    VIEW: 'po:view',
  },
  PROJECT: {
    VIEW: 'project:view',
  },
  PROJECT_REFERENCE: {
    CREATE: 'project-reference:create',
    DELETE: 'project-reference:delete',
    VIEW: 'project-reference:view',
  },
  RECEIPT: {
    VIEW: 'receipt:view',
  },
  RFQ: {
    SEND: 'rfq:send',
    VIEW: 'rfq:view',
  },
  SHIPMENT: {
    CREATE: 'shipment:create',
    TRANSITION: 'shipment:transition',
    UPDATE: 'shipment:update',
    VIEW: 'shipment:view',
  },
  SOURCING_PROJECT: {
    CREATE: 'sourcing-project:create',
    VIEW: 'sourcing-project:view',
  },
  SOURCING_QUOTE: {
    ACCEPT: 'sourcing-quote:accept',
    CREATE: 'sourcing-quote:create',
    FORWARD: 'sourcing-quote:forward',
    UPDATE: 'sourcing-quote:update',
    VIEW: 'sourcing-quote:view',
  },
  STOCK: {
    ADJUST: 'stock:adjust',
    PUTAWAY: 'stock:putaway',
    RESERVE: 'stock:reserve',
    VIEW: 'stock:view',
  },
  STORAGE_RULE: {
    UPDATE: 'storage-rule:update',
    VIEW: 'storage-rule:view',
  },
  SUBMISSION: {
    CREATE: 'submission:create',
  },
  UPLOAD: {
    DELETE: 'upload:delete',
    UPLOAD: 'upload:upload',
  },
  VENDOR_LINK: {
    REMOVE: 'vendor-link:remove',
    VIEW: 'vendor-link:view',
  },
  VENDOR_OVERVIEW: {
    VIEW: 'vendor-overview:view',
  },
  VENDOR_PROFILE: {
    CREATE: 'vendor-profile:create',
    UPDATE: 'vendor-profile:update',
    VIEW: 'vendor-profile:view',
  },
  VENDOR_RETURN_NOTE: {
    CREATE: 'vendor-return-note:create',
    VIEW: 'vendor-return-note:view',
  },
} as const;

type ValuesOf<T> = T[keyof T];

/** A catalogue permission key, e.g. `'assembly-quote:create'`. */
export type PermissionKey = ValuesOf<{
  [R in keyof typeof PERMISSIONS]: ValuesOf<(typeof PERMISSIONS)[R]>;
}>;

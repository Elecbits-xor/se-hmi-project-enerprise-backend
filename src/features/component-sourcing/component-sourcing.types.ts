/**
 * Component-sourcing domain types.
 *
 * Placeholder feature: a project is not yet persisted (no table). The shape
 * mirrors what a real `projects` row will return so the contract is stable.
 */
export interface Project {
  id: string;
  name: string;
  orgId: string;
  createdBy: string; // userId of the creator
  createdAt: string; // ISO timestamp
}

export type { NcrDisposition, NcrSeverity, NcrStatus } from './ncr.schema.js';

export type NcrSummary = {
  all: number;
  open: number;
  dispositionApproved: number;
  closed: number;
  major: number;
  minor: number;
};

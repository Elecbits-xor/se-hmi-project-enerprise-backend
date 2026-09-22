import type {
  IqcAuditEventType,
  IqcEntityType,
  IqcInspectionLevel,
  IqcInspectionMethod,
  IqcParameterAppliesTo,
  IqcParameterType,
  IqcSeverityClass,
  MaterialKind,
} from '../../shared/constants/constants.js';

export type AqlBracket = {
  min: number;
  max: number;
  code: string;
  sample: number;
  cAc: number;
  cRe: number;
  mAc: number;
  mRe: number;
  nAc: number;
  nRe: number;
};

export type ChecklistItem = {
  id: string;
  name: string;
  parameterType: IqcParameterType;
  severityClass: IqcSeverityClass;
  isMandatory: boolean;
  evidencePhotoRequired: boolean;
  inspectionGuideline?: string | null;
  acceptanceCriteria: string;
  unitOfMeasure?: string | null;
  appliesTo?: IqcParameterAppliesTo;
  nominalValue?: number | null;
  toleranceMinus?: number | null;
  tolerancePlus?: number | null;
  minLimit?: number | null;
  maxLimit?: number | null;
};

export type SamplingResolution = {
  planId: string;
  planCode: string;
  lotSize: number;
  sampleCodeLetter: string;
  sampleSize: number;
  criticalAc: number;
  criticalRe: number;
  majorAc: number;
  majorRe: number;
  minorAc: number;
  minorRe: number;
};

export type EntityUsageResult = {
  isUsed: boolean;
  references: string[];
};

export type {
  IqcAuditEventType,
  IqcEntityType,
  IqcInspectionLevel,
  IqcInspectionMethod,
  IqcParameterType,
  IqcSeverityClass,
  MaterialKind,
};

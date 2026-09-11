import type { ZodType } from 'zod';
import {
  componentProcurementSchema,
  bomSetSchema,
  bomSetsSchema,
} from './component-procurement.schema.js';
import { enclosureSchema } from './enclosure.schema.js';
import { firmwareSchema } from './firmware.schema.js';
import { packagingAndLogisticsSchema } from './packaging-and-logistics.schema.js';
import { pcbAssemblySchema } from './pcb-assembly.schema.js';
import { pcbFabricationSchema } from './pcb-fabrication.schema.js';
import { productAssemblySchema } from './product-assembly.schema.js';
import { testingAndValidationSchema } from './testing-and-validation.schema.js';

/**
 * The eight requirement gathering sections: their keys, their scope, and the Zod schema
 * that validates each one's payload. One file per section sits beside this — the same
 * split fab-schemas/ uses.
 *
 * Adding a section is three lines here (the tuple, the scope list, the map) plus its
 * file; nothing in the service, controller or docs needs to learn about it, because all
 * three read the scope and the schema FROM here rather than branching on the key.
 */

/**
 * The wire keys, in the order the form presents them — which is also the order
 * GET …/sections returns rows in, so the accordion can render the response as it comes.
 * These exact strings are what the existing frontend posts; they are not ours to rename.
 */
export const BOXBUILD_SECTIONS = [
  'componentProcurement',
  'pcbFabrication',
  'pcbAssembly',
  'firmware',
  'enclosure',
  'productAssembly',
  'testingAndValidation',
  'packagingAndLogistics',
] as const;

export type BoxBuildSectionKey = (typeof BOXBUILD_SECTIONS)[number];

/**
 * The three sections that describe a BOARD. Each is filled once per board, so a project
 * with `boardsCount = 4` has four `pcbFabrication` rows, one per index.
 *
 * `firmware` is in this list but is the one opt-in member: the customer names which
 * boards carry firmware, and only those get a row. The list says where a section may
 * live; the firmware selection says whether it must.
 *
 * `componentProcurement` used to sit here. It does not: sourcing answers (and the BOM
 * files that go with them) apply to the whole product, so that section is project-scoped
 * and filled once.
 */
export const BOXBUILD_BOARD_SECTIONS = [
  'pcbFabrication',
  'pcbAssembly',
  'firmware',
] as const;

/** The five that describe the finished product, filled once whatever `boardsCount` is. */
export const BOXBUILD_PROJECT_SECTIONS = [
  'componentProcurement',
  'enclosure',
  'productAssembly',
  'testingAndValidation',
  'packagingAndLogistics',
] as const;

export type BoxBuildSectionScope = 'board' | 'project';

const SECTION_SCOPES: Record<BoxBuildSectionKey, BoxBuildSectionScope> = {
  componentProcurement: 'project',
  pcbFabrication: 'board',
  pcbAssembly: 'board',
  firmware: 'board',
  enclosure: 'project',
  productAssembly: 'project',
  testingAndValidation: 'project',
  packagingAndLogistics: 'project',
};

/**
 * The single place scope is decided. Every caller — the save path, the read path, the
 * progress arithmetic, the submit check — asks this rather than testing which route was
 * hit, so a per-board section can never be accepted at the project path just because the
 * handler that received it happened to be the project one.
 */
export const sectionScope = (section: BoxBuildSectionKey): BoxBuildSectionScope =>
  SECTION_SCOPES[section];

/**
 * The one thing the generic save path may assume about any section payload: it says who
 * executes the stage. All eight forms carry it, so lifting it into
 * `boxbuild_sections.handled_by` needs no cast and no fallback — and a new section that
 * forgot it would fail to compile in the map below rather than silently defaulting.
 */
export interface BoxBuildSectionPayload {
  stageHandledBy: string;
}

/**
 * Typed to that base rather than to a union of the eight input shapes: the caller is the
 * generic save path, which resolves a schema from a path parameter and has nothing useful
 * to say about which of the eight it got. The rest of the payload is validated and stored
 * as jsonb; the per-section types are exported from the sibling files for anyone who does
 * know which section they are holding.
 */
const SECTION_SCHEMAS: Record<BoxBuildSectionKey, ZodType<BoxBuildSectionPayload>> = {
  componentProcurement: componentProcurementSchema,
  pcbFabrication: pcbFabricationSchema,
  pcbAssembly: pcbAssemblySchema,
  firmware: firmwareSchema,
  enclosure: enclosureSchema,
  productAssembly: productAssemblySchema,
  testingAndValidation: testingAndValidationSchema,
  packagingAndLogistics: packagingAndLogisticsSchema,
};

export const sectionSchemaFor = (
  section: BoxBuildSectionKey,
): ZodType<BoxBuildSectionPayload> => SECTION_SCHEMAS[section];

/** Narrow a `:section` path parameter. An unknown key is a 404, as with `:fileType`. */
export const isBoxBuildSection = (value: string): value is BoxBuildSectionKey =>
  value in SECTION_SCHEMAS;

export {
  bomSetSchema,
  bomSetsSchema,
  componentProcurementSchema,
  enclosureSchema,
  firmwareSchema,
  packagingAndLogisticsSchema,
  pcbAssemblySchema,
  pcbFabricationSchema,
  productAssemblySchema,
  testingAndValidationSchema,
};
export type {
  BomSet,
  ComponentProcurementInput,
} from './component-procurement.schema.js';
export { fileRefList, fileRefSchema, handledByFrom } from './common.schema.js';
export { gerberFilesFrom } from './pcb-fabrication.schema.js';
export type { FileRef } from './common.schema.js';

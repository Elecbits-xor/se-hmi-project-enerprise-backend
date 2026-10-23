import createError from 'http-errors';
import { isBoxBuildRequirementsSubmitted } from '../../shared/constants/constants.js';
import {
  handledByFrom,
  sectionSchemaFor,
  sectionScope,
  type BoxBuildSectionKey,
  type BoxBuildSectionPayload,
  type BoxBuildSectionScope,
  type ComponentProcurementInput,
} from './boxbuild-sections/index.js';
import { referencedDocumentIds } from './boxbuild-sections/common.schema.js';
import type {
  BoxBuildProjectRow,
  BoxBuildRepository,
  BoxBuildSectionRow,
} from './boxbuild.repository.js';
import { isSectionInScope } from './boxbuild.scope.js';

/**
 * The rules and the write behind every change to a section's ORIGINAL payload: the form's own
 * save, a file attached from the checklist, and an answer's files copied into the slot a
 * question named. Lifted out of the box build service so those three paths run the same checks
 * in the same order and cannot drift — a file attached from a checklist card is validated,
 * ownership-checked, versioned and shared exactly as if the form had saved it.
 *
 * The checks are pure functions over the project row; the write is a factory over the box build
 * repository it is handed, so a caller holding a transaction passes the transaction's
 * repository and the write joins it.
 */

/** The path a section of this scope is actually saved at, quoted back in the 400. */
export const pathFor = (scope: BoxBuildSectionScope, section: string): string =>
  scope === 'board'
    ? `PATCH /projects/:projectId/boards/:boardIndex/sections/${section}`
    : `PATCH /projects/:projectId/sections/${section}`;

/** Where a vendor's copy of a section of this scope is saved, quoted back in the 409 a frozen
 *  section returns so the caller is told where the change now goes. */
export const vendorSpecPathFor = (scope: BoxBuildSectionScope, section: string): string =>
  `${pathFor(scope, section)}/vendor-specs`;

/**
 * Resolve the board a section write or read is about, and refuse a scope mismatch.
 *
 * The scope comes from `sectionScope(section)` — never from which of the two routes was
 * hit. That is the whole point of splitting the paths: a per-board section arriving at
 * the project path is caught here with the right path named, rather than being written
 * as a project-level row that no board would ever read back.
 */
export const resolveBoardIndex = (
  project: BoxBuildProjectRow,
  section: BoxBuildSectionKey,
  requested: number | null,
  /**
   * Whether an unselected firmware board is refused. Writes enforce it; reads do not —
   * a board deselected after its firmware was saved has no row left to fetch anyway, so
   * the lookup's own 404 is a better answer than a 409 about a selection the caller was
   * not trying to change.
   */
  enforceFirmwareSelection = true,
): number | null => {
  const scope = sectionScope(section);

  if (scope === 'project') {
    if (requested !== null) {
      throw createError(
        400,
        `Section "${section}" describes the whole product, not a board. Save it at ${pathFor('project', section)}`,
      );
    }
    return null;
  }

  if (requested === null) {
    throw createError(
      400,
      `Section "${section}" is filled once per board. Save it at ${pathFor('board', section)}`,
    );
  }

  if (!Number.isInteger(requested) || requested < 1 || requested > project.boardsCount) {
    throw createError(
      400,
      `boardIndex must be an integer between 1 and ${project.boardsCount} — this project has boardsCount ${project.boardsCount}`,
    );
  }

  // Firmware is the exception among the board sections: the board must have been opted
  // in first, because a board with no MCU has no firmware form to fill.
  if (
    enforceFirmwareSelection &&
    section === 'firmware' &&
    !project.firmwareBoardIndexes.includes(requested)
  ) {
    throw createError(
      409,
      `Board ${requested} is not selected for firmware. Update the selection at PUT /projects/${project.id}/firmware-boards first`,
    );
  }

  return requested;
};

/** A sourcing project buys only the stages it opened; a row for any other would be owed by
 *  nobody yet still submitted, reviewed and gated on. Open the stage first. */
export const assertSectionInScope = (
  project: BoxBuildProjectRow,
  section: BoxBuildSectionKey,
): void => {
  if (!isSectionInScope(project, section)) {
    throw createError(
      409,
      `"${section}" is not one of this sourcing project's stages. Add it at POST /projects/:projectId/sourcing-sections before saving it`,
      { code: 'BOXBUILD_SECTION_NOT_SOURCED' },
    );
  }
};

/**
 * Submitting freezes the ORIGINAL spec. Every vendor was handed the same one and quoted
 * against it, so it must not move under any of them; what a vendor asks for after that is
 * answered with a copy for that vendor alone, saved at the path named in the message.
 */
export const assertSectionNotFrozen = (
  project: BoxBuildProjectRow,
  section: BoxBuildSectionKey,
): void => {
  if (isBoxBuildRequirementsSubmitted(project.phase)) {
    throw createError(
      409,
      `Requirements have been submitted and this section can no longer be edited directly. To answer a vendor's change request, save that vendor's copy at ${vendorSpecPathFor(sectionScope(section), section)}`,
      { code: 'BOXBUILD_SECTION_FROZEN' },
    );
  }
};

/**
 * Validate a section payload against its own schema.
 *
 * Done in the service rather than by `validateBody` on the route, which every other endpoint in
 * this repo uses: the schema is chosen by the `:section` path parameter, and middleware is built
 * before the request exists. `upload.controller.ts` resolves `:fileType` by hand for the same
 * reason. The message is shaped exactly as validateBody's so a client cannot tell the two apart.
 */
export const parseSectionData = (
  section: BoxBuildSectionKey,
  body: unknown,
): BoxBuildSectionPayload => {
  const result = sectionSchemaFor(section).safeParse(body);
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
      .join('; ');
    throw createError(400, message || `Invalid payload for section "${section}"`);
  }
  return result.data;
};

export const createSectionWriter = (deps: {
  repo: Pick<BoxBuildRepository, 'findOwnedDocumentIds' | 'upsertSection'>;
}) => {
  const { repo } = deps;

  /**
   * Every file `payload` names must be `orgId`'s own document, filed under its customer face.
   * A save places each one on the project with a self-share, and that share is what lets the
   * vendors quoting the project open it — so a reference to a file the customer does not own is
   * refused here rather than shared onward. Returns the ids, for the share.
   *
   * `payload` is anything file references can sit in — a section payload, an answer's file
   * list — because the walk finds them wherever they are nested.
   */
  const assertOwnedDocuments = async (
    orgId: string,
    payload: unknown,
  ): Promise<string[]> => {
    const documentIds = referencedDocumentIds(payload);
    const owned = await repo.findOwnedDocumentIds(orgId, documentIds);
    const missing = documentIds.filter((id) => !owned.has(id));
    if (missing.length > 0) {
      throw createError(
        400,
        `${missing.length} attached file(s) are not among this organization's documents`,
        { code: 'BOXBUILD_FILE_NOT_FOUND', details: { missing } },
      );
    }
    return documentIds;
  };

  /**
   * Validate `body` as the named section, check every file it names, and upsert it — version
   * bump, the Component Sourcing BOM mirror and the files' self-shares included. The caller has
   * already run the editability checks above; this is only the write they guard.
   */
  const write = async (input: {
    projectId: string;
    orgId: string;
    section: BoxBuildSectionKey;
    boardIndex: number | null;
    body: unknown;
    membershipId: string;
  }): Promise<BoxBuildSectionRow> => {
    const data = parseSectionData(input.section, input.body);
    const documentIds = await assertOwnedDocuments(input.orgId, data);

    return repo.upsertSection({
      projectId: input.projectId,
      orgId: input.orgId,
      section: input.section,
      boardIndex: input.boardIndex,
      // Lifted out of the payload into its own column so "which stages is this customer
      // handling themselves" is a query rather than a scan of jsonb. Every section carries
      // `stageHandledBy`; the mapping to the stored value is in common.schema.ts.
      handledBy: handledByFrom(data.stageHandledBy),
      data,
      membershipId: input.membershipId,
      // Component Sourcing owns the BOM pairs. Mirroring them onto the project row in
      // the same write is what lets GET project return them without joining the section.
      bomSets:
        input.section === 'componentProcurement'
          ? ((data as ComponentProcurementInput).bomSets ?? [])
          : undefined,
      documentIds,
    });
  };

  return { assertOwnedDocuments, write };
};

export type SectionWriter = ReturnType<typeof createSectionWriter>;

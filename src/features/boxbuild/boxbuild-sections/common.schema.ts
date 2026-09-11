import type { BoxBuildHandledBy } from '../../../shared/constants/constants.js';
import { z } from '../../../shared/zod.js';

/**
 * The pieces every section schema shares. One file per section sits beside this, plus an
 * index.ts that assembles them — the same split fab-schemas/ uses, and for the same
 * reason: what varies by section lives in that section's file, never in a switch here.
 *
 * Every section object below and in the siblings is a `strictObject`. These payloads are
 * customer-authored form data that a human reviews later, so an unrecognised key is a bug
 * worth a 400 — the alternative, Zod's default strip, would silently drop something the
 * customer filled in and nobody would find out until the review.
 */

/**
 * A file already uploaded through POST /orgs/:orgId/uploads/boxbuild-attachment, named
 * from inside a section payload. The bytes never travel in this body; only the reference
 * does, so a 200-field form with a dozen attachments is still a small JSON write.
 *
 * `documentId` is what makes this a reference rather than a copy of the S3 coordinates:
 * `key` and `location` describe where the object sits today, while the `documents` row is
 * the thing that survives a bucket migration and carries the org and face the file was
 * filed under. The legacy Elecbits payload had only `{ location, key, name }` — a bare S3
 * key with nothing tying it to a tenant.
 */
export const fileRefSchema = z.strictObject({
  documentId: z.string().uuid(),
  filename: z.string().trim().min(1),
  key: z.string().min(1),
  location: z.string().min(1),
});

export type FileRef = z.infer<typeof fileRefSchema>;

/**
 * A dropzone's worth of files. Defaults to empty rather than being optional so a stage
 * that had files and now has none reads back as `[]`, not as an absent key that the UI
 * would have to tell apart from "never filled in".
 */
export const fileRefList = () => z.array(fileRefSchema).default([]);

/**
 * Every `documentId` a payload names, wherever its schema nests the file references — a
 * stage's own dropzones or Component Sourcing's `bomSets`.
 *
 * Walked rather than listed per section, so a dropzone added to a stage later cannot be
 * forgotten here. Only objects shaped exactly like `fileRefSchema` count, so a stray
 * `documentId` string anywhere else in a payload is never mistaken for an attachment.
 * Deduplicated: the same file in two dropzones is one file on the project.
 */
export const referencedDocumentIds = (payload: unknown): string[] => {
  const ids = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const ref = fileRefSchema.safeParse(node);
    if (ref.success) {
      ids.add(ref.data.documentId);
      return;
    }
    Object.values(node).forEach(walk);
  };
  walk(payload);
  return [...ids];
};

/**
 * The "By Elecbits / By Customer" toggle, in the SCREAMING form the existing frontend
 * sends. The field is `stageHandledBy`, not `handledBy`, because the frontend is already
 * the client of this API and every stage component posts that name (see
 * RequirementGathering/*Stage.tsx). The normalised, queryable form is the
 * `boxbuild_sections.handled_by` column, mapped by `handledByFrom` below.
 */
export const STAGE_HANDLED_BY = ['BY_ELECBITS', 'BY_CUSTOMER'] as const;

/**
 * Component Sourcing alone offers a third: one BOM split into an Elecbits-procured half
 * and a customer-supplied half. It is a genuinely different form, not a label — see
 * component-procurement.schema.ts.
 */
export const STAGE_HANDLED_BY_WITH_HYBRID = [...STAGE_HANDLED_BY, 'HYBRID'] as const;

export const stageHandledBySchema = z.enum(STAGE_HANDLED_BY);

/** Wire value -> the value stored in `boxbuild_sections.handled_by`. */
export const handledByFrom = (stageHandledBy: string): BoxBuildHandledBy => {
  switch (stageHandledBy) {
    case 'BY_ELECBITS':
      return 'elecbits';
    case 'HYBRID':
      return 'hybrid';
    default:
      return 'customer';
  }
};

/**
 * Who proposes a replacement part when the BOM's first choice is unavailable. The empty
 * string is a real value here, not sloppiness: the frontend clears the preference when
 * alternates are switched off rather than deleting the key, so rejecting '' would refuse
 * a form the current UI produces on its most common path.
 */
export const alternatePreferenceSchema = z.enum(['BY_ELECBITS', 'BY_CUSTOMER', '']);

/**
 * A chip grid with an "add your own" box: the presets and the customer's free text arrive
 * in one flat list, so the members cannot be enumerated. Trimmed and non-empty is the
 * whole rule.
 */
export const labelList = () => z.array(z.string().trim().min(1)).default([]);

/** Free text a stage collects verbatim (notes, remarks, a part number the UI didn't know). */
export const freeText = () => z.string().trim();

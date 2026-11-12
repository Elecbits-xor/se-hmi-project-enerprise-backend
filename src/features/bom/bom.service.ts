import createError from 'http-errors';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import { presignGetUrl } from '../../shared/s3.js';
import { toBomFile, toUploadedBomFile } from './bom.dto.js';
import type { BomRepository } from './bom.repository.js';
import type { BomRow } from './bom.schema.js';
import type { BomFile, UploadedBomFile } from './bom.types.js';

type BomLine = BomRow;

/**
 * Merge duplicate MPNs (case-insensitive) in the client's edited BOM: sum
 * quantities, concatenate designators, and keep the FIRST row's other fields
 * (manufacturer, description, comment). First-occurrence order is preserved.
 * Runs before `updated_bom` is persisted, so everything downstream (enqueue ->
 * bom_line_items -> quotations) is deduped from a single source of truth.
 */
export interface MergeResult {
  merged: BomLine[];
  // Only the MPNs that actually collapsed, with their original rows — so the UI
  // can show what was merged.
  mergedSourceRows: { mpn: string; originalRows: BomLine[] }[];
}

// Exported for the BOM edit, which saves a project's files itself and must merge them the same way.
export const mergeDuplicateMpns = (rows: BomLine[]): MergeResult => {
  const byMpn = new Map<string, { merged: BomLine; originals: BomLine[] }>();
  for (const [index, row] of rows.entries()) {
    // `mpn` is optional now: a consumables row has none, and an absent key and a cleared cell
    // mean the same thing to the merge.
    const mpn = normalizeMpn(row.mpn ?? '');
    /*
     * A row with NO MPN never merges with anything — it gets a key of its own.
     *
     * Merging is "these are the same part, ordered in two places", and an empty MPN is not
     * evidence of sameness. On a materials BOM, where most rows have no part number at all,
     * keying on the MPN alone collapsed the ENTIRE sheet into one line whose quantity was the
     * sum of every row — silently, before anything downstream could notice. Two tubes of
     * different adhesive are not one tube of twice as much.
     */
    const key = mpn === '' ? `\u0000unmergeable:${index}` : mpn;
    const entry = byMpn.get(key);
    if (!entry) {
      byMpn.set(key, { merged: { ...row }, originals: [row] });
      continue;
    }
    entry.merged.quantity += row.quantity;
    const designators = [entry.merged.designator, row.designator]
      .filter((d): d is string => Boolean(d?.trim()))
      .join(', ');
    entry.merged.designator = designators || undefined;
    entry.originals.push(row);
  }
  const groups = [...byMpn.values()];
  return {
    merged: groups.map((g) => g.merged),
    mergedSourceRows: groups
      .filter((g) => g.originals.length > 1)
      // `?? ''` is unreachable in practice: only a row WITH a part number can group with
      // another, so every entry here has one. Written rather than asserted because the
      // reason is a property of the keying above, not of this line.
      .map((g) => ({ mpn: g.merged.mpn ?? '', originalRows: g.originals })),
  };
};

/**
 * BOM business logic. Factory function + DI. Both the GET endpoint and the upload
 * pipeline's BOM handler go through here, so every BOM DB write lives in one place.
 */
export const createBomService = (deps: { repo: BomRepository }) => {
  const { repo } = deps;

  /** Record a freshly uploaded BOM file (called by the upload handler). */
  const createFromUpload = async (input: {
    // The `documents` row's id, reused as this table's primary key — one file, one
    // identity. Minted by the pipeline, never here.
    id: string;
    orgId: string;
    membershipId: string | null;
    filename: string;
    filetype: string;
    location: string;
    key: string;
    extractedBom: unknown;
  }): Promise<UploadedBomFile> => {
    const record = await repo.insert({
      id: input.id,
      orgId: input.orgId,
      uploadedByMembershipId: input.membershipId,
      filename: input.filename,
      filetype: input.filetype,
      filelocation: input.location,
      filekey: input.key,
      extractedBom: input.extractedBom,
    });
    return toUploadedBomFile(record);
  };

  const getBomFile = async (orgId: string, id: string): Promise<BomFile> => {
    const record = await repo.findById(orgId, id);
    if (!record) throw createError(404, 'BOM file not found');
    return toBomFile(record, await presignGetUrl(record.filekey));
  };

  /** Save the client's edited BOM into `updated_bom`, merging duplicate MPNs. */
  const updateBom = async (
    orgId: string,
    id: string,
    updatedBom: BomRow[],
  ): Promise<BomFile> => {
    const { merged, mergedSourceRows } = mergeDuplicateMpns(updatedBom);
    const record = await repo.updateUpdatedBom(orgId, id, merged, mergedSourceRows);
    if (!record) throw createError(404, 'BOM file not found');
    return toBomFile(record, await presignGetUrl(record.filekey));
  };

  /** Remove BOM records for deleted S3 keys (called by the delete pipeline). */
  const removeByKeys = async (orgId: string, keys: string[]): Promise<void> => {
    await repo.deleteByKeys(orgId, keys);
  };

  return { createFromUpload, getBomFile, updateBom, removeByKeys };
};

export type BomService = ReturnType<typeof createBomService>;

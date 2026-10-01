import { randomUUID } from 'node:crypto';
import createError from 'http-errors';
import type { ProjectType } from '../../shared/constants/constants.js';
import type { RfqService } from '../rfq/rfq.service.js';
import { copyObject } from '../../shared/s3.js';
import { UPLOAD_CONFIGS } from '../uploads/upload.config.js';
import type {
  CopiedFile,
  CopyResult,
  ProjectCopyRepository,
} from './project-copy.repository.js';

/** Mirrors the upload pipeline's own key shape, so a copied file sits where any other of this
 *  org's BOM files would and nothing downstream has to special-case it. */
const safeName = (name: string): string =>
  name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-80);

/**
 * Rules for copying a customer's project into one of Elecbits' own.
 *
 * The copy is what lets Elecbits act as a middleman without the platform seeing two deals on one
 * project: it takes the customer's job, creates its own project for the part it wants to buy out,
 * and sends that to its own vendors. Nobody outside Elecbits ever learns the two are related.
 *
 * Four things must all be true before anything is written, and they are checked in this order
 * because each one narrows what the next can assume.
 */
export const createProjectCopyService = (deps: {
  repo: ProjectCopyRepository;
  rfq: Pick<RfqService, 'resolveSharedProject'>;
}) => {
  const { repo, rfq } = deps;

  /**
   * Copy the project into the caller's own org.
   *
   * `vendorOrgId` is the caller's org, resolved from their VENDOR membership by the route — the
   * copy is made from the vendor side, where the RFQ arrives, even though the project it creates
   * is a customer one.
   */
  const copyProject = async (ctx: {
    vendorOrgId: string;
    membershipId: string;
    projectId: string;
  }): Promise<CopyResult> => {
    /*
     * 1. Only Elecbits may copy.
     *
     * This is the whole feature's boundary. A vendor that could copy a customer's project would
     * be taking a copy of another company's specification and BOM into its own account.
     *
     * Checked here rather than by a database constraint because a Postgres CHECK cannot reference
     * another table to ask whether an org is the platform owner. This service is the only writer,
     * so this is where the rule lives until `organizations.is_platform_owner` exists.
     */
    const elecbitsOrgId = await repo.findElecbitsOrgId();
    if (!elecbitsOrgId || elecbitsOrgId !== ctx.vendorOrgId) {
      throw createError(403, 'Only the platform vendor may copy a project', {
        code: 'PROJECT_COPY_NOT_PERMITTED',
      });
    }

    /*
     * 2. A project the caller OWNS cannot be copied.
     *
     * Elecbits' own projects are either its own work or copies it already made, and neither may
     * be copied again — copies are one level deep (note 37 §9), or the chain extends until nobody
     * can say who the end customer is.
     *
     * Checked BEFORE the share gate, and only for projects the caller owns. That ordering is
     * deliberate: the share gate 404s anything not shared with the caller, which is what stops
     * this endpoint being used to probe for project ids — but it would also answer "not found"
     * for a project sitting in the caller's own portal, which is untrue and unhelpful. Telling
     * callers about their own projects discloses nothing.
     */
    const ownerOrgId = await repo.findProjectOwner(ctx.projectId);
    if (ownerOrgId === ctx.vendorOrgId) {
      const alreadyACopy = await repo.isACopy(ctx.projectId);
      throw createError(
        409,
        alreadyACopy
          ? 'This project is already a copy and cannot be copied again'
          : 'This project is your own; there is nothing to copy',
        { code: alreadyACopy ? 'PROJECT_ALREADY_A_COPY' : 'PROJECT_IS_OWN' },
      );
    }

    /*
     * 3. The project must actually have been shared with this vendor.
     *
     * Reusing the RFQ service's own gate rather than re-deriving it: it checks the recipient row
     * AND that the relationship is still active, and it 404s a project that was never shared —
     * so this cannot become a way to probe for project ids.
     */
    const { customerOrgId, type } = await rfq.resolveSharedProject(
      ctx.projectId,
      ctx.vendorOrgId,
    );

    /*
     * 4. One copy per project.
     *
     * The unique key would refuse a second one anyway; reading first means the answer can name
     * the copy that already exists, which is something a UI can act on — open it rather than
     * report a failure. This is what makes a double-clicked button harmless.
     */
    const existing = await repo.findExistingCopy(ctx.projectId, ctx.vendorOrgId);
    if (existing) {
      throw createError(409, 'This project has already been copied', {
        code: 'PROJECT_ALREADY_COPIED',
        details: { linkId: existing.linkId, copyProjectId: existing.copyProjectId },
      });
    }

    // Component sourcing first. Fabrication and assembly copy the same way — their own detail
    // row plus their own files — and land next; box build is a one-to-many split across vendors
    // and waits for V2 (note 38 §3.3).
    if (type !== 'component_sourcing') {
      throw createError(422, `Copying a ${type} project is not supported yet`, {
        code: 'PROJECT_COPY_TYPE_UNSUPPORTED',
        details: { type },
      });
    }

    const origin = await repo.loadComponentSourcingOrigin(ctx.projectId, customerOrgId);
    if (!origin.project) {
      throw createError(404, 'Project not found', { code: 'PROJECT_NOT_FOUND' });
    }

    /*
     * The files are DUPLICATED, not shared — a second object of Elecbits' own.
     *
     * The reason is the blind rule, not storage. A customer's BOM routinely carries their name in
     * a header row, a title block or the filename itself, and that file is about to be sent to
     * another company. Elecbits has to be able to replace it, rename it or delete it before its
     * vendors see it — and none of that can be allowed to touch the customer's original.
     *
     * Two owners of one object cannot both have that. The schema says so too: `filekey` is UNIQUE
     * on both `documents` and `bom_files`, so one stored object belongs to exactly one row.
     *
     * Copied BEFORE the transaction opens. This is a network call to another service, and holding
     * a database transaction across it would let an S3 timeout decide how long we keep a pooled
     * connection. The cost of failing after this point is a few orphaned objects, which are cheap
     * and sweepable — far cheaper than the alternative.
     */
    const copiedFiles: CopiedFile[] = [];
    for (const file of origin.files) {
      // The pipeline's own prefix, not a hand-written one: `deleteFiles` scopes a caller to
      // `<keyPrefix>/<orgId>/`, so an object stored anywhere else could never be deleted through
      // the ordinary path.
      const newFilekey = `${UPLOAD_CONFIGS.bom.keyPrefix}/${ctx.vendorOrgId}/${randomUUID()}-${safeName(file.filename)}`;
      const newFilelocation = await copyObject({
        sourceKey: file.filekey,
        destinationKey: newFilekey,
      });
      copiedFiles.push({ ...file, newFilekey, newFilelocation });
    }

    return repo.writeComponentSourcingCopy({
      // Rebuilt rather than spread so the narrowing above travels with it: the write needs a
      // project, and the read returns one that may be absent.
      origin: { ...origin, project: origin.project },
      copiedFiles,
      originProjectId: ctx.projectId,
      originOrgId: customerOrgId,
      copyOrgId: ctx.vendorOrgId,
      createdByMembershipId: ctx.membershipId,
    });
  };

  /**
   * Copy a freshly-shared project for the platform vendor, with no human pressing anything.
   *
   * Same work as `copyProject`, minus the guards that only make sense for a button: there is no
   * caller to check a vendor membership for, and the share has just been established by the
   * creating transaction, so re-asking the RFQ gate would only re-read what we already know.
   * What it keeps is the part that protects the data: one copy per project, component sourcing
   * only, and lines that can never be claimed by the enrichment worker.
   *
   * ⚠️ Returns rather than throws when there is nothing to do. The caller is a project
   * creation that has already committed — a project the customer can see and use. Failing it
   * because a copy could not be made would turn a background convenience into a reason their
   * project does not exist.
   */
  const autoCopyForPlatformVendor = async (input: {
    projectId: string;
    customerOrgId: string;
    type: ProjectType;
  }): Promise<CopyResult | undefined> => {
    if (input.type !== 'component_sourcing') return undefined;

    const elecbitsOrgId = await repo.findElecbitsOrgId();
    // No platform vendor on this database (a bare dev box), or the platform vendor is the
    // customer here — its own projects are not copied.
    if (!elecbitsOrgId || elecbitsOrgId === input.customerOrgId) return undefined;

    if (await repo.findExistingCopy(input.projectId, elecbitsOrgId)) return undefined;

    const origin = await repo.loadComponentSourcingOrigin(
      input.projectId,
      input.customerOrgId,
    );
    if (!origin.project) return undefined;

    /*
     * The S3 copies happen here, AFTER the creating transaction has committed (note 38 §3.10).
     * Server-side, so no bytes move through this process, but they are still calls to another
     * service and must not be holding a database transaction while they run.
     */
    const copiedFiles: CopiedFile[] = [];
    for (const file of origin.files) {
      const newFilekey = `${UPLOAD_CONFIGS.bom.keyPrefix}/${elecbitsOrgId}/${randomUUID()}-${safeName(file.filename)}`;
      const newFilelocation = await copyObject({
        sourceKey: file.filekey,
        destinationKey: newFilekey,
      });
      copiedFiles.push({ ...file, newFilekey, newFilelocation });
    }

    return repo.writeComponentSourcingCopy({
      origin: { ...origin, project: origin.project },
      copiedFiles,
      originProjectId: input.projectId,
      originOrgId: input.customerOrgId,
      copyOrgId: elecbitsOrgId,
      // Nobody pressed a button, so nobody owns this row. Honest, and the column is nullable
      // for exactly this kind of case.
      createdByMembershipId: null,
    });
  };
  return { copyProject, autoCopyForPlatformVendor };
};

export type ProjectCopyService = ReturnType<typeof createProjectCopyService>;

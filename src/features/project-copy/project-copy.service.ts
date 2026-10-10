import { randomUUID } from 'node:crypto';
import createError from 'http-errors';
import type { Logger } from 'pino';
import { GHP_ORG_SLUG, JLCPCB_ORG_SLUG } from '../../shared/constants/constants.js';
import type { ProjectType } from '../../shared/constants/constants.js';
import type { RfqService } from '../rfq/rfq.service.js';
import { copyObject } from '../../shared/s3.js';
import { UPLOAD_CONFIGS } from '../uploads/upload.config.js';
import type {
  Copied,
  CopiedFile,
  CopyResult,
  CopyTarget,
  ProjectCopyRepository,
} from './project-copy.repository.js';

/** Mirrors the upload pipeline's own key shape, so a copied file sits where any other of this
 *  org's files of that type would and nothing downstream has to special-case it. */
const safeName = (name: string): string =>
  name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-80);

/** What automatic sourcing created: the copy, the org that owns it, and the vendor it went to. */
/**
 * What got sourced, and to whom. `sourcedProjectId` is the COPY for a customer's project,
 * and the project ITSELF when Elecbits created it (there is nothing to copy then). Named for
 * what it is rather than `copyProjectId`, which would be a lie in the second case.
 */
type AutoSourced = {
  sourcedProjectId: string;
  sourcedOrgId: string;
  vendorOrgId: string;
};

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
  rfq: Pick<RfqService, 'resolveSharedProject' | 'sendRfq'>;
  log: Logger;
}) => {
  const { repo, rfq, log } = deps;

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

    const target: CopyTarget = {
      originProjectId: ctx.projectId,
      originOrgId: customerOrgId,
      copyOrgId: ctx.vendorOrgId,
      createdByMembershipId: ctx.membershipId,
    };

    // Component sourcing, fabrication and assembly each copy as their own detail row plus their
    // own files. Box build is a one-to-many split across vendors and waits for V2 (note 38 §3.3).
    switch (type) {
      case 'component_sourcing':
        return copySourcing(target);
      case 'pcb_fabrication':
        return copyFabrication(target);
      case 'pcb_assembly':
        return copyAssembly(target);
      default:
        throw createError(422, `Copying a ${type} project is not supported yet`, {
          code: 'PROJECT_COPY_TYPE_UNSUPPORTED',
          details: { type },
        });
    }
  };

  /*
   * The files are DUPLICATED, not shared — a second object of Elecbits' own.
   *
   * The reason is the blind rule, not storage. A customer's BOM routinely carries their name in a
   * header row, a title block or the filename itself — a Gerber's silkscreen and fab notes just as
   * often — and that file is about to be sent to another company. Elecbits has to be able to
   * replace it, rename it or delete it before its vendors see it, and none of that can be allowed
   * to touch the customer's original.
   *
   * Two owners of one object cannot both have that. The schema says so too: `filekey` is UNIQUE on
   * `documents` and on every typed file table, so one stored object belongs to exactly one row.
   *
   * Copied BEFORE the transaction opens. This is a network call to another service, and holding a
   * database transaction across it would let an S3 timeout decide how long we keep a pooled
   * connection. The cost of failing after this point is a few orphaned objects, which are cheap
   * and sweepable — far cheaper than the alternative.
   */
  const duplicateObjects = async <T extends { filekey: string; filename: string }>(
    files: readonly T[],
    keyPrefix: string,
    copyOrgId: string,
  ): Promise<Copied<T>[]> => {
    const copied: Copied<T>[] = [];
    for (const file of files) {
      // The pipeline's own prefix, not a hand-written one: `deleteFiles` scopes a caller to
      // `<keyPrefix>/<orgId>/`, so an object stored anywhere else could never be deleted through
      // the ordinary path.
      const newFilekey = `${keyPrefix}/${copyOrgId}/${randomUUID()}-${safeName(file.filename)}`;
      const newFilelocation = await copyObject({
        sourceKey: file.filekey,
        destinationKey: newFilekey,
      });
      copied.push({ ...file, newFilekey, newFilelocation });
    }
    return copied;
  };

  // The recipient row FK-guarantees the project exists, so a missing detail row means the
  // project is not of the type it claims — reported as the 404 it would be to anyone else.
  const notFound = () =>
    createError(404, 'Project not found', { code: 'PROJECT_NOT_FOUND' });

  const copySourcing = async (target: CopyTarget): Promise<CopyResult> => {
    const origin = await repo.loadSourcingOrigin(
      target.originProjectId,
      target.originOrgId,
    );
    if (!origin.project) throw notFound();

    const copiedFiles = await duplicateObjects(
      origin.files,
      UPLOAD_CONFIGS.bom.keyPrefix,
      target.copyOrgId,
    );

    return repo.writeSourcingCopy({
      ...target,
      // Rebuilt rather than spread so the narrowing above travels with it: the write needs a
      // project, and the read returns one that may be absent.
      origin: { ...origin, project: origin.project },
      copiedFiles,
    });
  };

  const copyFabrication = async (target: CopyTarget): Promise<CopyResult> => {
    const origin = await repo.loadFabricationOrigin(
      target.originProjectId,
      target.originOrgId,
    );
    if (!origin.project) throw notFound();

    const copiedGerbers = await duplicateObjects(
      origin.gerbers,
      UPLOAD_CONFIGS.gerber.keyPrefix,
      target.copyOrgId,
    );

    return repo.writeFabricationCopy({
      ...target,
      origin: { ...origin, project: origin.project },
      copiedGerbers,
    });
  };

  const copyAssembly = async (target: CopyTarget): Promise<CopyResult> => {
    const origin = await repo.loadAssemblyOrigin(
      target.originProjectId,
      target.originOrgId,
    );
    if (!origin.project) throw notFound();

    const copiedBoms = await duplicateObjects(
      origin.boms,
      UPLOAD_CONFIGS.bom.keyPrefix,
      target.copyOrgId,
    );
    const copiedGerbers = await duplicateObjects(
      origin.gerbers,
      UPLOAD_CONFIGS.gerber.keyPrefix,
      target.copyOrgId,
    );
    const copiedPnps = await duplicateObjects(
      origin.pnps,
      UPLOAD_CONFIGS.pnp.keyPrefix,
      target.copyOrgId,
    );

    return repo.writeAssemblyCopy({
      ...target,
      origin: { ...origin, project: origin.project },
      copiedBoms,
      copiedGerbers,
      copiedPnps,
    });
  };

  /**
   * Source a freshly-created project through elecbits, with no one pressing a button: send its RFQ
   * to the one vendor that kind goes to (JLCPCB for fabrication, GHP for assembly).
   *
   * WHAT GETS SOURCED depends on who owns the project, and the two cases differ only in that:
   *
   *   - a CUSTOMER's project is copied into elecbits' customer portal first, and the COPY takes
   *     the vendor's RFQ. Elecbits is then the middleman: it buys from the vendor on its own
   *     project and quotes the customer separately.
   *   - ELECBITS' OWN project has nothing to copy — there is nobody to copy it for — so the
   *     project ITSELF takes the RFQ. Elecbits is simply the buyer here, which is also how an
   *     Elecbits-owned sourcing project is priced directly by DigiKey and Mouser.
   *
   * Called by the kind's create AFTER its transaction commits, for the same reason as the manual
   * copy: duplicating the files is an S3 call that must not run inside a transaction. That also
   * makes it best-effort — the customer's project already exists and must not fail because
   * sourcing did, so every failure is logged and this never throws. Elecbits can still copy and
   * share by hand from its vendor portal.
   *
   * The guards the manual copy needs to protect a caller are skipped: there is no caller, and the
   * project was shared with elecbits inside the create transaction that just committed.
   *
   * Returns WHAT was sourced and who it went to, only when every step succeeded, so the caller
   * prices it on the vendor's behalf only when the vendor is really a recipient of it; `null`
   * otherwise.
   */
  const autoSource = async (
    ctx: { projectId: string; customerOrgId: string },
    route: {
      kind: 'fab' | 'assembly';
      vendorSlug: string;
      copy: (target: CopyTarget) => Promise<CopyResult>;
    },
  ): Promise<AutoSourced | null> => {
    const logCtx = {
      originProjectId: ctx.projectId,
      customerOrgId: ctx.customerOrgId,
      kind: route.kind,
      vendorSlug: route.vendorSlug,
    };
    try {
      const elecbitsOrgId = await repo.findElecbitsOrgId();
      if (!elecbitsOrgId) return null;

      const vendorOrgId = await repo.findOrgIdBySlug(route.vendorSlug);
      if (!vendorOrgId) {
        log.warn(logCtx, 'sourcing vendor org not seeded; skipping automatic sourcing');
        return null;
      }

      /*
       * Elecbits creating its OWN project has nothing to COPY — there is nobody to copy it
       * for — but it does have something to SOURCE: it is the buyer and the vendor is the
       * seller. So the project itself takes the vendor's RFQ, and the caller prices that
       * project in place rather than a copy of it.
       *
       * This mirrors what sourcing does: an Elecbits-owned sourcing project is priced by
       * DigiKey and Mouser directly, and they are recipients of it. Until this existed, a
       * fab or assembly project Elecbits created for itself reached JLCPCB/GHP not at all —
       * the early return here skipped the share AND the price, so it simply sat unquoted.
       */
      const isOwnProject = elecbitsOrgId === ctx.customerOrgId;
      const copy = isOwnProject
        ? null
        : await route.copy({
            originProjectId: ctx.projectId,
            originOrgId: ctx.customerOrgId,
            copyOrgId: elecbitsOrgId,
            createdByMembershipId: null, // automatic, not a person
          });
      const sourcedProjectId = copy?.copyProjectId ?? ctx.projectId;

      // Separate from the copy on purpose: a share refused (the vendor not an active, verified
      // vendor of elecbits) leaves a copy elecbits can still share by hand, which beats none.
      try {
        await rfq.sendRfq(
          { orgId: elecbitsOrgId, membershipId: null },
          sourcedProjectId,
          {
            vendorOrgIds: [vendorOrgId],
          },
        );
      } catch (err) {
        log.warn(
          { ...logCtx, err, sourcedProjectId, ownProject: isOwnProject },
          'project could not have its RFQ sent to the sourcing vendor',
        );
        return null;
      }

      log.info(
        {
          ...logCtx,
          sourcedProjectId,
          linkId: copy?.linkId ?? null,
          vendorOrgId,
          ownProject: isOwnProject,
        },
        isOwnProject
          ? "elecbits' own project shared with the sourcing vendor"
          : 'project copied to elecbits and its RFQ sent to the sourcing vendor',
      );
      return {
        sourcedProjectId,
        sourcedOrgId: elecbitsOrgId,
        vendorOrgId,
      };
    } catch (err) {
      log.error({ ...logCtx, err }, 'automatic sourcing failed');
      return null;
    }
  };

  /** Fabrication goes to JLCPCB, whose API then prices the copy. */
  const autoSourceFabrication = (ctx: { projectId: string; customerOrgId: string }) =>
    autoSource(ctx, { kind: 'fab', vendorSlug: JLCPCB_ORG_SLUG, copy: copyFabrication });

  /** Assembly goes to GHP, elecbits' own assembly factory. */
  const autoSourceAssembly = (ctx: { projectId: string; customerOrgId: string }) =>
    autoSource(ctx, { kind: 'assembly', vendorSlug: GHP_ORG_SLUG, copy: copyAssembly });

  /*
   * ⚠️ Component sourcing does NOT go through `autoSource` above, and the difference is
   * deliberate on one side and unexamined on the other.
   *
   * `autoSource` shares the copy with `rfq.sendRfq`, which stamps `projects.shared_at` and so
   * freezes it. Component sourcing shares inside the copy transaction with
   * `addDistributorRecipients`, which does not stamp, because a sourcing copy has to stay editable
   * afterwards — reshaping what is actually being bought is the reason the copy exists
   * (note 40).
   *
   * Nothing is broken today: there is no reshape endpoint for fabrication or assembly, so the
   * lock on their copies blocks nothing. But it is set on them automatically, and the day
   * either type gets an edit endpoint it will be unusable from the first request. Worth
   * deciding properly rather than discovering.
   *
   * That now reaches further than copies. Since `autoSource` also sources ELECBITS' OWN fab and
   * assembly projects, `sendRfq` stamps those too — so one of Elecbits' own projects is frozen
   * the moment it is created. The equivalent sourcing project is NOT frozen, because
   * `addDistributorRecipients` does not stamp. Each side matches its own feature's convention,
   * which is the best available answer while the two share no mechanism, but it is a real
   * inconsistency and it belongs in the same decision.
   */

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

    const origin = await repo.loadSourcingOrigin(input.projectId, input.customerOrgId);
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

    return repo.writeSourcingCopy({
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
  return {
    copyProject,
    autoCopyForPlatformVendor,
    autoSourceFabrication,
    autoSourceAssembly,
  };
};

export type ProjectCopyService = ReturnType<typeof createProjectCopyService>;

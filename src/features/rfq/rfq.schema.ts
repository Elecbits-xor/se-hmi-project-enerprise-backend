import { assemblyProjectSchema } from '../assembly/assembly.schema.js';
import { boxbuildProjectSchema } from '../boxbuild/boxbuild.schema.js';
import { fabProjectSchema } from '../fab/fab.schema.js';
import { projectSchema as sourcingProjectSchema } from '../sourcing/sourcing.schema.js';
import { z } from '../../shared/zod.js';
import {
  BOM_TYPES,
  PROJECT_TYPES,
  RFQ_RECIPIENT_STATUSES,
} from '../../shared/constants/constants.js';

/**
 * RFQ-share schemas. A customer shares a project's RFQ with some of its vendors; those
 * vendors may then view the project and quote it. Request + response are Zod so the docs
 * can't drift (CLAUDE §14).
 */

// Cap the fan-out per send — a sane bound on how many vendors one call can invite.
export const MAX_RFQ_RECIPIENTS = 20;

/** Share a project's RFQ with one or more of the caller's vendors. Each id must be an ACTIVE
 *  vendor of the caller; the project comes from the path, the sender from the caller. */
export const sendRfqSchema = z
  .object({
    vendorOrgIds: z.array(z.string().uuid()).min(1).max(MAX_RFQ_RECIPIENTS),
  })
  .strict()
  .openapi('SendRfq');

export type SendRfqInput = z.infer<typeof sendRfqSchema>;

/** One vendor's spot on a project's RFQ, as returned — the vendor org resolved to `{ id, name }`
 *  and where it stands (`pending` awaiting its quote, `submitted` once it has quoted). */
export const rfqRecipientSchema = z
  .object({
    id: z.string().uuid(),
    projectId: z.string().uuid(),
    vendorOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    status: z.enum(RFQ_RECIPIENT_STATUSES),
    // A recipient the platform added itself (elecbits, the distributors, JLCPCB, GHP), which the
    // RFQ cannot be withdrawn from — so a client knows not to offer it.
    isDefaultRecipient: z.boolean(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('RfqRecipient');

export type RfqRecipient = z.infer<typeof rfqRecipientSchema>;

/** A project's full RFQ recipient set (every vendor it's been shared with). */
export const rfqRecipientListSchema = z
  .object({ recipients: z.array(rfqRecipientSchema) })
  .openapi('RfqRecipientList');

export type RfqRecipientList = z.infer<typeof rfqRecipientListSchema>;

// --- Vendor inbox -----------------------------------------------------------

/**
 * Query params for the vendor's RFQ inbox. `status` filters to `pending` (not yet quoted) or
 * `submitted`; OMIT it to see every project shared with the vendor. `type` narrows to one kind
 * of project (omit for every kind). `search` is a
 * case-insensitive substring over the project's name/description; `sort` orders by when the
 * project was shared (`desc` = most recently shared first, the default); `limit`/`offset` page.
 * Values arrive as strings, so numbers are coerced and bounded.
 */
export const rfqInboxQuerySchema = z.object({
  status: z.enum(RFQ_RECIPIENT_STATUSES).optional(),
  type: z.enum(PROJECT_TYPES).optional(),
  search: z.string().trim().optional(),
  sort: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type RfqInboxQuery = z.infer<typeof rfqInboxQuerySchema>;

/** One shared project as the VENDOR sees it in its inbox: the project summary, who shared it
 *  (`customerOrg`), where the vendor stands (`status`), and when it was shared (`sharedAt`). */
export const rfqInboxItemSchema = z
  .object({
    recipientId: z.string().uuid(),
    status: z.enum(RFQ_RECIPIENT_STATUSES),
    sharedAt: z.string().datetime(),
    project: z.object({
      id: z.string().uuid(),
      type: z.enum(PROJECT_TYPES),
      /**
       * Which kind of BOM a sourcing project holds. **Null for every other project type** —
       * this object is not a discriminated union, so the field is always present and null is
       * how "not applicable" is said.
       *
       * It decides what the vendor is being asked to price: an `electrical` BOM is looked up at
       * the distributors, while `mechanical` and `other` are quoted by hand.
       */
      bomType: z.enum(BOM_TYPES).nullable(),
      name: z.string(),
      description: z.string().nullable(),
      createdAt: z.string().datetime(),
    }),
    customerOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    // The customer's member who created the project — a membership id and the person's name.
    // Null when the project has no creator on record or that membership has been removed.
    createdBy: z
      .object({ id: z.string().uuid(), name: z.string().nullable() })
      .nullable(),
    /**
     * The caller's own copy of this project, if it has made one — the same field the project
     * detail carries, so the inbox can show which rows are already copied without a second
     * call.
     *
     * A fact about the CALLER, not about the project: it is null for every vendor but the
     * platform one, because nobody else can copy. The customer never sees this response.
     */
    copiedProjectId: z.string().uuid().nullable(),
  })
  .openapi('RfqInboxItem');

export type RfqInboxItem = z.infer<typeof rfqInboxItemSchema>;

/** A page of the vendor's RFQ inbox, plus the paging envelope. */
export const rfqInboxSchema = z
  .object({
    items: z.array(rfqInboxItemSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('RfqInbox');

export type RfqInbox = z.infer<typeof rfqInboxSchema>;

// One kind's project, tagged with its kind — `type` sits on the project, which is what it describes.
const typedProject = <T extends z.ZodTypeAny, K extends string>(schema: T, type: K) =>
  z.intersection(schema, z.object({ type: z.literal(type) }));

/**
 * A shared project as the VENDOR reads it, in three parts that are about three different things:
 *
 *   project          what the customer created — the kind's own detail, tagged with its `type`,
 *                    the same detail the customer and the platform read
 *   rfq              where THIS vendor stands on it: its RFQ status (pending / submitted /
 *                    accepted) and when it was shared with them. Off this vendor's recipient row,
 *                    so outside `project` — it is not something the customer created
 *   copiedProjectId  the project the CALLER has created from this one, or null. Only the platform
 *                    vendor can copy, so every other vendor reads null
 */
export const sharedProjectDetailSchema = z
  .object({
    project: z.union([
      typedProject(sourcingProjectSchema, 'component_sourcing'),
      typedProject(assemblyProjectSchema, 'pcb_assembly'),
      typedProject(fabProjectSchema, 'pcb_fabrication'),
      typedProject(boxbuildProjectSchema, 'boxbuild'),
    ]),
    rfq: z.object({
      status: z.enum(RFQ_RECIPIENT_STATUSES),
      sharedAt: z.string().datetime(),
    }),
    copiedProjectId: z.string().uuid().nullable(),
  })
  .openapi('SharedProjectDetail');

export type SharedProjectDetail = z.infer<typeof sharedProjectDetailSchema>;

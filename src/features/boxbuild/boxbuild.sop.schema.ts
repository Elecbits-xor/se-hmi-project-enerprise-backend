import { z } from '../../shared/zod.js';

/**
 * Box build assembly SOP schemas — the manufacturing SOP a vendor writes for a customer's box
 * build (`AssemblySopDocument`, schemaVersion 1), the save that stores it, and the two reads:
 * the vendor's working copy and the copies it has issued to the customer.
 *
 * The document is the one the Assembly SOP tab renders on both sides. Everything in it is plain
 * text and numbers; what the tab shows beyond them (step and CTQ counts, the control plan, PFMEA
 * RPNs, capacity) is derived on the client and never stored, so no view can disagree with the
 * steps. Every object is strict, so a key the renderer does not know is refused rather than
 * stored unseen, and every string and list is bounded: the save is the one request allowed a body
 * of megabytes (ASSEMBLY_SOP_BODY_LIMIT), and the bounds are what keep it a document.
 */

// ── Building blocks ─────────────────────────────────────────────────

/** Plain text, never trimmed: the document is stored exactly as it was written. */
const text = z.string().max(4000);
/** An id another part of the document points at: a step's, a phase's, a traceability node's. */
const ref = z.string().min(1).max(100);
const pair = z.tuple([text, text]);
/** A count or a duration in seconds or minutes: never negative. */
const amount = z.number().min(0).max(1e9);
/** A temperature in °C. An aging profile may run below zero. */
const celsius = z.number().min(-273).max(1500);
/** A week on the ramp chart, counted from the award. */
const week = z.number().min(0).max(520);
/** An FMEA severity, occurrence or detection rating. */
const fmeaRating = z.number().int().min(1).max(10);

// Bounds a real SOP sits far inside: the Harmony ET6 document has 40 steps, 6 phases and 10
// photos, and no step lists more than nine of anything.
const MAX_STEPS = 200;
const MAX_PHASES = 20;
const MAX_STEP_LIST = 100;
const MAX_ROWS = 200;
const MAX_SHORT_LIST = 50;
const MAX_PHOTOS = 24;
const MAX_PHOTO_CHARS = 800_000;

// The traceability map draws 150 × 44 node boxes on a 720 × 350 canvas, so a box placed further
// right or lower than this would be cut off.
const TRACE_MAX_X = 720 - 150;
const TRACE_MAX_Y = 350 - 44;

const PHOTO_SRC = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;

/** The built-in 3D models the figures can draw; `model: null` keeps an SOP text-only. */
export const ASSEMBLY_SOP_MODELS = ['harmony-et6-7in'] as const;

// ── Steps ───────────────────────────────────────────────────────────

export const assemblySopCtqSchema = z
  .object({
    c: text,
    s: text,
    m: text,
    f: text,
    r: text,
    // CC critical, SC significant, '' standard.
    k: z.enum(['CC', 'SC', '']),
  })
  .strict()
  .openapi('AssemblySopCtq');

/** Selects and poses a step's 3D scene. `lit` names the parts drawn in the accent colour, in the
 *  order of the step's inputs, so pin N on the figure is input row N. */
export const assemblySopStepViewSchema = z
  .object({
    scene: text,
    cam: text,
    state: text.optional(),
    tool: text.optional(),
    part: text.optional(),
    screen: text.optional(),
    lit: z.array(text).max(MAX_STEP_LIST).optional(),
    // 0 assembled, 1 fully exploded.
    explode: z.number().min(0).max(1).optional(),
    sealed: z.boolean().optional(),
  })
  .strict()
  .openapi('AssemblySopStepView');

/** A part, its description and, optionally, a quantity. A union of the two tuples rather than
 *  one tuple with an optional third item, so the stored type is exactly the client's. */
const stepInputSchema = z.union(
  [z.tuple([text, text]), z.tuple([text, text, z.union([text, amount])])],
  { error: 'expected [part, description] or [part, description, quantity]' },
);

export const assemblySopStepSchema = z
  .object({
    id: ref,
    phase: ref,
    code: text,
    title: text,
    sub: text,
    mode: text,
    // Seconds per unit; null for a step with no cycle of its own (receiving, storage).
    ct: amount.nullable(),
    ctBasis: text.optional(),
    // Operators: a number, or text such as "0.5" or "-" when the station is shared.
    ops: z.union([amount, text], { error: 'expected a number or text' }),
    zone: text,
    purpose: text,
    inputs: z.array(stepInputSchema).max(MAX_STEP_LIST),
    tools: z.array(text).max(MAX_STEP_LIST),
    steps: z.array(text).max(MAX_STEP_LIST),
    ctq: z.array(assemblySopCtqSchema).max(MAX_STEP_LIST),
    poka: z.array(text).max(MAX_STEP_LIST),
    safety: z.array(text).max(MAX_STEP_LIST),
    records: z.array(text).max(MAX_STEP_LIST),
    refs: z.array(text).max(MAX_STEP_LIST),
    // The cycle broken into elements: [element, seconds].
    breakdown: z
      .array(z.tuple([text, amount]))
      .max(MAX_STEP_LIST)
      .optional(),
    view: assemblySopStepViewSchema,
  })
  .strict()
  .openapi('AssemblySopStep');

// ── The document ────────────────────────────────────────────────────

const sectionSchema = z.object({ kicker: text, title: text, intro: text }).strict();

export const assemblySopPartSchema = z
  .object({ name: text, pn: text, mat: text, proc: text, step: text })
  .strict()
  .openapi('AssemblySopPart');

export const assemblySopPhaseSchema = z
  .object({
    id: ref,
    n: z.number().int().min(1).max(99),
    name: text,
    short: text,
    blurb: text,
  })
  .strict()
  .openapi('AssemblySopPhase');

const agingProfileSchema = z
  .object({
    stepIds: z.array(ref).max(MAX_STEP_LIST),
    title: text,
    startC: celsius,
    lowC: celsius,
    highC: celsius,
    holdMin: amount,
    // Divides the temperature swing into minutes, so it cannot be zero.
    rampCPerMin: z.number().positive().max(1000),
    cycles: z.number().int().min(1).max(1000),
    label: text,
    hint: text,
    readout: text,
  })
  .strict()
  .superRefine((profile, ctx) => {
    if (profile.highC < profile.lowC) {
      ctx.addIssue({ code: 'custom', path: ['highC'], message: 'is below lowC' });
    }
  });

const reflowProfileSchema = z
  .object({
    stepIds: z.array(ref).max(MAX_STEP_LIST),
    title: text,
    // [seconds, °C]
    points: z.array(z.tuple([amount, celsius])).max(MAX_ROWS),
    band: z
      .object({ fromSec: amount, toSec: amount, lowC: celsius, highC: celsius })
      .strict(),
    label: text,
    soakLabel: text,
  })
  .strict()
  .superRefine((profile, ctx) => {
    if (profile.band.toSec < profile.band.fromSec) {
      ctx.addIssue({
        code: 'custom',
        path: ['band', 'toSec'],
        message: 'is before fromSec',
      });
    }
    if (profile.band.highC < profile.band.lowC) {
      ctx.addIssue({ code: 'custom', path: ['band', 'highC'], message: 'is below lowC' });
    }
  });

const assemblySopDocumentObject = z
  .object({
    schemaVersion: z.literal(1),
    model: z.enum(ASSEMBLY_SOP_MODELS).nullable(),
    document: z
      .object({
        // The SOP's document code, shown with it everywhere (`docCode`), so never blank.
        code: z.string().min(1).max(200),
        project: text,
        revision: text,
        issueDate: text,
        status: text,
        confidentiality: text,
      })
      .strict(),
    // `{steps}` in the lede is replaced by the step count; `\n` in the title breaks the line.
    hero: z
      .object({ eyebrow: z.array(text).max(MAX_SHORT_LIST), title: text, lede: text })
      .strict(),
    product: z
      .object({
        name: text,
        skus: z
          .array(z.object({ code: text, brand: text, note: text }).strict())
          .max(MAX_SHORT_LIST),
        facts: z.array(pair).max(MAX_ROWS),
        platform: z.array(pair).max(MAX_ROWS),
        // Units a year: the capacity calculator divides by it.
        volume: z.number().int().min(1).max(1e9),
        volumeNote: text,
      })
      .strict(),
    // Extra stats shown after the computed ones.
    highlights: z
      .array(z.object({ value: text, label: text }).strict())
      .max(MAX_SHORT_LIST),
    sections: z
      .object({
        product: sectionSchema,
        flow: sectionSchema,
        workInstructions: sectionSchema,
        line: sectionSchema,
        capacity: sectionSchema,
        test: sectionSchema,
        quality: sectionSchema,
        ramp: sectionSchema,
        reference: sectionSchema,
      })
      .strict(),
    parts: z
      .object({
        order: z.array(ref).max(MAX_ROWS),
        items: z
          .record(ref, assemblySopPartSchema)
          .refine((items) => Object.keys(items).length <= MAX_ROWS, {
            message: `at most ${MAX_ROWS} parts`,
          }),
        summary: z.object({ label: text, title: text, body: text }).strict(),
      })
      .strict(),
    buildStructure: z
      .array(
        z
          .object({
            level: text,
            part: text,
            partNo: text,
            process: text,
            fittedAt: text,
          })
          .strict(),
      )
      .max(MAX_ROWS),
    phases: z.array(assemblySopPhaseSchema).max(MAX_PHASES),
    steps: z.array(assemblySopStepSchema).max(MAX_STEPS),
    balance: z
      .array(
        z
          .object({
            id: ref,
            name: text,
            // Seconds per unit. The bottleneck rate divides by the largest, so never zero.
            ct: z.number().positive().max(1e6),
            kind: z.enum(['labour', 'test']),
            basis: text,
            // Counted only while "Include FCT1" (the ramp-up test) is ticked.
            ramp: z.boolean().optional(),
          })
          .strict(),
      )
      .max(MAX_ROWS),
    capacityDefaults: z
      .object({
        workingDays: z.number().int().min(1).max(366),
        shifts: z.number().int().min(1).max(4),
        hoursPerShift: z.number().positive().max(24),
        oeePct: z.number().positive().max(100),
        allowanceSec: amount,
        allowanceNote: text,
      })
      .strict(),
    testGates: z
      .array(
        z
          .object({
            code: text,
            title: text,
            value: text,
            unit: text,
            body: text,
            // The step whose cycle breakdown the gate charts, if any.
            breakdownStepId: ref.nullable(),
          })
          .strict(),
      )
      .max(MAX_SHORT_LIST),
    agingProfile: agingProfileSchema.nullable(),
    reflowProfile: reflowProfileSchema.nullable(),
    goldenSamples: z
      .object({
        rows: z
          .array(
            z
              .object({
                tester: text,
                sample: text,
                expected: text,
                tone: z.enum(['pass', 'fail', 'pending']),
                when: text,
              })
              .strict(),
          )
          .max(MAX_ROWS),
        caption: text,
      })
      .strict(),
    pfmea: z
      .array(
        z
          .object({
            step: text,
            mode: text,
            effect: text,
            cause: text,
            ctrl: text,
            S: fmeaRating,
            O: fmeaRating,
            D: fmeaRating,
          })
          .strict(),
      )
      .max(MAX_ROWS),
    traceability: z
      .object({
        title: text,
        hint: text,
        readout: text,
        nodes: z
          .array(
            z
              .object({
                id: ref,
                x: z.number().min(0).max(TRACE_MAX_X),
                y: z.number().min(0).max(TRACE_MAX_Y),
                title: text,
                sub: text,
                key: z.boolean(),
              })
              .strict(),
          )
          .max(MAX_STEP_LIST),
        edges: z.array(z.tuple([ref, ref])).max(MAX_ROWS),
      })
      .strict(),
    ramp: z
      .array(
        z
          .object({
            name: text,
            a: week,
            b: week,
            kind: z.enum(['eng', 'mat', 'tool', 'mp', 'mile']),
            note: text.optional(),
          })
          .strict(),
      )
      .max(MAX_ROWS),
    rampMeta: z
      .object({
        title: text,
        hint: text,
        readout: text,
        weeks: z.number().int().min(1).max(520),
      })
      .strict(),
    tooling: z
      .array(z.object({ item: text, owner: text, lead: text, step: text }).strict())
      .max(MAX_ROWS),
    photos: z
      .array(
        z
          .object({
            src: z
              .string()
              .max(MAX_PHOTO_CHARS)
              .regex(PHOTO_SRC, 'must be a base64 data URL of a png, jpeg or webp image'),
            pn: text,
            caption: text,
            alt: text,
          })
          .strict(),
      )
      .max(MAX_PHOTOS),
    openPoints: z.array(pair).max(MAX_ROWS),
    documentControl: z
      .array(z.object({ label: text, value: text }).strict())
      .max(MAX_SHORT_LIST),
    footer: z.object({ company: text, disclaimer: text }).strict(),
  })
  .strict();

type AssemblySopDocumentShape = z.infer<typeof assemblySopDocumentObject>;

/** Adds an issue for every id that repeats, and returns the set of ids. */
const collectIds = (
  ids: string[],
  path: (string | number)[],
  ctx: z.RefinementCtx,
): Set<string> => {
  const seen = new Set<string>();
  ids.forEach((id, index) => {
    if (seen.has(id)) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, index, 'id'],
        message: `id "${id}" is used more than once`,
      });
    }
    seen.add(id);
  });
  return seen;
};

/**
 * The references inside a document, checked once its shape is valid: the renderer looks steps,
 * phases, traceability nodes and parts up by these ids, so a dangling one is a broken link or a
 * missing figure on the page rather than a stored detail nobody sees.
 */
const checkReferences = (doc: AssemblySopDocumentShape, ctx: z.RefinementCtx): void => {
  const stepIds = collectIds(
    doc.steps.map((step) => step.id),
    ['steps'],
    ctx,
  );
  const phaseIds = collectIds(
    doc.phases.map((phase) => phase.id),
    ['phases'],
    ctx,
  );
  const nodeIds = collectIds(
    doc.traceability.nodes.map((node) => node.id),
    ['traceability', 'nodes'],
    ctx,
  );
  const missing = (path: (string | number)[], what: string, id: string) =>
    ctx.addIssue({ code: 'custom', path, message: `no ${what} has the id "${id}"` });

  doc.steps.forEach((step, index) => {
    if (!phaseIds.has(step.phase)) {
      missing(['steps', index, 'phase'], 'phase', step.phase);
    }
  });
  doc.testGates.forEach((gate, index) => {
    if (gate.breakdownStepId !== null && !stepIds.has(gate.breakdownStepId)) {
      missing(['testGates', index, 'breakdownStepId'], 'step', gate.breakdownStepId);
    }
  });
  for (const key of ['agingProfile', 'reflowProfile'] as const) {
    doc[key]?.stepIds.forEach((id, index) => {
      if (!stepIds.has(id)) missing([key, 'stepIds', index], 'step', id);
    });
  }
  doc.traceability.edges.forEach((edge, index) => {
    edge.forEach((id, end) => {
      if (!nodeIds.has(id)) missing(['traceability', 'edges', index, end], 'node', id);
    });
  });
  const ordered = new Set<string>();
  doc.parts.order.forEach((key, index) => {
    if (!Object.hasOwn(doc.parts.items, key)) {
      missing(['parts', 'order', index], 'part in parts.items', key);
    } else if (ordered.has(key)) {
      ctx.addIssue({
        code: 'custom',
        path: ['parts', 'order', index],
        message: `"${key}" is listed more than once`,
      });
    }
    ordered.add(key);
  });
  doc.ramp.forEach((bar, index) => {
    if (bar.b < bar.a) {
      ctx.addIssue({
        code: 'custom',
        path: ['ramp', index, 'b'],
        message: 'ends before a',
      });
    } else if (bar.b > doc.rampMeta.weeks) {
      ctx.addIssue({
        code: 'custom',
        path: ['ramp', index, 'b'],
        message: `ends after week ${doc.rampMeta.weeks}, where the ramp chart ends (rampMeta.weeks)`,
      });
    }
  });
};

/** One assembly SOP, schemaVersion 1 — what a save stores and both reads return. */
export const assemblySopDocumentSchema = assemblySopDocumentObject
  .superRefine(checkReferences)
  .openapi('AssemblySopDocument');

export type AssemblySopDocument = z.infer<typeof assemblySopDocumentSchema>;

// ── Requests ────────────────────────────────────────────────────────

/**
 * Store the vendor's working copy whole: the first save creates it (revision 1), every later one
 * replaces it (revision + 1). `expectedRevision` is the revision the client last read; when the
 * stored one has moved on the save is refused (409 BOXBUILD_SOP_STALE) rather than overwriting
 * someone else's save. Left out, the save replaces whatever is stored. The issued copy is never
 * touched by a save.
 */
export const saveAssemblySopSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    data: assemblySopDocumentSchema,
    expectedRevision: z.number().int().min(1).optional(),
  })
  .strict()
  .openapi('SaveAssemblySop');

export type SaveAssemblySopInput = z.infer<typeof saveAssemblySopSchema>;

// ── Responses ───────────────────────────────────────────────────────

/** A member as an SOP names them — the name only, never the email. Null where the member never
 *  set one. */
const memberNameSchema = z.object({ name: z.string().nullable() });

/** The vendor's SOP on a project: its working copy whole, and where the issued copy stands. */
export const vendorAssemblySopSchema = z
  .object({
    id: z.string().uuid(),
    projectId: z.string().uuid(),
    vendorOrgId: z.string().uuid(),
    title: z.string(),
    // The working copy's `data.document.code`.
    docCode: z.string(),
    // Every save is a new revision; the one a save must send back as `expectedRevision`.
    revision: z.number().int(),
    data: assemblySopDocumentSchema,
    // The revision the customer has, and since when; both null while nothing is issued.
    issuedRevision: z.number().int().nullable(),
    issuedAt: z.string().datetime().nullable(),
    // True when the working copy holds anything the customer has not been issued: nothing is
    // issued yet, or the SOP was saved since it last was.
    hasUnissuedChanges: z.boolean(),
    // Who last saved the working copy, and who issued the copy the customer has.
    updatedBy: memberNameSchema.nullable(),
    issuedBy: memberNameSchema.nullable(),
    createdAt: z.string().datetime(),
    // When the working copy was last saved. Issuing and withdrawing do not move it.
    updatedAt: z.string().datetime(),
  })
  .openapi('VendorAssemblySop');

export type VendorAssemblySop = z.infer<typeof vendorAssemblySopSchema>;

export const vendorAssemblySopResponseSchema = z
  .object({ sop: vendorAssemblySopSchema.nullable() })
  .openapi('VendorAssemblySopResponse');

export type VendorAssemblySopResponse = z.infer<typeof vendorAssemblySopResponseSchema>;

/** One vendor's ISSUED SOP, as the customer reads it: the issued copy, never the working one. */
export const customerAssemblySopSchema = z
  .object({
    id: z.string().uuid(),
    vendorOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    // The title, code, revision and document as they were issued.
    title: z.string(),
    docCode: z.string(),
    revision: z.number().int(),
    issuedAt: z.string().datetime(),
    data: assemblySopDocumentSchema,
  })
  .openapi('CustomerAssemblySop');

export type CustomerAssemblySop = z.infer<typeof customerAssemblySopSchema>;

export const customerAssemblySopListSchema = z
  .object({ sops: z.array(customerAssemblySopSchema) })
  .openapi('CustomerAssemblySopList');

export type CustomerAssemblySopList = z.infer<typeof customerAssemblySopListSchema>;

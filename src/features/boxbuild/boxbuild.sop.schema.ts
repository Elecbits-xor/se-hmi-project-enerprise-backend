import {
  boundedArray,
  boundedRecord,
  completeObject,
} from '../../shared/helpers/zod-bounds.js';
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
 *
 * Every list is counted before its items are parsed, and every object checked for its keys
 * before its values (shared/helpers/zod-bounds.ts): a body of empty items then costs one issue
 * per list or object, not one per item and key, however many of them it holds.
 */

// ── Building blocks ─────────────────────────────────────────────────

// Postgres stores neither a NUL in text nor a \u0000 in jsonb: let through, one would end the
// save in a 500 instead of a 400 naming the field.
const withoutNul = (value: string): boolean => !value.includes('\u0000');
const NO_NUL = 'must not contain the NUL character (U+0000)';

/** Plain text, never trimmed: the document is stored exactly as it was written. */
const text = z.string().max(4000).refine(withoutNul, NO_NUL);
/** An id another part of the document points at: a step's, a phase's, a traceability node's. */
const ref = z.string().min(1).max(100).refine(withoutNul, NO_NUL);
const pair = z.tuple([text, text]);
/** A count or a duration in seconds or minutes: never negative. */
const amount = z.number().min(0).max(1e9);
/** A temperature in °C. An aging profile may run below zero. */
const celsius = z.number().min(-273).max(1500);
/** A week on the ramp chart, counted from the award. */
const week = z.number().min(0).max(520);
/** An FMEA severity, occurrence or detection rating. */
const fmeaRating = z.number().int().min(1).max(10);

// Bounds a real SOP sits far inside: the Harmony ET6 document has 40 steps, 6 phases, 10 photos
// and 16 rows in its longest table, and no step lists more than nine of anything.
const MAX_STEPS = 200;
const MAX_PHASES = 20;
const MAX_PHOTOS = 24;
const MAX_PHOTO_CHARS = 800_000;
/** The tables: PFMEA, tooling, ramp, open points, build structure, traceability links. */
const MAX_TABLE_ROWS = 200;
/** A step's lists, and every other list of the document. */
const MAX_LIST = 50;
/** The header lists: eyebrow, SKUs, highlights, test gates, document control. */
const MAX_SHORT_LIST = 20;

// The traceability map draws 150 × 44 node boxes on a 720 × 350 canvas, so a box placed further
// right or lower than this would be cut off.
const TRACE_MAX_X = 720 - 150;
const TRACE_MAX_Y = 350 - 44;

const PHOTO_SRC = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;

/** The built-in 3D models the figures can draw; `model: null` keeps an SOP text-only. */
export const ASSEMBLY_SOP_MODELS = ['harmony-et6-7in'] as const;

// ── Steps ───────────────────────────────────────────────────────────

export const assemblySopCtqSchema = completeObject({
  c: text,
  s: text,
  m: text,
  f: text,
  r: text,
  // CC critical, SC significant, '' standard.
  k: z.enum(['CC', 'SC', '']),
}).openapi('AssemblySopCtq');

/** Selects and poses a step's 3D scene. `lit` names the parts drawn in the accent colour, in the
 *  order of the step's inputs, so pin N on the figure is input row N. */
export const assemblySopStepViewSchema = completeObject({
  scene: text,
  cam: text,
  state: text.optional(),
  tool: text.optional(),
  part: text.optional(),
  screen: text.optional(),
  lit: boundedArray(text, MAX_LIST).optional(),
  // 0 assembled, 1 fully exploded.
  explode: z.number().min(0).max(1).optional(),
  sealed: z.boolean().optional(),
}).openapi('AssemblySopStepView');

/** A part, its description and, optionally, a quantity. A union of the two tuples rather than
 *  one tuple with an optional third item, so the stored type is exactly the client's. */
const stepInputSchema = z.union(
  [z.tuple([text, text]), z.tuple([text, text, z.union([text, amount])])],
  { error: 'expected [part, description] or [part, description, quantity]' },
);

export const assemblySopStepSchema = completeObject({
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
  inputs: boundedArray(stepInputSchema, MAX_LIST),
  tools: boundedArray(text, MAX_LIST),
  steps: boundedArray(text, MAX_LIST),
  ctq: boundedArray(assemblySopCtqSchema, MAX_LIST),
  poka: boundedArray(text, MAX_LIST),
  safety: boundedArray(text, MAX_LIST),
  records: boundedArray(text, MAX_LIST),
  refs: boundedArray(text, MAX_LIST),
  // The cycle broken into elements: [element, seconds].
  breakdown: boundedArray(z.tuple([text, amount]), MAX_LIST).optional(),
  view: assemblySopStepViewSchema,
}).openapi('AssemblySopStep');

// ── The document ────────────────────────────────────────────────────

const sectionSchema = completeObject({ kicker: text, title: text, intro: text });

export const assemblySopPartSchema = completeObject({
  name: text,
  pn: text,
  mat: text,
  proc: text,
  step: text,
}).openapi('AssemblySopPart');

export const assemblySopPhaseSchema = completeObject({
  id: ref,
  n: z.number().int().min(1).max(99),
  name: text,
  short: text,
  blurb: text,
}).openapi('AssemblySopPhase');

const agingProfileSchema = completeObject({
  stepIds: boundedArray(ref, MAX_LIST),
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
}).superRefine((profile, ctx) => {
  if (profile.highC < profile.lowC) {
    ctx.addIssue({ code: 'custom', path: ['highC'], message: 'is below lowC' });
  }
});

const reflowProfileSchema = completeObject({
  stepIds: boundedArray(ref, MAX_LIST),
  title: text,
  // [seconds, °C]
  points: boundedArray(z.tuple([amount, celsius]), MAX_LIST),
  band: completeObject({ fromSec: amount, toSec: amount, lowC: celsius, highC: celsius }),
  label: text,
  soakLabel: text,
}).superRefine((profile, ctx) => {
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

const assemblySopDocumentObject = completeObject({
  schemaVersion: z.literal(1),
  model: z.enum(ASSEMBLY_SOP_MODELS).nullable(),
  document: completeObject({
    // The SOP's document code, shown with it everywhere (`docCode`): trimmed, and never blank.
    code: z.string().trim().min(1).max(200).refine(withoutNul, NO_NUL),
    project: text,
    revision: text,
    issueDate: text,
    status: text,
    confidentiality: text,
  }),
  // `{steps}` in the lede is replaced by the step count; `\n` in the title breaks the line.
  hero: completeObject({
    eyebrow: boundedArray(text, MAX_SHORT_LIST),
    title: text,
    lede: text,
  }),
  product: completeObject({
    name: text,
    skus: boundedArray(
      completeObject({ code: text, brand: text, note: text }),
      MAX_SHORT_LIST,
    ),
    facts: boundedArray(pair, MAX_LIST),
    platform: boundedArray(pair, MAX_LIST),
    // Units a year: the capacity calculator divides by it.
    volume: z.number().int().min(1).max(1e9),
    volumeNote: text,
  }),
  // Extra stats shown after the computed ones.
  highlights: boundedArray(completeObject({ value: text, label: text }), MAX_SHORT_LIST),
  sections: completeObject({
    product: sectionSchema,
    flow: sectionSchema,
    workInstructions: sectionSchema,
    line: sectionSchema,
    capacity: sectionSchema,
    test: sectionSchema,
    quality: sectionSchema,
    ramp: sectionSchema,
    reference: sectionSchema,
  }),
  parts: completeObject({
    order: boundedArray(ref, MAX_LIST),
    items: boundedRecord(ref, assemblySopPartSchema, MAX_LIST),
    summary: completeObject({ label: text, title: text, body: text }),
  }),
  buildStructure: boundedArray(
    completeObject({
      level: text,
      part: text,
      partNo: text,
      process: text,
      fittedAt: text,
    }),
    MAX_TABLE_ROWS,
  ),
  phases: boundedArray(assemblySopPhaseSchema, MAX_PHASES),
  steps: boundedArray(assemblySopStepSchema, MAX_STEPS),
  balance: boundedArray(
    completeObject({
      id: ref,
      name: text,
      // Seconds per unit. The bottleneck rate divides by the largest, so never zero.
      ct: z.number().positive().max(1e6),
      kind: z.enum(['labour', 'test']),
      basis: text,
      // Counted only while "Include FCT1" (the ramp-up test) is ticked.
      ramp: z.boolean().optional(),
    }),
    MAX_LIST,
  ),
  capacityDefaults: completeObject({
    workingDays: z.number().int().min(1).max(366),
    shifts: z.number().int().min(1).max(4),
    hoursPerShift: z.number().positive().max(24),
    oeePct: z.number().positive().max(100),
    allowanceSec: amount,
    allowanceNote: text,
  }),
  testGates: boundedArray(
    completeObject({
      code: text,
      title: text,
      value: text,
      unit: text,
      body: text,
      // The step whose cycle breakdown the gate charts, if any.
      breakdownStepId: ref.nullable(),
    }),
    MAX_SHORT_LIST,
  ),
  agingProfile: agingProfileSchema.nullable(),
  reflowProfile: reflowProfileSchema.nullable(),
  goldenSamples: completeObject({
    rows: boundedArray(
      completeObject({
        tester: text,
        sample: text,
        expected: text,
        tone: z.enum(['pass', 'fail', 'pending']),
        when: text,
      }),
      MAX_LIST,
    ),
    caption: text,
  }),
  pfmea: boundedArray(
    completeObject({
      step: text,
      mode: text,
      effect: text,
      cause: text,
      ctrl: text,
      S: fmeaRating,
      O: fmeaRating,
      D: fmeaRating,
    }),
    MAX_TABLE_ROWS,
  ),
  traceability: completeObject({
    title: text,
    hint: text,
    readout: text,
    nodes: boundedArray(
      completeObject({
        id: ref,
        x: z.number().min(0).max(TRACE_MAX_X),
        y: z.number().min(0).max(TRACE_MAX_Y),
        title: text,
        sub: text,
        key: z.boolean(),
      }),
      MAX_LIST,
    ),
    edges: boundedArray(z.tuple([ref, ref]), MAX_TABLE_ROWS),
  }),
  ramp: boundedArray(
    completeObject({
      name: text,
      a: week,
      b: week,
      kind: z.enum(['eng', 'mat', 'tool', 'mp', 'mile']),
      note: text.optional(),
    }),
    MAX_TABLE_ROWS,
  ),
  rampMeta: completeObject({
    title: text,
    hint: text,
    readout: text,
    weeks: z.number().int().min(1).max(520),
  }),
  tooling: boundedArray(
    completeObject({ item: text, owner: text, lead: text, step: text }),
    MAX_TABLE_ROWS,
  ),
  photos: boundedArray(
    completeObject({
      src: z
        .string()
        .max(MAX_PHOTO_CHARS)
        .regex(PHOTO_SRC, 'must be a base64 data URL of a png, jpeg or webp image'),
      pn: text,
      caption: text,
      alt: text,
    }),
    MAX_PHOTOS,
  ),
  openPoints: boundedArray(pair, MAX_TABLE_ROWS),
  documentControl: boundedArray(
    completeObject({ label: text, value: text }),
    MAX_SHORT_LIST,
  ),
  footer: completeObject({ company: text, disclaimer: text }),
});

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
    title: z.string().trim().min(1).max(200).refine(withoutNul, NO_NUL),
    data: assemblySopDocumentSchema,
    expectedRevision: z.number().int().min(1).optional(),
  })
  .strict()
  .openapi('SaveAssemblySop');

export type SaveAssemblySopInput = z.infer<typeof saveAssemblySopSchema>;

/**
 * Issue the working copy to the customer. `expectedRevision` is the revision the caller reviewed:
 * when the SOP has been saved since, the issue is refused (409 BOXBUILD_SOP_STALE) rather than
 * putting a revision nobody looked at in front of the customer. Left out — or with no body at
 * all — whatever revision is current is issued.
 */
export const issueAssemblySopSchema = z
  .object({ expectedRevision: z.number().int().min(1).optional() })
  .strict()
  .openapi('IssueAssemblySop');

export type IssueAssemblySopInput = z.infer<typeof issueAssemblySopSchema>;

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

import { PROJECT_TYPES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * What the copy button returns: the link, and the project to open.
 *
 * Nothing about the ORIGIN is here — not its id, not its org, not its name. The response goes to
 * the Elecbits member who pressed the button, who already knows what they copied; echoing the
 * customer's project back would put it in a payload that has no reason to carry it.
 */
export const projectCopyResultSchema = z
  .object({
    /** The link row. The handle for cancelling or replacing the copy later. */
    linkId: z.string().uuid(),
    /** The new project, in the caller's own org. Open it in the CUSTOMER portal — the copy is a
     *  project Elecbits buys against, even though the button sits on the vendor side. */
    projectId: z.string().uuid(),
    type: z.enum(PROJECT_TYPES),
  })
  .openapi('ProjectCopyResult');

export type ProjectCopyResult = z.infer<typeof projectCopyResultSchema>;

import { PROJECT_TYPES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * What the copy button returns: the link, and both ends of it.
 *
 * Both ids are named for which side they are. An earlier version returned the copy as plain
 * `projectId`, beside a path parameter also called `projectId` that meant the ORIGIN — one name
 * for two different projects in a single request/response pair.
 *
 * The origin's ID is safe to echo: the caller put it in the URL of this very request. What must
 * never appear is the origin's ORG, NAME or FILES — the customer's identity — and none of that
 * is here. An earlier comment applied that rule to the id as well, which protected nothing and
 * cost the reader a clear name.
 */
export const projectCopyResultSchema = z
  .object({
    /** The link row. The handle for cancelling or replacing the copy later. */
    linkId: z.string().uuid(),
    /** What was copied — the shared project named in the path. Echoed back so the two ids in
     *  this payload can be told apart without knowing which call produced it. */
    originProjectId: z.string().uuid(),
    /** The new project, in the caller's own org. Open it in the CUSTOMER portal — the copy is a
     *  project Elecbits buys against, even though the button sits on the vendor side. */
    copyProjectId: z.string().uuid(),
    type: z.enum(PROJECT_TYPES),
  })
  .openapi('ProjectCopyResult');

export type ProjectCopyResult = z.infer<typeof projectCopyResultSchema>;

import createError from 'http-errors';
import {
  ORG_TERMS_CONTENT_MAX_LENGTH,
  type OrgTermsKind,
  type PortalType,
} from '../../shared/constants/constants.js';
import { toOrgTerms } from './org-terms.dto.js';
import type { OrgTermsRepository } from './org-terms.repository.js';
import { isBlankHtml, sanitizeTermsContent } from './org-terms.sanitize.js';
import type {
  CreateOrgTermsInput,
  ListOrgTermsQuery,
  UpdateOrgTermsInput,
} from './org-terms.schema.js';
import type { OrgTerms, OrgTermsList } from './org-terms.types.js';

/**
 * Business rules for an organization's terms & conditions.
 *
 * Four of them shape this file:
 *
 * 1. **`kind` is derived from the caller's PORTAL, not from the body and not from the mount.**
 *    `kindFor` below maps the portal the membership was loaded on — customer buys, vendor sells —
 *    so nothing a client sends can contradict it, and no mount site can be wired to the wrong
 *    kind. The same rule `chat` follows for its own side (`chat.controller.ts` `sideOf`).
 * 2. **Content is sanitised here, on the way in** — the only write path there is, because PO and
 *    PI issue take an id rather than text.
 * 3. **Nothing is deleted.** `status: 'disabled'` retires a set, which only stops NEW references;
 *    an agreement frozen against it still reads.
 * 4. **The first set of a kind becomes the default**, so an org that writes its terms once never
 *    has to also know to mark them.
 */
export const createOrgTermsService = (deps: { repo: OrgTermsRepository }) => {
  const { repo } = deps;

  const list = async (
    orgId: string,
    kind: OrgTermsKind,
    query: ListOrgTermsQuery,
  ): Promise<OrgTermsList> => ({
    // `all` is a query value, not a stored status, so it becomes "no filter" here rather than
    // reaching the repository as a value it would have to know is special.
    terms: (
      await repo.list(orgId, kind, query.status === 'all' ? undefined : query.status)
    ).map(toOrgTerms),
  });

  /** One set. 404 when it belongs to another org, or is of the other kind — see repo.findById. */
  const get = async (
    orgId: string,
    kind: OrgTermsKind,
    id: string,
  ): Promise<OrgTerms> => {
    const row = await repo.findById(orgId, kind, id);
    if (!row) throw notFound();
    return toOrgTerms(row);
  };

  const create = async (
    orgId: string,
    kind: OrgTermsKind,
    input: CreateOrgTermsInput,
    membershipId: string,
  ): Promise<OrgTerms> => {
    const content = cleanContent(input.content);

    /**
     * The first set of a kind is the default whether or not the caller asked. An org that writes
     * its purchase terms once should not then have to discover that a separate flag decides
     * whether the PO form offers them.
     */
    const isDefault = input.isDefault ?? !(await repo.hasAny(orgId, kind));

    const row = await repo.create({
      orgId,
      kind,
      title: input.title,
      content,
      effectiveDate: input.effectiveDate ?? null,
      isDefault,
      createdByMembershipId: membershipId,
    });
    return toOrgTerms(row);
  };

  /**
   * Edit, retire, re-activate or promote — all the same call.
   *
   * Retiring the default leaves the kind with NO default, deliberately: silently promoting another
   * set would put wording on the next PO that nobody chose. The section shows the gap; a person
   * fills it.
   */
  const update = async (
    orgId: string,
    kind: OrgTermsKind,
    id: string,
    input: UpdateOrgTermsInput,
  ): Promise<OrgTerms> => {
    /**
     * A RETIRED set cannot become the default, and this has to be checked before the write.
     *
     * Promoting one is a silent disaster otherwise: the promotion clears the flag from whichever
     * set currently holds it, then parks it on a disabled row — which the partial unique index
     * permits, because it only covers `is_default AND status = 'active'`. The org is left with no
     * active default, the next PO form opens with no prefill, and nothing in the data says why.
     *
     * Re-activating and promoting in the SAME call is fine and common (`{ isDefault: true,
     * status: 'active' }`), so the test is on the status the row will END UP with, not the one it
     * has now.
     */
    if (input.isDefault === true) {
      const current = await repo.findById(orgId, kind, id);
      if (!current) throw notFound();

      if ((input.status ?? current.status) === 'disabled') {
        throw createError(422, 'A retired set of terms cannot be the default', {
          code: 'ORG_TERMS_RETIRED_CANNOT_DEFAULT',
        });
      }
    }

    const row = await repo.update(orgId, kind, id, {
      ...input,
      ...(input.content !== undefined ? { content: cleanContent(input.content) } : {}),
      // Retiring a set takes the default flag with it — an inactive default is a contradiction,
      // and the partial unique index would let it linger.
      ...(input.status === 'disabled' ? { isDefault: false } : {}),
    });
    if (!row) throw notFound();
    return toOrgTerms(row);
  };

  return { list, get, create, update };
};

/**
 * Which terms this portal manages: a customer BUYS, so it keeps `purchase` terms; a vendor SELLS,
 * so it keeps `sales`. An org that does both holds one of each, on its two memberships.
 *
 * Derived rather than passed in at the mount. `portalType` is the portal the membership was
 * actually loaded on, so it cannot disagree with the tree the request came through — whereas a
 * kind handed to the router at mount time is a second copy of that fact, and a copy can be wired
 * wrong. `chat.routes.ts` states the same rule: derive from the portal, "not from which file
 * mounted it".
 *
 * `platform` is a 500, not a 403: terms are only mounted on the two org trees, so reaching here
 * from the platform tree means a route was wired wrong. That is a server bug, not a caller error.
 */
export const kindFor = (portal: PortalType): OrgTermsKind => {
  switch (portal) {
    case 'customer':
      return 'purchase';
    case 'vendor':
      return 'sales';
    default:
      throw createError(500, 'Terms are not available on this portal');
  }
};

const notFound = () =>
  createError(404, 'Terms not found', { code: 'ORG_TERMS_NOT_FOUND' });

/**
 * Sanitise, then check that something survived.
 *
 * Both failures are the caller's to fix and neither is a 400: the request was well-formed, and
 * what is wrong is the content it carried. `<script>alert(1)</script>` cleans to nothing, and a
 * page of empty paragraphs has no words in it — either would store a set of terms that prints
 * blank on a signed document.
 */
const cleanContent = (raw: string): string => {
  const content = sanitizeTermsContent(raw);

  if (isBlankHtml(content)) {
    throw createError(422, 'The terms have no readable content', {
      code: 'ORG_TERMS_CONTENT_EMPTY',
    });
  }
  if (content.length > ORG_TERMS_CONTENT_MAX_LENGTH) {
    throw createError(422, 'The terms are too long', {
      code: 'ORG_TERMS_CONTENT_TOO_LONG',
      details: { length: content.length, max: ORG_TERMS_CONTENT_MAX_LENGTH },
    });
  }
  return content;
};

export type OrgTermsService = ReturnType<typeof createOrgTermsService>;

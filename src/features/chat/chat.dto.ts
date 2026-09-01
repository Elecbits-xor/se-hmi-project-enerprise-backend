import type { ChatMessageDetailRow } from './chat.repository.js';
import type { ChatMessage } from './chat.schema.js';

/**
 * Row -> response mappers for chat. Pure: the presigned URL is minted by the service and passed
 * in, because signing is I/O and a DTO must stay side-effect free.
 */

/**
 * A joined message row + its presigned attachment URL -> the API shape.
 *
 * `attachmentUrl` is null in two different situations that deliberately render the same: the
 * message never had a file, or its sender has since deleted one (the FK nulls the reference but
 * keeps the message). Either way the client sees `attachment: null` and shows the text alone —
 * there is nothing useful it could do with a file that no longer exists.
 */
export const toChatMessage = (
  row: ChatMessageDetailRow,
  attachmentUrl: string | null,
): ChatMessage => ({
  id: row.id,
  threadId: row.threadId,
  body: row.body,
  sender: {
    membershipId: row.senderMembershipId,
    name: row.senderName,
    orgId: row.senderOrgId,
    orgName: row.senderOrgName,
  },
  attachment:
    row.attachmentDocumentId && attachmentUrl
      ? {
          documentId: row.attachmentDocumentId,
          filename: row.attachmentFilename ?? '',
          mimeType: row.attachmentMimeType ?? '',
          size: row.attachmentSize ?? 0,
          url: attachmentUrl,
        }
      : null,
  createdAt: row.createdAt.toISOString(),
});

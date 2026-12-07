import { isDebateDraft, parseDebateCommand } from './consult-debate-command'
import { parsePeerMentions } from './consult-peer-mention'

/** Where a draft goes when its chat's host serves consults. Each client words its own refusals. */
export type ConsultSendRoute =
  | { kind: 'debate'; debate: NonNullable<ReturnType<typeof parseDebateCommand>> }
  | { kind: 'owner-send' }
  | { kind: 'refused'; reason: 'debate-usage' | 'debate-attachments' }

/**
 * A `/debate` draft starts a debate, or is refused when malformed, never sent to the lead as text;
 * a draft that mentions a peer with `@@` goes to the owner's consult. Null for an ordinary send.
 */
export function consultSendRoute(text: string, hasAttachments: boolean): ConsultSendRoute | null {
  if (isDebateDraft(text)) {
    const debate = parseDebateCommand(text)
    if (debate === null) {
      return { kind: 'refused', reason: 'debate-usage' }
    }
    return hasAttachments
      ? { kind: 'refused', reason: 'debate-attachments' }
      : { kind: 'debate', debate }
  }
  return parsePeerMentions(text).mentions.length > 0 ? { kind: 'owner-send' } : null
}

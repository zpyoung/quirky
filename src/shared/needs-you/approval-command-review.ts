import { INBOX_ITEM_TITLE_MAX } from '../avatar/avatar-types'

/** Commands that a collapsed approval cannot display faithfully must be read in full first. */
export function approvalCommandNeedsReview(command: string | null | undefined): boolean {
  return (
    command !== null &&
    command !== undefined &&
    (/[\r\n\u2028\u2029]/u.test(command) || command.length > INBOX_ITEM_TITLE_MAX - 4)
  )
}

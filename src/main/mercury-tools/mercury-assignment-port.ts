// Work assigned to a bot through a reviewed proposal. The port is the seam durable assignments
// build on: one stable assignment id, opened at most once however often an apply is resumed.

import { z } from 'zod'
import type { BotItem } from '../../shared/bots/bot-types'

export type MercuryAssignmentInput = {
  /** Stable: chosen when the proposal is planned, so a resumed apply names the same one. */
  assignmentId: string
  botId: string
  title: string
  workstreamId: string | null
  parentAssignmentId: string | null
  acceptance: string[]
}

export type MercuryAssignmentRecord = MercuryAssignmentInput & {
  itemId: string
  state: 'open' | 'done' | 'canceled'
  createdAt: number
}

export type MercuryAssignmentPort = {
  /** Opens the assignment, or returns the one already opened under this id and opens nothing. */
  open(input: MercuryAssignmentInput): MercuryAssignmentRecord
  get(assignmentId: string): MercuryAssignmentRecord | null
  /** Cancels the assignment's item; false when it was already closed or never opened. */
  cancel(assignmentId: string): Promise<boolean>
}

export type MercuryAssignmentBots = {
  /** Opens a planned item: no chat and no wake, so nothing runs until someone starts it. */
  openItem(input: Pick<BotItem, 'botId' | 'title' | 'askedBy' | 'asker' | 'status' | 'chatId'>): BotItem
  listItems(botId: string): BotItem[]
  getItem(itemId: string): BotItem | null
  cancelItem(itemId: string, note: string): Promise<void>
}

export type MercuryAssignmentLedger = {
  insertAssignment(assignmentId: string, value: Record<string, unknown>): boolean
  assignment(assignmentId: string): Record<string, unknown> | null
}

const ASKER_PREFIX = 'assignment:'

const storedAssignment = z.object({
  assignmentId: z.string(),
  botId: z.string(),
  title: z.string(),
  workstreamId: z.string().nullable(),
  parentAssignmentId: z.string().nullable(),
  acceptance: z.array(z.string()),
  itemId: z.string(),
  createdAt: z.number()
})

/**
 * Assignments as planned bot items. The item carries the assignment id as its asker, so an open
 * that stopped between opening the item and recording it finds that item instead of a second one.
 */
export function botItemAssignments(
  bots: MercuryAssignmentBots,
  ledger: MercuryAssignmentLedger,
  now: () => number = Date.now
): MercuryAssignmentPort {
  const read = (assignmentId: string): MercuryAssignmentRecord | null => {
    const stored = storedAssignment.safeParse(ledger.assignment(assignmentId))
    if (!stored.success) {
      return null
    }
    const item = bots.getItem(stored.data.itemId)
    const state =
      item === null || item.status === 'canceled'
        ? 'canceled'
        : item.status === 'done'
          ? 'done'
          : 'open'
    return { ...stored.data, state }
  }
  return {
    open: (input) => {
      const known = read(input.assignmentId)
      if (known !== null) {
        return known
      }
      const asker = `${ASKER_PREFIX}${input.assignmentId}`
      const item =
        bots.listItems(input.botId).find((entry) => entry.asker === asker) ??
        bots.openItem({
          botId: input.botId,
          title: input.title,
          askedBy: 'avatar',
          asker,
          status: 'planned',
          chatId: null
        })
      ledger.insertAssignment(input.assignmentId, { ...input, itemId: item.id, createdAt: now() })
      return read(input.assignmentId) ?? { ...input, itemId: item.id, state: 'open', createdAt: now() }
    },
    get: read,
    cancel: async (assignmentId) => {
      const record = read(assignmentId)
      if (record === null || record.state !== 'open') {
        return false
      }
      await bots.cancelItem(record.itemId, 'Canceled when you restored this assignment')
      return true
    }
  }
}

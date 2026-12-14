// Assignments kept as the bot items they open, with no second record: the item carries the
// assignment id as its asker and its terms as the note written in the same transaction, so an
// open that stopped part-way never leaves half an assignment or opens a second item.

import type { BotItem, BotItemActivity } from '../../shared/bots/bot-types'
import {
  MercuryAssignmentConflict,
  type MercuryAssignmentInput,
  type MercuryAssignmentPort,
  type MercuryAssignmentRecord
} from './mercury-assignment-port'

export type MercuryAssignmentBots = {
  /** Opens a planned item with its first notes in one write; nothing starts a planned item. */
  openItem(
    input: Pick<BotItem, 'botId' | 'title' | 'askedBy' | 'asker' | 'status' | 'chatId'>,
    notes: string[]
  ): BotItem
  botIds(): string[]
  listItems(botId: string): BotItem[]
  listActivity(itemId: string): BotItemActivity[]
  cancelItem(itemId: string, note: string): Promise<void>
}

const ASKER_PREFIX = 'assignment:'
const TERMS_PREFIX = 'Assignment terms: '

export function botItemAssignments(bots: MercuryAssignmentBots): MercuryAssignmentPort {
  const find = (assignmentId: string): BotItem | null => {
    const asker = `${ASKER_PREFIX}${assignmentId}`
    for (const botId of bots.botIds()) {
      const item = bots.listItems(botId).find((entry) => entry.asker === asker)
      if (item !== undefined) {
        return item
      }
    }
    return null
  }
  const read = (item: BotItem, assignmentId: string): MercuryAssignmentRecord => {
    const terms = termsOf(bots.listActivity(item.id))
    return {
      assignmentId,
      botId: item.botId,
      title: item.title,
      workstreamId: terms.workstreamId,
      parentAssignmentId: terms.parentAssignmentId,
      acceptance: terms.acceptance,
      itemId: item.id,
      state: item.status === 'canceled' ? 'canceled' : item.status === 'done' ? 'done' : 'open',
      createdAt: item.createdAt
    }
  }
  return {
    open: (input) => {
      const known = find(input.assignmentId)
      if (known !== null) {
        const record = read(known, input.assignmentId)
        if (!sameTerms(record, input)) {
          throw new MercuryAssignmentConflict(input.assignmentId)
        }
        return record
      }
      const item = bots.openItem(
        {
          botId: input.botId,
          title: input.title,
          askedBy: 'avatar',
          asker: `${ASKER_PREFIX}${input.assignmentId}`,
          status: 'planned',
          chatId: null
        },
        [`${TERMS_PREFIX}${JSON.stringify(terms(input))}`]
      )
      return read(item, input.assignmentId)
    },
    get: (assignmentId) => {
      const item = find(assignmentId)
      return item === null ? null : read(item, assignmentId)
    },
    cancel: async (assignmentId) => {
      const item = find(assignmentId)
      if (item === null || item.closedAt !== null) {
        return false
      }
      await bots.cancelItem(item.id, 'Canceled when you restored this assignment')
      return true
    }
  }
}

type Terms = Pick<MercuryAssignmentInput, 'workstreamId' | 'parentAssignmentId' | 'acceptance'>

function terms(input: MercuryAssignmentInput): Terms {
  return {
    workstreamId: input.workstreamId,
    parentAssignmentId: input.parentAssignmentId,
    acceptance: input.acceptance
  }
}

function termsOf(activity: readonly BotItemActivity[]): Terms {
  const line = activity.find(
    (entry) => entry.kind === 'note' && entry.text.startsWith(TERMS_PREFIX)
  )
  const empty: Terms = { workstreamId: null, parentAssignmentId: null, acceptance: [] }
  if (line === undefined) {
    return empty
  }
  try {
    const value: unknown = JSON.parse(line.text.slice(TERMS_PREFIX.length))
    if (typeof value !== 'object' || value === null) {
      return empty
    }
    const workstreamId = Reflect.get(value, 'workstreamId')
    const parent = Reflect.get(value, 'parentAssignmentId')
    const acceptance = Reflect.get(value, 'acceptance')
    return {
      workstreamId: typeof workstreamId === 'string' ? workstreamId : null,
      parentAssignmentId: typeof parent === 'string' ? parent : null,
      acceptance: Array.isArray(acceptance)
        ? acceptance.filter((entry): entry is string => typeof entry === 'string')
        : []
    }
  } catch {
    return empty
  }
}

function sameTerms(record: MercuryAssignmentRecord, input: MercuryAssignmentInput): boolean {
  return (
    record.botId === input.botId &&
    record.title === input.title &&
    JSON.stringify(terms(record)) === JSON.stringify(terms(input))
  )
}

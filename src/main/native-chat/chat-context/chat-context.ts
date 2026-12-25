// One host's pinned context: what each chat's next request holds, what its last one held, and the
// changes people make. The Pi module and the RPC surface both read it here.

import {
  CHAT_CONTEXT_LIMITS,
  contextRequestReportSchema,
  type ChatContextChange,
  type ChatContextInspection,
  type ChatContextRefusal,
  type ChatContextStanding,
  type ContextRequestReport,
  type ContextResource
} from '../../../shared/chat-context/chat-context'
import { looksSecret } from '../../../shared/bots/bot-memory-lines'
import { holdsSecretPattern } from '../../../shared/crash-report-redaction'
import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'
import {
  ChatContextRecords,
  type ChatContextPin,
  type ChatContextScopeKeys
} from './chat-context-records'
import {
  effectiveContext,
  sentBytes,
  type EffectiveContext,
  type KnowledgeCandidate
} from './effective-context'

/** The resources that apply to a chat's work, decided elsewhere; Quirky ships no source yet. */
export type ChatContextResources = (keys: ChatContextScopeKeys) => readonly ContextResource[]

type Room = { windowTokens: number | null; conversationTokens: number | null }

export const looksLikeCredential = (text: string): boolean =>
  holdsSecretPattern(text) || text.split('\n').some(looksSecret)

/** A link needs no user name, and a token often stands there. */
export function namesAnAccount(link: string): boolean {
  const { username, password } = new URL(link)
  return username !== '' || password !== ''
}

export class ChatContext {
  private readonly records: ChatContextRecords

  constructor(
    database: () => JournalHostDatabase,
    private readonly resources: ChatContextResources = () => []
  ) {
    this.records = new ChatContextRecords(database)
  }

  /** Throws when the rows can't be read, so nobody mistakes that for an empty set. */
  effective(
    keys: ChatContextScopeKeys,
    room: Room,
    knowledge: readonly KnowledgeCandidate[] = []
  ): EffectiveContext {
    const rows = this.records.read((stored) => ({
      goals: stored.goals(keys.session),
      pins: stored.pins(keys)
    }))
    if (!rows) {
      throw new Error('the pinned context can’t be read')
    }
    return effectiveContext({ ...rows, resources: this.resources(keys), knowledge, ...room })
  }

  /** What the person said in this chat's pins and goal, for judging whether something goes against it. */
  instructions(keys: ChatContextScopeKeys): string[] {
    const pinned = this.records.read((rows) => [
      ...rows.goals(keys.session).filter(({ superseded }) => !superseded),
      ...rows.pins(keys).filter(({ suggested }) => !suggested)
    ])
    return (pinned ?? []).map(({ text }) => text)
  }

  inspect(
    keys: ChatContextScopeKeys,
    {
      standing,
      reports,
      knowledge = []
    }: {
      standing: ChatContextStanding
      reports: readonly unknown[]
      knowledge?: readonly KnowledgeCandidate[]
    }
  ): ChatContextInspection {
    const lastRequest = lastReport(reports)
    const { entries, budget, digest } = this.effective(keys, roomOf(lastRequest), knowledge)
    const goal = entries.find(({ section, included }) => section === 'goal' && included)
    return {
      standing,
      goal: goal ? { id: goal.id, text: goal.text, revision: goal.revision } : null,
      entries: entries.map((entry) => ({
        ...entry,
        sent:
          lastRequest &&
          (lastRequest.entries.find(
            ({ id, revision }) => id === entry.id && revision === entry.revision
          )?.count ??
            0)
      })),
      budget,
      nextDigest: digest,
      lastRequest
    }
  }

  /** `suggest`: an agent asked, so a pin waits for a person and anything else is refused. */
  change(
    keys: ChatContextScopeKeys,
    change: ChatContextChange,
    { suggest = false } = {}
  ): ChatContextRefusal | null {
    if (suggest && change.kind !== 'pin') {
      return 'changed'
    }
    const text = change.kind === 'unpin' ? null : change.text
    const source = change.kind === 'pin' ? change.source : undefined
    const said = [text, source?.label, source?.url].filter((part) => typeof part === 'string')
    if (said.some(looksLikeCredential) || (source?.url && namesAnAccount(source.url))) {
      return 'looks-like-credential'
    }
    if (text !== null && Buffer.byteLength(text) > CHAT_CONTEXT_LIMITS.textBytes) {
      return 'too-long'
    }
    const outcome = this.records.change((rows): ChatContextRefusal | 'done' => {
      if (change.kind === 'goal') {
        rows.setGoal(keys.session, change)
        return 'done'
      }
      const pins = rows.pins(keys)
      // Suggestions fill their own room, so an agent can't use up a person's.
      const hasRoom = (added: ChatContextPin): boolean =>
        pins
          .filter(
            ({ scope, suggested, id }) =>
              scope === added.scope && suggested === suggest && id !== added.id
          )
          .reduce((bytes, pin) => bytes + sentBytes(pin), sentBytes(added)) <=
        CHAT_CONTEXT_LIMITS.scopeBytes
      if (change.kind === 'pin') {
        if (rows.hasUsed(keys, change.id)) {
          return 'done'
        }
        const goalId = change.scope === 'objective' ? rows.goal(keys.session)?.id : undefined
        if (change.scope === 'objective' && goalId === undefined) {
          return 'no-goal'
        }
        const { kind: _kind, ...asked } = change
        const pin: ChatContextPin = {
          ...asked,
          scopeKey: change.scope === 'workspace' ? keys.workspace : keys.session,
          goalId,
          author: suggest ? 'agent' : 'user',
          required: change.required && !suggest,
          suggested: suggest,
          revision: 1
        }
        if (!hasRoom(pin)) {
          return 'scope-full'
        }
        rows.addPin(pin)
        return 'done'
      }
      const known = pins.find(({ id }) => id === change.id)
      if (!known) {
        return change.kind === 'unpin' ? 'done' : 'changed'
      }
      if (String(known.revision) !== change.revision) {
        return 'changed'
      }
      if (change.kind === 'unpin') {
        rows.removePin(known)
      } else if (hasRoom({ ...known, text: change.text, required: change.required })) {
        rows.revisePin(known, change.text, change.required)
      } else {
        return 'scope-full'
      }
      return 'done'
    })
    return outcome === undefined ? 'unavailable' : outcome === 'done' ? null : outcome
  }

  carry(from: string, to: string): void {
    this.records.carry(from, to)
  }

  forget(sessionId: string): void {
    this.records.forget(sessionId)
  }
}

/** The room the last request had, which is the best guess at the next one's. */
export function roomOf(lastRequest: ContextRequestReport | null): Room {
  return {
    windowTokens: lastRequest?.windowTokens ?? null,
    conversationTokens: lastRequest?.conversationTokens ?? null
  }
}

export function lastReport(reports: readonly unknown[]): ContextRequestReport | null {
  return contextRequestReportSchema.safeParse(reports.at(-1)).data ?? null
}

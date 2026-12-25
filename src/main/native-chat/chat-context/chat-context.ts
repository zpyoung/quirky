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
import { ChatContextRecords, type ChatContextScopeKeys } from './chat-context-records'
import { effectiveContext, type EffectiveContext } from './effective-context'

/** The resources that apply to a chat's work, decided elsewhere; Quirky ships no source yet. */
export type ChatContextResources = (keys: ChatContextScopeKeys) => readonly ContextResource[]

type Room = { windowTokens: number | null; conversationTokens: number | null }

const looksLikeCredential = (text: string): boolean =>
  holdsSecretPattern(text) || text.split('\n').some(looksSecret)

export class ChatContext {
  private readonly records: ChatContextRecords

  constructor(
    database: () => JournalHostDatabase,
    private readonly resources: ChatContextResources = () => []
  ) {
    this.records = new ChatContextRecords(database)
  }

  /** Throws when the rows can't be read, so nobody mistakes that for an empty set. */
  effective(keys: ChatContextScopeKeys, room: Room): EffectiveContext {
    const rows = this.records.read((stored) => ({
      goals: stored.goals(keys.session),
      pins: stored.pins(keys)
    }))
    if (!rows) {
      throw new Error('the pinned context can’t be read')
    }
    return effectiveContext({ ...rows, resources: this.resources(keys), ...room })
  }

  inspect(
    keys: ChatContextScopeKeys,
    { standing, reports }: { standing: ChatContextStanding; reports: readonly unknown[] }
  ): ChatContextInspection {
    const lastRequest = lastReport(reports)
    const { entries, budget, digest } = this.effective(keys, {
      windowTokens: lastRequest?.windowTokens ?? null,
      conversationTokens: lastRequest?.conversationTokens ?? null
    })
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
    if (said.some(looksLikeCredential)) {
      return 'looks-like-credential'
    }
    if (text !== null && Buffer.byteLength(text) > CHAT_CONTEXT_LIMITS.textBytes) {
      return 'too-long'
    }
    const outcome = this.records.change((rows): ChatContextRefusal | 'done' => {
      if (change.kind === 'goal') {
        rows.setGoal(keys.session, change.text === null ? null : { ...change, text: change.text })
        return 'done'
      }
      const pins = rows.pins(keys)
      const known = pins.find(({ id }) => id === change.id)
      // Suggestions fill their own room, so an agent can't use up a person's.
      const hasRoom = (scopeKey: string, added: string): boolean =>
        pins
          .filter(
            (pin) => pin.scopeKey === scopeKey && pin.suggested === suggest && pin.id !== change.id
          )
          .reduce((bytes, pin) => bytes + Buffer.byteLength(pin.text), Buffer.byteLength(added)) <=
        CHAT_CONTEXT_LIMITS.scopeBytes
      if (change.kind === 'pin') {
        const scopeKey = rows.keyOf(change.scope, keys)
        if (known) {
          return 'done'
        }
        if (scopeKey === undefined) {
          return 'no-goal'
        }
        if (!hasRoom(scopeKey, change.text)) {
          return 'scope-full'
        }
        const { kind: _kind, ...pin } = change
        rows.addPin({
          ...pin,
          scopeKey,
          author: suggest ? 'agent' : 'user',
          required: pin.required && !suggest,
          suggested: suggest,
          revision: 1
        })
        return 'done'
      }
      if (!known) {
        return change.kind === 'unpin' ? 'done' : 'changed'
      }
      if (String(known.revision) !== change.revision) {
        return 'changed'
      }
      if (change.kind === 'unpin') {
        rows.removePin(known)
      } else if (hasRoom(known.scopeKey, change.text)) {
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

function lastReport(reports: readonly unknown[]): ContextRequestReport | null {
  return contextRequestReportSchema.safeParse(reports.at(-1)).data ?? null
}

// The rules of a project's knowledge: what waits for a person, what puts an entry in force, and what
// holds one back. An entry in force is never rewritten by anyone but a person; it is replaced.

import { createHash } from 'node:crypto'
import {
  CHECKABLE_KNOWLEDGE_KINDS,
  KNOWLEDGE_LIMITS,
  type KnowledgeChange,
  type KnowledgeCondition,
  type KnowledgeEvent,
  type KnowledgeHold,
  type KnowledgeProposal,
  type KnowledgeRefusal,
  type KnowledgeResource,
  type KnowledgeScope,
  type KnowledgeSourceState
} from '../../../shared/project-knowledge/project-knowledge'
import type { VerificationChecklist } from '../../../shared/verification-checklist'
import { looksLikeCredential, namesAnAccount } from '../chat-context/chat-context'
import type { KnowledgeRecords, KnowledgeProject, StoredKnowledge } from './knowledge-records'
import { isInScope } from './knowledge-selection'
import type { KnowledgeWorkspaceFiles } from './knowledge-workspace-files'

/** `PINNED` names the person's own pins and goal, which aren't in a file. */
export const PINNED = 'pinned'
const REASONING = /<\/?(?:[a-z]+:)?(?:think|thinking|reasoning|reflection|scratchpad)\b/i
/** A source that said this once isn't trusted again until a person says so. */
const LASTING: readonly KnowledgeSourceState[] = ['revoked', 'superseded']

/** One chat, as the rules see it. */
export type KnowledgeChat = {
  project: KnowledgeProject
  sessionId: string
  workspaceId: string
  /** The folder its agent works in. */
  root: string
  files: KnowledgeWorkspaceFiles
  /** The person's pins and goal. */
  pinned: readonly string[]
  /** The files its agent changed. */
  changedFiles: readonly string[]
  /** How a check last ended in this chat. */
  lastEnd(checkId: string): { passed: boolean; at: number } | null
}

/** What a resource's owner says about it now. */
export type KnowledgeSourceReport = {
  state: Exclude<KnowledgeSourceState, 'changed'>
  revision: string | null
  digest: string | null
}

type Draft = Omit<KnowledgeProposal, 'checkId'>

const collapsed = (text: string): string => text.replace(/\s+/g, ' ').trim()

function refusalOf(
  { text, scope }: Pick<Draft, 'text' | 'scope'>,
  resource?: KnowledgeResource
): KnowledgeRefusal | null {
  const { locator, revision, provenance } = resource ?? {}
  const said = [
    text,
    ...scope.paths,
    ...scope.symbols,
    ...[locator, revision, provenance?.label, provenance?.url].filter((part) => part !== undefined)
  ]
  const links = [locator, provenance?.url].filter(
    (part) => part !== undefined && URL.canParse(part)
  )
  if (said.some(looksLikeCredential) || links.some((link) => link && namesAnAccount(link))) {
    return 'looks-like-credential'
  }
  if (said.some((part) => REASONING.test(part))) {
    return 'looks-like-reasoning'
  }
  return Buffer.byteLength(text) > KNOWLEDGE_LIMITS.textBytes ? 'too-long' : null
}

export function proposalId(sessionId: string, callId: string): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([sessionId, callId]))
    .digest('hex')
  return `kn_${digest.slice(0, 24)}`
}

export class ProjectKnowledge {
  constructor(
    private readonly records: KnowledgeRecords,
    private readonly now: () => number = Date.now
  ) {}

  /** Throws when the rows can't be read, so nobody mistakes that for a project that knows nothing. */
  entries(project: KnowledgeProject): StoredKnowledge[] {
    const entries = this.records.read(project, (rows) => rows.all())
    if (!entries) {
      throw new Error('the project’s knowledge can’t be read')
    }
    return entries
  }

  history(project: KnowledgeProject, id: string): KnowledgeEvent[] {
    return this.records.read(project, (rows) => rows.history(id)) ?? []
  }

  propose(
    chat: KnowledgeChat,
    callId: string,
    { checkId, ...draft }: KnowledgeProposal
  ): Promise<KnowledgeRefusal | { id: string }> {
    return this.add(chat, proposalId(chat.sessionId, callId), draft, 'agent', checkId)
  }

  async change(chat: KnowledgeChat, change: KnowledgeChange): Promise<KnowledgeRefusal | null> {
    if (change.kind === 'add') {
      const added = await this.add(chat, change.id, change.entry, 'person')
      return typeof added === 'string' ? added : null
    }
    if (change.kind === 'delete') {
      const done = this.records.change(chat.project, (rows) => {
        rows.scrub(change.id)
        return true
      })
      return done ? null : 'unavailable'
    }
    const { id, revision } = change
    const known = this.entries(chat.project).find((entry) => entry.id === id)
    const refused = change.kind === 'correct' ? refusalOf(change.entry) : null
    if (!known || known.revision !== revision || refused) {
      return refused ?? 'changed'
    }
    const next = await this.changed(chat, known, change)
    if (!next) {
      return 'changed'
    }
    return this.write(chat.project, known, next.entry, next.event)
  }

  /** The proposals of this chat that one of its checks now shows, and how many wait for a person. */
  async review(
    chat: KnowledgeChat,
    checklist: VerificationChecklist | null
  ): Promise<{ waiting: number; verified: number }> {
    let verified = 0
    for (const entry of this.entries(chat.project)) {
      const { checkId, scope, origin } = entry
      const item = checklist?.items.find(({ id }) => id === `check:${checkId}`)
      const shown =
        entry.status === 'provisional' &&
        !entry.evidence &&
        origin.sessionId === chat.sessionId &&
        CHECKABLE_KNOWLEDGE_KINDS.includes(entry.kind) &&
        // A pass alone says nothing: the check has to have failed on what the files were before.
        item?.status === 'passed' &&
        item.before === 'failed' &&
        chat.changedFiles.some((file) => isInScope(file, scope.paths))
      if (!shown || checkId === undefined) {
        continue
      }
      const at = this.now()
      const conditions = await watched(chat, entry.conditions, scope)
      const next: StoredKnowledge = {
        ...entry,
        revision: entry.revision + 1,
        conditions,
        evidence: {
          checkId,
          title: item.title,
          runs: item.evidence.map(({ id }) => id),
          input: checklist?.input.id ?? null,
          at
        }
      }
      // A source has to be agreed to by a person, and so has replacing what a person approved.
      const replaced = this.entries(chat.project).find(({ id }) => id === entry.supersedes)
      const allowed = !entry.resource && replaced?.basis !== 'approved'
      const refused = this.write(
        chat.project,
        entry,
        allowed ? { ...next, status: 'active', basis: 'verified' } : next,
        { at, by: 'check', what: 'verified', detail: item.title }
      )
      verified += refused === null && allowed ? 1 : 0
    }
    return {
      verified,
      waiting: this.entries(chat.project).filter(({ status }) => status === 'provisional').length
    }
  }

  /** Holds an entry back wherever `where` really says `quote`; an agent's word alone changes nothing. */
  async reportConflict(
    chat: KnowledgeChat,
    { id, where, quote }: { id: string; where: string; quote: string }
  ): Promise<'held' | 'not-found' | 'unknown-entry' | 'unavailable'> {
    const known = this.entries(chat.project).find((entry) => entry.id === id)
    if (known?.status !== 'active') {
      return 'unknown-entry'
    }
    if (looksLikeCredential(quote) || !(await this.stands(chat, { where, quote }))) {
      return 'not-found'
    }
    const conflict = { where, quote: collapsed(quote) }
    const same = known.conflicts.some(
      (each) => each.where === where && each.quote === conflict.quote
    )
    if (same) {
      return 'held'
    }
    const refused = this.write(
      chat.project,
      known,
      { ...known, conflicts: [...known.conflicts, conflict].slice(-KNOWLEDGE_LIMITS.conflicts) },
      { at: this.now(), by: 'agent', what: 'conflict-reported', detail: where }
    )
    return refused ? 'unavailable' : 'held'
  }

  /** Why `entry` is kept from this chat now; nothing when it may be sent. */
  async holds(chat: KnowledgeChat, entry: StoredKnowledge): Promise<KnowledgeHold[]> {
    const { conditions, conflicts, source, evidence } = entry
    const trustedSince = Math.max(evidence?.at ?? 0, entry.confirmedAt ?? 0)
    const conflicting = await Promise.all(
      conflicts.map(async (conflict) => ((await this.stands(chat, conflict)) ? [conflict] : []))
    )
    const ended = evidence && chat.lastEnd(evidence.checkId)
    return [
      ...(await chat.files.broken(conditions)),
      ...(evidence && ended && !ended.passed && ended.at > trustedSince
        ? [{ reason: 'check-failing' as const, checkId: evidence.checkId }]
        : []),
      ...conflicting.flat().map((conflict) => ({ reason: 'conflicts' as const, ...conflict })),
      ...(source && !source.accepted && source.state !== 'current' && source.state !== 'missing'
        ? [{ reason: 'source' as const, state: source.state }]
        : [])
    ]
  }

  /** Remembers what the sources say now. It can put an entry in doubt, never change what it says. */
  noteSources(
    project: KnowledgeProject,
    reports: ReadonlyMap<string, KnowledgeSourceReport>
  ): void {
    for (const entry of this.entries(project)) {
      const { resource, source: before } = entry
      const report = resource && reports.get(resource.locator)
      if (!resource || !report) {
        continue
      }
      const differs =
        (report.revision !== null && report.revision !== resource.revision) ||
        (report.digest !== null && resource.digest !== null && report.digest !== resource.digest)
      const state = report.state === 'current' && differs ? 'changed' : report.state
      const same = before?.state === state && before.revision === report.revision
      const inDoubt =
        before !== undefined &&
        !before.accepted &&
        before.state !== 'current' &&
        before.state !== 'missing'
      // Taking a bookmark away, or a source that recovers, doesn't undo what was said of it.
      const stays =
        inDoubt && (state === 'missing' || (state === 'current' && LASTING.includes(before.state)))
      if (same || stays) {
        continue
      }
      this.write(
        project,
        entry,
        { ...entry, source: { state, revision: report.revision, accepted: false } },
        before === undefined && state === 'current'
          ? null
          : { at: this.now(), by: 'source', what: 'source-changed', detail: state }
      )
    }
  }

  private async stands(
    { files, pinned }: KnowledgeChat,
    { where, quote }: { where: string; quote: string }
  ): Promise<boolean> {
    return where === PINNED
      ? pinned.some((text) => collapsed(text).includes(collapsed(quote)))
      : files.instructs(where, quote)
  }

  private async add(
    chat: KnowledgeChat,
    id: string,
    draft: Draft,
    by: 'person' | 'agent',
    checkId?: string
  ): Promise<KnowledgeRefusal | { id: string }> {
    const refused = refusalOf(draft, draft.resource)
    if (refused) {
      return refused
    }
    const conditions = await watched(chat, draft.conditions, draft.scope)
    const at = this.now()
    // A person's own words are their approval; words taken from somewhere else need a yes of its own.
    const inForce = by === 'person' && !draft.resource
    const outcome = this.records.change(chat.project, (rows): KnowledgeRefusal | { id: string } => {
      if (rows.hasUsed(id)) {
        return { id }
      }
      const entries = rows.all()
      const same = entries.find(
        (entry) => collapsed(entry.text).toLowerCase() === collapsed(draft.text).toLowerCase()
      )
      if (same && !(by === 'person' && same.status !== 'active')) {
        return same.status === 'rejected' ? 'rejected-before' : 'known'
      }
      const waiting = entries.filter(({ status }) => status === 'provisional').length
      if (
        entries.length >=
          (by === 'agent' ? KNOWLEDGE_LIMITS.agentEntries : KNOWLEDGE_LIMITS.entries) ||
        (by === 'agent' && waiting >= KNOWLEDGE_LIMITS.waiting)
      ) {
        return 'full'
      }
      if (draft.supersedes && !entries.some((entry) => entry.id === draft.supersedes)) {
        return 'unknown-entry'
      }
      const entry: StoredKnowledge = {
        ...draft,
        id,
        revision: 1,
        status: inForce ? 'active' : 'provisional',
        basis: inForce ? 'approved' : null,
        conditions,
        origin: { by, at, sessionId: chat.sessionId, workspaceId: chat.workspaceId },
        ...(checkId ? { checkId } : {}),
        conflicts: []
      }
      rows.save(entry, { at, by, what: by === 'agent' ? 'proposed' : 'added' })
      if (inForce) {
        retire(rows, entry, at)
      }
      return { id }
    })
    return outcome ?? 'unavailable'
  }

  /** What a person's change makes of an entry; null when it can't be made to one like this. */
  private async changed(
    chat: KnowledgeChat,
    known: StoredKnowledge,
    change: Extract<KnowledgeChange, { revision: number }>
  ): Promise<{ entry: StoredKnowledge; event: Omit<KnowledgeEvent, 'revision'> } | null> {
    const at = this.now()
    const next = { ...known, revision: known.revision + 1 }
    if (change.kind === 'reject') {
      return known.status === 'rejected'
        ? null
        : {
            entry: { ...next, status: 'rejected', basis: null },
            event: { at, by: 'person', what: 'rejected' }
          }
    }
    if (change.kind === 'confirm' && known.status !== 'active') {
      return null
    }
    const { supersededBy: _replaced, ...current } = next
    const { kind: _kind, ...words } = change.kind === 'correct' ? change.entry : known
    const kind = change.kind === 'correct' ? change.entry.kind : known.kind
    const entry: StoredKnowledge = {
      ...current,
      text: words.text,
      scope: words.scope,
      confidence: words.confidence,
      kind,
      status: 'active',
      basis: change.kind === 'confirm' ? known.basis : 'approved',
      // What a person agrees to, they agree to as things are now.
      conditions: await this.watchedAnew(chat, { ...known, scope: words.scope }),
      conflicts: [],
      ...(known.source ? { source: { ...known.source, accepted: true } } : {}),
      confirmedAt: at
    }
    const what = { approve: 'approved', correct: 'corrected', confirm: 'confirmed' } as const
    return {
      entry,
      event: {
        at,
        by: 'person',
        what: what[change.kind],
        ...(change.kind === 'correct' ? { detail: known.text } : {})
      }
    }
  }

  /** Its conditions from today on: a symbol that is gone can't go again. */
  private async watchedAnew(
    chat: KnowledgeChat,
    { conditions, scope }: Pick<StoredKnowledge, 'conditions' | 'scope'>
  ) {
    const kept = await Promise.all(
      conditions.map(async (condition) => {
        const gone =
          condition.kind === 'symbol-gone' && (await chat.files.broken([condition])).length > 0
        const { digest: _digest, ...asked } = { digest: null, ...condition }
        return gone ? [] : [asked]
      })
    )
    return watched(chat, kept.flat(), scope)
  }

  /** Writes `next` over the entry it was made from; `changed` when that one is no longer there. */
  private write(
    project: KnowledgeProject,
    from: StoredKnowledge,
    next: StoredKnowledge,
    event: Omit<KnowledgeEvent, 'revision'> | null
  ): KnowledgeRefusal | null {
    const outcome = this.records.change(project, (rows): KnowledgeRefusal | 'done' => {
      const known = rows.all().find(({ id }) => id === from.id)
      if (JSON.stringify(known) !== JSON.stringify(from)) {
        return 'changed'
      }
      rows.save(next, event)
      if (next.status === 'active' && from.status !== 'active' && event) {
        retire(rows, next, event.at)
      }
      return 'done'
    })
    return outcome === undefined ? 'unavailable' : outcome === 'done' ? null : outcome
  }
}

/** Of a glob, the files this chat changed are the ones whose symbols can be watched. */
function watched(
  { files, changedFiles }: KnowledgeChat,
  conditions: readonly KnowledgeCondition[],
  { paths, symbols }: KnowledgeScope
) {
  const inScope = changedFiles.filter((file) => isInScope(file, paths))
  return files.watch(conditions, { paths: [...new Set([...paths, ...inScope])], symbols })
}

/** Marks the entry that `by` takes the place of. Its words stay as they were decided. */
function retire(
  rows: Parameters<Parameters<KnowledgeRecords['change']>[1]>[0],
  by: StoredKnowledge,
  at: number
): void {
  const old = rows.all().find(({ id }) => id === by.supersedes)
  if (old && old.status !== 'superseded') {
    rows.save(
      { ...old, revision: old.revision + 1, status: 'superseded', supersededBy: by.id },
      { at, by: by.basis === 'verified' ? 'check' : 'person', what: 'superseded', detail: by.id }
    )
  }
}

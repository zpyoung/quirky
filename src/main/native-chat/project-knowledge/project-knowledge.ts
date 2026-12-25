// The rules of a project's knowledge: what waits for a person, what puts an entry in force, and what
// holds one back. An entry in force is never rewritten by anyone but a person; it is replaced.

import { createHash } from 'node:crypto'
import {
  CHECKABLE_KNOWLEDGE_KINDS,
  KNOWLEDGE_LIMITS,
  type KnowledgeChange,
  type KnowledgeCheckBar,
  type KnowledgeCondition,
  type KnowledgeEvent,
  type KnowledgeHold,
  type KnowledgeProposal,
  type KnowledgeRefusal,
  type KnowledgeScope
} from '../../../shared/project-knowledge/project-knowledge'
import type { VerificationChecklist } from '../../../shared/verification-checklist'
import { looksLikeCredential } from '../../../shared/credential-like-text'
import { namesAnAccount } from '../chat-context/chat-context'
import type { ChatCheckPlan } from '../check-plan/host-check-plan'
import type {
  KnowledgeRecords,
  KnowledgeProject,
  StoredCondition,
  StoredKnowledge
} from './knowledge-records'
import { isInScope } from './knowledge-selection'
import { isInDoubt, sourceAfter, type KnowledgeSourceReport } from './knowledge-source-state'
import type { KnowledgeWorkspaceFiles } from './knowledge-workspace-files'

/** `PINNED` names the person's own pins and goal, which aren't in a file. */
export const PINNED = 'pinned'
const REASONING = /<\/?(?:[a-z]+:)?(?:think|thinking|reasoning|reflection|scratchpad)\b/i
/** Workspaces whose last confirmation an entry keeps. Without its own, a workspace asks again. */
const CONFIRMATIONS = 16

/** One chat, as the rules see it. */
export type KnowledgeChat = {
  project: KnowledgeProject
  sessionId: string
  workspaceId: string
  files: KnowledgeWorkspaceFiles
  /** The person's pins and goal. */
  pinned: readonly string[]
  /** The files its agent changed. */
  changedFiles: readonly string[]
  lastEnd: ChatCheckPlan['lastEnd']
}

type Draft = Omit<KnowledgeProposal, 'checkId'>

const collapsed = (text: string): string => text.replace(/\s+/g, ' ').trim()

function refusalOf({
  text,
  scope,
  resource,
  conditions = [],
  checkId
}: Pick<Draft, 'text' | 'scope'> & Partial<KnowledgeProposal>): KnowledgeRefusal | null {
  const { locator, revision, provenance } = resource ?? {}
  const said = [
    text,
    ...scope.paths,
    ...scope.symbols,
    ...conditions.flatMap((each) =>
      each.kind === 'symbol-gone' ? [each.path, each.symbol] : [each.path]
    ),
    ...[checkId, locator, revision, provenance?.label, provenance?.url].filter(
      (part) => part !== undefined
    )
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

/** Why no check can put `entry` in force by itself; null when one can. */
function checkBar(
  { kind, scope, resource, supersedes }: Omit<Draft, 'conditions'>,
  entries: readonly StoredKnowledge[]
): KnowledgeCheckBar | null {
  if (!CHECKABLE_KNOWLEDGE_KINDS.includes(kind)) {
    return 'kind'
  }
  if (scope.paths.length === 0) {
    return 'no-paths'
  }
  // A source has to be agreed to by a person, and so has replacing what a person approved.
  const replaced = entries.find(({ id }) => id === supersedes)
  return resource ? 'from-source' : replaced?.basis === 'approved' ? 'replaces-approved' : null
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

  async propose(
    chat: KnowledgeChat,
    callId: string,
    { checkId, ...draft }: KnowledgeProposal
  ): Promise<KnowledgeRefusal | { id: string; checkBar?: KnowledgeCheckBar }> {
    const id = proposalId(chat.sessionId, callId)
    const added = await this.add(chat, id, draft, 'agent', checkId)
    const bar = checkId === undefined ? null : checkBar(draft, this.entries(chat.project))
    return typeof added === 'string' || bar === null ? added : { ...added, checkBar: bar }
  }

  async change(chat: KnowledgeChat, change: KnowledgeChange): Promise<KnowledgeRefusal | null> {
    if (change.kind === 'add') {
      const added = await this.add(chat, change.id, change.entry, 'person')
      return typeof added === 'string' ? added : null
    }
    if (change.kind === 'delete') {
      const done = this.records.change(chat.project, (rows) => {
        const gone = rows.all().find(({ id }) => id === change.id)
        rows.scrub(change.id)
        if (gone?.status === 'active') {
          restore(rows, gone, this.now())
        }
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
      const bar = checkBar(entry, this.entries(chat.project))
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
      const refused = this.write(
        chat.project,
        entry,
        bar === null ? { ...next, status: 'active', basis: 'verified' } : next,
        { at, by: 'check', what: 'verified', detail: item.title }
      )
      verified += refused === null && bar === null ? 1 : 0
    }
    return {
      verified,
      waiting: this.waiting(chat.project)
    }
  }

  /** Drops all that a removed project's chats learned. */
  forget(key: string): void {
    this.records.forget(key)
  }

  /** How many proposals wait for a person. */
  waiting(project: KnowledgeProject): number {
    return this.entries(project).filter(({ status }) => status === 'provisional').length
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
      {
        ...known,
        // A person who saw it without this one hasn't decided about it.
        revision: known.revision + 1,
        conflicts: [...known.conflicts, conflict].slice(-KNOWLEDGE_LIMITS.conflicts)
      },
      { at: this.now(), by: 'agent', what: 'conflict-reported', detail: where }
    )
    return refused ? 'unavailable' : 'held'
  }

  /** Why `entry` is kept from this chat now; nothing when it may be sent. */
  async holds(chat: KnowledgeChat, entry: StoredKnowledge): Promise<KnowledgeHold[]> {
    const { conditions, source, evidence } = entry
    const confirmed = entry.confirmations.find((each) => each.workspaceId === chat.workspaceId)
    const conflicting = (await this.conflictsHere(chat, entry)).filter(({ here }) => here)
    const ended = evidence && chat.lastEnd(evidence.checkId)
    // What passed or was confirmed on other files says nothing about a failure on these.
    const isAnswered = [evidence, confirmed].some(
      (each) =>
        each && ended && each.at >= ended.at && (ended.input === null || ended.input === each.input)
    )
    return [
      ...(await chat.files.broken(conditions, confirmed?.accepted)),
      ...(evidence && ended && !ended.passed && !isAnswered
        ? [{ reason: 'check-failing' as const, checkId: evidence.checkId }]
        : []),
      ...conflicting.map(({ conflict }) => ({ reason: 'conflicts' as const, ...conflict })),
      ...(source && isInDoubt(source) ? [{ reason: 'source' as const, state: source.state }] : [])
    ]
  }

  /** Remembers what the sources say now. It can put an entry in doubt, never change what it says. */
  noteSources(
    project: KnowledgeProject,
    reports: ReadonlyMap<string, KnowledgeSourceReport>
  ): void {
    for (const entry of this.entries(project)) {
      const { resource } = entry
      const report = resource && reports.get(resource.locator)
      const next = resource && report && sourceAfter(resource, entry.source, report)
      if (!next) {
        continue
      }
      const { source, isNews } = next
      this.write(
        project,
        entry,
        // A person who saw it before the news hasn't decided about that.
        { ...entry, source, revision: entry.revision + (isNews ? 1 : 0) },
        isNews
          ? { at: this.now(), by: 'source', what: 'source-changed', detail: source.state }
          : null
      )
    }
  }

  private conflictsHere(chat: KnowledgeChat, { conflicts }: StoredKnowledge) {
    return Promise.all(
      conflicts.map(async (conflict) => ({ conflict, here: await this.stands(chat, conflict) }))
    )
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
    const refused = refusalOf({ ...draft, checkId })
    if (refused) {
      return refused
    }
    const canWatch = await chat.files.canWatch(draft.conditions)
    const conditions = await watched(chat, draft.conditions, draft.scope)
    const at = this.now()
    // A person's own words are their approval; words taken from somewhere else need a yes of its own.
    const inForce = by === 'person' && !draft.resource
    const outcome = this.records.change(chat.project, (rows): KnowledgeRefusal | { id: string } => {
      if (rows.hasUsed(id)) {
        return { id }
      }
      if (!canWatch) {
        return 'cannot-watch'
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
        confirmations: [],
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
            entry: { ...next, status: 'rejected', basis: null, confirmations: [] },
            event: { at, by: 'person', what: 'rejected' }
          }
    }
    if (change.kind === 'confirm' && known.status !== 'active') {
      return null
    }
    const { supersededBy: _replaced, ...current } = next
    const { kind, text, scope, confidence } = change.kind === 'correct' ? change.entry : known
    const conditions = await this.conditionsFor(chat, known, scope)
    const input = known.evidence && chat.lastEnd(known.evidence.checkId)?.input
    const entry: StoredKnowledge = {
      ...current,
      kind,
      text,
      scope,
      confidence,
      status: 'active',
      basis: change.kind === 'confirm' ? known.basis : 'approved',
      conditions,
      // What a person agrees to, they agree to as it is in this workspace now, not in another.
      confirmations: [
        ...known.confirmations.filter(({ workspaceId }) => workspaceId !== chat.workspaceId),
        {
          workspaceId: chat.workspaceId,
          at,
          accepted: await chat.files.acceptable(conditions),
          ...(input ? { input } : {})
        }
      ].slice(-CONFIRMATIONS),
      conflicts: (await this.conflictsHere(chat, known))
        .filter(({ here }) => !here)
        .map(({ conflict }) => conflict),
      ...(known.source ? { source: { ...known.source, accepted: true } } : {})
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

  /** When to stop trusting an entry a person stands behind, in every workspace of the project. */
  private async conditionsFor(
    chat: KnowledgeChat,
    known: StoredKnowledge,
    scope: KnowledgeScope
  ): Promise<StoredCondition[]> {
    const isAbout = (each: StoredCondition, { paths, symbols }: KnowledgeScope): boolean =>
      each.kind === 'symbol-gone' && symbols.includes(each.symbol) && isInScope(each.path, paths)
    const kept = known.conditions.filter(
      (each) => !isAbout(each, known.scope) || isAbout(each, scope)
    )
    // Nothing relied on it yet, and its agent may have worked on since it proposed this.
    if (known.basis === null && known.origin.workspaceId === chat.workspaceId) {
      return watched(chat, kept, scope)
    }
    const added = (await watched(chat, [], scope)).filter((each) => !isAbout(each, known.scope))
    return [...kept, ...added].slice(0, KNOWLEDGE_LIMITS.conditions)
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
      if (next.status === 'rejected' && from.status === 'active' && event) {
        restore(rows, next, event.at)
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

type Rows = Parameters<Parameters<KnowledgeRecords['change']>[1]>[0]

/** Marks the entry that `by` takes the place of. Its words stay as they were decided. */
function retire(rows: Rows, by: StoredKnowledge, at: number): void {
  const old = rows.all().find(({ id }) => id === by.supersedes)
  if (old?.status === 'active' || old?.status === 'provisional') {
    rows.save(
      { ...old, revision: old.revision + 1, status: 'superseded', supersededBy: by.id },
      { at, by: by.basis === 'verified' ? 'check' : 'person', what: 'superseded', detail: by.id }
    )
  }
}

/** Puts back the entry that `gone` took the place of, as it was decided, so turning down a
 *  replacement doesn't cost the project both. */
function restore(rows: Rows, gone: StoredKnowledge, at: number): void {
  const old = rows.all().find(({ id }) => id === gone.supersedes)
  if (old?.status === 'superseded' && old.supersededBy === gone.id) {
    const { supersededBy: _gone, ...rest } = old
    rows.save(
      { ...rest, revision: old.revision + 1, status: old.basis ? 'active' : 'provisional' },
      { at, by: 'person', what: 'restored' }
    )
  }
}

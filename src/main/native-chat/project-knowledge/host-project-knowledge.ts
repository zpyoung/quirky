// The project knowledge of one host's chats: which project a chat is in, what its agent's module may
// do with it, and what people read and change.

import {
  PINNED_CONTEXT_CONTRACT,
  PROJECT_KNOWLEDGE_CONTRACT
} from '../../../shared/harness-bridge/harness-module-contracts'
import type { KnowledgeFocus } from '../../../shared/harness-bridge/project-knowledge-contract'
import type { ChatContextStanding } from '../../../shared/chat-context/chat-context'
import type {
  KnowledgeChange,
  KnowledgeChangeResult,
  KnowledgeCheckBar,
  KnowledgeEntryView,
  KnowledgeHold,
  KnowledgeProposal,
  KnowledgeRefusal,
  KnowledgeUse,
  ProjectKnowledgeInspection
} from '../../../shared/project-knowledge/project-knowledge'
import { locateEditedFile } from '../../pi/harness-bridge/edited-file-read'
import type { HarnessBridgeRecords } from '../../pi/harness-bridge/harness-bridge-records'
import type { StructuredAgentSessionHostDeps } from '../agent-session-wire/structured-agent-session-host-types'
import { lastReport } from '../chat-context/chat-context'
import { estimatedTokens, type KnowledgeCandidate } from '../chat-context/effective-context'
import type { ChatCheckPlan } from '../check-plan/host-check-plan'
import { hostTurnWorkspace } from '../turn-review/snapshots/host-turn-workspace'
import { realLocation } from '../turn-review/unsaved-text/workspace-real-paths'
import { KnowledgeRecords, type KnowledgeProject, type StoredKnowledge } from './knowledge-records'
import { boundedKnowledge, relevantKnowledge } from './knowledge-selection'
import { KnowledgeWorkspaceFiles } from './knowledge-workspace-files'
import type { KnowledgeSourceReport } from './knowledge-source-state'
import { ProjectKnowledge, type KnowledgeChat } from './project-knowledge'

/** Less than an extension waits for its pinned text, so slow files can't cost a request its pins. */
const SELECTION_LIMIT_MS = 1_000
const READ_LIMIT_MS = 10_000
const NO_FOCUS: KnowledgeFocus = { words: [], files: [], symbols: [] }

/** The project a workspace belongs to; null when it belongs to none, or to more than one. */
export type WorkspaceProject = Omit<KnowledgeProject, 'host'>
/** What the owner of the resources knows about them now; Quirky ships no source yet. */
export type KnowledgeSources = (
  locators: readonly string[],
  projectKey: string
) => Promise<ReadonlyMap<string, KnowledgeSourceReport>>

/** What the module of one chat may do. All of it is bound to that chat's project. */
export type ChatKnowledge = {
  propose(
    callId: string,
    proposal: KnowledgeProposal
  ): Promise<KnowledgeRefusal | { id: string; checkBar?: KnowledgeCheckBar }>
  reportConflict(conflict: {
    id: string
    where: string
    quote: string
  }): Promise<'held' | 'not-found' | 'unknown-entry' | 'unavailable'>
  review(): Promise<{ waiting: number; verified: number }>
  /** Tells `listener` how many proposals still wait whenever a person decided about an entry, in
   *  this chat or another of the project. Returns what stops it. */
  onDecided(listener: (waiting: number) => void): () => void
  /** What the next request may hold, best first; nothing when it can't be told in time. */
  selected(): Promise<KnowledgeCandidate[]>
}

type HostDeps = Pick<
  StructuredAgentSessionHostDeps,
  | 'store'
  | 'adapter'
  | 'journalDatabase'
  | 'logger'
  | 'resolveWorkspacePath'
  | 'resolveWorkspaceProject'
  | 'knowledgeSources'
>

type Collaborators = {
  reports: HarnessBridgeRecords
  checks(sessionId: string): ChatCheckPlan
  /** The person's pins and goal in this chat. */
  instructions(sessionId: string): string[]
  /** Which candidates the next request has room for beside the pins. */
  sent(sessionId: string, candidates: readonly KnowledgeCandidate[]): readonly { id: string }[]
}

function candidate({
  id,
  revision,
  text,
  kind,
  basis,
  resource
}: StoredKnowledge): KnowledgeCandidate {
  return {
    id,
    revision: String(revision),
    text,
    kind,
    basis: basis ?? 'approved',
    ...(resource ? { source: `${resource.provenance.label} at ${resource.revision}` } : {})
  }
}

export function createHostProjectKnowledge(
  deps: () => HostDeps,
  { reports, checks, instructions, sent }: Collaborators
) {
  const knowledge = new ProjectKnowledge(new KnowledgeRecords(() => deps().journalDatabase))

  const focusOf = (sessionId: string): KnowledgeFocus => {
    const { id, events } = PROJECT_KNOWLEDGE_CONTRACT
    return (
      events.focus.safeParse(reports.eventPayloads(sessionId, id, 'focus').at(-1)).data ?? NO_FOCUS
    )
  }

  /** The files an agent named to its edit tools, as paths in the workspace at `root`. */
  const changedIn = async (root: string, files: readonly string[]): Promise<string[]> => {
    // A name that is no path, such as a broken file URL, must not cost the chat all its knowledge.
    const located = files.map((file) => locateEditedFile(root, file).catch(() => null))
    const found = await Promise.all(located)
    return [...new Set(found.flatMap((file) => (file && 'real' in file ? [file.path] : [])))]
  }

  const placeOf = async (sessionId: string) => {
    const location = deps().store.getRecord(sessionId)?.location
    const project = location && (await deps().resolveWorkspaceProject?.(location.workspaceId))
    return location && project
      ? {
          workspaceId: location.workspaceId,
          project: { ...project, host: location.executionHostId }
        }
      : null
  }

  const chatOf = async (sessionId: string, signal: AbortSignal): Promise<KnowledgeChat | null> => {
    const place = await placeOf(sessionId)
    const workspace = place && (await hostTurnWorkspace(deps(), sessionId))
    if (!workspace) {
      return null
    }
    // A folder can be opened through a link, and no file is read through one.
    const root = (await realLocation(workspace.directory)) ?? workspace.directory
    return {
      ...place,
      sessionId,
      files: new KnowledgeWorkspaceFiles(root, signal),
      pinned: instructions(sessionId),
      changedFiles: await changedIn(root, focusOf(sessionId).files),
      lastEnd: (checkId) => checks(sessionId).lastEnd(checkId)
    }
  }

  const noteSources = async (chat: KnowledgeChat): Promise<void> => {
    const { knowledgeSources, logger } = deps()
    const locators = knowledge
      .entries(chat.project)
      .flatMap(({ resource }) => (resource ? [resource.locator] : []))
    if (!knowledgeSources || locators.length === 0) {
      return
    }
    try {
      knowledge.noteSources(
        chat.project,
        await knowledgeSources([...new Set(locators)], chat.project.key)
      )
    } catch (error) {
      // What a source said last stands until it can answer again.
      logger.warn('reading the sources of project knowledge failed', {
        scope: 'project-knowledge',
        sessionId: chat.sessionId,
        error
      })
    }
  }

  /** What may matter to this chat's work, with what holds each back, and the few that may be sent. */
  const relevant = async (chat: KnowledgeChat) => {
    const entries = knowledge.entries(chat.project)
    const lastRequest = lastReport(
      reports.eventPayloads(chat.sessionId, PINNED_CONTEXT_CONTRACT.id, 'request-sent')
    )
    const lastSent = new Set(
      lastRequest?.entries.flatMap(({ id, count }) => (count > 0 ? [id] : []))
    )
    const focus = { ...focusOf(chat.sessionId), files: [...chat.changedFiles] }
    const about = await Promise.all(
      relevantKnowledge(entries, focus, chat.pinned.join('\n'), lastSent).map(async (each) => ({
        ...each,
        holds: await knowledge.holds(chat, each.entry)
      }))
    )
    const free = about.filter(({ holds }) => holds.length === 0)
    return { entries, about, lastRequest, chosen: boundedKnowledge(free, estimatedTokens) }
  }

  const selected = async (sessionId: string): Promise<KnowledgeCandidate[]> => {
    const signal = AbortSignal.timeout(SELECTION_LIMIT_MS)
    const late = new Promise<never>((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    )
    const work = async () => {
      const chat = await chatOf(sessionId, signal)
      if (!chat) {
        return []
      }
      await noteSources(chat)
      return (await relevant(chat)).chosen.map(({ entry }) => candidate(entry))
    }
    try {
      return await Promise.race([work(), late])
    } catch (error) {
      deps().logger.warn('choosing project knowledge failed, so none is sent', {
        scope: 'project-knowledge',
        sessionId,
        error
      })
      return []
    }
  }

  const standing = (sessionId: string, module: string): ChatContextStanding => {
    const { store, adapter } = deps()
    return (
      adapter.contextStanding?.(sessionId, store.getRecord(sessionId)?.provider, module) ?? {
        state: 'unsupported'
      }
    )
  }
  const isOn = ({ state }: ChatContextStanding): boolean => state === 'on' || state === 'waiting'
  const knowledgeIsOn = (sessionId: string): boolean =>
    isOn(standing(sessionId, PROJECT_KNOWLEDGE_CONTRACT.id))

  const read = async (sessionId: string, entryId?: string): Promise<ProjectKnowledgeInspection> => {
    const chat = await chatOf(sessionId, AbortSignal.timeout(READ_LIMIT_MS))
    const own = standing(sessionId, PROJECT_KNOWLEDGE_CONTRACT.id)
    const pinnedContext = standing(sessionId, PINNED_CONTEXT_CONTRACT.id)
    if (!chat) {
      return { project: null, standing: own, pinnedContext, entries: [] }
    }
    await noteSources(chat)
    const { entries, about, lastRequest, chosen } = await relevant(chat)
    const next = sent(
      sessionId,
      chosen.map(({ entry }) => candidate(entry))
    )
    const views = entries.map(async (entry): Promise<KnowledgeEntryView> => {
      const relevance = about.find((each) => each.entry.id === entry.id)
      const holds =
        relevance?.holds ?? (entry.status === 'active' ? await knowledge.holds(chat, entry) : [])
      const {
        origin,
        checkId,
        resource,
        source,
        conflicts: _conflicts,
        confirmations: _confirmations,
        ...shown
      } = entry
      return {
        ...shown,
        origin: {
          by: origin.by,
          at: origin.at,
          sessionId: origin.sessionId,
          sameWorkspace: origin.workspaceId === chat.workspaceId
        },
        conditions: entry.conditions.map((condition) => {
          const { digest: _digest, ...said } = { digest: null, ...condition }
          return said
        }),
        ...(checkId && !entry.evidence ? { awaitingCheck: checkId } : {}),
        ...(resource
          ? { resource: { ...resource, state: source?.state ?? ('not-checked' as const) } }
          : {}),
        holds,
        matched: relevance?.matched ?? [],
        use: useOf(entry, {
          holds,
          relevant: relevance !== undefined && relevance.score > 0,
          next: next.some(({ id }) => id === entry.id),
          on: isOn(own) && isOn(pinnedContext)
        }),
        sent:
          lastRequest &&
          (lastRequest.entries.find(
            ({ id, revision }) => id === entry.id && revision === String(entry.revision)
          )?.count ??
            0)
      }
    })
    return {
      project: {
        kind: chat.project.key.startsWith('folder:') ? 'folder' : 'project',
        name: chat.project.name
      },
      standing: own,
      pinnedContext,
      entries: await Promise.all(views),
      ...(entryId
        ? { history: { id: entryId, events: knowledge.history(chat.project, entryId) } }
        : {})
    }
  }

  const followers = new Map<(waiting: number) => void, string>()

  const tellFollowers = async ({ project }: KnowledgeChat): Promise<void> => {
    const waiting = knowledge.waiting(project)
    for (const [listener, sessionId] of followers) {
      const place = await placeOf(sessionId)
      if (place?.project.key === project.key && place.project.host === project.host) {
        listener(waiting)
      }
    }
  }

  return {
    read,
    /** People only: an agent proposes through its chat's module, and that waits for one. */
    async change(sessionId: string, change: KnowledgeChange): Promise<KnowledgeChangeResult> {
      const chat = await chatOf(sessionId, AbortSignal.timeout(READ_LIMIT_MS))
      const reason = chat ? await knowledge.change(chat, change) : 'no-project'
      if (!chat || reason) {
        return { ok: false, reason: reason ?? 'no-project' }
      }
      void tellFollowers(chat).catch((error: unknown) =>
        deps().logger.warn('telling chats what a person decided failed', {
          scope: 'project-knowledge',
          sessionId,
          error
        })
      )
      return { ok: true, knowledge: await read(sessionId) }
    },
    /** Drops all a removed project knew, for a key nobody could read or delete it under any more. */
    forgetProject: (key: string): void => knowledge.forget(key),
    /** What the inspector counts with: nothing while the module is off. */
    async next(sessionId: string): Promise<KnowledgeCandidate[]> {
      return knowledgeIsOn(sessionId) ? selected(sessionId) : []
    },
    of(sessionId: string): ChatKnowledge {
      const inChat = async <T>(run: (chat: KnowledgeChat) => Promise<T>, none: T): Promise<T> => {
        const chat = await chatOf(sessionId, AbortSignal.timeout(READ_LIMIT_MS))
        return chat ? run(chat) : none
      }
      return {
        propose: (callId, proposal) =>
          inChat<Awaited<ReturnType<ChatKnowledge['propose']>>>(
            (chat) => knowledge.propose(chat, callId, proposal),
            'no-project'
          ),
        reportConflict: (conflict) =>
          inChat((chat) => knowledge.reportConflict(chat, conflict), 'unavailable'),
        review: async () => {
          const checklist = await checks(sessionId).checklist()
          return inChat((chat) => knowledge.review(chat, checklist), {
            waiting: 0,
            verified: 0
          })
        },
        onDecided: (listener) => {
          followers.set(listener, sessionId)
          return () => followers.delete(listener)
        },
        selected: () => selected(sessionId)
      }
    }
  }
}

function useOf(
  { status }: StoredKnowledge,
  {
    holds,
    relevant,
    next,
    on
  }: { holds: readonly KnowledgeHold[]; relevant: boolean; next: boolean; on: boolean }
): KnowledgeUse {
  if (status !== 'active') {
    return status === 'provisional' ? 'waiting' : status
  }
  if (holds.length > 0) {
    return 'held'
  }
  // Off, nothing tells Quirky what the chat works on, so it can't say what would fit.
  if (!on) {
    return 'off'
  }
  return next ? 'sent-next' : relevant ? 'over-budget' : 'not-relevant'
}

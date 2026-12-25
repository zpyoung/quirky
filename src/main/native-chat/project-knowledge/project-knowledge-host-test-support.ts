// The project knowledge of one host over a real database and real folders. The chats' records, the
// checks and the owner of linked resources are given by the test.

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { ContextRequestReport } from '../../../shared/chat-context/chat-context'
import {
  PINNED_CONTEXT_CONTRACT,
  PROJECT_KNOWLEDGE_CONTRACT
} from '../../../shared/harness-bridge/harness-module-contracts'
import {
  knowledgeProposalSchema,
  type KnowledgeChange,
  type KnowledgeEntryView
} from '../../../shared/project-knowledge/project-knowledge'
import { HarnessBridgeRecords } from '../../pi/harness-bridge/harness-bridge-records'
import { workspaceKnowledgeProject } from '../../runtime/workspaces/workspace-knowledge-project'
import {
  closeTestJournalHostDatabase,
  openTestJournalHostDatabase
} from '../agent-session-journal/journal-host-database-test-support'
import { createHostChatContext } from '../chat-context/host-chat-context'
import type { ChatCheckPlan } from '../check-plan/host-check-plan'
import { createHostProjectKnowledge } from './host-project-knowledge'
import type { KnowledgeSourceReport } from './knowledge-source-state'

type Workspace = { id: string; directory: string }
type HostDeps = ReturnType<Parameters<typeof createHostChatContext>[0]>

/** A chat whose repository lists no checks. */
export const NO_CHECKS: ChatCheckPlan = {
  checklist: async () => null,
  current: async () => null,
  evidence: async () => null,
  files: async () => null,
  covering: async () => [],
  lastEnd: () => null,
  linkTests: async () => {},
  decideCorrection: async () => ({
    action: 'finish',
    reason: 'nothing-failed',
    remaining: 0,
    operationId: null
  }),
  settleCorrection: () => {}
}

const temps: string[] = []

function temp(): string {
  const path = mkdtempSync(join(tmpdir(), 'quirky-knowledge-'))
  temps.push(path)
  return path
}

export function removeKnowledgeHosts(): void {
  for (const path of temps.splice(0)) {
    closeTestJournalHostDatabase(path)
    rmSync(path, { recursive: true, force: true })
  }
}

export function writeIn(directory: string, path: string, content: string): void {
  mkdirSync(dirname(join(directory, path)), { recursive: true })
  writeFileSync(join(directory, path), content)
}

const git = (cwd: string, ...args: string[]): void => {
  const as = ['-c', 'user.name=Quirky Test', '-c', 'user.email=quirky@example.test']
  execFileSync('git', [...as, ...args], { cwd, stdio: 'ignore' })
}

export function commitIn(directory: string): void {
  git(directory, 'add', '--all')
  git(directory, 'commit', '--quiet', '--message', 'change')
}

/** Worktrees of `repo-1` belong to `project-1`; the folders are projects of their own. */
export function openKnowledgeHost(stateDirectory = temp()) {
  const chats = new Map<string, Workspace & { host: string }>()
  const checks = new Map<string, ChatCheckPlan>()
  const sources = new Map<string, KnowledgeSourceReport>()
  const world = {
    projects: [{ id: 'project-1', displayName: 'Importer', sourceRepoIds: ['repo-1'] }],
    standing: { state: 'on' }
  }
  const database = () => openTestJournalHostDatabase(stateDirectory)
  const start = () => {
    const deps = {
      store: {
        getRecord: (sessionId: string) => {
          const chat = chats.get(sessionId)
          return (
            chat && {
              sessionId,
              provider: 'pi-bolt',
              location: {
                executionHostId: chat.host,
                workspaceId: chat.id,
                workspaceKind: 'git-worktree'
              }
            }
          )
        }
      },
      adapter: { contextStanding: () => world.standing },
      get journalDatabase() {
        return database()
      },
      logger: { warn: () => {}, error: () => {} },
      resolveWorkspacePath: async (id: string) =>
        [...chats.values()].find((chat) => chat.id === id)?.directory,
      resolveWorkspaceProject: (id: string) =>
        workspaceKnowledgeProject(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a workspace's project is read from only these fields of the catalog.
          {
            getProjects: () => world.projects,
            getFolderWorkspaces: () => [
              { id: 'one', name: 'One' },
              { id: 'two', name: 'Two' }
            ],
            getWorktreeMeta: () => undefined
          } as unknown as Parameters<typeof workspaceKnowledgeProject>[0],
          id
        ),
      knowledgeSources: async (locators: readonly string[]) =>
        new Map([...sources].filter(([locator]) => locators.includes(locator)))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pinned context and the knowledge read only the members above.
    const hostDeps = () => deps as unknown as HostDeps
    const reports = new HarnessBridgeRecords(database)
    const chatContext = createHostChatContext(hostDeps, reports, (id) => knowledge.next(id))
    const knowledge = createHostProjectKnowledge(hostDeps, {
      reports,
      checks: (sessionId) => checks.get(sessionId) ?? NO_CHECKS,
      instructions: chatContext.instructions,
      sent: chatContext.knowledgeSent
    })
    return { chatContext, knowledge, reports }
  }
  let running = start()
  let calls = 0

  const chat = (sessionId: string, { id, directory }: Workspace, host = 'local') => {
    chats.set(sessionId, { id, directory, host })
    const read = (historyOf?: string) => running.knowledge.read(sessionId, historyOf)
    const entry = async (id: string): Promise<KnowledgeEntryView> => {
      const found = (await read()).entries.find((each) => each.id === id)
      if (!found) {
        throw new Error(`${id} isn't there`)
      }
      return found
    }
    const change = (next: KnowledgeChange) => running.knowledge.change(sessionId, next)
    const report = (module: string, name: string, payload: unknown): void => {
      calls += 1
      const id = `${name}-${calls}`
      const outcome = running.reports.addEvent(sessionId, {
        id,
        module,
        name,
        turnId: null,
        payload
      })
      if (outcome !== 'stored') {
        throw new Error(`${id} was ${outcome}`)
      }
    }
    return {
      read,
      entry,
      change,
      /** What a person does about the revision that is there now. */
      decide: async (kind: 'approve' | 'reject' | 'confirm', id: string) =>
        change({ kind, id, revision: (await entry(id)).revision }),
      pin: (text: string) =>
        running.chatContext.change(
          sessionId,
          { kind: 'pin', id: 'pin-1', text, scope: 'chat', section: 'working', required: false },
          { person: true }
        ),
      worksOn: (focus: { words?: string; files?: string[]; symbols?: string[] }): void => {
        report(PROJECT_KNOWLEDGE_CONTRACT.id, 'focus', {
          words: focus.words?.split(' ') ?? [],
          files: focus.files ?? [],
          symbols: focus.symbols ?? []
        })
      },
      /** What the extension found in the request it just sent. */
      wasSent: (...ids: string[]): void => {
        const request: ContextRequestReport = {
          at: 1,
          digest: null,
          copies: 1,
          stale: false,
          windowTokens: null,
          conversationTokens: null,
          entries: ids.map((id) => ({ id, revision: '1', count: 1 })),
          parts: { system: null, tools: null, conversation: null, pinned: 0 },
          tools: null,
          projectFiles: []
        }
        report(PINNED_CONTEXT_CONTRACT.id, 'request-sent', request)
      },
      propose: (proposal: Record<string, unknown>, callId = `call-${(calls += 1)}`) =>
        running.knowledge
          .of(sessionId)
          .propose(
            callId,
            knowledgeProposalSchema.parse({ confidence: 'medium', scope: {}, ...proposal })
          ),
      conflict: (id: string, where: string, quote: string) =>
        running.knowledge.of(sessionId).reportConflict({ id, where, quote }),
      review: () => running.knowledge.of(sessionId).review(),
      onDecided: (listener: (waiting: number) => void) =>
        running.knowledge.of(sessionId).onDecided(listener),
      /** The ids the next request would hold, best first. */
      selected: async () =>
        (await running.knowledge.of(sessionId).selected()).map((each) => each.id)
    }
  }

  return {
    stateDirectory,
    world,
    sources,
    checks,
    chat,
    folder: (id: 'one' | 'two'): Workspace => ({ id: `folder:${id}`, directory: temp() }),
    /** The first worktree of `repo-1`, with `files` committed. */
    worktree: (files: Record<string, string>): Workspace => {
      const directory = temp()
      git(directory, 'init', '--quiet')
      for (const [path, content] of Object.entries(files)) {
        writeIn(directory, path, content)
      }
      commitIn(directory)
      return { id: 'repo-1::/first', directory }
    },
    /** Another worktree of the same repository, on a branch of its own. */
    beside: ({ directory }: Workspace, branch: string): Workspace => {
      const other = join(temp(), branch)
      git(directory, 'worktree', 'add', '--quiet', '-b', branch, other)
      return { id: `repo-1::/${branch}`, directory: other }
    },
    forgetProject: (key: string): void => running.knowledge.forgetProject(key),
    /** What a restarted host knows: only what the last one stored. */
    restart: (): void => {
      closeTestJournalHostDatabase(stateDirectory)
      running = start()
    },
    /** Every byte the host stores. */
    storedBytes: (): Buffer =>
      Buffer.concat(
        readdirSync(stateDirectory, { recursive: true, withFileTypes: true })
          .filter((file) => file.isFile())
          .map((file) => readFileSync(join(file.parentPath, file.name)))
      )
  }
}

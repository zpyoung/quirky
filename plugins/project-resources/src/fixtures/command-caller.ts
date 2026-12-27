import type {
  CapturesContext,
  FileReferencesContext,
  Invocation,
  ProjectCatalog
} from '@quirky/plugin-sdk'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, vi, type Mock } from 'vitest'
import { z } from 'zod'
import type { ResourceContext } from '../approved-projects'
import { applyProposal } from '../agent-resource-commands'
import { resourceCommands } from '../resource-commands'
import { suggestionsToolsCommand } from '../suggestion-tools'
import { resourceEntrySchema } from '../resource-entry'

export const APP = 'project:app'
export const TWIN = 'project:twin'
export const NOTES = 'folder:notes'
export const DESKTOP: Invocation = {
  kind: 'desktop',
  subject: 'owner',
  projectKeys: [APP, TWIN, NOTES]
}
export const PAIRED: Invocation = { kind: 'paired-device', subject: 'device', projectKeys: [APP] }
export const PAGE = 'https://example.com/guide'
/** Claude opens as a chat here, and Codex only in a terminal. */
export const AGENTS: Awaited<ReturnType<ResourceContext['sessions']['agents']>>['agents'] = [
  {
    id: 'claude',
    label: 'Claude',
    isDefault: true,
    starts: [
      { surface: 'chat', permissionMode: 'ask' },
      { surface: 'terminal', permissionMode: 'accept-edits' },
      { surface: 'terminal', permissionMode: 'plan' }
    ]
  },
  {
    id: 'codex',
    label: 'Codex',
    isDefault: false,
    starts: [{ surface: 'terminal', permissionMode: 'own-settings' }]
  }
]

const savedSchema = z.object({
  ok: z.literal(true),
  value: z.object({ status: z.string(), entry: resourceEntrySchema })
})
const pageSchema = z.object({
  ok: z.literal(true),
  value: z.object({ items: z.array(resourceEntrySchema), nextCursor: z.string().nullable() })
})
export const entryOf = (reply: unknown) => savedSchema.parse(reply).value

let operations = 0
export const nextOperation = () => `operation-${++operations}`

/** Real commands over a real store in a new profile directory for each test. */
export function prepareResourceCommands() {
  const host: {
    directory: string
    approved: string[]
    /** How often the owner took each project back. */
    withdrawals: Record<string, number>
    worktrees: ProjectCatalog['worktrees']
    files: {
      pick: Mock<FileReferencesContext['pick']>
      inspect: Mock<FileReferencesContext['inspect']>
      open: Mock<FileReferencesContext['open']>
    }
    captures: {
      read: Mock<CapturesContext['read']>
      confirm: Mock<CapturesContext['confirm']>
      open: Mock<CapturesContext['open']>
    }
    requests: {
      verify: Mock<ResourceContext['requests']['verify']>
      send: Mock<ResourceContext['requests']['send']>
    }
    snapshots: {
      open: Mock<ResourceContext['sourceSnapshots']['open']>
      list: Mock<ResourceContext['sourceSnapshots']['list']>
      read: Mock<ResourceContext['sourceSnapshots']['read']>
      close: Mock<ResourceContext['sourceSnapshots']['close']>
    }
    liveResources: {
      open: Mock<ResourceContext['liveResources']['open']>
      subscribe: Mock<ResourceContext['liveResources']['subscribe']>
      next: Mock<ResourceContext['liveResources']['next']>
      release: Mock<ResourceContext['liveResources']['release']>
    }
    resourceViews: { open: Mock<ResourceContext['resourceViews']['open']> }
    projectActivity: {
      sessions: Mock<ResourceContext['projectActivity']['sessions']>
      decisions: Mock<ResourceContext['projectActivity']['decisions']>
      open: Mock<ResourceContext['projectActivity']['open']>
    }
    availability: { check: Mock<ResourceContext['availability']['check']> }
    sessions: {
      agents: Mock<ResourceContext['sessions']['agents']>
      launch: Mock<ResourceContext['sessions']['launch']>
      receipt: Mock<ResourceContext['sessions']['receipt']>
      draftLoop: Mock<ResourceContext['sessions']['draftLoop']>
      loopStart: Mock<ResourceContext['sessions']['loopStart']>
      inspect: Mock<ResourceContext['sessions']['inspect']>
    }
    tabs: {
      find: Mock<ResourceContext['workspaceTabs']['find']>
      open: Mock<ResourceContext['workspaceTabs']['open']>
      startTerminal: Mock<ResourceContext['workspaceTabs']['startTerminal']>
    }
  } = {
    directory: '',
    approved: [],
    withdrawals: {},
    worktrees: [],
    files: { pick: vi.fn(), inspect: vi.fn(), open: vi.fn() },
    captures: { read: vi.fn(), confirm: vi.fn(), open: vi.fn() },
    requests: { verify: vi.fn(), send: vi.fn() },
    snapshots: { open: vi.fn(), list: vi.fn(), read: vi.fn(), close: vi.fn() },
    liveResources: { open: vi.fn(), subscribe: vi.fn(), next: vi.fn(), release: vi.fn() },
    resourceViews: { open: vi.fn() },
    projectActivity: { sessions: vi.fn(), decisions: vi.fn(), open: vi.fn() },
    availability: { check: vi.fn() },
    sessions: {
      agents: vi.fn(),
      launch: vi.fn(),
      receipt: vi.fn(),
      draftLoop: vi.fn(),
      loopStart: vi.fn(),
      inspect: vi.fn()
    },
    tabs: { find: vi.fn(), open: vi.fn(), startTerminal: vi.fn() }
  }
  beforeEach(() => {
    host.directory = mkdtempSync(join(tmpdir(), 'project-resources-'))
    host.approved = [APP, TWIN, NOTES]
    host.withdrawals = {}
    host.worktrees = [
      { id: 'repo-app::/work/app', repoId: 'repo-app', projectId: 'app', branch: 'refs/heads/main' }
    ]
    host.files.pick.mockReset().mockResolvedValue({ status: 'cancelled' })
    host.files.inspect.mockReset().mockImplementation(async ({ references }) => ({
      results: references.map(() => ({ state: 'available' }))
    }))
    host.files.open.mockReset()
    host.captures.read.mockReset().mockResolvedValue({ status: 'gone' })
    host.captures.confirm.mockReset().mockResolvedValue({ status: 'gone' })
    host.captures.open.mockReset().mockResolvedValue({ result: 'opened' })
    host.requests.send.mockReset()
    host.snapshots.open
      .mockReset()
      .mockResolvedValue({ status: 'unavailable', reason: 'not_found' })
    host.snapshots.list.mockReset()
    host.snapshots.read.mockReset()
    host.snapshots.close.mockReset().mockResolvedValue({ closed: true, usage: null })
    host.liveResources.open.mockReset()
    host.liveResources.subscribe.mockReset()
    host.liveResources.next.mockReset()
    host.liveResources.release.mockReset().mockResolvedValue(null)
    host.resourceViews.open.mockReset()
    host.projectActivity.sessions.mockReset().mockResolvedValue({ sessions: [], total: 0 })
    host.projectActivity.decisions.mockReset().mockResolvedValue({ decisions: [], total: 0 })
    host.projectActivity.open.mockReset().mockResolvedValue({ result: 'opened' })
    host.availability.check.mockReset().mockResolvedValue({ available: true })
    host.sessions.agents.mockReset().mockResolvedValue({ agents: AGENTS })
    host.sessions.launch.mockReset()
    host.sessions.receipt.mockReset().mockResolvedValue({ state: 'missing' })
    host.sessions.draftLoop.mockReset().mockResolvedValue({ result: 'opened' })
    host.sessions.loopStart.mockReset().mockResolvedValue({ state: 'draft' })
    host.sessions.inspect.mockReset().mockResolvedValue({
      found: false,
      state: 'missing',
      workspaceId: null,
      hostId: null,
      waitingReason: null
    })
    host.tabs.find.mockReset().mockImplementation(async ({ items }) => ({
      neverOpened: false,
      items: items.map(() => ({ state: 'absent' }))
    }))
    host.tabs.open.mockReset().mockResolvedValue({ status: 'opened' })
    host.tabs.startTerminal.mockReset().mockResolvedValue({ status: 'started' })
  })
  afterEach(() => {
    vi.useRealTimers()
    rmSync(host.directory, { recursive: true, force: true })
  })

  /** Read anew each time, so a grant can end while a command waits. */
  function catalog(): ProjectCatalog {
    const { approved, withdrawals, worktrees } = host
    return {
      approved,
      projects: [
        { id: 'app', displayName: 'App', sourceRepoIds: ['repo-app'] },
        { id: 'twin', displayName: 'App', sourceRepoIds: ['repo-twin'] }
      ].filter(({ id }) => approved.includes(`project:${id}`)),
      repos: [
        { id: 'repo-app', projectGroupId: 'client' },
        { id: 'repo-twin', projectGroupId: null }
      ],
      groups: [{ id: 'client', name: 'Client', parentGroupId: null }],
      folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }].filter(() =>
        approved.includes(NOTES)
      ),
      worktrees,
      detached: approved.filter((key) => ![APP, TWIN, NOTES].includes(key)),
      withdrawals
    }
  }

  function context(invocation: Invocation | undefined = DESKTOP): ResourceContext {
    return {
      invocation,
      fileReferences: { ...host.files, cite: vi.fn(), openCited: vi.fn() },
      captures: host.captures,
      requests: host.requests,
      sourceSnapshots: host.snapshots,
      liveResources: host.liveResources,
      resourceViews: host.resourceViews,
      projectActivity: host.projectActivity,
      availability: host.availability,
      sessions: host.sessions,
      workspaceTabs: host.tabs,
      projects: { catalog: async () => catalog() },
      profile: { directory: async () => ({ path: host.directory, generation: 'one' }) }
    }
  }

  const suggestionsTools = suggestionsToolsCommand(applyProposal)
  const call = (command: string, input: object, caller?: Invocation) =>
    resourceCommands[command](context(caller), input, () => {})
  /** The bare-catalog tools route, kept apart so `call` stays CommandResult for every caller. */
  const callTools = (input: object, caller?: Invocation) =>
    suggestionsTools(context(caller), input, () => {})

  return {
    host,
    context,
    call,
    callTools,
    async save(projectKey: string, url: string, label: string | null = null) {
      const target = { kind: 'url', url }
      const input = { projectKey, operationId: nextOperation(), target, label }
      return entryOf(await call('resources.save', input))
    },
    async list(projectKey: string, input: object = {}, caller?: Invocation) {
      return pageSchema.parse(await call('resources.list', { projectKey, ...input }, caller)).value
    }
  }
}

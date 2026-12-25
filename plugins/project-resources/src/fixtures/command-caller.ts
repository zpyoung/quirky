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
import { resourceCommands } from '../resource-commands'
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
  } = {
    directory: '',
    approved: [],
    worktrees: [],
    files: { pick: vi.fn(), inspect: vi.fn(), open: vi.fn() },
    captures: { read: vi.fn(), confirm: vi.fn(), open: vi.fn() },
    requests: { verify: vi.fn(), send: vi.fn() },
    liveResources: { open: vi.fn(), subscribe: vi.fn(), next: vi.fn(), release: vi.fn() },
    resourceViews: { open: vi.fn() },
    projectActivity: { sessions: vi.fn(), decisions: vi.fn(), open: vi.fn() }
  }
  beforeEach(() => {
    host.directory = mkdtempSync(join(tmpdir(), 'project-resources-'))
    host.approved = [APP, TWIN, NOTES]
    host.worktrees = [{ id: 'repo-app::/work/app', repoId: 'repo-app', projectId: 'app' }]
    host.files.pick.mockReset().mockResolvedValue({ status: 'cancelled' })
    host.files.inspect.mockReset().mockImplementation(async ({ references }) => ({
      results: references.map(() => ({ state: 'available' }))
    }))
    host.files.open.mockReset()
    host.captures.read.mockReset().mockResolvedValue({ status: 'gone' })
    host.captures.confirm.mockReset().mockResolvedValue({ status: 'gone' })
    host.captures.open.mockReset().mockResolvedValue({ result: 'opened' })
    host.requests.send.mockReset()
    host.liveResources.open.mockReset()
    host.liveResources.subscribe.mockReset()
    host.liveResources.next.mockReset()
    host.liveResources.release.mockReset().mockResolvedValue(null)
    host.resourceViews.open.mockReset()
    host.projectActivity.sessions.mockReset().mockResolvedValue({ sessions: [], total: 0 })
    host.projectActivity.decisions.mockReset().mockResolvedValue({ decisions: [], total: 0 })
    host.projectActivity.open.mockReset().mockResolvedValue({ result: 'opened' })
  })
  afterEach(() => {
    vi.useRealTimers()
    rmSync(host.directory, { recursive: true, force: true })
  })

  /** Read anew each time, so a grant can end while a command waits. */
  function catalog(): ProjectCatalog {
    const { approved, worktrees } = host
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
      detached: approved.filter((key) => ![APP, TWIN, NOTES].includes(key))
    }
  }

  function context(invocation: Invocation | undefined = DESKTOP): ResourceContext {
    return {
      invocation,
      fileReferences: { ...host.files, cite: vi.fn(), openCited: vi.fn() },
      captures: host.captures,
      requests: host.requests,
      liveResources: host.liveResources,
      resourceViews: host.resourceViews,
      projectActivity: host.projectActivity,
      projects: { catalog: async () => catalog() },
      profile: { directory: async () => ({ path: host.directory, generation: 'one' }) }
    }
  }

  const call = (command: string, input: object, caller?: Invocation) =>
    resourceCommands[command](context(caller), input, () => {})

  return {
    host,
    context,
    call,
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

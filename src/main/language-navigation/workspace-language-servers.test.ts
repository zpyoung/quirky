import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LanguageOverlay } from '../../shared/plugins/language-navigation'
import type {
  LanguageAnswer,
  LanguageServerQuestion,
  LanguageServerReply,
  LanguageTarget
} from './language-question'
import { WorkspaceLanguageServers } from './workspace-language-servers'

const FOUND: LanguageAnswer = {
  status: 'ok',
  generation: 'a'.repeat(64),
  configuration: null,
  locations: [],
  diagnostics: [],
  omitted: 0,
  partial: []
}

type StartedServer = {
  root: string
  asked: LanguageServerQuestion[]
  crash: () => void
  kill: ReturnType<typeof vi.fn<() => void>>
}

let root: string
let started: StartedServer[]
let servers: WorkspaceLanguageServers
/** Null leaves the question unanswered. */
let answer: LanguageAnswer | null

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  root = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-servers-')))
  writeFileSync(join(root, 'a.ts'), 'export const a = 1\n')
  started = []
  answer = FOUND
  servers = new WorkspaceLanguageServers(
    (start) => {
      const exit = Promise.withResolvers<void>()
      const server: StartedServer = {
        root: start.root,
        asked: [],
        crash: exit.resolve,
        kill: vi.fn<() => void>()
      }
      started.push(server)
      let reply: (message: LanguageServerReply) => void = () => {}
      return {
        send: (question) => {
          server.asked.push(question)
          const given = answer
          if (given) {
            queueMicrotask(() => reply({ type: 'answer', id: question.id, answer: given }))
          }
        },
        onReply: (listener) => {
          reply = listener
        },
        exited: exit.promise,
        kill: server.kill
      }
    },
    () => true
  )
})

afterEach(async () => {
  vi.useRealTimers()
  for (const { crash } of started) {
    crash()
  }
  // Each server then clears its own temporary folder.
  await Promise.resolve()
  rmSync(root, { recursive: true, force: true })
})

function target(workspaceId = 'folder:a', configuration: string | null = null): LanguageTarget {
  return { workspace: { workspaceId, kind: 'folder', root, rootIdentity: '1:1' }, configuration }
}

function ask(
  asked: LanguageTarget,
  {
    path = 'a.ts',
    overlays = [],
    signal = new AbortController().signal
  }: { path?: string; overlays?: LanguageOverlay[]; signal?: AbortSignal } = {}
) {
  const document = { relativePath: path, contentDigest: 'b'.repeat(64) }
  return servers.ask(
    asked,
    overlays,
    { kind: 'diagnostics', document, position: null, limit: 10 },
    signal
  )
}

it('starts one server per workspace and project file, with the first question', async () => {
  writeFileSync(join(root, 'tsconfig.json'), '{}')
  const release = servers.hold(target())
  servers.hold(target())
  expect(started).toHaveLength(0)
  await ask(target())
  release()
  await ask(target())
  expect(started).toHaveLength(1)
  await ask(target('folder:b'))
  await ask(target('folder:a', 'tsconfig.json'))
  expect(started).toHaveLength(3)
})

it('stops a server after a quiet spell and starts another when asked again', async () => {
  servers.hold(target())
  await ask(target())
  vi.advanceTimersByTime(4 * 60_000)
  await ask(target())
  vi.advanceTimersByTime(4 * 60_000)
  expect(started[0]!.kill).not.toHaveBeenCalled()
  vi.advanceTimersByTime(60_000)
  expect(started[0]!.kill).toHaveBeenCalledOnce()
  await expect(ask(target())).resolves.toEqual(FOUND)
  expect(started).toHaveLength(2)
})

it('stops at once when its last consumer loses access, but not while another holds it', async () => {
  const revoked = servers.hold(target())
  const other = servers.hold(target())
  await ask(target())
  revoked(true)
  expect(started[0]!.kill).not.toHaveBeenCalled()
  other(true)
  expect(started[0]!.kill).toHaveBeenCalledOnce()
})

it('pauses after repeated crashes and recovers later', async () => {
  servers.hold(target())
  answer = null
  for (const attempt of [0, 1]) {
    const failing = ask(target())
    await vi.waitFor(() => expect(started[attempt]?.asked).toHaveLength(1))
    started[attempt]!.crash()
    await expect(failing).resolves.toMatchObject({ reason: 'server_failed' })
  }
  await expect(ask(target())).resolves.toMatchObject({ reason: 'server_failed' })
  expect(started).toHaveLength(2)
  answer = FOUND
  vi.advanceTimersByTime(60_000)
  await expect(ask(target())).resolves.toEqual(FOUND)
  expect(started).toHaveLength(3)
})

it('makes room by stopping the server unused for longest', async () => {
  for (const id of ['a', 'b', 'c', 'a', 'd']) {
    vi.advanceTimersByTime(1_000)
    await ask(target(`folder:${id}`))
  }
  expect(started.map((server) => server.kill.mock.calls.length)).toEqual([0, 1, 0, 0])
})

it('starts nothing for a question given up while its workspace was being listed', async () => {
  const abandoned = new AbortController()
  const asked = ask(target(), { signal: abandoned.signal })
  abandoned.abort()
  await expect(asked).resolves.toEqual({ status: 'cancelled' })
  expect(started).toHaveLength(0)
})

it('hands over only readable sources and drops buffers over withheld files', async () => {
  mkdirSync(join(root, 'node_modules/dep'), { recursive: true })
  writeFileSync(join(root, 'node_modules/dep/index.ts'), '')
  writeFileSync(join(root, 'secrets.json'), '{}')
  writeFileSync(join(root, 'notes.md'), '')
  const buffer = (relativePath: string) => ({ relativePath, version: 'v1', content: '' })
  await expect(
    ask(target(), { path: 'new.ts', overlays: [buffer('new.ts'), buffer('secrets.json')] })
  ).resolves.toEqual({ ...FOUND, partial: ['overlay_omitted'] })
  expect(started[0]!.asked[0]).toMatchObject({
    sources: ['a.ts'],
    overlays: [{ relativePath: 'new.ts' }]
  })
})

/** A repository whose index lists files that are not on disk, which is enough for a listing. */
function repositoryListing(folder: string, count: number): void {
  const git = (args: string[], input = '') => execFileSync('git', args, { cwd: folder, input })
  git(['init'])
  const blob = git(['hash-object', '-w', '--stdin']).toString().trim()
  const rows = Array.from({ length: count }, (_, file) => `100644 ${blob}\ta/${file}.ts\n`)
  git(['update-index', '--index-info'], rows.join(''))
}

it('keeps the file asked about and the project settings where there are too many files', async () => {
  repositoryListing(root, 20_000)
  mkdirSync(join(root, 'z'))
  writeFileSync(join(root, 'z/asked.ts'), '')
  writeFileSync(join(root, 'z/other.ts'), '')
  writeFileSync(join(root, 'z/tsconfig.json'), '{}')
  const git: LanguageTarget = {
    workspace: { ...target().workspace, kind: 'git' },
    configuration: null
  }
  await expect(ask(git, { path: 'z/asked.ts' })).resolves.toEqual({
    ...FOUND,
    partial: ['file_limit']
  })
  const { sources = [] } = started[0]!.asked[0]!
  expect(sources).toHaveLength(20_000)
  expect(sources.filter((path) => path.startsWith('z/'))).toEqual(['z/asked.ts', 'z/tsconfig.json'])
})

it('tells a file it never got to from one that is missing', async () => {
  for (const folder of ['one', 'two']) {
    mkdirSync(join(root, folder))
  }
  // Folders are walked from the last one listed, in whatever order this disk lists them.
  const [later = '', first = ''] = readdirSync(root).filter((name) => name !== 'a.ts')
  repositoryListing(join(root, first), 100_000)
  writeFileSync(join(root, later, 'unseen.ts'), '')
  await expect(ask(target(), { path: `${later}/unseen.ts` })).resolves.toEqual({
    status: 'unavailable',
    reason: 'document_beyond_limit'
  })
  await expect(ask(target(), { path: 'node_modules/dep/index.ts' })).resolves.toEqual({
    status: 'unavailable',
    reason: 'document_unavailable'
  })
  expect(started).toHaveLength(0)
})

it.each([
  ['a missing file', { path: 'missing.ts' }, 'document_unavailable'],
  ['a withheld file', { path: 'node_modules/dep/index.ts' }, 'document_unavailable'],
  ['a language the server does not know', { path: 'main.py' }, 'unsupported_language']
])('answers for %s without starting a server', async (_name, options, reason) => {
  await expect(ask(target(), options)).resolves.toEqual({ status: 'unavailable', reason })
  await expect(ask(target('folder:a', 'app/tsconfig.json'))).resolves.toMatchObject({
    reason: 'configuration_unavailable'
  })
  expect(started).toHaveLength(0)
})

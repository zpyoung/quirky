// One chat's questions over the real compiler and real files. Only the server's process is in here.

import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { inProcessLanguageServers } from '../../language-navigation/in-process-language-servers.test-fixture'
import type { ResolvedSnapshotWorkspace } from '../../plugins/plugin-source-snapshots'
import { ChatLanguageTools } from './chat-language-tools'

const run = promisify(execFile)
const MAIN = 'worktree:main'
const SIBLING = 'worktree:sibling'
const FOLDER = 'folder:notes'
const LIB = 'export function build(): number { return 1 }\n'
const APP = "import { build } from './lib'\nexport const size: string = build()\n"
const FILES = {
  'src/app.ts': APP,
  'src/lib.ts': LIB,
  'tsconfig.json': '{"compilerOptions":{"strict":true,"types":[]},"include":["src"]}'
}

let directory: string
let workspaces: Map<string, ResolvedSnapshotWorkspace>
let language: ReturnType<typeof inProcessLanguageServers>
const opened: ChatLanguageTools[] = []
const never = new AbortController().signal

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'chat-language-')))
  language = inProcessLanguageServers()
  workspaces = new Map([[FOLDER, { kind: 'folder', path: directory, remote: false }]])
})
afterEach(async () => {
  for (const chat of opened.splice(0)) {
    chat.stop(new Error('closed'))
  }
  await rm(directory, { recursive: true, force: true })
})

async function write(files: Record<string, string>, root = directory): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
}

/** A chat that names files by their full path, as its extension does. */
function chatIn(workspaceId = FOLDER, root = directory) {
  const tools = new ChatLanguageTools(
    {
      servers: language.servers,
      workspaces: { resolveWorkspace: async (id) => workspaces.get(id) ?? null }
    },
    workspaceId
  )
  opened.push(tools)
  const full = (path: string) => join(root, path)
  return {
    tools,
    edit: async (path: string, content: string) => {
      const kept = await tools.beforeEdit(full(path), never)
      await write({ [path]: content }, root)
      return kept
    },
    ask: (path = 'src/app.ts', more: { line?: number; symbol?: string; version?: string } = {}) =>
      tools.ask({ kind: 'definition', path: full(path), line: 2, symbol: 'build', ...more }, never),
    /** What each checked file came to, as lines. */
    check: async (paths: string[] = [], missedEdits = false) => {
      const { files, unchecked } = await tools.check(paths.map(full), missedEdits, never)
      return {
        unchecked,
        files: files.map((file) =>
          file.status === 'ok'
            ? {
                path: file.path,
                compared: file.compared,
                introduced: file.introduced.map(({ range }) => range.startLine),
                existing: file.existing.map(({ range }) => range.startLine)
              }
            : { path: file.path, reason: file.reason }
        )
      }
    }
  }
}

it('tells what this chat’s edits brought in from what was there, in files it didn’t edit too', async () => {
  await write(FILES)
  const chat = chatIn()
  const other = chatIn()
  await chat.edit('src/new.ts', 'export const added: string = 1\n')
  await chat.edit('src/app.ts', `const mine: string = 1\n${APP}`)
  await chat.edit('src/app.ts', `${APP}const mine: string = 1\n`)
  await expect(chat.check()).resolves.toEqual({
    unchecked: 0,
    files: [
      { path: 'src/app.ts', compared: 'fully', introduced: [3], existing: [2] },
      { path: 'src/new.ts', compared: 'fully', introduced: [1], existing: [] }
    ]
  })
  await chat.edit('src/app.ts', APP)
  // Its caller has no type left to be wrong about, only a name that isn't there.
  await chat.edit('src/lib.ts', `export const other = 1\n${LIB.replace('export ', '')}`)
  await expect(chat.check(['src/app.ts'])).resolves.toMatchObject({
    files: [{ introduced: [1], existing: [] }]
  })
  // For a chat that edited nothing, nothing is new.
  await expect(other.check(['src/app.ts'])).resolves.toMatchObject({
    files: [{ compared: 'none', introduced: [], existing: [1, 2] }]
  })
  expect(language.running).toHaveLength(1)
})

it('says when an original is missing instead of vouching for the difference', async () => {
  await write(FILES)
  const chat = chatIn()
  for (let file = 0; file < 17; file += 1) {
    await expect(
      chat.edit(`src/file-${file}.ts`, `export const n: string = ${file}\n`)
    ).resolves.toBe(file < 16)
  }
  const { files, unchecked } = await chat.check()
  expect(unchecked).toBe(9)
  expect(files).toHaveLength(8)
  expect(files[0]).toEqual({
    path: 'src/file-16.ts',
    compared: 'partly',
    introduced: [],
    existing: [1]
  })
  const fresh = chatIn()
  await fresh.edit('src/app.ts', `${APP}const mine: string = 1\n`)
  await expect(fresh.check([], true)).resolves.toMatchObject({
    files: [{ compared: 'partly', introduced: [3] }]
  })
})

it('keeps no original that it read after it was told to stop', async () => {
  await write(FILES)
  const { tools, check } = chatIn()
  const stopped = AbortSignal.abort(new Error('too late'))
  await expect(tools.beforeEdit(join(directory, 'src/app.ts'), stopped)).rejects.toThrow('too late')
  await expect(check()).resolves.toEqual({ files: [], unchecked: 0 })
})

it('asks by the project file nearest to the code, and shares the workspace’s own', async () => {
  await write({
    ...FILES,
    'packages/web/tsconfig.json': '{"compilerOptions":{"strict":false,"types":[]}}',
    'packages/web/index.ts': 'export const maybe: string = null\nmaybe\n'
  })
  const chat = chatIn()
  await expect(chat.check(['packages/web/index.ts', 'src/app.ts'])).resolves.toMatchObject({
    files: [{ existing: [] }, { existing: [2] }]
  })
  await expect(chat.ask('packages/web/index.ts', { symbol: 'maybe' })).resolves.toMatchObject({
    configuration: 'packages/web/tsconfig.json'
  })
  expect(language.running).toHaveLength(2)
})

it('answers for the text that replaced the one it was asked about', async () => {
  await write(FILES)
  const chat = chatIn()
  const held = language.holdAnswers()
  const asking = chat.ask('src/app.ts', { symbol: 'size' })
  await held.reached
  await write({ 'src/app.ts': `\n${APP}` })
  held.release()
  // Line 2 of the new text holds the import, so there is no such name on it.
  await expect(asking).resolves.toEqual({ status: 'unavailable', reason: 'position_unavailable' })
  const { version } = await chat.ask('src/app.ts', { line: 3 }).then((answer) => {
    if (answer.status !== 'ok') {
      throw new Error(answer.reason)
    }
    return answer
  })
  await expect(
    chat.ask('src/app.ts', { line: 3, version: version.slice(0, 12) })
  ).resolves.toMatchObject({ status: 'ok', position: { line: 3, column: 29 } })
  await write({ 'src/app.ts': APP })
  await expect(chat.ask('src/app.ts', { version: version.slice(0, 12) })).resolves.toEqual({
    status: 'unavailable',
    reason: 'version_unavailable'
  })
})

it('drops what is under way when it is stopped, and leaves another chat’s questions alone', async () => {
  await write(FILES)
  const [chat, other] = [chatIn(), chatIn()]
  const held = language.holdAnswers()
  const lost = chat.ask()
  const kept = other.ask()
  const outcome = expect(lost).rejects.toThrow('module-off')
  await held.reached
  chat.tools.stop(new Error('module-off'))
  await outcome
  held.release()
  await expect(kept).resolves.toMatchObject({ status: 'ok' })
  await expect(chat.ask()).resolves.toMatchObject({ status: 'ok' })
  expect(language.running).toHaveLength(1)
})

it('gives sibling worktrees their own code', async () => {
  const [main, sibling] = [join(directory, 'main'), join(directory, 'sibling')]
  await write(FILES, main)
  const git = (...args: string[]) =>
    run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: main
    })
  await git('init')
  await git('add', '.')
  await git('commit', '-m', 'init')
  await git('worktree', 'add', '-b', 'feature', sibling)
  await write({ 'src/lib.ts': `\n${LIB}` }, sibling)
  workspaces.set(MAIN, { kind: 'git', path: main, remote: false })
  workspaces.set(SIBLING, { kind: 'git', path: sibling, remote: false })
  const starts = async (id: string, root: string) => {
    const answer = await chatIn(id, root).ask()
    return answer.status === 'ok'
      ? answer.locations.map((found) => found.origin === 'source' && found.range.startLine)
      : answer
  }
  await expect(starts(MAIN, main)).resolves.toEqual([1])
  await expect(starts(SIBLING, sibling)).resolves.toEqual([2])
  expect(language.running.map(({ root }) => root)).toEqual([main, sibling])
})

it('says why it can’t answer, and starts nothing for it', async () => {
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'chat-language-outside-')))
  try {
    await write(FILES)
    await write({ 'secret.ts': LIB }, outside)
    await write({ 'tool.py': 'build\nbuild\n', 'node_modules/dep/index.ts': LIB })
    await symlink(outside, join(directory, 'linked'))
    const chat = chatIn()
    const reasons = async (...paths: string[]) => {
      const answers = await Promise.all(paths.map((path) => chat.ask(path)))
      return answers.map((answer) => (answer.status === 'ok' ? 'ok' : answer.reason))
    }
    await expect(
      reasons(
        'tool.py',
        'linked/secret.ts',
        '../elsewhere.ts',
        'node_modules/dep/index.ts',
        'no.ts'
      )
    ).resolves.toEqual([
      'unsupported_language',
      'outside_workspace',
      'outside_workspace',
      'file_unavailable',
      'file_unavailable'
    ])
    await expect(chat.ask('src/app.ts', { symbol: 'buil' })).resolves.toMatchObject({
      reason: 'position_unavailable'
    })
    workspaces.set(FOLDER, { kind: 'folder', path: directory, remote: true })
    await expect(reasons('src/app.ts')).resolves.toEqual(['peer_unsupported'])
    workspaces.delete(FOLDER)
    await expect(reasons('src/app.ts')).resolves.toEqual(['workspace_unavailable'])
    expect(language.running).toHaveLength(0)
  } finally {
    await rm(outside, { recursive: true, force: true })
  }
})

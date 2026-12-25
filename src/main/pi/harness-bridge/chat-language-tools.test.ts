// One chat's questions over the real compiler and real files. Only the server's process is in here.

import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inProcessLanguageServers } from '../../language-navigation/in-process-language-servers.test-fixture'
import type { ResolvedSnapshotWorkspace } from '../../plugins/plugin-source-snapshots'
import { ChatLanguageTools, type LanguageToolsShare } from './chat-language-tools'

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
const opened: LanguageToolsShare[] = []
const never = new AbortController().signal

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'chat-language-')))
  language = inProcessLanguageServers()
  workspaces = new Map([[FOLDER, { kind: 'folder', path: directory, remote: false }]])
})
afterEach(async () => {
  for (const share of opened.splice(0)) {
    share.stop(new Error('closed'))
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
  const newShare = () => {
    const share = tools.share()
    opened.push(share)
    return share
  }
  const own = newShare()
  const full = (path: string) => join(root, path)
  return {
    tools,
    own,
    newShare,
    edit: async (path: string, content: string) => {
      const kept = await tools.beforeEdit(full(path), never)
      await write({ [path]: content }, root)
      return kept
    },
    ask: (
      path = 'src/app.ts',
      more: { line?: number; symbol?: string; version?: string } = {},
      share = own
    ) =>
      tools.ask(
        { kind: 'definition', path: full(path), line: 2, symbol: 'build', ...more },
        share.until(never)
      ),
    /** What each checked file came to, as lines. */
    check: async (paths: string[] = [], { missedEdits = false, automatic = false } = {}) => {
      const { files, unchecked } = await tools.check(
        { paths: paths.map(full), missedEdits, automatic },
        own.until(never)
      )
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
    files: [{ compared: 'none', introduced: [], existing: [1] }]
  })
  expect(language.running).toHaveLength(1)
})

it('leaves out a file its agent created once an undo removed it, not one that was there', async () => {
  await write(FILES)
  const chat = chatIn()
  const edited = async () => (await chat.tools.edits(never)).map(({ path }) => path)
  await chat.edit('src/lib.ts', `${LIB}const mine: string = 1\n`)
  await chat.edit('src/new.ts', 'export const added = 1\n')
  await expect(edited()).resolves.toEqual(['src/new.ts', 'src/lib.ts'])
  await rm(join(directory, 'src/new.ts'))
  await expect(edited()).resolves.toEqual(['src/lib.ts'])
  await expect(chat.check()).resolves.toMatchObject({
    unchecked: 0,
    files: [{ path: 'src/lib.ts' }]
  })
  await rm(join(directory, 'src/lib.ts'))
  await expect(edited()).resolves.toEqual(['src/lib.ts'])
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
  await expect(fresh.check([], { missedEdits: true })).resolves.toMatchObject({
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

it('goes by the project that covers a file, and blames no edit for errors where none does', async () => {
  await write({
    'tsconfig.json': '{"files":[],"references":[{"path":"./tsconfig.app.json"}]}',
    'tsconfig.app.json':
      '{"compilerOptions":{"strict":true,"types":[],"paths":{"@/*":["./src/*"]}},"include":["src"]}',
    'src/lib.ts': LIB,
    'src/app.ts': '',
    'scripts/run.ts': ''
  })
  const chat = chatIn()
  const added = "import { build } from '@/lib'\nbuild()\n"
  await chat.edit('src/app.ts', added)
  await chat.edit('scripts/run.ts', added)
  await expect(chat.check()).resolves.toEqual({
    unchecked: 0,
    files: [
      { path: 'scripts/run.ts', compared: 'none', introduced: [], existing: [1] },
      { path: 'src/app.ts', compared: 'fully', introduced: [], existing: [] }
    ]
  })
  expect(language.running).toHaveLength(1)
})

it('checks again when a file was replaced after the server answered about it', async () => {
  await write(FILES)
  const chat = chatIn()
  const text = `${APP}const mine: string = 1\n`
  await chat.edit('src/app.ts', text)
  const clean = 'export const size = 1\n'
  // The first answer is about the text as it is now, the second about the one before the edit.
  for (const answersFirst of [0, 1]) {
    await write({ 'src/app.ts': text })
    const held = language.holdAnswers(answersFirst)
    const checking = chat.check()
    await held.reached
    await write({ 'src/app.ts': clean })
    held.release()
    await expect(checking).resolves.toEqual({
      unchecked: 0,
      files: [{ path: 'src/app.ts', compared: 'fully', introduced: [], existing: [] }]
    })
  }
})

it('says how much it left out, and keeps new errors of every file before older ones', async () => {
  await write({
    ...FILES,
    'src/uses.ts': `import { build } from './lib'\n${'build()\n'.repeat(150)}`
  })
  const chat = chatIn()
  const used = await chat.tools.ask(
    { kind: 'references', path: join(directory, 'src/lib.ts'), line: 1, symbol: 'build' },
    never
  )
  // The definition, two in app.ts and 151 in uses.ts.
  expect(used).toMatchObject({ omitted: 54, partial: ['result_limit'] })
  expect(used.status === 'ok' && used.locations).toHaveLength(100)

  const errors = (name: string) =>
    Array.from({ length: 60 }, (_, at) => `export const ${name}${at}: string = 1\n`).join('')
  const paths = Array.from({ length: 8 }, (_, file) => `src/many-${file}.ts`)
  await write(Object.fromEntries(paths.map((path) => [path, errors('old')])))
  for (const path of paths) {
    await chat.edit(path, `${errors('old')}export const mine: string = 1\n`)
  }
  const checked = await chat.tools.check(
    { paths: paths.map((path) => join(directory, path)), missedEdits: false, automatic: false },
    never
  )
  expect(Buffer.byteLength(JSON.stringify(checked))).toBeLessThanOrEqual(24 * 1024)
  for (const file of checked.files) {
    if (file.status !== 'ok') {
      throw new Error(file.reason)
    }
    expect(file.introduced).toHaveLength(1)
    expect(file.existing.length + file.omitted).toBe(60)
  }
  expect(checked.files.at(-1)).toMatchObject({ existing: [], partial: ['result_limit'] })
})

it('checks nothing by itself in a workspace that is more than a server can take', async () => {
  await write(FILES)
  const chat = chatIn()
  await chat.edit('src/app.ts', `${APP}const mine: string = 1\n`)
  const nothing = { files: [], unchecked: 1 }
  await expect(chat.check([], { automatic: true })).resolves.toMatchObject({
    files: [{ introduced: [3] }]
  })
  const held = language.holdAnswers()
  const failing = chat.check()
  await held.reached
  language.running[0]!.crash()
  held.release()
  await expect(failing).resolves.toMatchObject({ files: [{ reason: 'server_failed' }] })
  await expect(chat.check([], { automatic: true })).resolves.toEqual(nothing)
  // Once the agent's own question worked, so may the next check.
  await expect(chat.ask()).resolves.toMatchObject({ status: 'ok' })
  await expect(chat.check([], { automatic: true })).resolves.toMatchObject({
    files: [{ compared: 'fully' }]
  })
  expect(language.running).toHaveLength(2)

  const git = (args: string[], input = '') => {
    const ran = run('git', args, { cwd: directory })
    ran.child.stdin?.end(input)
    return ran
  }
  await git(['init'])
  const { stdout } = await git(['hash-object', '-w', '--stdin'])
  // Git lists what is in its index, on disk or not.
  const rows = Array.from({ length: 20_001 }, (_, at) => `100644 ${stdout.trim()}\ta/${at}.ts\n`)
  await git(['update-index', '--index-info'], rows.join(''))
  workspaces.set(MAIN, { kind: 'git', path: directory, remote: false })
  const large = chatIn(MAIN)
  await large.edit('src/app.ts', `${APP}const mine: string = 2\n`)
  await expect(large.check([], { automatic: true })).resolves.toEqual(nothing)
  expect(language.running).toHaveLength(2)
  await expect(large.check()).resolves.toMatchObject({
    files: [{ path: 'src/app.ts', compared: 'partly' }]
  })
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
  chat.own.stop(new Error('module-off'))
  await outcome
  held.release()
  await expect(kept).resolves.toMatchObject({ status: 'ok' })
  await expect(chat.ask()).resolves.toMatchObject({ status: 'ok' })
  expect(language.running).toHaveLength(1)
})

it('ends only one module’s questions with it, and keeps the server until the last is stopped', async () => {
  await write(FILES)
  const chat = chatIn()
  const other = chat.newShare()
  const letGo = vi.fn()
  const { hold } = language.servers
  vi.spyOn(language.servers, 'hold').mockImplementation((target) => {
    const release = hold.call(language.servers, target)
    return (now) => {
      letGo()
      release(now)
    }
  })
  const held = language.holdAnswers()
  const kept = chat.ask()
  const lost = chat.ask('src/app.ts', {}, other)
  const outcome = expect(lost).rejects.toThrow('module-off')
  await held.reached
  other.stop(new Error('module-off'))
  await outcome
  expect(letGo).not.toHaveBeenCalled()
  held.release()
  await expect(kept).resolves.toMatchObject({ status: 'ok' })
  chat.own.stop(new Error('module-off'))
  expect(letGo).toHaveBeenCalled()
})

it('takes no server back for a check that had not reached one when it was stopped', async () => {
  await write(FILES)
  const chat = chatIn()
  await chat.edit('src/app.ts', `${APP}const mine: string = 1\n`)
  // Still finding out how large the workspace is.
  const checking = chat.check([], { automatic: true })
  chat.own.stop(new Error('module-off'))
  await expect(checking).rejects.toThrow('module-off')
  expect(language.running).toHaveLength(0)
})

it('goes by Git’s rules in a repository inside a folder, not by names such as build', async () => {
  const project = '{"compilerOptions":{"strict":true,"types":[]}}'
  await write({
    'shop/tsconfig.json': project,
    'shop/build/app.ts': APP,
    'shop/build/lib.ts': LIB,
    'tsconfig.json': project,
    'build/app.ts': APP,
    'build/lib.ts': LIB
  })
  await run('git', ['init'], { cwd: join(directory, 'shop') })
  const chat = chatIn()
  await expect(chat.ask('shop/build/app.ts')).resolves.toMatchObject({ status: 'ok' })
  await expect(chat.ask('build/app.ts')).resolves.toMatchObject({ reason: 'file_unavailable' })
  await expect(chat.edit('build/app.ts', '')).resolves.toBe(false)
  await expect(chat.edit('shop/build/app.ts', `${APP}const mine: string = 1\n`)).resolves.toBe(true)
  await expect(chat.check(['shop/build/app.ts'])).resolves.toMatchObject({
    files: [{ compared: 'fully', introduced: [3], existing: [2] }]
  })
})

it('answers for the file a link in the workspace leads to, as the agent’s edit changes that one', async () => {
  await write(FILES)
  await symlink('app.ts', join(directory, 'src/alias.ts'))
  const chat = chatIn()
  await expect(chat.ask('src/alias.ts')).resolves.toMatchObject({ path: 'src/app.ts' })
  await expect(chat.edit('src/alias.ts', `${APP}const mine: string = 1\n`)).resolves.toBe(true)
  await expect(chat.check()).resolves.toEqual({
    unchecked: 0,
    files: [{ path: 'src/app.ts', compared: 'fully', introduced: [3], existing: [2] }]
  })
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
    await symlink(join(outside, 'secret.ts'), join(directory, 'linked.ts'))
    const chat = chatIn()
    const reasons = async (...paths: string[]) => {
      const answers = await Promise.all(paths.map((path) => chat.ask(path)))
      return answers.map((answer) => (answer.status === 'ok' ? 'ok' : answer.reason))
    }
    await expect(
      reasons(
        'tool.py',
        'linked/secret.ts',
        'linked.ts',
        '../elsewhere.ts',
        'node_modules/dep/index.ts',
        'no.ts'
      )
    ).resolves.toEqual([
      'unsupported_language',
      'outside_workspace',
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

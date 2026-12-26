import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { eventually } from './harness-bridge-host.mjs'
import { withLanguageServers } from './shared-language-servers.mjs'
import { ask, blocks, call, callsAsTold } from './told-tool-calls.mjs'

const ON = { modules: ['language-tools'], allowUntested: true }
const STATUS = 'status:quirky:language-tools'
export const LANGUAGE_TOOLS = [
  'quirky_definition',
  'quirky_diagnostics',
  'quirky_implementations',
  'quirky_references',
  'quirky_symbol'
]
const FALLBACK = /Use grep, find and read for this instead\./

const LIB = `/** Has an area. */
export interface Shape { area(): number }
export class Box implements Shape { area() { return 1 } }
/** Makes a box. */
export function build(): Shape { return new Box() }
`
const APP = `import { build } from './lib'
export const size: string = build().area()
`
const FILES = {
  'src/lib.ts': LIB,
  'src/app.ts': APP,
  'src/tool.py': 'def build():\n    return 1\n',
  'tsconfig.json': '{"compilerOptions":{"strict":true,"types":[]},"include":["src"]}\n'
}
const OLD_ERROR = "Type 'number' is not assignable to type 'string'."

const versionOf = (text) => createHash('sha256').update(text).digest('hex')
const short = (text) => versionOf(text).slice(0, 12)
const definition = call('quirky_definition', { path: 'src/app.ts', line: 2, symbol: 'build' })
const diagnose = (...paths) => call('quirky_diagnostics', paths.length > 0 ? { paths } : {})
const edit = (oldText, newText, file = 'src/app.ts') =>
  call('edit', { path: file, edits: [{ oldText, newText }] })
const search = call('bash', { command: 'grep -rn "function build" src' })

/** What the model was last told of the calls of the newest message. */
const answers = (chat, count) =>
  blocks(chat.requests().at(-1))
    .flatMap(({ type, content }) =>
      type === 'tool_result' ? [Array.isArray(content) ? content[0].text : content] : []
    )
    .slice(-count)
async function told(chat, ...calls) {
  await ask(chat, ...calls)
  return answers(chat, calls.length)
}
const toolsShown = (chat) =>
  chat
    .requests()
    .at(-1)
    .tools.map(({ name }) => name)
    .filter((name) => name.startsWith('quirky_'))
    .toSorted()
async function started(servers, openAnother, { modules = ON.modules, ...options } = {}, at) {
  const chat = await servers.open(openAnother, { reply: callsAsTold, files: FILES, ...options }, at)
  await chat.decide('extension', { modules, allowUntested: true })
  await chat.start()
  return chat
}
const languageCase = (title, run) => ({
  title,
  run: (_chat, { host, openAnother }) =>
    withLanguageServers(host, (servers) => run({ servers, openAnother, host }))
})

export const languageToolsCases = [
  languageCase(
    'the agent asks about code in a folder without git, with no plugin that reads code',
    async ({ servers, openAnother }) => {
      const chat = await started(servers, openAnother)
      const place = { path: 'src/app.ts', line: 2, symbol: 'build' }
      const [symbol, defined, used, implemented, checked, python, found] = await told(
        chat,
        call('quirky_symbol', place),
        definition,
        call('quirky_references', place),
        call('quirky_implementations', { path: './src/lib.ts', line: 2, symbol: 'Shape' }),
        diagnose('src/app.ts'),
        call('quirky_definition', { path: 'src/tool.py', line: 1, symbol: 'build' }),
        search
      )
      assert.deepEqual(toolsShown(chat), LANGUAGE_TOOLS)
      assert.match(
        symbol,
        /build\(\): Shape\nimport build\n\nMakes a box\.\n\nAt src\/app\.ts:2:29/
      )
      assert.ok(defined.startsWith(`1 definition for src/app.ts:2:29 (version ${short(APP)}).`))
      assert.match(defined, /Only code that tsconfig\.json covers was looked at\./)
      assert.ok(defined.includes(`src/lib.ts (version ${short(LIB)})\n  5:17-22 build`))
      assert.match(used, /^3 references .*src\/lib\.ts .*\n {2}5:17-22/s)
      assert.match(implemented, /^1 implementation .*\n {2}3:14-17/s)
      assert.ok(checked.includes(`2:14-18 error TS2322: ${OLD_ERROR}`), checked)
      assert.match(checked, /Found, with no earlier text to compare with:/)
      assert.match(python, /only knows TypeScript and JavaScript/)
      assert.match(python, FALLBACK)
      assert.match(found, /src\/lib\.ts:5:/)
      assert.equal(servers.started.length, 1)
      assert.ok(chat.projectUnchanged())
    }
  ),
  languageCase(
    'errors an edit brings in are told apart from the older ones, once the agent pauses',
    async ({ servers, openAnother }) => {
      const chat = await started(servers, openAnother)
      const seen = new Set()
      const line = async () => {
        const { head } = (await chat.agentData(STATUS)) ?? {}
        seen.add(head)
        return head
      }
      // The server has answered the first check when the next edit makes it say nothing any more.
      const hold = servers.hold('answers')
      await told(
        chat,
        edit('export const', 'const one: string = 1\nconst two: string = 2\nexport const')
      )
      await hold.reached
      const [superseded] = servers.asked
      await told(chat, edit('const two: string = 2\n', ''))
      assert.ok(existsSync(superseded.cancelPath), 'the first check was given up')
      hold.release()
      await eventually('the new error to show', line)
      assert.deepEqual([...seen].filter(Boolean), [
        '1 new error since the agent’s edits · src/app.ts:2'
      ])

      const [checked] = await told(chat, diagnose())
      const [fresh, older] = checked.split('Not from your edit or write calls:')
      assert.match(fresh, /New since your edits:\n {2}2:7-10 error TS2322/)
      assert.ok(!fresh.includes('3:14-18'))
      assert.match(older, /3:14-18 error TS2322/)

      // An error in a file the agent didn't touch, from what it did to another.
      const [, elsewhere] = await told(
        chat,
        edit('export function build', 'function build', 'src/lib.ts'),
        diagnose('src/app.ts')
      )
      assert.match(elsewhere, /New since your edits:[^]*TS2459/)
      // The older error went away, and the agent's own doesn't take its place.
      assert.ok(!elsewhere.includes('Not from your'), elsewhere)
      await told(
        chat,
        edit('function build', 'export function build', 'src/lib.ts'),
        edit('const one: string = 1\n', '')
      )
      await eventually(
        'the line to go once the errors are fixed',
        async () => (await line()) === undefined
      )
      const [clean] = await told(chat, diagnose())
      assert.ok(!clean.includes('New since'), clean)
      assert.ok(clean.includes(OLD_ERROR))
    }
  ),
  languageCase(
    'an error a shell command brought in is never vouched for as an older one',
    async ({ servers, openAnother }) => {
      const chat = await started(servers, openAnother)
      const [, , checked] = await told(
        chat,
        edit('export const', 'export const more = 1\nexport const'),
        call('bash', { command: "perl -pi -e 's/return 1 }/return true }/' src/lib.ts" }),
        diagnose('src/lib.ts')
      )
      assert.match(checked, /as far as Quirky can tell\. A shell command .* some:\n {2}3:/)
      assert.ok(!checked.includes('New since'), checked)
    }
  ),
  languageCase(
    'a project file that only refers to others leaves each file to the one that covers it',
    async ({ servers, openAnother }) => {
      const files = {
        'tsconfig.json': '{"files":[],"references":[{"path":"./tsconfig.app.json"}]}',
        'tsconfig.app.json': JSON.stringify({
          compilerOptions: { strict: true, types: [], paths: { '@/*': ['./src/*'] } },
          include: ['src']
        }),
        'src/lib.ts': LIB,
        'src/app.ts': 'export const size = 1\n',
        'src/other.ts': "import { build } from '@/lib'\nbuild()\n",
        'scripts/tool.ts': 'export const tool = 1\n'
      }
      const chat = await started(servers, openAnother, { files })
      const [, , app, outside, used] = await told(
        chat,
        edit('export', "import { build } from '@/lib'\nbuild()\nexport"),
        edit('export', "import { build } from '@/lib'\nbuild()\nexport", 'scripts/tool.ts'),
        diagnose('src/app.ts'),
        diagnose('scripts/tool.ts'),
        call('quirky_references', { path: 'src/lib.ts', line: 5, symbol: 'build' })
      )
      assert.match(app, /no problems\. Only code that tsconfig\.app\.json covers/)
      assert.match(outside, /isn’t part of that project file[^]*may not be real:\n {2}1:23-30/)
      assert.ok(!outside.includes('New since'), outside)
      assert.match(used, /^5 references .*src\/app\.ts .*src\/other\.ts /s)
      assert.equal(servers.started.length, 1)
    }
  ),
  languageCase(
    'two chats and a plugin that isn’t one share a server, and none sees another’s text',
    async ({ servers, openAnother }) => {
      const at = {}
      const chat = await started(servers, openAnother, { worktree: true, repository: false }, at)
      const second = await chat.fork('second-chat')
      await second.start()
      const { call: read, revoke } = servers.reader(at)
      const unsaved = "import { build } from './lib'\nexport const size: number = build().area()\n"
      const { lease } = await read('open', {
        overlays: [{ relativePath: 'src/app.ts', version: 'draft-1', content: unsaved }]
      })
      const readerErrors = async () =>
        read('query', {
          lease,
          kind: 'diagnostics',
          document: {
            relativePath: 'src/app.ts',
            contentDigest: versionOf(unsaved),
            overlayVersion: 'draft-1'
          }
        })
      const [, first] = await told(
        chat,
        edit('export const', 'const mine: string = 1\nexport const'),
        diagnose()
      )
      assert.match(first, /New since your edits:\n {2}2:7-11/)
      // The other chat made no edits, so for it nothing is new.
      const [other] = await told(second, diagnose('src/app.ts'))
      assert.match(other, /Found, with no earlier text to compare with:\n {2}2:7-11/)
      assert.ok(!other.includes('New since'))
      const reader = await readerErrors()
      assert.equal(reader.status, 'ok')
      assert.deepEqual(reader.diagnostics, [])
      assert.equal(servers.started.length, 1, 'one server for all three')

      const old = await read('open', { tree: 'head' })
      assert.deepEqual(old, { status: 'unavailable', reason: 'historical_unsupported' })
      const [replaced] = await told(
        second,
        call('quirky_definition', { ...definition.input, version: versionOf(APP).slice(0, 12) })
      )
      assert.match(replaced, /no longer has that version/)

      // One chat ends and the plugin loses its grant with a question under way.
      await chat.stop()
      const hold = servers.hold()
      const late = readerErrors().catch(({ message }) => message)
      await hold.reached
      revoke()
      hold.release()
      assert.ok(['scope_denied', 'unavailable'].includes((await late).status ?? (await late)))
      const [still] = await told(second, { ...definition, input: { ...definition.input, line: 3 } })
      assert.match(still, /^1 definition .*src\/lib\.ts/s)
      assert.equal(servers.started.length, 1)
    }
  ),
  languageCase(
    'chats in two worktrees each get their own server and their own code',
    async ({ servers, openAnother }) => {
      const files = { ...FILES, 'src/lib.ts': `\n\n${LIB}` }
      const one = await started(servers, openAnother, { worktree: true })
      const two = await started(servers, openAnother, { worktree: true, files })
      const [[first], [second]] = [await told(one, definition), await told(two, definition)]
      assert.match(first, /\n {2}5:17-22 build/)
      assert.match(second, /\n {2}7:17-22 build/)
      assert.deepEqual(
        servers.started.map(({ root }) => root),
        [one.project, two.project]
      )
    }
  ),
  languageCase(
    'a server that is lost during a question leaves text search, and the next question starts another',
    async ({ servers, openAnother }) => {
      const chat = await started(servers, openAnother)
      await told(chat, definition)
      const hold = servers.hold()
      const asking = told(chat, definition, search)
      await hold.reached
      servers.started[0].kill()
      hold.release()
      const [lost, found] = await asking
      assert.match(lost, /The language server stopped before it answered/)
      assert.match(lost, FALLBACK)
      assert.match(found, /src\/lib\.ts:5:/)
      const [again] = await told(chat, definition)
      assert.match(again, /^1 definition/)
      assert.equal(servers.started.length, 2)
    }
  ),
  languageCase(
    'an answer about a text that was replaced meanwhile never arrives',
    async ({ servers, openAnother }) => {
      const chat = await started(servers, openAnother)
      const file = path.join(chat.project, 'src/app.ts')
      const hold = servers.hold('answers')
      const asking = told(chat, diagnose('src/app.ts'))
      await hold.reached
      assert.equal(servers.asked.at(-1).question.document.contentDigest, versionOf(APP))
      const replacement = `\n${APP}`
      writeFileSync(file, replacement)
      hold.release()
      const [checked] = await asking
      assert.ok(checked.startsWith(`src/app.ts (version ${short(replacement)})`), checked)
      assert.match(checked, /3:14-18 error/)
      assert.equal(readFileSync(file, 'utf8'), replacement)
    }
  ),
  languageCase(
    'turning the module off or stopping the agent ends its questions',
    async ({ servers, openAnother }) => {
      const chat = await started(servers, openAnother)
      const hold = servers.hold()
      const asking = told(chat, definition, search)
      await hold.reached
      await chat.decide('extension', { modules: ['run-summary'], allowUntested: true })
      const [off, found] = await asking
      assert.match(off, /turned off in this chat/)
      assert.match(off, FALLBACK)
      assert.match(found, /src\/lib\.ts:5:/)
      hold.release()
      await chat.send('Anything else?')
      assert.deepEqual(toolsShown(chat), [])

      await chat.decide('extension', ON)
      await told(chat, definition)
      const held = servers.hold()
      const before = (await chat.turns()).length
      const stopped = ask(chat, definition).catch(({ message }) => message)
      await held.reached
      await chat.cancel()
      await stopped
      held.release()
      assert.notEqual((await chat.turns())[before].outcome, 'success')
      const [works] = await told(chat, definition)
      assert.match(works, /^1 definition/)
    }
  ),
  languageCase(
    'a task holds back the code tools it can do without, and the agent or a pin brings them back',
    async ({ servers, openAnother }) => {
      const chat = await started(servers, openAnother, {
        modules: ['language-tools', 'tool-selection']
      })
      await chat.send('Hello')
      const chooses = (args, answer) =>
        chat.send(`/quirky-tools ${args}`, async () =>
          answer.test((await chat.agentData('notice:latest'))?.head ?? '')
        )
      const shown = async () => {
        await chat.send('What is there?')
        return toolsShown(chat).filter((name) => name !== 'quirky_find_tools')
      }
      await chooses('verify', /Held back: .*quirky_symbol, quirky_definition/)
      assert.deepEqual(await shown(), ['quirky_diagnostics'])
      await chooses('pin quirky_symbol', /Pinned: quirky_symbol/)
      assert.deepEqual(await shown(), ['quirky_diagnostics', 'quirky_symbol'])
      const [found] = await told(
        chat,
        call('quirky_find_tools', { query: 'callers of a function' })
      )
      assert.match(found, /from your next step: .*quirky_references/)
      assert.ok((await shown()).includes('quirky_references'))
      await chooses('all', /Tools for: all/)
      assert.deepEqual(await shown(), LANGUAGE_TOOLS)
    }
  ),
  languageCase(
    'a workspace on another computer says so, and one without such code gets no tools',
    async ({ servers, openAnother }) => {
      const remote = await started(servers, openAnother, {}, { remote: true })
      const [refused, checked, found] = await told(
        remote,
        definition,
        diagnose('src/app.ts'),
        search
      )
      assert.match(refused, /on another computer that this Quirky can’t read/)
      assert.match(refused, FALLBACK)
      assert.match(checked, /src\/app\.ts: not checked\. .*on another computer/)
      assert.match(found, /src\/lib\.ts:5:/)

      const files = { 'src/tool.py': FILES['src/tool.py'] }
      const python = await started(servers, openAnother, { files })
      await python.send('Hello')
      assert.deepEqual(toolsShown(python), [])
      assert.equal(servers.started.length, 0)
      // The first such file brings them, from the next message on.
      await told(
        python,
        call('write', { path: 'src/new.ts', content: 'export const a: string = 1\n' })
      )
      const [checkedNew] = await told(python, diagnose())
      assert.match(checkedNew, /New since your edits:\n {2}1:14-15 error TS2322/)
    }
  )
]

/** On a build nobody tested, even for a person who allows those. */
export const untestedLanguageToolsCase = (reportedVersion) => ({
  title: 'the code tools stay off on a Pi-Bolt nobody tested, and the chat says so',
  reportedVersion,
  chat: { reply: callsAsTold, files: FILES },
  async run(chat) {
    await chat.decide('extension', ON)
    await chat.start()
    const [found] = await told(chat, search)
    assert.match(found, /src\/lib\.ts:5:/)
    assert.deepEqual(toolsShown(chat), [])
    const rows = await chat.statusRows()
    assert.ok(
      rows.some((row) => row.startsWith('Code navigation is off because Quirky hasn’t tested')),
      rows.join('\n')
    )
  }
})

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildExtension, eventually, WORKSPACE_IDS } from './harness-bridge-host.mjs'
import { blocks, call } from './told-tool-calls.mjs'

const ON = { modules: ['edit-versions'], allowUntested: true }
const NOTHING_UNSAVED = { texts: [], silentPaths: [], combinedDiffPaths: [] }
/** Stands for what a file holds, which only the chat's own tool rows may show. */
const CANARY = 'contents-canary-7431'
const LINES = 'one\ntwo\nthree\nfour\nfive\n'

const edit = (file, oldText, newText) => call('edit', { path: file, edits: [{ oldText, newText }] })
const write = (file, content) => call('write', { path: file, content })
const shell = (command) => call('bash', { command })
/** `sed -i` takes other arguments on a Mac. */
const swap = (from, to, ...files) => shell(`perl -pi -e s/${from}/${to}/ ${files.join(' ')}`)

/** Plays the steps a message spells out, each one or more calls in one answer. `between` runs in
 *  this process before a step, as a person at an editor would. */
function playsSteps(between = {}) {
  return ({ body }) => {
    const all = blocks(body)
    const at = all.findLastIndex(({ type, text }) => type === 'text' && text.startsWith('steps:'))
    if (at === -1 || all.slice(at + 1).some(({ type, text }) => type === 'text' && text !== 'ok')) {
      return { text: 'done' }
    }
    const steps = JSON.parse(all[at].text.slice('steps:'.length))
    let answered = all.slice(at).filter(({ type }) => type === 'tool_result').length
    let step = 0
    while (step < steps.length && answered >= steps[step].length) {
      answered -= steps[step].length
      step += 1
    }
    between[step]?.()
    return step < steps.length ? { toolCalls: steps[step] } : { text: 'done' }
  }
}
const does = (chat, ...steps) =>
  chat.send(`steps:${JSON.stringify(steps.map((step) => [step].flat()))}`)
const file = (chat, name) => path.join(chat.project, name)
const put = (chat, name, contents) => writeFileSync(file(chat, name), contents)
const holds = (chat, name) => readFileSync(file(chat, name), 'utf8')
const text = (contents) => contents?.toString('utf8') ?? null

/** What the host kept of a turn's edits, the last unless told, once the last of them is judged. */
export async function kept(chat, turn = -1) {
  const { turnId } = (await chat.turns()).at(turn)
  const read = () =>
    Object.fromEntries(
      chat.editVersions.ofTurn(chat.sessionId, turnId).map((each) => [each.path, each])
    )
  let found = read()
  // A row is `no-version` until its call is judged, which can be a moment after the turn.
  for (let wait = 0; wait < 40 && Object.values(found).some(isOpen); wait += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    found = read()
  }
  return found
}
const isOpen = ({ state, reason }) => state === 'review-only' && reason === 'no-version'
export const versionsOf = ({ edits }) =>
  edits.map(({ before, after }) => [text(before), text(after)])
export const standing = (files) =>
  Object.fromEntries(
    Object.entries(files).map(([name, { state, reason }]) => [name, reason ?? state])
  )
const notes = async (chat) =>
  (await chat.statusRows()).filter((row) => row.startsWith('Edit versions: '))

async function started(chat, choice = ON) {
  await chat.decide('extension', choice)
  await chat.start()
}

/** One more extension of the user's: it runs `body` right before a call whose path is `file`, after
 *  Quirky read the file and before Pi does. */
const beforeCall = (name, body) => `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export default (pi) => {
  pi.on('tool_call', async (event, ctx) => {
    if (event.input.path !== '${name}') return
    const file = ctx.cwd + '/${name}'
    ${body}
  })
}
`

async function everyKindOfEdit(chat) {
  put(chat, 'marked.txt', '\uFEFFone\r\ntwo\r\nthree\n')
  await started(chat)
  await does(chat, write('src/new.txt', LINES), edit('src/new.txt', 'two\n', 'TWO\nTWO\n'), [
    edit('src/new.txt', 'four', 'FOUR'),
    edit('marked.txt', 'two\n', 'TWO\nMORE\n'),
    edit('src/new.txt', 'five', 'FIVE'),
    write('other.txt', 'other\n')
  ])
  const files = await kept(chat)
  assert.deepEqual(standing(files), {
    'src/new.txt': 'proven',
    'marked.txt': 'proven',
    'other.txt': 'proven'
  })
  const two = LINES.replace('two', 'TWO\nTWO')
  const four = two.replace('four', 'FOUR')
  assert.deepEqual(versionsOf(files['src/new.txt']), [
    [null, LINES],
    [LINES, two],
    [two, four],
    [four, four.replace('five', 'FIVE')]
  ])
  assert.equal(files['src/new.txt'].othersBetween, false)
  assert.deepEqual(versionsOf(files['marked.txt']), [
    ['\uFEFFone\r\ntwo\r\nthree\n', '\uFEFFone\r\nTWO\r\nMORE\r\nthree\n']
  ])
  assert.deepEqual(versionsOf(files['other.txt']), [[null, 'other\n']])
  // Every call is one the chat has a row for.
  const rows = (await chat.rows()).flatMap(({ body }) =>
    body.kind === 'tool-call' ? [body.callId] : []
  )
  const calls = Object.values(files).flatMap(({ edits }) => edits.map(({ callId }) => callId))
  assert.deepEqual(calls.toSorted(), rows.toSorted())
  assert.deepEqual(await notes(chat), [])

  await does(chat, edit('src/new.txt', 'one', 'ONE'))
  assert.deepEqual(standing(await kept(chat)), { 'src/new.txt': 'proven' })
  assert.equal((await kept(chat, -2))['src/new.txt'].edits.length, 4)
}

export const editVersionsCases = [
  {
    title: 'exact versions are kept of new, repeated and parallel edits in a folder without git',
    chat: { reply: playsSteps() },
    async run(chat) {
      await everyKindOfEdit(chat)
      assert.ok(!existsSync(file(chat, '.git')))
    }
  },
  {
    title: 'the host works out what Pi writes for any mix of line endings, marks and replacements',
    chat: { reply: playsSteps() },
    async run(chat) {
      // The same mixes on every run.
      let seed = 42
      const pick = (from) => {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
        return from[Math.floor((seed / 2_147_483_648) * from.length)]
      }
      const calls = Array.from({ length: 120 }, (_, at) => {
        const words = Array.from({ length: 12 }, (_word, index) => `<${index}>`)
        const ends = words.map(() => pick(['\n', '\r\n', '\r', ' ', '\n\r\n', '\r\r\n']))
        const contents = words.map((word, index) => word + ends[index]).join('')
        put(chat, `mix-${at}.txt`, pick(['', '\uFEFF']) + contents)
        // As a model would: it sees plain line endings, and starts or ends a range anywhere.
        const seen = contents.replace(/\r\n?/g, '\n')
        const edits = [1, 5, 9].slice(0, pick([1, 2, 3])).map((from) => {
          const start = seen.indexOf(`<${from}>`) - pick([0, 1])
          const stop = seen.indexOf(`<${from + pick([1, 2])}>`) + pick([-1, 0, 3])
          const newText = pick(['', 'x', 'x\n', '\nx', 'x\ny\n', '\r\nx', '\n'])
          return { oldText: seen.slice(start, stop), newText }
        })
        return call('edit', { path: `mix-${at}.txt`, edits: pick([edits, edits.toReversed()]) })
      })
      await started(chat)
      await does(chat, calls)
      const files = await kept(chat)
      const doubtful = Object.entries(files).filter(([, { state }]) => state !== 'proven')
      assert.deepEqual(
        doubtful.map(([name, { reason }]) => [name, reason]),
        []
      )
      assert.equal(Object.keys(files).length, 120)
    }
  },
  {
    title: 'exact versions are kept in a git worktree, and a fork or a deleted chat has none',
    chat: { reply: playsSteps(), worktree: true },
    async run(chat) {
      await everyKindOfEdit(chat)
      const count = (table) =>
        chat.database.prepare(`SELECT COUNT(*) AS held FROM ${table}`).get().held
      assert.ok(count('journal_edit_contents') > 0)
      const turnIds = (await chat.turns()).map(({ turnId }) => turnId)
      const fork = await chat.fork('forked-session')
      for (const turnId of turnIds) {
        assert.deepEqual(fork.editVersions.ofTurn(fork.sessionId, turnId), [])
      }
      chat.forget()
      assert.equal(count('journal_edit_versions'), 0)
      assert.equal(count('journal_edit_contents'), 0)
    }
  },
  {
    title:
      'calls that fail, are refused or are stopped leave no version of a file they never changed',
    chat: {
      reply: playsSteps(),
      files: { 'a.txt': LINES, 'refused.txt': LINES, 'stopped.txt': LINES },
      ownExtension: `
import { existsSync } from 'node:fs'
export default (pi) => {
  pi.on('tool_call', async ({ input }, ctx) => {
    if (input.path === 'refused.txt') return { block: true, reason: 'not this one' }
    if (input.path === 'stopped.txt') while (!existsSync(ctx.cwd + '/go')) await new Promise((resolve) => setTimeout(resolve, 20))
  })
}`
    },
    async run(chat) {
      await started(chat)
      await does(
        chat,
        edit('a.txt', 'not there', 'x'),
        edit('refused.txt', 'one', 'ONE'),
        [edit('a.txt', 'one', 'ONE'), edit('a.txt', 'also not there', 'x')],
        edit('missing.txt', 'one', 'ONE'),
        write('a.txt', LINES.replace('one', 'ONE'))
      )
      const files = await kept(chat)
      assert.deepEqual(standing(files), { 'a.txt': 'proven' })
      assert.deepEqual(versionsOf(files['a.txt']), [[LINES, LINES.replace('one', 'ONE')]])

      const before = (await chat.turns()).length
      const stopped = does(chat, [
        edit('a.txt', 'two', 'TWO'),
        edit('stopped.txt', 'one', 'ONE')
      ]).catch(() => 'stopped')
      await eventually('the call that waits', async () =>
        (await chat.rows()).some(
          ({ body }) => body.kind === 'tool-call' && body.input?.path === 'stopped.txt'
        )
      )
      const canceled = chat.cancel()
      // Pi hears of the stop first, and then of the end of the wait.
      await new Promise((resolve) => setTimeout(resolve, 200))
      put(chat, 'go', '')
      await canceled
      await stopped
      const turn = (await chat.turns())[before]
      assert.notEqual(turn.outcome, 'success')
      assert.equal(holds(chat, 'stopped.txt'), LINES)
      const left = await eventually('the stopped turn', async () => {
        const found = await kept(chat)
        return Object.keys(found).join() === 'a.txt' ? found : null
      })
      assert.deepEqual(standing(left), { 'a.txt': 'proven' })
      await does(chat, edit('a.txt', 'three', 'THREE'))
      assert.deepEqual(standing(await kept(chat)), { 'a.txt': 'proven' })
      assert.deepEqual(await notes(chat), [])
    }
  },
  {
    title: 'a save while Pi reads a file makes that path review-only, for an edit and for a write',
    chat: {
      reply: playsSteps(),
      files: { 'a.txt': LINES, 'calm.txt': LINES },
      ownExtension: beforeCall(
        'a.txt',
        `// Another program saves, and is still at work when Pi goes on.
    execFileSync('/bin/sh', ['-c', 'echo saved-by-a-person >> "$0"', file])
    await pause(150)`
      )
    },
    async run(chat) {
      await started(chat)
      await does(chat, edit('a.txt', 'one', 'ONE'), edit('calm.txt', 'one', 'ONE'))
      const edited = await kept(chat)
      assert.deepEqual(standing(edited), { 'a.txt': 'unexplained', 'calm.txt': 'proven' })
      assert.match(holds(chat, 'a.txt'), /^ONE\n.*saved-by-a-person\n$/s)
      assert.deepEqual(await notes(chat), [
        'Edit versions: Not captured: a.txt (changed in another way than the edit asked for).'
      ])

      // Here Pi overwrites the save, so only the watch can have noticed it.
      await does(chat, write('a.txt', 'all new\n'))
      assert.deepEqual(standing(await kept(chat)), { 'a.txt': 'other-writer' })
      assert.equal(holds(chat, 'a.txt'), 'all new\n')

      await does(chat, edit('calm.txt', 'two', 'TWO'))
      assert.deepEqual(standing(await kept(chat)), { 'calm.txt': 'proven' })
      assert.deepEqual(await notes(chat), ['Edit versions: nothing to add now.'])
    }
  },
  {
    title: 'a save in a folder that is made while Pi waits is noticed, though Pi overwrites it',
    chat: {
      reply: playsSteps(),
      ownExtension: `
import { mkdirSync, writeFileSync } from 'node:fs'
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export default (pi) => {
  pi.on('tool_call', async ({ input }, ctx) => {
    if (input.path !== 'src/new.txt') return
    mkdirSync(ctx.cwd + '/src')
    await pause(200)
    writeFileSync(ctx.cwd + '/src/new.txt', 'a person wrote this')
    await pause(500)
  })
}`
    },
    async run(chat) {
      await started(chat)
      await does(chat, write('src/new.txt', 'from pi\n'), write('calm/deep/new.txt', 'from pi\n'))
      assert.deepEqual(standing(await kept(chat)), {
        'src/new.txt': 'other-writer',
        'calm/deep/new.txt': 'proven'
      })
      assert.equal(holds(chat, 'src/new.txt'), 'from pi\n')
      assert.deepEqual(await notes(chat), [
        'Edit versions: Not captured: src/new.txt (something else changed it meanwhile).'
      ])
    }
  },
  {
    title: 'a call whose id was used before has no version, and the earlier one keeps its own',
    chat: { reply: playsSteps(), files: { 'a.txt': LINES } },
    async run(chat) {
      const named = (id, made) => ({ ...made, id })
      await started(chat)
      await does(chat, named('edit:0', edit('a.txt', 'one', 'ONE')))
      assert.deepEqual(standing(await kept(chat)), { 'a.txt': 'proven' })
      await does(
        chat,
        named('edit:0', edit('a.txt', 'two', 'TWO')),
        named('edit:1', edit('a.txt', 'three', 'THREE'))
      )
      await eventually('the call with no version', async () =>
        (await notes(chat)).includes('Edit versions: Not captured: a.txt (a version is missing).')
      )
      assert.deepEqual(standing(await kept(chat)), { 'a.txt': 'no-version' })
      const [before, after] = [LINES, LINES.replace('one', 'ONE')]
      assert.deepEqual(versionsOf((await kept(chat, -2))['a.txt']), [[before, after]])
      assert.equal(holds(chat, 'a.txt'), 'ONE\nTWO\nTHREE\nfour\nfive\n')
    }
  },
  {
    title: 'nothing an editor saves at any moment around forty edits is ever called Pi’s',
    chat: { reply: playsSteps(), files: { 'a.txt': LINES } },
    async run(chat) {
      const target = file(chat, 'a.txt')
      put(chat, 'a.txt', `${Array.from({ length: 40 }, (_, at) => `line ${at};`).join('\n')}\n`)
      await started(chat)
      // Saves the way editors do, over what is there now, in a process of its own.
      const editor = spawn(
        process.execPath,
        [
          '-e',
          `const fs = require('node:fs')
           let saves = 0
           const save = () => {
             const now = fs.readFileSync(process.argv[1], 'utf8')
             if (now.length > 100) fs.writeFileSync(process.argv[1], now + 'person ' + (saves += 1) + '\\n')
             setTimeout(save, Math.random() * 60)
           }
           save()`,
          target
        ],
        { stdio: 'ignore' }
      )
      try {
        await does(
          chat,
          ...Array.from({ length: 40 }, (_, at) => edit('a.txt', `line ${at};`, `pi ${at};`))
        )
      } finally {
        editor.kill('SIGKILL')
      }
      const { turnId } = (await chat.turns()).at(-1)
      await kept(chat)
      const people = (digest) =>
        digest === null
          ? []
          : [
              ...text(
                Buffer.from(
                  chat.database
                    .prepare('SELECT bytes FROM journal_edit_contents WHERE digest=?')
                    .get(digest).bytes
                )
              ).matchAll(/person \d+/g)
            ].map(([found]) => found)
      const rows = chat.database
        .prepare(
          'SELECT state, before_digest, after_digest FROM journal_edit_versions WHERE turn_id=?'
        )
        .all(turnId)
      const proven = rows.filter(({ state }) => state === 'proven')
      for (const row of proven) {
        assert.deepEqual(people(row.before_digest), people(row.after_digest))
      }
      assert.ok(/person \d+/.test(holds(chat, 'a.txt')), 'the editor did save')
      assert.ok(proven.length > 0, 'edits between two saves are still kept')
    }
  },
  {
    title: 'a shell command beside an editor save is never recorded as an edit of Pi',
    chat: {
      files: { 'a.txt': LINES, 'b.txt': LINES }
    },
    async run(_chat, { openAnother }) {
      let chat
      const reply = playsSteps({
        1: () => writeFileSync(file(chat, 'b.txt'), `${holds(chat, 'b.txt')}saved by a person\n`),
        2: () => writeFileSync(file(chat, 'a.txt'), `${holds(chat, 'a.txt')}saved by a person\n`)
      })
      chat = await openAnother({ reply, files: { 'a.txt': LINES, 'b.txt': LINES } })
      await started(chat)
      await does(
        chat,
        edit('a.txt', 'one', 'ONE'),
        [swap('two', 'shell', 'a.txt', 'b.txt'), shell('echo made > c.txt')],
        edit('a.txt', 'three', 'THREE')
      )
      const files = await kept(chat)
      assert.deepEqual(standing(files), { 'a.txt': 'proven' })
      const first = LINES.replace('one', 'ONE')
      const between = `${first.replace('two', 'shell')}saved by a person\n`
      assert.deepEqual(versionsOf(files['a.txt']), [
        [LINES, first],
        [between, between.replace('three', 'THREE')]
      ])
      assert.equal(files['a.txt'].othersBetween, true)
    }
  },
  {
    title: 'a background write that lands late is never recorded as an edit of Pi',
    chat: {
      reply: playsSteps(),
      files: { 'a.txt': LINES, 'b.txt': LINES },
      ownExtension: beforeCall(
        'a.txt',
        `// Lets the command from before write now, and only then lets Pi go on.
    writeFileSync(ctx.cwd + '/go', '')
    while (!readFileSync(file, 'utf8').includes('late')) await pause(5)
    await pause(150)`
      )
    },
    async run(chat, { host }) {
      await started(chat)
      const later = (name, flag) =>
        shell(
          `(while [ ! -e ${flag} ]; do sleep 0.02; done; echo late >> ${name}) >/dev/null 2>&1 &`
        )
      await does(
        chat,
        [later('a.txt', 'go'), later('b.txt', 'after')],
        edit('b.txt', 'one', 'ONE'),
        edit('a.txt', 'one', 'ONE')
      )
      const files = await kept(chat)
      assert.deepEqual(standing(files), { 'a.txt': 'unexplained', 'b.txt': 'proven' })
      // This one lands after the turn: the edit stays Pi's, and the late line doesn't become so.
      put(chat, 'after', '')
      await eventually('the late write', () => holds(chat, 'b.txt').includes('late'))
      const { turnId } = (await chat.turns()).at(-1)
      const replay = await replayOf(host, chat, turnId, 'b.txt')
      assert.equal(replay.state, 'ready')
      assert.equal(replay.mayOverwrite, false)
      assert.deepEqual(versionsOf(replay), [[LINES, LINES.replace('one', 'ONE')]])
    }
  },
  {
    title: 'an edit between a shell command and a user save stays apart, and doubt stops a replay',
    async run(_chat, { host, openAnother }) {
      let chat
      const reply = playsSteps({
        2: () => put(chat, 'a.txt', holds(chat, 'a.txt').replace('five', 'typed by a person'))
      })
      chat = await openAnother({
        reply,
        files: { 'a.txt': LINES, 'b.txt': LINES },
        ownExtension: beforeCall(
          'b.txt',
          `appendFileSync(file, 'saved meanwhile\\n')
    await pause(150)`
        )
      })
      await started(chat)
      await does(
        chat,
        edit('a.txt', 'one', 'ONE'),
        swap('three', 'shell', 'a.txt'),
        edit('a.txt', 'two', 'TWO'),
        edit('b.txt', 'one', 'ONE')
      )
      await kept(chat)
      const { turnId } = (await chat.turns()).at(-1)
      const ask = (name, more) => replayOf(host, chat, turnId, name, more)
      const ready = await ask('a.txt')
      assert.equal(ready.state, 'ready')
      assert.equal(ready.mayOverwrite, false)
      const changes = versionsOf(ready).map(([before, after]) => {
        const old = before.split('\n')
        return after.split('\n').flatMap((line, at) => (line === old[at] ? [] : [[old[at], line]]))
      })
      assert.deepEqual(changes, [[['one', 'ONE']], [['two', 'TWO']]])
      assert.equal(text(ready.current), 'ONE\nTWO\nshell\nfour\ntyped by a person\n')

      const { because, ...uncertain } = await ask('b.txt')
      assert.deepEqual(uncertain, { state: 'prevented', reason: 'uncertain-writer' })
      assert.equal(because, 'unexplained')
      const newer = [{ clientId: 'window-1', path: 'a.txt', text: 'typed, not saved' }]
      const refusal = async (more) => (await ask('a.txt', more)).reason
      assert.equal(await refusal({ unsaved: { ...NOTHING_UNSAVED, texts: newer } }), 'unsaved-text')
      assert.equal(
        await refusal({ unsaved: { ...NOTHING_UNSAVED, silentPaths: ['a.txt'] } }),
        'unsaved-text'
      )
      const folder = path.join(chat.project, '..', 'another')
      mkdirSync(folder)
      writeFileSync(path.join(folder, 'a.txt'), holds(chat, 'a.txt'))
      const id = WORKSPACE_IDS.folder
      assert.equal(await refusal({ workspace: { id, folder } }), 'workspace-changed')
      assert.equal(
        await refusal({ workspace: { id: 'folder:other', folder: chat.project } }),
        'workspace-changed'
      )
      assert.equal((await ask('never-edited.txt')).reason, 'not-captured')
      chat.forget()
      assert.equal(await refusal(), 'not-captured')
    }
  },
  {
    title: 'files Quirky can’t vouch for are named as not captured, and every edit still lands',
    chat: { reply: playsSteps(), files: { 'real.txt': LINES, '.env': 'KEY=one\n' } },
    async run(chat) {
      const outside = path.join(chat.project, '..', 'outside.txt')
      writeFileSync(outside, LINES)
      symlinkSync(outside, file(chat, 'out.txt'))
      symlinkSync('real.txt', file(chat, 'alias.txt'))
      put(chat, 'big.txt', `one\n${`${'x'.repeat(99)}\n`.repeat(55_000)}`)
      put(chat, 'image.bin', Buffer.from([0, 1, 2]))
      await started(chat)
      await does(
        chat,
        edit('out.txt', 'one', 'ONE'),
        edit('big.txt', 'one\n', 'ONE\n'),
        write('image.bin', 'text now\n'),
        edit('.env', 'one', 'two'),
        // Both names are one file, so its two edits belong together.
        edit('alias.txt', 'one', 'ONE'),
        edit('./real.txt', 'two', 'TWO'),
        write(outside, 'by its full path\n')
      )
      const files = await kept(chat)
      assert.deepEqual(standing(files), {
        'out.txt': 'outside-workspace',
        'big.txt': 'too-large',
        'image.bin': 'not-text',
        '.env': 'withheld',
        'real.txt': 'proven'
      })
      assert.equal(files['real.txt'].edits.length, 2)
      assert.equal(files['real.txt'].othersBetween, false)
      assert.deepEqual(await notes(chat), [
        'Edit versions: Not captured: out.txt (outside the workspace), big.txt (too large), image.bin (not a text file) and 1 more.'
      ])
      assert.equal(readFileSync(outside, 'utf8'), 'by its full path\n')
      assert.equal(holds(chat, '.env'), 'KEY=two\n')
      assert.equal(holds(chat, 'image.bin'), 'text now\n')
      assert.ok(holds(chat, 'big.txt').startsWith('ONE\n'))
    }
  },
  {
    title:
      'an edit Quirky could not hold or store still lands, and the chat says it isn’t captured',
    chat: { reply: playsSteps(), files: { 'a.txt': LINES } },
    extension: () =>
      buildExtension(`
import { existsSync } from 'node:fs'
import { harnessExtension } from '@quirky/plugin-sdk/harness-bridge'
import { editVersions } from './edit-versions'
const loses = (name) => existsSync(process.env.PI_CODING_AGENT_DIR + '/lose-' + name)
export default harnessExtension([{
  ...editVersions,
  start: (bridge) => editVersions.start({
    ...bridge,
    request: (name, ...rest) =>
      loses(name) ? Promise.reject(new Error('lost')) : bridge.request(name, ...rest)
  })
}])`),
    async run(chat) {
      await started(chat)
      const missing = 'Edit versions: Not captured: a.txt (a version is missing).'
      chat.writeAgentFile('lose-before')
      await does(chat, edit('a.txt', 'one', 'ONE'))
      await eventually('the missing version', async () => (await notes(chat)).includes(missing))
      assert.deepEqual(standing(await kept(chat)), { 'a.txt': 'no-version' })
      chat.removeAgentFile('lose-before')

      // Without its second message the host reads the file itself, once Pi says the call ended.
      chat.writeAgentFile('lose-after')
      await does(chat, edit('a.txt', 'two', 'TWO'))
      assert.deepEqual(standing(await kept(chat)), { 'a.txt': 'proven' })
      chat.removeAgentFile('lose-after')

      chat.database.exec(
        "CREATE TRIGGER full BEFORE INSERT ON journal_edit_versions BEGIN SELECT RAISE(ABORT, 'full'); END"
      )
      await does(chat, edit('a.txt', 'three', 'THREE'))
      await eventually('the refused store', async () =>
        (await notes(chat)).includes('Edit versions: Not captured: a.txt (couldn’t be stored).')
      )
      assert.deepEqual(await kept(chat), {})
      assert.equal(holds(chat, 'a.txt'), 'ONE\nTWO\nTHREE\nfour\nfive\n')
    }
  },
  {
    title:
      'two hosts with the same chat each read their own disk, and a client is sent no contents',
    chat: { reply: playsSteps(), files: { 'a.txt': `${CANARY}\n` } },
    async run(chat, { openAnother, released }) {
      const other = await openAnother({ files: { 'a.txt': 'elsewhere\n', 'big.bin': '\0' } })
      assert.equal(other.sessionId, chat.sessionId)
      await started(chat)
      await started(other)
      await does(chat, edit('a.txt', CANARY, `${CANARY}-2`), write('big.bin', `${CANARY}\n`))
      await does(other, edit('a.txt', 'elsewhere', 'changed'), write('big.bin', `${CANARY}\n`))
      assert.deepEqual(versionsOf((await kept(chat))['a.txt']), [[`${CANARY}\n`, `${CANARY}-2\n`]])
      assert.deepEqual(versionsOf((await kept(other))['a.txt']), [['elsewhere\n', 'changed\n']])
      assert.deepEqual(standing(await kept(other)), { 'a.txt': 'proven', 'big.bin': 'not-text' })
      for (const each of [chat, other]) {
        const rows = await each.rows()
        // What the client on another computer is sent, read as an older one reads it.
        const read = rows.map((row) => released.AgentJournalRenderItemSchema.parse(row))
        // Pi's own rows of a call hold what the model wrote and the diff, with or without this module.
        const ofCalls = ({ kind, key }) =>
          ['tool-call', 'message'].includes(kind) || key?.startsWith('tool:')
        const beside = read.filter(({ body }) => !ofCalls(body))
        assert.deepEqual(
          beside.filter((row) => JSON.stringify(row).includes(CANARY)),
          []
        )
        assert.ok(!each.log.join('\n').includes(CANARY))
        assert.ok(!JSON.stringify(each.storedEvents()).includes(CANARY))
      }
    }
  }
]

const replayOf = (host, chat, turnId, name, more = {}) =>
  host.replayableEdits(
    chat.editVersions,
    {
      session: chat.sessionId,
      turnId,
      path: name,
      workspace: { id: WORKSPACE_IDS.folder, folder: chat.project },
      unsaved: NOTHING_UNSAVED,
      ...more
    },
    new AbortController().signal
  )

/** It only reads, so a person may allow it on a build nobody tested. */
export const untestedEditVersionsCase = (reportedVersion) => ({
  title: 'edit versions run on a Pi-Bolt nobody tested only when allowed, and the chat says so',
  reportedVersion,
  chat: { reply: playsSteps(), files: { 'a.txt': LINES } },
  async run(chat) {
    await started(chat, { modules: ON.modules })
    await does(chat, edit('a.txt', 'one', 'ONE'))
    assert.deepEqual(await kept(chat), {})
    const says = async (start) =>
      eventually(start, async () => (await chat.statusRows()).some((row) => row.startsWith(start)))
    await says('Edit versions is off because Quirky hasn’t tested')
    await chat.stop()
    await started(chat)
    await does(chat, edit('a.txt', 'two', 'TWO'))
    await says('Edit versions is on, but Quirky hasn’t tested')
    assert.deepEqual(standing(await kept(chat)), { 'a.txt': 'proven' })
  }
})

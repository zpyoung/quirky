import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { FILES as CHECKED_FILES, rowSays } from './check-plan-cases.mjs'
import { loadHost, WORKSPACE_IDS } from './harness-bridge-host.mjs'
import { call, does, edit, playsSteps, swap, write } from './told-tool-calls.mjs'
import { newOperation, openUndoHost } from './turn-undo-host.mjs'

const ON = { modules: ['edit-versions'], allowUntested: true }
const LINES = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n'
const PI_EDITED = LINES.replace('two', 'TWO')

const file = (chat, name) => path.join(chat.project, name)
const put = (chat, name, contents) => {
  mkdirSync(path.dirname(file(chat, name)), { recursive: true })
  writeFileSync(file(chat, name), contents)
}
const holds = (chat, name) =>
  existsSync(file(chat, name)) ? readFileSync(file(chat, name), 'utf8') : null
const leftovers = (chat) =>
  readdirSync(chat.project, { recursive: true }).filter((name) => name.includes('.quirky-revert-'))
const undoRows = async (chat) =>
  (await chat.rows()).flatMap(({ body }) =>
    body.kind === 'status' && /[Uu]nd(o|id)/.test(body.text) ? [body.text] : []
  )

async function opened(host, chat, options) {
  await chat.decide('extension', ON)
  await chat.start()
  return openUndoHost(host, chat, options)
}
const plays = (undo, chat, ...steps) => undo.play(() => does(chat, ...steps))

/** Turns, launches and requests: what an undo must leave alone. */
const conversation = async (chat) => ({
  turns: await chat.turns(),
  launches: chat.launches().length,
  requests: chat.requests().length,
  saved: chat.savedSessions()
})

async function laterEditsStay(chat, { host }) {
  const undo = await opened(host, chat)
  const turnId = await plays(
    undo,
    chat,
    edit('a.txt', 'two', 'TWO'),
    edit('b.txt', 'two', 'TWO'),
    write('new.txt', 'from pi\n')
  )
  assert.deepEqual((await undo.review(turnId)).undo.files, [
    { path: 'a.txt', state: 'proven' },
    { path: 'b.txt', state: 'proven' },
    { path: 'new.txt', state: 'proven' }
  ])
  const edited = PI_EDITED.replace('nine', 'nine, by a person')
  put(chat, 'a.txt', edited)
  const mode = statSync(file(chat, 'b.txt')).mode
  const before = await conversation(chat)

  const shown = await undo.preview(turnId)
  assert.deepEqual(shown.files, [
    { path: 'a.txt', outcome: 'undo', keepsLaterEdits: true },
    { path: 'b.txt', outcome: 'undo' },
    { path: 'new.txt', outcome: 'undo', created: true }
  ])
  assert.equal(holds(chat, 'a.txt'), edited, 'a preview writes nothing')

  const operation = newOperation()
  const [first, second] = await Promise.all([
    undo.press(turnId, shown.previewId, operation),
    undo.press(turnId, shown.previewId)
  ])
  assert.ok(first.ok, JSON.stringify(first))
  assert.deepEqual(first.value, {
    ok: true,
    files: ['a.txt', 'b.txt', 'new.txt'].map((name) => ({ path: name, state: 'undone' }))
  })
  assert.deepEqual(second.value, first.value, 'a second press gets the first answer')
  const undone = LINES.replace('nine', 'nine, by a person')
  const isUndone = () => {
    assert.equal(holds(chat, 'a.txt'), undone)
    assert.equal(holds(chat, 'b.txt'), LINES)
    assert.equal(statSync(file(chat, 'b.txt')).mode, mode)
    assert.equal(holds(chat, 'new.txt'), null)
    assert.deepEqual(leftovers(chat), [])
  }
  isUndone()

  // The person makes Pi's change again by hand: the same request must not take that back too.
  put(chat, 'b.txt', PI_EDITED)
  const again = await undo.press(turnId, shown.previewId, operation)
  assert.ok(again.replayed)
  assert.deepEqual(again.value, first.value)
  assert.deepEqual((await undo.press(turnId, shown.previewId)).value, first.value)
  assert.deepEqual(await undo.preview(turnId), { ok: false, reason: 'gone' })
  assert.equal(holds(chat, 'b.txt'), PI_EDITED)
  put(chat, 'b.txt', LINES)
  isUndone()

  const review = await undo.review(turnId)
  assert.deepEqual(
    review.undo.files.map(({ state }) => state),
    ['undone', 'undone', 'undone']
  )
  assert.deepEqual(await undoRows(chat), [
    "Undid Pi's edits in a.txt, b.txt, new.txt. Pi will be told with your next message."
  ])
  assert.deepEqual(await conversation(chat), before, 'the conversation stays where it was')
  const sent = undo.nextMessage('what next?')
  assert.match(
    sent,
    /undo your edits to these files.*- "a\.txt"\n- "b\.txt"\n- "new\.txt"\n\nwhat next\?$/s
  )
  await does(chat, edit('a.txt', 'three', 'THREE'))
  assert.equal(holds(chat, 'a.txt'), undone.replace('three', 'THREE'))
  return { undo, turnId }
}

const STOPPED =
  "Quirky stopped while it was undoing Pi's edits. Every file is back to how it was, so nothing was undone."
const FOLDER = { reply: playsSteps(), files: { 'a.txt': LINES, 'b.txt': LINES } }

export const turnUndoCases = [
  {
    title:
      'an undo takes back only Pi’s edits, once, in a folder without git, and Pi is told later',
    chat: FOLDER,
    async run(chat, about) {
      const { undo, turnId } = await laterEditsStay(chat, about)
      assert.ok(!existsSync(file(chat, '.git')))
      assert.equal((await undo.review(turnId)).viewOnly, 'not-git')
    }
  },
  {
    title: 'an undo works the same in a git worktree, and never touches git’s own state',
    chat: { reply: playsSteps(), worktree: true, files: FOLDER.files },
    async run(chat, about) {
      const { undo, turnId } = await laterEditsStay(chat, about)
      assert.ok((await undo.cardRow(turnId)).body.fromTree)
    }
  },
  {
    title: 'an undo leaves alone a file edited on the same lines, and a new file changed later',
    chat: FOLDER,
    async run(chat, { host, released }) {
      const undo = await opened(host, chat)
      const turnId = await plays(
        undo,
        chat,
        edit('a.txt', 'two', 'TWO'),
        edit('b.txt', 'two', 'TWO'),
        write('new.txt', 'from pi\n')
      )
      put(chat, 'b.txt', PI_EDITED.replace('TWO', 'two, by a person'))
      put(chat, 'new.txt', 'from pi\nand a person\n')
      const shown = await undo.preview(turnId)
      const alone = [
        { path: 'b.txt', reason: 'overlap' },
        { path: 'new.txt', reason: 'created-changed' }
      ]
      assert.deepEqual(shown.files, [
        { path: 'a.txt', outcome: 'undo' },
        { path: 'b.txt', outcome: 'left-alone', reason: 'overlap' },
        { path: 'new.txt', outcome: 'left-alone', reason: 'created-changed', created: true }
      ])
      const { value } = await undo.press(turnId, shown.previewId)
      assert.deepEqual(value.files, [
        { path: 'a.txt', state: 'undone' },
        ...alone.map((each) => ({ ...each, state: 'left-alone' }))
      ])
      assert.equal(holds(chat, 'a.txt'), LINES)
      assert.equal(holds(chat, 'b.txt'), PI_EDITED.replace('TWO', 'two, by a person'))
      assert.equal(holds(chat, 'new.txt'), 'from pi\nand a person\n')
      assert.deepEqual(await undoRows(chat), [
        "Undid Pi's edits in a.txt. Left alone: b.txt, new.txt. Pi will be told with your next message."
      ])
      const left = await undo.preview(turnId)
      assert.equal(left.previewId, null)
      assert.deepEqual(
        left.files.map(({ path: name }) => name),
        ['b.txt', 'new.txt']
      )
      // A client that knows nothing of Undo reads the same card, with the file it can call reverted.
      const row = released.AgentJournalRenderItemSchema.parse(await undo.cardRow(turnId))
      assert.equal(row.body.kind, 'turn-changes')
      assert.deepEqual(row.body.review.reverted, ['a.txt'])
      for (const each of await chat.rows()) {
        released.AgentJournalRenderItemSchema.parse(each)
      }
    }
  },
  {
    title: 'an undo writes nothing when a file or its unsaved text changed after the preview',
    chat: FOLDER,
    async run(chat, { host }) {
      const undo = await opened(host, chat)
      const turnId = await plays(
        undo,
        chat,
        edit('a.txt', 'two', 'TWO'),
        edit('b.txt', 'two', 'TWO')
      )
      const refusesAfter = async (change) => {
        const shown = await undo.preview(turnId)
        assert.ok(shown.previewId)
        change()
        const now = [holds(chat, 'a.txt'), holds(chat, 'b.txt')]
        const { value } = await undo.press(turnId, shown.previewId)
        assert.deepEqual(value, { ok: false, reason: 'changed' })
        return now
      }
      const saved = PI_EDITED.replace('nine', 'nine, saved')
      const kept = await refusesAfter(() => put(chat, 'b.txt', saved))
      assert.deepEqual([holds(chat, 'a.txt'), holds(chat, 'b.txt')], kept)

      // A save while the windows are asked, which is after the preview was compared.
      await refusesAfter(() => {
        undo.windows.afterAsked = () => put(chat, 'a.txt', `${PI_EDITED}saved late\n`)
      })
      assert.equal(holds(chat, 'a.txt'), `${PI_EDITED}saved late\n`)
      assert.equal(holds(chat, 'b.txt'), saved)

      await refusesAfter(() =>
        undo.windows.texts.push({ clientId: 'one', path: 'a.txt', text: PI_EDITED })
      )
      assert.deepEqual(await undoRows(chat), [])
      assert.equal(undo.nextMessage('hello'), 'hello')
      assert.deepEqual(undo.windows.told, [])

      // What was refused can still be done from a new preview, and unsaved text on other lines stays.
      undo.windows.texts[0].text = `${PI_EDITED}saved late\ntyped\n`
      const shown = await undo.preview(turnId)
      const { value } = await undo.press(turnId, shown.previewId)
      assert.ok(value.ok, JSON.stringify(value))
      assert.equal(holds(chat, 'a.txt'), `${LINES}saved late\n`)
      assert.equal(holds(chat, 'b.txt'), LINES.replace('nine', 'nine, saved'))
      assert.equal(undo.windows.texts[0].text, `${LINES}saved late\ntyped\n`)
      assert.equal(undo.windows.told.length, 2)
    }
  },
  {
    title: 'an undo waits while Loops or a rewind restores the folder, then reads the files again',
    chat: FOLDER,
    async run(chat, { host }) {
      const undo = await opened(host, chat)
      const turnId = await plays(undo, chat, edit('a.txt', 'two', 'TWO'))
      const shown = await undo.preview(turnId)
      const restoring = Promise.withResolvers()
      const mayFinish = Promise.withResolvers()
      const restore = host.workspaceRestoreFence.runRestore(chat.project, async () => {
        restoring.resolve()
        await mayFinish.promise
        put(chat, 'a.txt', 'restored\n')
      })
      await restoring.promise
      const pressed = undo.press(turnId, shown.previewId)
      const waited = await Promise.race([pressed, delay(500, 'still waiting')])
      assert.equal(waited, 'still waiting')
      assert.equal(holds(chat, 'a.txt'), PI_EDITED)

      mayFinish.resolve()
      await restore
      assert.deepEqual((await pressed).value, { ok: false, reason: 'changed' })
      assert.equal(holds(chat, 'a.txt'), 'restored\n')
    }
  },
  {
    title: 'a check that passed on Pi’s edit no longer counts once the edit is undone',
    chat: { reply: playsSteps(), files: CHECKED_FILES },
    async run(chat, { host }) {
      const undo = await opened(host, chat)
      const turnId = await plays(
        undo,
        chat,
        edit('src/retry.js', 'start', 'fixed'),
        write('src/more.js', 'from pi\n')
      )
      await does(chat, call('bash', { command: 'sh check.sh src/retry.js src/more.js' }))
      const says = (tests) =>
        rowSays(chat, { 'check:retry-tests': tests, 'check:rendered': 'runs_in_ci' })
      await says('passed')
      const requests = chat.requests().length

      const one = await undo.preview(turnId, ['src/more.js'])
      assert.ok((await undo.press(turnId, one.previewId)).value.ok)
      await says('input_changed')

      // With all of it undone, nothing in the folder is left to check.
      const rest = await undo.preview(turnId)
      assert.ok((await undo.press(turnId, rest.previewId)).value.ok)
      await rowSays(chat, {})
      assert.equal(chat.requests().length, requests, 'nothing was sent to Pi for it')
    }
  },
  {
    title: 'a turn that only edited files git ignores can be undone too',
    chat: {
      reply: playsSteps(),
      files: { ...FOLDER.files, '.gitignore': 'build/\n' },
      repository: true
    },
    async run(chat, { host, released }) {
      const undo = await opened(host, chat)
      const turnId = await plays(
        undo,
        chat,
        call('write', { path: 'build/out.txt', content: 'from pi\n' })
      )
      const row = await undo.cardRow(turnId)
      assert.deepEqual(row.body.files, [{ path: 'build/out.txt', status: 'modified' }])
      released.AgentJournalRenderItemSchema.parse(row)
      const shown = await undo.preview(turnId)
      assert.deepEqual(shown.files, [{ path: 'build/out.txt', outcome: 'undo', created: true }])
      assert.ok((await undo.press(turnId, shown.previewId)).value.ok)
      assert.equal(holds(chat, 'build/out.txt'), null)
      assert.deepEqual((await undo.review(turnId)).undo.files, [
        { path: 'build/out.txt', state: 'undone' }
      ])
    }
  },
  {
    title: 'only proven files can be undone, and each other one says why',
    chat: {
      reply: playsSteps(),
      files: { ...FOLDER.files, 'shell.txt': LINES, 'mixed.txt': LINES, 'odd.bin': '\0' },
      repository: true
    },
    async run(chat, { host }) {
      const undo = await opened(host, chat)
      const turnId = await plays(
        undo,
        chat,
        edit('mixed.txt', 'two', 'TWO'),
        swap('two', 'shell', 'shell.txt'),
        swap('nine', 'NINE', 'mixed.txt'),
        edit('a.txt', 'two', 'TWO'),
        write('odd.bin', 'text now\n')
      )
      const { files } = (await undo.cardRow(turnId)).body
      assert.deepEqual(files.map(({ path: name }) => name).toSorted(), [
        'a.txt',
        'mixed.txt',
        'odd.bin',
        'shell.txt'
      ])
      assert.deepEqual((await undo.review(turnId)).undo.files, [
        { path: 'mixed.txt', state: 'proven', alsoChanged: true },
        { path: 'a.txt', state: 'proven' },
        { path: 'odd.bin', state: 'unproven', reason: 'not-text' }
      ])
      const shown = await undo.preview(turnId)
      assert.deepEqual(shown.files, [
        { path: 'mixed.txt', outcome: 'undo', keepsLaterEdits: true },
        { path: 'a.txt', outcome: 'undo' },
        { path: 'odd.bin', outcome: 'left-alone', reason: 'not-text' }
      ])
      assert.ok((await undo.press(turnId, shown.previewId)).value.ok)
      assert.equal(holds(chat, 'mixed.txt'), LINES.replace('nine', 'NINE'))
      assert.equal(holds(chat, 'shell.txt'), LINES.replace('two', 'shell'))
      assert.equal(holds(chat, 'odd.bin'), 'text now\n')
    }
  },
  {
    title: 'one file of an older turn can be undone, under the edits of the turns after it',
    chat: FOLDER,
    async run(chat, { host }) {
      const undo = await opened(host, chat)
      const turnId = await plays(
        undo,
        chat,
        edit('a.txt', 'two', 'TWO'),
        edit('b.txt', 'two', 'TWO')
      )
      await plays(undo, chat, edit('a.txt', 'eight', 'EIGHT'))
      const shown = await undo.preview(turnId, ['a.txt'])
      assert.deepEqual(shown.files, [{ path: 'a.txt', outcome: 'undo', keepsLaterEdits: true }])
      assert.ok((await undo.press(turnId, shown.previewId)).value.ok)
      assert.equal(holds(chat, 'a.txt'), LINES.replace('eight', 'EIGHT'))
      assert.equal(holds(chat, 'b.txt'), PI_EDITED)
      assert.deepEqual(
        (await undo.review(turnId)).undo.files.map(({ state }) => state),
        ['undone', 'proven']
      )
    }
  },
  {
    title: 'an undo killed at any step is put back by the next start, and reversed only once',
    chat: {
      reply: playsSteps(),
      files: { ...FOLDER.files, 'crlf.txt': LINES.replaceAll('\n', '\r\n') }
    },
    async run(chat, { host }) {
      const undo = await opened(host, chat)
      const turnId = await plays(
        undo,
        chat,
        edit('a.txt', 'two', 'TWO'),
        edit('crlf.txt', 'two', 'TWO'),
        call('write', { path: 'src/new.txt', content: 'from pi\n' })
      )
      const names = ['a.txt', 'crlf.txt', 'src/new.txt']
      const written = names.map((name) => holds(chat, name))
      const folder = mkdtempSync(path.join(tmpdir(), 'quirky-undo-killed-'))
      try {
        await loadHost(folder)
        const seen = { 'put-back': 0, undone: 0 }
        for (let killAt = 0; ; killAt += 1) {
          names.forEach((name, index) => put(chat, name, written[index]))
          const state = path.join(folder, `state-${killAt}`)
          mkdirSync(state)
          chat.database.exec(`VACUUM INTO '${path.join(state, 'agent-session-journal.db')}'`)
          const ran = spawnSync(
            process.execPath,
            [
              path.join(import.meta.dirname, 'turn-undo-killed.mjs'),
              JSON.stringify({
                bundle: path.join(folder, 'host.cjs'),
                state,
                workspace: { id: WORKSPACE_IDS.folder, folder: chat.project, root: chat.project },
                sessionId: chat.sessionId,
                turnId,
                killAt
              })
            ],
            { encoding: 'utf8' }
          )
          if (ran.signal === null) {
            assert.equal(ran.status, 0, ran.stderr)
            const { steps, result } = JSON.parse(ran.stdout)
            assert.ok(result.ok && steps === killAt, ran.stdout)
            break
          }
          assert.equal(ran.signal, 'SIGKILL')

          const restarted = openUndoHost(host, chat, {
            journalDatabase: host.openTestJournalHostDatabase(state)
          })
          const known = () => restarted.undos.byOperation(chat.sessionId, 'interrupted-operation')
          const wasFinished = known().state === 'undone'
          await restarted.onOpened()
          const now = names.map((name) => holds(chat, name))
          assert.deepEqual(leftovers(chat), [], `after step ${killAt}`)
          assert.equal(known().state, wasFinished ? 'undone' : 'put-back')
          assert.equal(known().told, true)
          if (wasFinished) {
            assert.deepEqual(now, [LINES, LINES.replaceAll('\n', '\r\n'), null])
          } else {
            assert.deepEqual(now, written, `after step ${killAt}`)
            assert.deepEqual(known().failure, { reason: 'interrupted', differs: [] })
            assert.deepEqual(await undoRows(chat), [STOPPED])
          }
          seen[known().state] += 1
        }
        assert.ok(seen['put-back'] > 6 && seen.undone === 1, JSON.stringify(seen))
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }
  }
]

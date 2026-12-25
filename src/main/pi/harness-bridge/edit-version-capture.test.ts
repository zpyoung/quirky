import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { EditTool } from '../../../shared/harness-bridge/edit-versions-contract'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../native-chat/agent-session-journal/journal-host-database-test-support'
import { applyEditOperation, readEditOperation } from './edit-operation'
import { replayableEdits } from './edit-replay'
import { EditVersionCapture } from './edit-version-capture'
import { EditVersions } from './edit-versions'
import { EditedFileReads } from './edited-file-read'
import { HarnessBridgeRecords } from './harness-bridge-records'

const TURN = 'turn-1'
const NOTHING_UNSAVED = { texts: [], silentPaths: [], combinedDiffPaths: [] }

let base: string
let folder: string
let records: HarnessBridgeRecords
let versions: EditVersions
let capture: EditVersionCapture
let missed: string[]
/** What was stored when the chat was told of a missing version. */
let storedWhenTold: unknown[]
let calls = 0

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'edit-capture-')))
  folder = join(base, 'workspace')
  mkdirSync(folder)
  records = new HarnessBridgeRecords(database)
  versions = records.editVersions
  missed = []
  storedWhenTold = []
  capture = newCapture()
})
afterEach(() => {
  capture.stop()
  closeTestJournalHostDatabases()
  rmSync(base, { recursive: true, force: true })
})

const database = () => openTestJournalHostDatabase(join(base, 'state'))
const newCapture = (kept = versions) =>
  new EditVersionCapture(
    { session: 'chat-1', workspace: 'folder-1', folder },
    kept,
    new EditedFileReads(),
    (_turn, path, reason) => {
      missed.push(`${path}: ${reason}`)
      storedWhenTold.push(...standing())
    }
  )
const at = (name: string) => join(folder, name)

type Args = { path: string } & ({ content: string } | { oldText: string; newText: string })

/** One call the way Pi and its extension report it; each step is awaited as Pi awaits it. */
function call(args: Args, id = `call-${(calls += 1)}`, turn = TURN) {
  const tool: EditTool = 'content' in args ? 'write' : 'edit'
  const report = (phase: 'start' | 'end', isError = false) =>
    capture.reported({ toolCallId: id, toolName: tool, args, phase, isError }, turn)
  return {
    report,
    id,
    async begin() {
      report('start')
      return capture.before(
        { callId: id, tool, path: args.path },
        turn,
        new AbortController().signal
      )
    },
    /** What Pi's own tool does. */
    run() {
      const file = at(args.path)
      const operation = readEditOperation(tool, args)
      const before = existsSync(file) ? readFileSync(file) : null
      const after = operation && applyEditOperation(operation, before)
      if (after) {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, after)
      }
    },
    async end({ held = true, isError = false } = {}) {
      if (!isError) {
        await capture.after(id, held)
      }
      report('end', isError)
    }
  }
}
async function does(args: Args, meanwhile = () => {}) {
  const each = call(args)
  await each.begin()
  meanwhile()
  each.run()
  await each.end()
}
/** Long enough for the system to tell of what happened before. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 300))
const standing = (turn = TURN) =>
  versions
    .ofTurn('chat-1', turn)
    .map((file) => [file.path, file.state === 'review-only' ? file.reason : file.state])
    .toSorted()
const settled = (expected: unknown[]) =>
  vi.waitFor(() => expect(standing()).toEqual(expected), { timeout: 5_000 })

it('proves a new file and each later edit of it', async () => {
  await does({ path: 'a.txt', content: 'one\ntwo\n' })
  await does({ path: 'a.txt', oldText: 'one', newText: '1' })
  await settled([['a.txt', 'proven']])
  expect(versions.ofTurn('chat-1', TURN)).toMatchObject([
    {
      othersBetween: false,
      edits: [
        { before: null, after: Buffer.from('one\ntwo\n') },
        { before: Buffer.from('one\ntwo\n'), after: Buffer.from('1\ntwo\n') }
      ]
    }
  ])
  expect(missed).toEqual([])
})

it('explains overlapping calls on one file together, and leaves another file out of it', async () => {
  writeFileSync(at('a.txt'), 'one two')
  writeFileSync(at('b.txt'), 'one two')
  const first = call({ path: 'a.txt', oldText: 'one', newText: '1' })
  const second = call({ path: 'a.txt', oldText: 'two', newText: '2' })
  const other = call({ path: 'b.txt', oldText: 'one', newText: '1' })
  await Promise.all([first.begin(), second.begin(), other.begin()])
  second.run()
  await pause()
  first.run()
  other.run()
  appendFileSync(at('b.txt'), ' and a person')
  await Promise.all([first.end(), second.end(), other.end()])
  await settled([
    ['a.txt', 'proven'],
    ['b.txt', 'unexplained']
  ])
  const saved = versions.ofTurn('chat-1', TURN).find(({ path }) => path === 'a.txt')
  expect(saved).toMatchObject({
    edits: [
      { callId: second.id, after: Buffer.from('one 2') },
      { callId: first.id, after: Buffer.from('1 2') }
    ]
  })
  expect(missed).toEqual(['b.txt: unexplained'])
})

it('keeps nothing of a call that failed, unless it changed the file in a way nobody asked for', async () => {
  writeFileSync(at('a.txt'), 'one')
  writeFileSync(at('b.txt'), 'one')
  const refused = call({ path: 'a.txt', oldText: 'one', newText: '1' })
  await refused.begin()
  await refused.end({ isError: true })
  const stopped = call({ path: 'b.txt', oldText: 'one', newText: '1' })
  await stopped.begin()
  writeFileSync(at('b.txt'), 'someone else')
  await stopped.end({ isError: true })
  await settled([['b.txt', 'unexplained']])
})

it('has a missing version for a call it was told of too late, or never', async () => {
  writeFileSync(at('a.txt'), 'one')
  writeFileSync(at('b.txt'), 'one')
  const late = call({ path: 'a.txt', oldText: 'one', newText: '1' })
  await late.begin()
  late.run()
  await late.end({ held: false })
  const unheld = call({ path: 'b.txt', oldText: 'one', newText: '1' })
  unheld.report('start')
  unheld.report('end')
  await settled([
    ['a.txt', 'no-version'],
    ['b.txt', 'no-version']
  ])
  await vi.waitFor(() =>
    expect(missed.toSorted()).toEqual(['a.txt: no-version', 'b.txt: no-version'])
  )
  expect(storedWhenTold).toContainEqual(['b.txt', 'no-version'])
})

it('has a missing version for a failed call it never held only if the file changed', async () => {
  await does({ path: 'a.txt', content: 'one' })
  await does({ path: 'b.txt', content: 'one' })
  await settled([
    ['a.txt', 'proven'],
    ['b.txt', 'proven']
  ])
  for (const path of ['a.txt', 'b.txt']) {
    const failed = call({ path, content: 'two' })
    failed.report('start')
    if (path === 'b.txt') {
      failed.run()
    }
    failed.report('end', true)
  }
  await settled([
    ['a.txt', 'proven'],
    ['b.txt', 'no-version']
  ])
  expect(missed).toEqual(['b.txt: no-version'])
})

it('doubts every file of a call whose id was used before', async () => {
  const later = 'turn-2'
  for (const [turn, content] of [
    [TURN, 'one'],
    [later, 'two']
  ] as const) {
    const each = call({ path: 'a.txt', content }, 'edit:0', turn)
    await each.begin()
    each.run()
    await each.end()
    await vi.waitFor(() => expect(standing(turn)).toHaveLength(1))
    await vi.waitFor(() => expect(standing()).toEqual([['a.txt', 'proven']]))
  }
  const last = call({ path: 'a.txt', content: 'three' }, 'edit:1', later)
  await last.begin()
  last.run()
  await last.end()
  await vi.waitFor(() => expect(versions.ofTurn('chat-1', later)).toHaveLength(1))
  expect(standing(later)).toEqual([['a.txt', 'no-version']])
  expect(standing()).toEqual([['a.txt', 'proven']])
  expect(missed).toEqual(['a.txt: no-version'])
})

it('keeps nothing of an edit it judges after its chat was deleted', async () => {
  writeFileSync(at('a.txt'), 'one')
  const edit = call({ path: 'a.txt', oldText: 'one', newText: '1' })
  await edit.begin()
  edit.run()
  await capture.after(edit.id, true)
  capture.stop()
  records.forget('chat-1')
  const judged = vi.spyOn(versions, 'proven')
  // Pi's last word lets the edit be judged.
  edit.report('end')
  await vi.waitFor(() => expect(judged).toHaveReturnedWith(false))
  for (const table of ['journal_edit_versions', 'journal_edit_contents']) {
    expect(database().db.prepare(`SELECT COUNT(*) AS held FROM ${table}`).get()?.held).toBe(0)
  }
  expect(missed).toEqual([])
})

it('notices a save in a folder that wasn’t there when the call began', async () => {
  const quiet = call({ path: 'quiet/deep/new.txt', content: 'from pi' })
  const shared = call({ path: 'src/deep/new.txt', content: 'from pi' })
  await quiet.begin()
  await shared.begin()
  mkdirSync(at('src/deep'), { recursive: true })
  await pause()
  writeFileSync(at('src/deep/new.txt'), 'from a person')
  await pause()
  quiet.run()
  shared.run()
  await quiet.end()
  await shared.end()
  await settled([
    ['quiet/deep/new.txt', 'proven'],
    ['src/deep/new.txt', 'other-writer']
  ])
})

it('follows links and the letter case of the disk to the one file that is there', async () => {
  writeFileSync(at('real.txt'), 'one two')
  symlinkSync('real.txt', at('alias.txt'))
  const outside = join(base, 'outside.txt')
  writeFileSync(outside, 'one')
  symlinkSync(outside, at('out.txt'))
  await does({ path: 'real.txt', oldText: 'one', newText: '1' })
  await does({ path: 'alias.txt', oldText: 'two', newText: '2' })
  await does({ path: 'out.txt', oldText: 'one', newText: '1' })
  const both = [
    ['out.txt', 'outside-workspace'],
    ['real.txt', 'proven']
  ]
  await settled(both)

  const isCaseInsensitive = existsSync(at('REAL.TXT'))
  await does({ path: 'REAL.TXT', content: 'all new' })
  await settled(isCaseInsensitive ? both : [['REAL.TXT', 'proven'], ...both])
})

it('saves nothing of what Git keeps for itself, in a nested repository either', async () => {
  const configs = ['.git/config', 'app/.GIT/config']
  for (const path of configs) {
    mkdirSync(dirname(at(path)), { recursive: true })
    writeFileSync(at(path), 'url = https://token@example.com/one')
    await does({ path, oldText: 'one', newText: 'two' })
  }
  await settled(configs.map((path) => [path, 'withheld']))
  const { held } = database()
    .db.prepare('SELECT COUNT(*) AS held FROM journal_edit_contents')
    .get()!
  expect(held).toBe(0)
})

it('doesn’t vouch for a link that points elsewhere once the call has run', async () => {
  writeFileSync(at('a.txt'), 'one')
  writeFileSync(at('b.txt'), 'one')
  symlinkSync('a.txt', at('link.txt'))
  const edit = call({ path: 'link.txt', oldText: 'one', newText: '1' })
  await edit.begin()
  edit.run()
  rmSync(at('link.txt'))
  symlinkSync('b.txt', at('link.txt'))
  await edit.end()
  expect(readFileSync(at('a.txt'), 'utf8')).toBe('1')
  await settled([['a.txt', 'unexplained']])
})

it('answers instead of failing when the versions can’t be stored', async () => {
  capture = newCapture(
    new EditVersions(() => {
      throw new Error('the disk is full')
    })
  )
  writeFileSync(at('a.txt'), 'one')
  const edit = call({ path: 'a.txt', oldText: 'one', newText: '1' })
  await expect(edit.begin()).resolves.toBe(false)
  edit.run()
  await expect(edit.end()).resolves.toBeUndefined()
  await vi.waitFor(() => expect(missed).toEqual(['a.txt: not-stored']))
})

it('lets only exact, current evidence be replayed', async () => {
  writeFileSync(at('a.txt'), 'one two')
  writeFileSync(at('b.txt'), 'one')
  await does({ path: 'a.txt', oldText: 'one', newText: '1' })
  await does({ path: 'b.txt', oldText: 'one', newText: '1' }, () =>
    appendFileSync(at('b.txt'), ' and a person')
  )
  await settled([
    ['a.txt', 'proven'],
    ['b.txt', 'unexplained']
  ])
  const ask = (path: string, more: Partial<Parameters<typeof replayableEdits>[1]> = {}) =>
    replayableEdits(
      versions,
      {
        session: 'chat-1',
        turnId: TURN,
        path,
        workspace: { id: 'folder-1', folder },
        unsaved: NOTHING_UNSAVED,
        ...more
      },
      new AbortController().signal
    )
  await expect(ask('a.txt')).resolves.toMatchObject({ state: 'ready', mayOverwrite: true })
  await expect(ask('b.txt')).resolves.toEqual({
    state: 'prevented',
    reason: 'uncertain-writer',
    because: 'unexplained'
  })
  await expect(ask('c.txt')).resolves.toEqual({ state: 'prevented', reason: 'not-captured' })
  const text = { clientId: 'phone', path: 'a.txt', text: 'typed' }
  await expect(ask('a.txt', { unsaved: { ...NOTHING_UNSAVED, texts: [text] } })).resolves.toEqual({
    state: 'prevented',
    reason: 'unsaved-text'
  })

  appendFileSync(at('a.txt'), ' and a person')
  await expect(ask('a.txt')).resolves.toMatchObject({
    state: 'ready',
    mayOverwrite: false,
    current: Buffer.from('1 two and a person')
  })

  // Another folder now stands where the chat's workspace was.
  mkdirSync(join(base, 'other'))
  rmSync(folder, { recursive: true })
  symlinkSync(join(base, 'other'), folder)
  writeFileSync(at('a.txt'), '1 two')
  await expect(ask('a.txt')).resolves.toEqual({ state: 'prevented', reason: 'workspace-changed' })
})

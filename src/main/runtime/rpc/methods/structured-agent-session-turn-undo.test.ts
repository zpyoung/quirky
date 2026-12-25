// `agentSession.turnUndoPreview` and `agentSession.turnUndo` against the real host, journal, saved
// versions and files, with the agent adapter and the open windows the doubles. The folder has no git.

import { existsSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session-journal-types'
import { agentJournalTurnBody } from '../../../../shared/agent-session-turn-record'
import type { UnsavedTextGateway } from '../../../../shared/turn-changes-review'
import { TurnUndoPreviewSchema } from '../../../../shared/turn-undo'
import { closeTestJournalHostDatabases } from '../../../native-chat/agent-session-journal/journal-host-database-test-support'
import { turnChangesIdentity } from '../../../native-chat/agent-session-timeline/turn-changes-item'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD
} from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { workspaceRestoreFence } from '../../../native-chat/checkpoints/workspace-restore-fence'
import { sha256OfBackup } from '../../../native-chat/turn-review/revert/backed-up-changes'
import { TurnUndoRecords } from '../../../native-chat/turn-review/undo/turn-undo-records'
import { EditVersions } from '../../../pi/harness-bridge/edit-versions'
import { sourceRootIdentity } from '../../../plugins/plugin-source-capture'
import { STRUCTURED_AGENT_SESSION_TURN_UNDO_METHODS } from './structured-agent-session-turn-undo'
import { openTurnFilesChat } from './turn-files-chat.test-support'

const PREVIEW = 'agentSession.turnUndoPreview'
const UNDO = 'agentSession.turnUndo'
const temps: string[] = []
let host: StructuredAgentSessionHost | null = null

afterEach(async () => {
  vi.restoreAllMocks()
  await host?.flushAllStreamedEvents()
  host = null
  setStructuredAgentSessionHost(null)
  closeTestJournalHostDatabases()
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function temp(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  temps.push(dir)
  return dir
}

type Collected = Pick<
  Awaited<ReturnType<UnsavedTextGateway['collect']>>,
  'texts' | 'silentPaths' | 'combinedDiffPaths'
>

/** A chat whose turn `t1` made these edits. Null is a file Pi created. */
async function chatWithEdits(
  edits: Record<string, { before: string | null; after: string }>,
  options: { gateway?: boolean } = {}
) {
  const folder = await temp('quirky-turn-undo-folder-')
  const write = (name: string, text: string) => writeFile(join(folder, name), text)
  const read = (name: string) => readFile(join(folder, name), 'utf8')
  const windows: { unsaved: Collected } = {
    unsaved: { texts: [], silentPaths: [], combinedDiffPaths: [] }
  }
  const release = vi.fn<Awaited<ReturnType<UnsavedTextGateway['collect']>>['release']>(
    async () => undefined
  )
  const chat = await openTurnFilesChat({
    folder,
    state: await temp('quirky-turn-undo-state-'),
    ...(options.gateway === false
      ? {}
      : { unsavedText: { collect: async () => ({ ...windows.unsaved, release }) } }),
    methods: STRUCTURED_AGENT_SESSION_TURN_UNDO_METHODS
  })
  host = chat.host
  setStructuredAgentSessionHost(host)
  const versions = new EditVersions(() => chat.database)
  const workspace = { id: 'workspace-1', root: await sourceRootIdentity(folder) }
  for (const [path, { before, after }] of Object.entries(edits)) {
    await write(path, after)
    const row = versions.started(HOST_TEST_SESSION, {
      callId: `call-${path}`,
      turnId: 't1',
      tool: before === null ? 'write' : 'edit',
      workspace,
      path
    })
    versions.proven(HOST_TEST_SESSION, [
      { row, before: before === null ? null : Buffer.from(before), after: Buffer.from(after) }
    ])
  }
  const paths = Object.keys(edits)
  await chat.journal.appendItem(
    turnChangesIdentity('t1'),
    {
      kind: 'turn-changes',
      turnId: 't1',
      source: 'edit-tools',
      files: paths.map((path) => ({
        path,
        status: edits[path]?.before === null ? 'added' : 'modified'
      })),
      review: {
        commandRan: false,
        otherWriters: [],
        reverted: [],
        undo: { files: paths.map((path) => ({ path, state: 'proven' })) }
      }
    },
    { fence: chat.fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const review = () => {
    const card = chat.journal.itemBody(agentJournalItemKey(turnChangesIdentity('t1')))
    return card?.kind === 'turn-changes' ? card.review : undefined
  }
  const preview = async (only?: string[]) =>
    TurnUndoPreviewSchema.parse(
      await chat.call(PREVIEW, {
        sessionId: HOST_TEST_SESSION,
        turnId: 't1',
        ...(only ? { paths: only } : {})
      })
    )
  /** What a press of the confirmation sends; sending it again is a retry. */
  const press = async () => {
    const shown = await preview()
    if (!shown.ok || shown.previewId === null) {
      throw new Error('nothing to undo')
    }
    return chat.mutation(UNDO, { turnId: 't1', previewId: shown.previewId })
  }
  const undo = (request: unknown) => chat.call(UNDO, request)
  return { ...chat, folder, write, read, windows, release, review, preview, press, undo }
}

const THREE = { before: 'one\ntwo\nthree\nfour\nfive\n', after: 'one\nTWO\nthree\nfour\nfive\n' }

describe('agentSession.turnUndo', () => {
  it('takes back Pi’s lines, keeps another writer’s, and tells the chat without starting a turn', async () => {
    const subject = await chatWithEdits({ 'a.txt': THREE })
    await subject.write('a.txt', 'one\nTWO\nthree\nfour\nFIVE by someone else\n')

    expect(await subject.preview()).toMatchObject({
      ok: true,
      files: [{ path: 'a.txt', outcome: 'undo', keepsLaterEdits: true }]
    })
    const result = await subject.undo(await subject.press())

    expect(result).toMatchObject({
      ok: true,
      value: { ok: true, files: [{ path: 'a.txt', state: 'undone' }] }
    })
    expect(await subject.read('a.txt')).toBe('one\ntwo\nthree\nfour\nFIVE by someone else\n')
    expect(subject.review()?.undo?.files).toEqual([{ path: 'a.txt', state: 'undone' }])
    expect(subject.statusRows()).toEqual([
      "Undid Pi's edits in a.txt. Pi will be told with your next message."
    ])
    expect(subject.dispatch).not.toHaveBeenCalled()
    const sent = await subject.send('carry on')
    expect(sent).toContain('- "a.txt"')
    expect(sent.endsWith('carry on')).toBe(true)
  })

  it('leaves alone a conflicting file and a created one that changed later, and undoes the rest', async () => {
    const subject = await chatWithEdits({
      'a.txt': THREE,
      'conflict.txt': THREE,
      'created.txt': { before: null, after: 'made by Pi\n' },
      'gone.txt': { before: null, after: 'also made by Pi\n' }
    })
    await subject.write('conflict.txt', 'one\nmine\nthree\nfour\nfive\n')
    await subject.write('created.txt', 'made by Pi\nand kept by me\n')

    await subject.undo(await subject.press())

    expect(await subject.read('a.txt')).toBe(THREE.before)
    expect(await subject.read('conflict.txt')).toBe('one\nmine\nthree\nfour\nfive\n')
    expect(await subject.read('created.txt')).toBe('made by Pi\nand kept by me\n')
    expect(existsSync(join(subject.folder, 'gone.txt'))).toBe(false)
    expect(subject.review()?.undo?.files).toEqual([
      { path: 'a.txt', state: 'undone' },
      { path: 'conflict.txt', state: 'left-alone', reason: 'overlap' },
      { path: 'created.txt', state: 'left-alone', reason: 'created-changed' },
      { path: 'gone.txt', state: 'undone' }
    ])
  })

  it('writes nothing when a file was saved after the preview, and works from a new one', async () => {
    const subject = await chatWithEdits({ 'a.txt': THREE, 'b.txt': THREE })
    const stale = await subject.press()
    const saved = 'one\nTWO\nthree\nfour\nsaved meanwhile\n'
    await subject.write('b.txt', saved)

    expect(await subject.undo(stale)).toMatchObject({
      ok: true,
      value: { ok: false, reason: 'changed' }
    })
    expect(await subject.read('a.txt')).toBe(THREE.after)
    expect(await subject.read('b.txt')).toBe(saved)
    expect(subject.owedNote()).toBeNull()

    await subject.undo(await subject.press())
    expect(await subject.read('a.txt')).toBe(THREE.before)
    expect(await subject.read('b.txt')).toBe('one\ntwo\nthree\nfour\nsaved meanwhile\n')
  })

  it('refuses when a window’s unsaved text changed after the preview', async () => {
    const subject = await chatWithEdits({ 'a.txt': THREE })
    const stale = await subject.press()
    subject.windows.unsaved.texts = [
      { clientId: 'window', path: 'a.txt', text: `${THREE.after}typed\n` }
    ]

    expect(await subject.undo(stale)).toMatchObject({ value: { ok: false, reason: 'changed' } })
    expect(await subject.read('a.txt')).toBe(THREE.after)

    expect(await subject.undo(await subject.press())).toMatchObject({ value: { ok: true } })
    expect(subject.release).toHaveBeenLastCalledWith(
      [
        {
          clientId: 'window',
          path: 'a.txt',
          expected: `${THREE.after}typed\n`,
          text: `${THREE.before}typed\n`
        }
      ],
      [expect.objectContaining({ path: 'a.txt' })]
    )
  })

  it('leaves alone a file with unsaved text on the same lines', async () => {
    const subject = await chatWithEdits({ 'a.txt': THREE })
    subject.windows.unsaved.texts = [
      { clientId: 'window', path: 'a.txt', text: 'one\nTWO, typed\nthree\nfour\nfive\n' }
    ]

    expect(await subject.preview()).toMatchObject({
      ok: true,
      previewId: null,
      files: [{ path: 'a.txt', outcome: 'left-alone', reason: 'unsaved-overlap' }]
    })
  })

  it('answers a request sent twice the same way and reverses once', async () => {
    const subject = await chatWithEdits({ 'a.txt': THREE })
    const request = await subject.press()
    const first = await subject.undo(request)
    await subject.write('a.txt', THREE.after)

    const again = await subject.undo(request)

    expect(again).toMatchObject({ ok: true, replayed: true, value: { ok: true } })
    expect(again).toHaveProperty('value.files', [{ path: 'a.txt', state: 'undone' }])
    expect(first).toHaveProperty('value.files', [{ path: 'a.txt', state: 'undone' }])
    expect(await subject.read('a.txt')).toBe(THREE.after)
    expect(subject.statusRows()).toHaveLength(1)
    expect(await subject.preview()).toEqual({ ok: false, reason: 'gone' })
  })

  it('undoes one file and still offers the other', async () => {
    const subject = await chatWithEdits({ 'a.txt': THREE, 'b.txt': THREE })
    const shown = await subject.preview(['b.txt'])
    await subject.undo(
      subject.mutation(UNDO, { turnId: 't1', previewId: shown.ok ? shown.previewId : null })
    )

    expect(await subject.read('a.txt')).toBe(THREE.after)
    expect(await subject.read('b.txt')).toBe(THREE.before)
    expect(await subject.preview()).toMatchObject({ ok: true, files: [{ path: 'a.txt' }] })
  })

  it('is busy while the chat works, for a preview and for one shown before', async () => {
    const subject = await chatWithEdits({ 'a.txt': THREE })
    const request = await subject.press()
    await subject.journal.appendItem(
      { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'running', ordinal: 0 },
      agentJournalTurnBody({
        turnId: 'running',
        state: 'running',
        userItemId: agentJournalSubmissionKey('message'),
        startedAt: HOST_TEST_NOW
      }),
      { fence: subject.fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )

    expect(await subject.preview()).toEqual({ ok: false, reason: 'busy' })
    expect(await subject.undo(request)).toMatchObject({ value: { ok: false, reason: 'busy' } })
    expect(await subject.read('a.txt')).toBe(THREE.after)
  })

  it('waits for another restore of the folder, then writes nothing over what that left', async () => {
    const subject = await chatWithEdits({ 'a.txt': THREE })
    const request = await subject.press()
    const started = Promise.withResolvers<void>()
    const mayFinish = Promise.withResolvers<void>()
    const runRestore = vi.spyOn(workspaceRestoreFence, 'runRestore')
    const restoring = workspaceRestoreFence.runRestore(subject.folder, async () => {
      started.resolve()
      await mayFinish.promise
      await subject.write('a.txt', 'restored\n')
    })
    await started.promise
    const undoing = subject.undo(request)
    await vi.waitFor(() => expect(runRestore).toHaveBeenCalledTimes(2), { timeout: 10_000 })
    expect(await subject.read('a.txt')).toBe(THREE.after)

    mayFinish.resolve()
    await restoring

    expect(await undoing).toMatchObject({ value: { ok: false, reason: 'changed' } })
    expect(await subject.read('a.txt')).toBe('restored\n')
  })

  it('puts back an undo the last exit cut short as the host starts, and the chat says so', async () => {
    const subject = await chatWithEdits({ 'a.txt': THREE, 'b.txt': THREE })
    const [held, wrote] = [Buffer.from(THREE.after), Buffer.from(THREE.before)]
    const side = (bytes: Buffer) => ({ sha256: sha256OfBackup(bytes), mode: 0o644 })
    new TurnUndoRecords(() => subject.database).begin(
      {
        sessionId: HOST_TEST_SESSION,
        operationId: 'cut-short',
        previewId: 'preview',
        turnId: 't1',
        folder: subject.folder,
        changes: ['a.txt', 'b.txt'].map((path) => ({
          path,
          before: side(held),
          after: side(wrote)
        })),
        files: ['a.txt', 'b.txt'].map((path) => ({ path, state: 'undone' }))
      },
      new Map([[sha256OfBackup(held), held]])
    )
    await subject.write('a.txt', THREE.before)

    host = await subject.restart()
    await vi.waitFor(async () => expect(await subject.read('a.txt')).toBe(THREE.after), {
      timeout: 10_000
    })
    expect(await subject.read('b.txt')).toBe(THREE.after)

    const journal = await host.conversationJournal(HOST_TEST_SESSION)
    await vi.waitFor(() =>
      expect(subject.statusRows(journal)).toEqual([
        "Quirky stopped while it was undoing Pi's edits. Every file is back to how it was, so nothing was undone."
      ])
    )
  })

  it('offers nothing where no window can be asked, or for a turn without a card', async () => {
    const subject = await chatWithEdits({ 'a.txt': THREE }, { gateway: false })

    expect(await subject.preview()).toEqual({ ok: false, reason: 'unavailable' })
    expect(await subject.call(PREVIEW, { sessionId: HOST_TEST_SESSION, turnId: 'other' })).toEqual({
      ok: false,
      reason: 'gone'
    })
  })
})

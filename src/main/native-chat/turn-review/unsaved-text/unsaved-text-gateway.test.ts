import { execFileSync } from 'node:child_process'
import { constants } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDiskBaselineSignature } from '../../../../shared/disk-baseline-signature'
import {
  UNSAVED_TEXT_CHUNK_UNITS,
  UNSAVED_TEXT_MAX_ENTRIES,
  UNSAVED_TEXT_MAX_FILE_BYTES,
  UnsavedTextEventSchema,
  chunkUnsavedText,
  type UnsavedTextAnswerResult,
  type UnsavedTextEvent,
  type UnsavedTextOpenFilesResult
} from '../../../../shared/unsaved-text/unsaved-text-protocol'
import type { QuirkyRuntimeService } from '../../../runtime/quirky-runtime'
import { RpcDispatcher } from '../../../runtime/rpc/dispatcher'
import { WORKSPACE_CLEANUP_METHODS } from '../../../runtime/rpc/methods/workspace-cleanup'
import { RuntimeSubscriptionRegistry } from '../../../runtime/runtime-subscription-registry'
import { writeLocalTextFileWithDiskPrecondition } from '../../../ipc/filesystem/local-disk-write-precondition'
import { signFileVersion } from './file-version-signature'
import { createUnsavedTextGateway } from './unsaved-text-gateway'
import { UNSAVED_TEXT_METHODS } from './unsaved-text-rpc-methods'

const WORKSPACE = 'repo::/ws'

/** A path ending this way never finishes resolving, as on a mount that stopped answering. */
const stuck = vi.hoisted(() => ({
  suffix: null as string | null,
  /** A path ending this way resolves only after a delay. */
  slow: null as { suffix: string; ms: number } | null
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    realpath: async (path: string) => {
      if (stuck.suffix && path.endsWith(stuck.suffix)) {
        return new Promise(() => {})
      }
      if (stuck.slow && path.endsWith(stuck.slow.suffix)) {
        const { ms } = stuck.slow
        await new Promise((resolve) => setTimeout(resolve, ms))
      }
      return actual.realpath(path)
    }
  }
})

/** What a revert that turned one text into another tells the gateway. */
const revertWrite = (path: string, before: string, after: string) => ({
  path,
  before: signFileVersion(Buffer.from(before)),
  after: signFileVersion(Buffer.from(after))
})

type Identity = { connectionId: string; reporterId: string; pairedDeviceId?: string }

type WindowOptions = Partial<Identity> & {
  /** The workspace its unsaved files are open in. */
  workspaceId?: string
  /** The window's spelling of each unsaved file, and its buffer. */
  unsaved?: Record<string, string>
  /** `older` never subscribes; `mute` subscribes and never answers. */
  behaves?: 'answers' | 'mute' | 'older'
}

let root: string
let outside: string
let runtime: QuirkyRuntimeService
let subscriptions: RuntimeSubscriptionRegistry
let dispatcher: RpcDispatcher
let windowCount = 0

function fakeRuntime(registry: RuntimeSubscriptionRegistry): QuirkyRuntimeService {
  const fake = {
    getRuntimeId: () => 'runtime-under-test',
    registerSubscriptionCleanup: registry.register.bind(registry),
    cleanupSubscription: registry.cleanup.bind(registry)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the two methods under test reach only these three members.
  return fake as unknown as QuirkyRuntimeService
}

function parseResult<T>(response: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher's success envelope carries the handler's return value.
  const envelope = response as { ok: boolean; result: T; error?: { message: string } }
  if (!envelope.ok) {
    throw new Error(envelope.error?.message ?? 'rpc failed')
  }
  return envelope.result
}

async function call<T>(identity: Identity, method: string, params: unknown): Promise<T> {
  return parseResult<T>(
    await dispatcher.dispatch(
      { id: 'request', authToken: 'token', method, params },
      {
        connectionId: identity.connectionId,
        pairedDeviceId: identity.pairedDeviceId,
        clientKind: 'runtime'
      }
    )
  )
}

async function openWindow(options: WindowOptions = {}) {
  windowCount += 1
  const identity: Identity = {
    connectionId: options.connectionId ?? `connection-${windowCount}`,
    reporterId: options.reporterId ?? `window-${windowCount}`,
    pairedDeviceId: options.pairedDeviceId
  }
  const unsaved = options.unsaved ?? {}
  const events: UnsavedTextEvent[] = []
  const behaves = options.behaves ?? 'answers'
  let requestSeen: (requestId: string) => void = () => {}
  const requested = new Promise<string>((resolve) => {
    requestSeen = resolve
  })
  const openFiles = (requestId: string, paths = Object.keys(unsaved), folders?: string[]) =>
    call<UnsavedTextOpenFilesResult>(identity, 'unsavedText.openFiles', {
      requestId,
      reporterId: identity.reporterId,
      paths,
      folders
    })
  const answer = (
    requestId: string,
    texts: { path: string; entry: number; chunk: string }[],
    extra: { unavailable?: string[]; allUnavailable?: boolean; done?: boolean } = {}
  ) =>
    call<UnsavedTextAnswerResult>(identity, 'unsavedText.answer', {
      requestId,
      reporterId: identity.reporterId,
      texts,
      unavailable: extra.unavailable ?? [],
      allUnavailable: extra.allUnavailable,
      done: extra.done ?? true
    })
  const respond = async (requestId: string): Promise<void> => {
    const { files } = await openFiles(requestId)
    let entry = 0
    for (const file of files) {
      entry += 1
      for (const chunk of chunkUnsavedText(unsaved[file.openPath])) {
        await answer(requestId, [{ path: file.path, entry, chunk }], { done: false })
      }
    }
    await answer(requestId, [])
  }

  await call(identity, 'workspaceCleanup.reportUnsavedEditors', {
    worktreeIds: Object.keys(unsaved).length > 0 ? [options.workspaceId ?? WORKSPACE] : [],
    reporterId: identity.reporterId
  })
  const controller = new AbortController()
  if (behaves !== 'older') {
    void dispatcher.dispatchStreaming(
      {
        id: `subscribe-${windowCount}`,
        authToken: 'token',
        method: 'unsavedText.subscribe',
        params: { reporterId: identity.reporterId }
      },
      (frame) => {
        const event = UnsavedTextEventSchema.safeParse(parseResult(JSON.parse(frame))).data
        if (!event) {
          return
        }
        events.push(event)
        if (event.type === 'requested') {
          requestSeen(event.requestId)
          if (behaves === 'answers') {
            void respond(event.requestId)
          }
        }
      },
      {
        connectionId: identity.connectionId,
        pairedDeviceId: identity.pairedDeviceId,
        clientKind: 'runtime',
        signal: controller.signal
      }
    )
  }
  return {
    identity,
    events,
    requested,
    openFiles,
    answer,
    disconnect: () => controller.abort()
  }
}

function gateway(workspaceRoot = root) {
  return createUnsavedTextGateway({ runtime, workspaceRoot: () => workspaceRoot })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'unsaved-text-ws-'))
  outside = await mkdtemp(join(tmpdir(), 'unsaved-text-out-'))
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'src/a.ts'), 'disk a')
  await writeFile(join(root, 'src/b.ts'), 'disk b')
  subscriptions = new RuntimeSubscriptionRegistry()
  runtime = fakeRuntime(subscriptions)
  dispatcher = new RpcDispatcher({
    runtime,
    methods: [...UNSAVED_TEXT_METHODS, ...WORKSPACE_CLEANUP_METHODS]
  })
})

afterEach(async () => {
  stuck.suffix = null
  stuck.slow = null
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
})

describe('collecting unsaved text', () => {
  it('returns at once when no window reported unsaved files in the workspace', async () => {
    const clean = await openWindow()
    vi.useFakeTimers({ toFake: ['setTimeout'] })

    const collected = await gateway().collect({ workspaceId: WORKSPACE, paths: ['src/a.ts'] })

    expect(collected.texts).toEqual([])
    expect(collected.silentPaths).toEqual([])
    expect(clean.events).toEqual([])
  })

  it('returns the text of the one window that holds a requested file', async () => {
    await openWindow({ unsaved: { [join(root, 'src/a.ts')]: 'typed a' } })

    const collected = await gateway().collect({
      workspaceId: WORKSPACE,
      paths: ['src/a.ts', 'src/b.ts']
    })

    expect(collected.texts).toEqual([
      { clientId: expect.any(String), path: 'src/a.ts', text: 'typed a' }
    ])
    expect(collected.silentPaths).toEqual([])
  })

  it('keeps each window’s own text for one file', async () => {
    await openWindow({ unsaved: { [join(root, 'src/a.ts')]: 'first window' } })
    await openWindow({
      pairedDeviceId: 'laptop',
      unsaved: { [join(root, 'src/a.ts')]: 'remote window' }
    })

    const collected = await gateway().collect({ workspaceId: WORKSPACE, paths: ['src/a.ts'] })

    expect(collected.texts.map((entry) => entry.text).sort()).toEqual([
      'first window',
      'remote window'
    ])
    expect(new Set(collected.texts.map((entry) => entry.clientId)).size).toBe(2)
  })

  it('reaches a paired window whose subscription uses a second connection', async () => {
    const paired = await openWindow({
      connectionId: 'calls',
      reporterId: 'web-tab',
      pairedDeviceId: 'phone-browser',
      behaves: 'older',
      unsaved: { [join(root, 'src/a.ts')]: 'from the browser' }
    })
    void dispatcher.dispatchStreaming(
      {
        id: 'second-socket',
        authToken: 'token',
        method: 'unsavedText.subscribe',
        params: { reporterId: 'web-tab' }
      },
      (frame) => {
        const event = UnsavedTextEventSchema.safeParse(parseResult(JSON.parse(frame))).data
        if (event?.type === 'requested') {
          void paired
            .openFiles(event.requestId)
            .then(() =>
              paired.answer(event.requestId, [
                { path: 'src/a.ts', entry: 0, chunk: 'from the browser' }
              ])
            )
        }
      },
      { connectionId: 'stream', pairedDeviceId: 'phone-browser', clientKind: 'runtime' }
    )

    const collected = await gateway().collect({ workspaceId: WORKSPACE, paths: ['src/a.ts'] })

    expect(collected.texts.map((entry) => entry.text)).toEqual(['from the browser'])
    expect(collected.silentPaths).toEqual([])
  })

  it('matches a file opened through a link or another letter case', async () => {
    await symlink(join(root, 'src'), join(root, 'alias'))
    await openWindow({
      unsaved: {
        [join(root, 'alias/a.ts')]: 'through the link',
        [join(root, 'SRC/B.TS')]: 'other case'
      }
    })

    const collected = await gateway().collect({
      workspaceId: WORKSPACE,
      paths: ['src/a.ts', 'src/b.ts']
    })

    // A case-sensitive disk treats SRC/B.TS as a different file.
    const caseFolds = process.platform === 'darwin'
    expect(collected.texts.map(({ path, text }) => [path, text])).toEqual([
      ['src/a.ts', 'through the link'],
      ...(caseFolds ? [['src/b.ts', 'other case']] : [])
    ])
  })

  it('gives the text to the real file when a link to it is requested too', async () => {
    await symlink(join(root, 'src/a.ts'), join(root, 'src/link.ts'))
    await openWindow({ unsaved: { [join(root, 'src/a.ts')]: 'typed a' } })

    const collected = await gateway().collect({
      workspaceId: WORKSPACE,
      paths: ['src/a.ts', 'src/link.ts']
    })

    expect(collected.texts.map(({ path }) => path)).toEqual(['src/a.ts'])
  })

  it('takes every piece of the last buffer a full answer has room for', async () => {
    const window = await openWindow({
      behaves: 'mute',
      unsaved: { [join(root, 'src/a.ts')]: 'typed a' }
    })
    const collecting = gateway().collect({ workspaceId: WORKSPACE, paths: ['src/a.ts'] })
    const requestId = await window.requested
    const texts = Array.from({ length: UNSAVED_TEXT_MAX_ENTRIES }, (_, entry) => ({
      path: 'src/a.ts',
      entry,
      chunk: 'x'
    }))

    await window.answer(requestId, texts, { done: false })
    await window.answer(requestId, [
      { path: 'src/a.ts', entry: UNSAVED_TEXT_MAX_ENTRIES - 1, chunk: 'y' }
    ])
    const collected = await collecting

    expect(collected.silentPaths).toEqual([])
    expect(collected.texts.at(-1)?.text).toBe('xy')
  })

  it('never returns text for a file outside the workspace', async () => {
    await writeFile(join(outside, 'secret.ts'), 'disk secret')
    await symlink(join(outside, 'secret.ts'), join(root, 'src/leak.ts'))
    const window = await openWindow({
      behaves: 'mute',
      unsaved: { [join(outside, 'secret.ts')]: 'private' }
    })

    const collecting = gateway().collect({
      workspaceId: WORKSPACE,
      paths: ['src/leak.ts', '../secret.ts']
    })
    const requestId = await window.requested
    const opened = await window.openFiles(requestId)
    await window.answer(requestId, [
      { path: 'src/leak.ts', entry: 0, chunk: 'private' },
      { path: '../secret.ts', entry: 1, chunk: 'private' }
    ])

    expect(opened.files).toEqual([])
    expect((await collecting).texts).toEqual([])
  })

  it('drops text for a path that was not requested', async () => {
    const window = await openWindow({
      behaves: 'mute',
      unsaved: { [join(root, 'src/b.ts')]: 'typed b' }
    })

    const collecting = gateway().collect({ workspaceId: WORKSPACE, paths: ['src/a.ts'] })
    const requestId = await window.requested
    expect((await window.openFiles(requestId)).files).toEqual([])
    await window.answer(requestId, [{ path: 'src/b.ts', entry: 0, chunk: 'typed b' }])

    expect((await collecting).texts).toEqual([])
  })

  it('silences nothing when a window says it does not have the files', async () => {
    await openWindow({ unsaved: { [join(root, 'src/b.ts')]: 'typed b' } })

    const collected = await gateway().collect({ workspaceId: WORKSPACE, paths: ['src/a.ts'] })

    expect(collected).toMatchObject({ texts: [], silentPaths: [] })
  })

  it('silences every path after three seconds without an answer, and refuses the late one', async () => {
    const window = await openWindow({
      behaves: 'mute',
      unsaved: { [join(root, 'src/a.ts')]: 'typed a' }
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let settled = false
    const collecting = gateway()
      .collect({ workspaceId: WORKSPACE, paths: ['src/a.ts', 'src/b.ts'] })
      .finally(() => {
        settled = true
      })
    const requestId = await window.requested

    await vi.advanceTimersByTimeAsync(2_999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    expect((await collecting).silentPaths).toEqual(['src/a.ts', 'src/b.ts'])
    expect(window.events.at(-1)).toEqual({ type: 'released', requestId, updates: [] })
    expect(await window.answer(requestId, [{ path: 'src/a.ts', entry: 0, chunk: 'x' }])).toEqual({
      accepted: false
    })
    expect(await window.openFiles(requestId)).toEqual({ accepted: false, files: [] })
  })

  it('silences every path at once for a window too old to be asked', async () => {
    await openWindow({ behaves: 'older', unsaved: { [join(root, 'src/a.ts')]: 'typed a' } })
    vi.useFakeTimers({ toFake: ['setTimeout'] })

    const collected = await gateway().collect({ workspaceId: WORKSPACE, paths: ['src/b.ts'] })

    expect(collected.silentPaths).toEqual(['src/b.ts'])
  })

  it('silences every path when the asked window disconnects', async () => {
    const window = await openWindow({
      behaves: 'mute',
      unsaved: { [join(root, 'src/a.ts')]: 'typed a' }
    })

    const collecting = gateway().collect({ workspaceId: WORKSPACE, paths: ['src/a.ts'] })
    await window.requested
    window.disconnect()

    expect((await collecting).silentPaths).toEqual(['src/a.ts'])
  })

  it('accepts one answer, and only from the window it asked', async () => {
    const window = await openWindow({
      behaves: 'mute',
      unsaved: { [join(root, 'src/a.ts')]: 'typed a' }
    })
    const intruder = await openWindow()

    const collecting = gateway().collect({ workspaceId: WORKSPACE, paths: ['src/a.ts'] })
    const requestId = await window.requested
    await window.openFiles(requestId)
    const forged = await intruder.answer(requestId, [
      { path: 'src/a.ts', entry: 0, chunk: 'forged' }
    ])
    const first = await window.answer(requestId, [{ path: 'src/a.ts', entry: 0, chunk: 'typed a' }])
    const second = await window.answer(requestId, [
      { path: 'src/a.ts', entry: 0, chunk: 'changed my mind' }
    ])

    expect([forged, first, second].map((result) => result.accepted)).toEqual([false, true, false])
    expect((await collecting).texts.map((entry) => entry.text)).toEqual(['typed a'])
  })

  it('names every path, aliases included, as held by a combined diff when a window says so', async () => {
    await symlink(join(root, 'src/a.ts'), join(root, 'src/link.ts'))
    const window = await openWindow({
      behaves: 'mute',
      unsaved: { [join(root, 'src/b.ts')]: 'typed b' }
    })

    const collecting = gateway().collect({
      workspaceId: WORKSPACE,
      paths: ['src/a.ts', 'src/link.ts']
    })
    const requestId = await window.requested
    await window.answer(requestId, [], { allUnavailable: true })

    expect(await collecting).toMatchObject({
      silentPaths: [],
      combinedDiffPaths: ['src/a.ts', 'src/link.ts']
    })
    expect(window.events[0]).toMatchObject({ workspaceId: WORKSPACE })
  })

  it('silences only the file whose text is over the limit or cannot be handed over', async () => {
    const window = await openWindow({
      behaves: 'mute',
      unsaved: { [join(root, 'src/a.ts')]: 'big' }
    })
    await writeFile(join(root, 'src/c.ts'), 'disk c')

    const collecting = gateway().collect({
      workspaceId: WORKSPACE,
      paths: ['src/a.ts', 'src/b.ts', 'src/c.ts']
    })
    const requestId = await window.requested
    const chunk = 'x'.repeat(UNSAVED_TEXT_CHUNK_UNITS)
    for (let sent = 0; sent <= UNSAVED_TEXT_MAX_FILE_BYTES; sent += chunk.length) {
      await window.answer(requestId, [{ path: 'src/a.ts', entry: 0, chunk }], { done: false })
    }
    await window.answer(requestId, [{ path: 'src/b.ts', entry: 1, chunk: 'small' }], {
      unavailable: ['src/c.ts']
    })
    const collected = await collecting

    expect(collected.silentPaths).toEqual(['src/a.ts', 'src/c.ts'])
    expect(collected.texts.map((entry) => entry.path)).toEqual(['src/b.ts'])
  })

  it('stops waiting and lets the windows go when the revert is abandoned', async () => {
    const window = await openWindow({
      behaves: 'mute',
      unsaved: { [join(root, 'src/a.ts')]: 'typed a' }
    })
    const controller = new AbortController()

    const collecting = gateway().collect(
      { workspaceId: WORKSPACE, paths: ['src/a.ts'] },
      controller.signal
    )
    const requestId = await window.requested
    controller.abort(new Error('abandoned'))

    await expect(collecting).rejects.toThrow('abandoned')
    expect(window.events.at(-1)).toEqual({ type: 'released', requestId, updates: [] })
  })
})

describe('releasing windows', () => {
  it('sends each window its new text with the disk versions around the change, once', async () => {
    const window = await openWindow({ unsaved: { [join(root, 'src/a.ts')]: 'typed a' } })
    const collected = await gateway().collect({ workspaceId: WORKSPACE, paths: ['src/a.ts'] })
    const [{ clientId }] = collected.texts
    const requestId = await window.requested
    const next = 'n'.repeat(UNSAVED_TEXT_CHUNK_UNITS + 5)
    await writeFile(join(root, 'src/a.ts'), 'reverted a')

    const update = { clientId, path: 'src/a.ts', expected: 'typed a', text: next }
    const writes = [revertWrite('src/a.ts', 'disk a', 'reverted a')]
    await collected.release([update], writes)
    await collected.release([update], writes)

    const sent = window.events.filter((event) => event.type !== 'requested')
    expect(sent.map((event) => (event.type === 'updateText' ? event.chunk : '')).join('')).toBe(
      next
    )
    expect(sent.filter((event) => event.type === 'released')).toEqual([
      {
        type: 'released',
        requestId,
        updates: [
          {
            index: 0,
            path: 'src/a.ts',
            expectedSignature: getDiskBaselineSignature('typed a'),
            diskBefore: getDiskBaselineSignature('disk a'),
            diskAfter: getDiskBaselineSignature('reverted a')
          }
        ]
      }
    ])
  })

  it('releases a window that was given nothing to change, and ignores another’s update', async () => {
    const holder = await openWindow({ unsaved: { [join(root, 'src/a.ts')]: 'typed a' } })
    const collected = await gateway().collect({ workspaceId: WORKSPACE, paths: ['src/a.ts'] })
    const requestId = await holder.requested

    await collected.release(
      [{ clientId: 'someone-else', path: 'src/a.ts', expected: 'typed a', text: 'nope' }],
      []
    )

    expect(holder.events.filter((event) => event.type !== 'requested')).toEqual([
      { type: 'released', requestId, updates: [] }
    ])
  })
})

describe('a file another program changes around the revert', () => {
  /** The baseline a window ends up with: it moves only to a version it can still read back. */
  async function windowBaseline(events: UnsavedTextEvent[], path: string, loaded: string) {
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('released'))
    const released = events.at(-1)
    const [update] = released?.type === 'released' ? released.updates : []
    const onDisk = getDiskBaselineSignature(await readFile(path, 'utf8'))
    return update.diskBefore === getDiskBaselineSignature(loaded) && update.diskAfter === onDisk
      ? update.diskAfter
      : getDiskBaselineSignature(loaded)
  }

  async function revertUnder(afterWrite: (path: string) => Promise<void>) {
    const path = join(root, 'src/a.ts')
    const window = await openWindow({ unsaved: { [path]: 'typed a' } })
    const collected = await gateway().collect({ workspaceId: WORKSPACE, paths: ['src/a.ts'] })
    const [{ clientId }] = collected.texts
    await writeFile(path, 'reverted a \uFFFD')
    await afterWrite(path)
    await collected.release(
      [{ clientId, path: 'src/a.ts', expected: 'typed a', text: 'typed, reverted a' }],
      [revertWrite('src/a.ts', 'disk a', 'reverted a \uFFFD')]
    )
    const baseline = await windowBaseline(window.events, path, 'disk a')
    const saved = await writeLocalTextFileWithDiskPrecondition(path, 'typed, reverted a', {
      expectedSignature: baseline
    })
    return { saved, onDisk: await readFile(path) }
  }

  it('lets the window save over the revert’s own write', async () => {
    const { saved, onDisk } = await revertUnder(async () => {})

    expect(saved).toEqual({ ok: true })
    expect(onDisk.toString()).toBe('typed, reverted a')
  })

  it('refuses the save that would overwrite a write made before release', async () => {
    const { saved, onDisk } = await revertUnder((path) => writeFile(path, 'someone else'))

    expect(saved).toEqual({ ok: false, diskConflict: 'changed' })
    expect(onDisk.toString()).toBe('someone else')
  })

  it('tells apart bytes that read as the same text', async () => {
    const other = Buffer.concat([Buffer.from('reverted a '), Buffer.from([0xff])])

    const { saved, onDisk } = await revertUnder((path) => writeFile(path, other))

    expect(saved.ok).toBe(false)
    expect(onDisk.equals(other)).toBe(true)
  })
})

describe('the collect deadline', () => {
  const typing = () => openWindow({ unsaved: { [join(root, 'src/a.ts')]: 'typed a' } })

  it('covers finding the files, and silences what it could not place in time', async () => {
    const window = await typing()
    stuck.suffix = 'stuck.ts'
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    const collecting = gateway().collect({
      workspaceId: WORKSPACE,
      paths: ['src/a.ts', 'src/stuck.ts']
    })
    await vi.advanceTimersByTimeAsync(3_000)

    expect(await collecting).toMatchObject({
      texts: [],
      silentPaths: ['src/a.ts', 'src/stuck.ts']
    })
    expect(window.events).toEqual([])
  })

  it('gives up at once when the revert is abandoned while the files are being found', async () => {
    await typing()
    stuck.suffix = 'stuck.ts'
    const controller = new AbortController()

    const collecting = gateway().collect(
      { workspaceId: WORKSPACE, paths: ['src/stuck.ts'] },
      controller.signal
    )
    controller.abort(new Error('abandoned'))

    await expect(collecting).rejects.toThrow('abandoned')
  })

  it('never reads a named pipe, which would wait for a writer forever', async () => {
    const pipe = join(root, 'src/pipe')
    execFileSync('mkfifo', [pipe])
    await typing()
    // Frees a reader that got stuck on the pipe, so a failure here can't hang the run.
    const unblock = setTimeout(() => {
      void open(pipe, constants.O_WRONLY | constants.O_NONBLOCK).then((handle) => handle.close())
    }, 4_000)

    try {
      const started = Date.now()
      const collected = await gateway().collect({
        workspaceId: WORKSPACE,
        paths: ['src/a.ts', 'src/pipe']
      })
      const [{ clientId }] = collected.texts
      await collected.release(
        [{ clientId, path: 'src/a.ts', expected: 'typed a', text: 'next' }],
        [revertWrite('src/pipe', 'was', 'is')]
      )

      expect(Date.now() - started).toBeLessThan(3_000)
    } finally {
      clearTimeout(unblock)
    }
  })
})

describe('containment', () => {
  const textsAndSilent = async (
    paths: string[],
    unsaved: Record<string, string>,
    workspaceRoot = root
  ) => {
    await openWindow({ unsaved })
    const { texts, silentPaths } = await gateway(workspaceRoot).collect({
      workspaceId: WORKSPACE,
      paths
    })
    return { texts: texts.map(({ path }) => path), silentPaths }
  }

  it('does not take a sibling spelled in another Unicode form for the workspace', async () => {
    // Neither folder exists, so no disk can say the two names are one.
    const sibling = join(outside, 'cafe\u0301/a.ts')

    expect(
      await textsAndSilent([sibling], { [sibling]: 'private' }, join(outside, 'caf\u00e9'))
    ).toEqual({ texts: [], silentPaths: [sibling] })
  })

  it.skipIf(process.platform === 'darwin')(
    'keeps byte-different sibling folders apart',
    async () => {
      await mkdir(join(outside, 'caf\u00e9'))
      await mkdir(join(outside, 'cafe\u0301'))
      const sibling = join(outside, 'cafe\u0301/a.ts')
      await writeFile(sibling, 'x')

      expect(
        await textsAndSilent([sibling], { [sibling]: 'private' }, join(outside, 'caf\u00e9'))
      ).toEqual({ texts: [], silentPaths: [sibling] })
    }
  )

  it.runIf(process.platform === 'darwin')(
    'matches a file asked for in another Unicode form or letter case',
    async () => {
      await mkdir(join(outside, 'cafe\u0301'))
      await writeFile(join(outside, 'cafe\u0301/a.ts'), 'x')

      expect(
        await textsAndSilent(
          [join(outside, 'CAF\u00c9/A.ts')],
          { [join(outside, 'cafe\u0301/a.ts')]: 'typed' },
          join(outside, 'caf\u00e9')
        )
      ).toEqual({ texts: [join(outside, 'CAF\u00c9/A.ts')], silentPaths: [] })
    }
  )

  it.each([
    ['names a missing file outside', () => [join(outside, 'gone.ts')]],
    ['climbs out with a relative target', () => [`../../${basename(outside)}/gone.ts`]],
    [
      'climbs out past another link',
      async () => {
        await mkdir(join(outside, 'deep'))
        await symlink(join(outside, 'deep'), join(root, 'src/alias'))
        return ['alias/../gone.ts']
      }
    ],
    [
      'leads out through a second link',
      async () => {
        await symlink(join(outside, 'gone.ts'), join(root, 'src/hop.ts'))
        return ['hop.ts']
      }
    ],
    [
      'loops',
      async () => {
        await symlink('dangling.ts', join(root, 'src/back.ts'))
        return ['back.ts']
      }
    ]
  ])('refuses a link with no target that %s', async (_how, target) => {
    const [to] = await target()
    await symlink(to, join(root, 'src/dangling.ts'))

    expect(
      await textsAndSilent(['src/dangling.ts'], {
        [join(root, 'src/dangling.ts')]: 'typed'
      })
    ).toEqual({ texts: [], silentPaths: ['src/dangling.ts'] })
  })

  it('takes a missing file in the workspace for one, and follows a link to it', async () => {
    await symlink('gone.ts', join(root, 'src/link.ts'))

    expect(
      await textsAndSilent(['src/gone.ts', 'src/new/deeper.ts'], {
        [join(root, 'src/link.ts')]: 'typed through the link',
        [join(root, 'src/new/deeper.ts')]: 'typed'
      })
    ).toEqual({ texts: ['src/gone.ts', 'src/new/deeper.ts'], silentPaths: [] })
  })
})

describe('unsaved files open in another workspace', () => {
  const OTHER = 'folder:other'

  /** This workspace beside another that covers `folder`. */
  const beside = (folder: string | null) =>
    createUnsavedTextGateway({
      runtime,
      workspaceRoot: (workspaceId) => (workspaceId === WORKSPACE ? root : folder)
    })

  const elsewhere = (file: string, behaves: WindowOptions['behaves'] = 'answers') =>
    openWindow({ workspaceId: OTHER, behaves, unsaved: { [file]: 'typed a' } })

  const request = { workspaceId: WORKSPACE, paths: ['src/a.ts'] }

  it.each([
    ['contains this one', async () => ({ folder: dirname(root), seenAs: root })],
    ['is inside this one', async () => ({ folder: join(root, 'src'), seenAs: root })],
    ['is the same folder', async () => ({ folder: root, seenAs: root })],
    [
      'is a link to this folder',
      async () => {
        await symlink(root, join(outside, 'alias'))
        return { folder: join(outside, 'alias'), seenAs: join(outside, 'alias') }
      }
    ],
    ['has no folder this host knows', async () => ({ folder: null, seenAs: root })]
  ])('asks, and releases, the window when that workspace %s', async (_how, arrange) => {
    const { folder, seenAs } = await arrange()
    const window = await elsewhere(join(seenAs, 'src/a.ts'))

    const collected = await beside(folder).collect(request)

    expect(collected.texts).toEqual([
      { clientId: expect.any(String), path: 'src/a.ts', text: 'typed a' }
    ])
    expect(collected.silentPaths).toEqual([])
    await collected.release(
      [{ clientId: collected.texts[0].clientId, path: 'src/a.ts', expected: 'typed a', text: 'b' }],
      []
    )
    await vi.waitFor(() =>
      expect(window.events.at(-1)).toMatchObject({
        type: 'released',
        updates: [{ path: 'src/a.ts' }]
      })
    )
  })

  it('returns nothing from outside this workspace for a window it asks', async () => {
    await writeFile(join(outside, 'secret.ts'), 'disk secret')
    await openWindow({
      workspaceId: OTHER,
      unsaved: { [join(root, 'src/a.ts')]: 'typed a', [join(outside, 'secret.ts')]: 'private' }
    })

    const collected = await beside(dirname(root)).collect(request)

    expect(collected.texts.map((entry) => entry.text)).toEqual(['typed a'])
  })

  it('neither asks nor waits for a window whose files are in an unrelated folder', async () => {
    const listening = await elsewhere(join(outside, 'c.ts'))
    await elsewhere(join(outside, 'd.ts'), 'older')

    const collected = await beside(outside).collect(request)

    expect(collected).toMatchObject({ texts: [], silentPaths: [] })
    expect(listening.events).toEqual([])
  })

  it('leaves every file alone for an overlapping window too old to be asked', async () => {
    await elsewhere(join(root, 'src/a.ts'), 'older')

    const collected = await beside(dirname(root)).collect(request)

    expect(collected.silentPaths).toEqual(['src/a.ts'])
  })

  it('takes a folder that never answers for overlapping, within three seconds', async () => {
    await elsewhere(join(root, 'src/a.ts'))
    stuck.suffix = 'stuck-mount'
    const started = Date.now()

    const collected = await beside(join(outside, 'stuck-mount')).collect(request)

    expect(collected.texts.map((entry) => entry.text)).toEqual(['typed a'])
    expect(Date.now() - started).toBeLessThan(3_000)
  })

  it('settles within three seconds when this folder is slow and another never answers', async () => {
    await elsewhere(join(root, 'src/a.ts'))
    stuck.slow = { suffix: basename(root), ms: 2_600 }
    stuck.suffix = 'stuck-mount'
    const started = Date.now()

    const collected = await beside(join(outside, 'stuck-mount')).collect(request)

    expect(collected.silentPaths).toEqual(['src/a.ts'])
    expect(Date.now() - started).toBeLessThan(3_300)
  })

  it('tells a window which of its folders overlap this workspace', async () => {
    const window = await elsewhere(join(root, 'src/a.ts'), 'mute')
    await mkdir(join(outside, 'apart'))
    await symlink(join(root, 'src'), join(outside, 'into'))
    const folders = [dirname(root), join(root, 'src'), root, join(outside, 'into'), 'relative']

    const collecting = beside(root).collect(request)
    const requestId = await window.requested
    const opened = await window.openFiles(requestId, [], [...folders, join(outside, 'apart')])
    await window.answer(requestId, [])
    await collecting

    expect(opened.overlapping).toEqual(folders)
  })
})

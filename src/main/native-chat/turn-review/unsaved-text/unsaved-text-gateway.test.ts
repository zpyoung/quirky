import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
import { createUnsavedTextGateway } from './unsaved-text-gateway'
import { UNSAVED_TEXT_METHODS } from './unsaved-text-rpc-methods'

const WORKSPACE = 'repo::/ws'

type Identity = { connectionId: string; reporterId: string; pairedDeviceId?: string }

type WindowOptions = Partial<Identity> & {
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
  const openFiles = (requestId: string, paths = Object.keys(unsaved)) =>
    call<UnsavedTextOpenFilesResult>(identity, 'unsavedText.openFiles', {
      requestId,
      reporterId: identity.reporterId,
      paths
    })
  const answer = (
    requestId: string,
    texts: { path: string; entry: number; chunk: string }[],
    extra: { unavailable?: string[]; done?: boolean } = {}
  ) =>
    call<UnsavedTextAnswerResult>(identity, 'unsavedText.answer', {
      requestId,
      reporterId: identity.reporterId,
      texts,
      unavailable: extra.unavailable ?? [],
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
    worktreeIds: Object.keys(unsaved).length > 0 ? [WORKSPACE] : [],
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

function gateway() {
  return createUnsavedTextGateway({ runtime, workspaceRoot: () => root })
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
    await collected.release([update])
    await collected.release([update])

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

    await collected.release([
      { clientId: 'someone-else', path: 'src/a.ts', expected: 'typed a', text: 'nope' }
    ])

    expect(holder.events.filter((event) => event.type !== 'requested')).toEqual([
      { type: 'released', requestId, updates: [] }
    ])
  })
})

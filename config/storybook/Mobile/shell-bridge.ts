import type { RpcSendParams } from '../../../src/shared/rpc-contract/rpc-send-params'
import { createMobileRouteFixture, mobileHost } from './route-data'
import type { MobileTaskParams } from './task-actions'

type DeclaredRoute = { pathname: string; grants: string[]; optionalGrants?: string[] }
type StoryChannel = {
  postMessage: (json: string) => void
  onmessage: ((event: { data: string }) => void) | null
}

declare const QUIRKY_STORY_MOBILE_MANIFEST: { buildId: string; routes: DeclaredRoute[] }
declare const QUIRKY_STORY_MOBILE_PROTOCOL: { version: number; faultGrant: string }
// Inlined by the Vite plugin from the existing production-bundle render harness.
declare const installStoryShell: (options: {
  version: number
  faultGrant: string
  sessionId: string
  buildId: string
  host: typeof mobileHost
  route: { pathname: string; params?: Record<string, string> }
  grants: string[]
  pageRoutes: string[]
  pageRouteGrants: { pathname: string; grants: string[] }[]
  storage: Record<string, string>
  replies: Record<string, unknown>
  streams: string[]
  safeAreaInsets: { top: number; left: number; right: number; bottom: number }
  ownsHostArea: boolean
}) => void

const fixture = createMobileRouteFixture(new URLSearchParams(location.hash.slice(1)))
const { version, faultGrant } = QUIRKY_STORY_MOBILE_PROTOCOL
const { buildId, routes } = QUIRKY_STORY_MOBILE_MANIFEST
const current = routes.find((route) => route.pathname === fixture.pattern)
if (!current) {
  throw new Error(`Mobile bundle does not declare ${fixture.pattern}`)
}

// Like the Android app, this document has no durable browser storage. Shell storage starts afresh
// on each iframe mount and all writes remain in the real page's volatile storage implementation.
Object.defineProperty(window, 'localStorage', { configurable: true, get: () => null })
Object.defineProperty(window, 'sessionStorage', { configurable: true, get: () => null })

function demoFrame(): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = 384
  canvas.height = 256
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Cannot render the mobile fixture frame')
  }
  ctx.fillStyle = '#f5f6fa'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#222740'
  ctx.fillRect(0, 0, canvas.width, 36)
  ctx.font = '16px system-ui'
  ctx.fillStyle = '#ffffff'
  ctx.fillText('Studio / Release dashboard', 16, 24)
  ctx.fillStyle = '#222740'
  ctx.font = '24px system-ui'
  ctx.fillText('Mobile release', 24, 88)
  ctx.fillStyle = '#deece3'
  ctx.fillRect(24, 116, 336, 80)
  ctx.fillStyle = '#245635'
  ctx.font = '18px system-ui'
  ctx.fillText('Layout review passed', 40, 150)
  return canvas
}

function pdfBytes(): Uint8Array {
  // ASCII keeps the PDF's byte offsets identical to the string offsets.
  const drawing = 'BT /F1 24 Tf 32 132 Td (Mobile release notes) Tj ET\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 180] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${drawing.length} >>\nstream\n${drawing}endstream`
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = pdf.length
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = pdf.length
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(pdf)
}

async function mediaBytes(path: string): Promise<Uint8Array> {
  if (path.endsWith('.pdf')) {
    return pdfBytes()
  }
  if (path.endsWith('.wav')) {
    const samples = 8000
    const bytes = new Uint8Array(44 + samples * 2)
    const header = new DataView(bytes.buffer)
    bytes.set(new TextEncoder().encode('RIFF'), 0)
    header.setUint32(4, bytes.length - 8, true)
    bytes.set(new TextEncoder().encode('WAVEfmt '), 8)
    header.setUint32(16, 16, true)
    header.setUint16(20, 1, true)
    header.setUint16(22, 1, true)
    header.setUint32(24, samples, true)
    header.setUint32(28, samples * 2, true)
    header.setUint16(32, 2, true)
    header.setUint16(34, 16, true)
    bytes.set(new TextEncoder().encode('data'), 36)
    header.setUint32(40, samples * 2, true)
    return bytes
  }
  // The video fixture is a local, silent frame recording; no media device is opened.
  const canvas = demoFrame()
  const stream = canvas.captureStream(12)
  try {
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' })
    const parts: Blob[] = []
    const { promise, resolve, reject } = Promise.withResolvers<Blob>()
    recorder.ondataavailable = (event) => parts.push(event.data)
    recorder.onstop = () => resolve(new Blob(parts, { type: 'video/webm' }))
    recorder.onerror = reject
    recorder.start()
    const ctx = canvas.getContext('2d')
    let frames = 0
    const timer = window.setInterval(() => {
      ctx?.fillRect(frames++ * 16, 248, 12, 4)
      if (frames === 8) {
        window.clearInterval(timer)
        recorder.stop()
      }
    }, 84)
    try {
      return new Uint8Array(await (await promise).arrayBuffer())
    } finally {
      window.clearInterval(timer)
    }
  } finally {
    for (const track of stream.getTracks()) {
      track.stop()
    }
  }
}

const mockedStreams = Object.keys(fixture.streams)
if (fixture.pane === 'browser') {
  mockedStreams.push('browser.screencast')
}
installStoryShell({
  version,
  faultGrant,
  buildId,
  sessionId: 'storybook-mobile-fixture',
  host: mobileHost,
  route: fixture.route,
  grants: [faultGrant, ...current.grants, ...(current.optionalGrants ?? [])],
  pageRoutes: routes.map(({ pathname }) => pathname),
  pageRouteGrants: routes.map(({ pathname, grants }) => ({ pathname, grants })),
  storage: {},
  replies: fixture.replies,
  streams: mockedStreams,
  safeAreaInsets: { top: 24, left: 0, right: 0, bottom: 16 },
  ownsHostArea: fixture.wide && fixture.pattern === '/h/[hostId]'
})

const channel: StoryChannel = Reflect.get(globalThis, 'quirkyBridge')
const resendInit: (patch: Record<string, unknown>) => void = Reflect.get(
  globalThis,
  '__quirkyRenderCheckResendInit'
)
const emitEvent: (id: string, payload: unknown) => void = Reflect.get(
  globalThis,
  '__quirkyRenderCheckEmitEvent'
)
const emitBinary: (id: string, payload: unknown) => void = Reflect.get(
  globalThis,
  '__quirkyRenderCheckEmitBinary'
)
const originalPost = channel.postMessage
const failedOnce = new Set<string>()
const connection = {
  state:
    fixture.state === 'offline'
      ? 'disconnected'
      : fixture.state === 'reconnecting'
        ? 'reconnecting'
        : 'connected',
  reconnectAttempt: fixture.state === 'reconnecting' ? 1 : 0,
  lastConnectedAt: 1,
  lastInboundAt: 1,
  generation: 0
}

const media = new Map<string, Promise<Uint8Array>>()
function reply(id: string, result: unknown): void {
  channel.onmessage?.({
    data: JSON.stringify({
      v: version,
      type: 'reply',
      id,
      payload: { id, ok: true, result }
    })
  })
}
function refuse(id: string, message: string): void {
  channel.onmessage?.({
    data: JSON.stringify({
      v: version,
      type: 'reply',
      id,
      payload: { id, ok: false, error: { code: 'fixture_unavailable', message } }
    })
  })
}

channel.postMessage = (json) => {
  const frame: {
    type: string
    id: string
    method: string
    params?: MobileTaskParams &
      Partial<Pick<RpcSendParams<'git.scm'>, 'command'>> & {
        relativePath?: string
        offset?: number
        length?: number
        viewport?: { cols: number; rows: number }
      }
  } = JSON.parse(json)
  if (frame.type === 'ready') {
    queueMicrotask(() => resendInit({ connection, colorScheme: fixture.theme }))
    return
  }
  if (frame.type === 'request' && fixture.affectedMethods.includes(frame.method)) {
    if (fixture.state === 'loading') {
      return
    }
    if (fixture.state === 'error' || (fixture.state === 'retry' && !failedOnce.has(frame.method))) {
      failedOnce.add(frame.method)
      const message =
        frame.method === 'files.readDir' || frame.method === 'files.list'
          ? 'The fixture could not load this file listing.'
          : 'The fixture request failed. Try again.'
      queueMicrotask(() => refuse(frame.id, message))
      return
    }
  }
  if (
    frame.type === 'request' &&
    frame.method === 'files.readDir' &&
    frame.params?.relativePath === 'src'
  ) {
    queueMicrotask(() =>
      reply(frame.id, {
        entries: [{ name: 'layout.ts', isDirectory: false }],
        total: 1,
        hasMore: false
      })
    )
    return
  }
  if (
    frame.type === 'request' &&
    frame.method === 'files.read' &&
    frame.params?.relativePath === 'src/layout.ts'
  ) {
    const content = 'export const padding = 16\n'
    queueMicrotask(() => reply(frame.id, { content, byteLength: content.length, truncated: false }))
    return
  }
  if (frame.type === 'request') {
    const taskResult = fixture.taskAction(frame.method, frame.params)
    if (taskResult !== undefined) {
      queueMicrotask(() => reply(frame.id, taskResult))
      return
    }
    if (frame.method === 'git.scm' && frame.params?.command) {
      const scmResult = fixture.folderScm[frame.params.command.kind]
      if (scmResult) {
        queueMicrotask(() => reply(frame.id, scmResult))
        return
      }
    }
  }
  const path = frame.params?.relativePath
  if (
    frame.type === 'request' &&
    path &&
    /\.(pdf|wav|webm)$/.test(path) &&
    (frame.method === 'files.stat' || frame.method === 'files.readChunk')
  ) {
    let bytes = media.get(path)
    if (!bytes) {
      bytes = mediaBytes(path)
      media.set(path, bytes)
    }
    void bytes.then(
      (data) => {
        if (frame.method === 'files.stat') {
          reply(frame.id, { size: data.byteLength, isDirectory: false, mtime: 1 })
          return
        }
        const offset = frame.params?.offset ?? 0
        const end = Math.min(offset + (frame.params?.length ?? data.length), data.length)
        let binary = ''
        for (let i = offset; i < end; i++) {
          binary += String.fromCharCode(data[i])
        }
        reply(frame.id, {
          contentBase64: btoa(binary),
          bytesRead: end - offset,
          eof: end === data.length
        })
      },
      () => refuse(frame.id, 'This browser could not render the fixture media.')
    )
    return
  }
  originalPost(json)
  if (frame.type === 'subscribe' && frame.method === 'terminal.subscribe') {
    const { cols = 80, rows = 24 } = frame.params?.viewport ?? {}
    queueMicrotask(() => emitEvent(frame.id, { ...fixture.terminalScrollback, cols, rows }))
  } else if (frame.type === 'subscribe' && Object.hasOwn(fixture.streams, frame.method)) {
    queueMicrotask(() => emitEvent(frame.id, fixture.streams[frame.method]))
  } else if (
    frame.type === 'subscribe' &&
    frame.method === 'browser.screencast' &&
    fixture.pane === 'browser'
  ) {
    queueMicrotask(() => {
      const canvas = demoFrame()
      emitBinary(frame.id, {
        format: 'jpeg',
        frameSeq: 1,
        b64: canvas.toDataURL('image/jpeg').split(',')[1],
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: canvas.width,
          deviceHeight: canvas.height,
          imageWidth: canvas.width,
          imageHeight: canvas.height,
          scrollOffsetX: 0,
          scrollOffsetY: 0,
          timestamp: 1
        }
      })
    })
  }
}

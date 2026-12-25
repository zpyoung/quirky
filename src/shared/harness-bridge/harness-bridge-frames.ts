// The wire between the host and its approved Pi extension: one JSON object a line, over a private
// socket. The plugin SDK holds the other end (`harness-bridge.js`).

import { z } from 'zod'
import type { HarnessModuleSettings } from './card-mode'

/** Newest last. A side that shares none of these is refused, and its chat goes on without modules. */
export const HARNESS_BRIDGE_VERSIONS = [1] as const

export const HARNESS_BRIDGE_SOCKET_ENV = 'QUIRKY_HARNESS_BRIDGE'

export const HARNESS_BRIDGE_LIMITS = {
  frameBytes: 64 * 1024,
  /** Calls one side may have waiting on the other. */
  waiting: 32,
  deadlineMs: 30_000
} as const

export const HARNESS_BRIDGE_ERROR_CODES = [
  'invalid',
  'too-large',
  'scope-mismatch',
  'run-mismatch',
  'module-off',
  'unknown-message',
  'unknown-command',
  'id-reused',
  'busy',
  'expired',
  'cancelled',
  'storage-full',
  'storage-unavailable',
  'failed'
] as const

export const HARNESS_BRIDGE_REFUSALS = [
  'version-unsupported',
  'extension-changed',
  'session-mismatch',
  'already-connected',
  'invalid-hello'
] as const

export type HarnessBridgeErrorCode = (typeof HARNESS_BRIDGE_ERROR_CODES)[number]
export type HarnessBridgeRefusal = (typeof HARNESS_BRIDGE_REFUSALS)[number]

export const harnessBridgeScopeSchema = z.object({
  host: z.string(),
  workspace: z.string(),
  session: z.string(),
  /** One provider process: a frame kept from an earlier one never applies to this one. */
  generation: z.string()
})
export type HarnessBridgeScope = z.infer<typeof harnessBridgeScopeSchema>

const id = z.string().min(1).max(128)
const name = z.string().min(1).max(64)
/** Which agent run of this process it belongs to, counted from 1; null for none. */
const run = z.number().int().positive().nullable()

const scoped = { id, scope: harnessBridgeScopeSchema }
const addressed = { ...scoped, run, module: name, name }
const deadlineMs = z.number().int().positive().max(HARNESS_BRIDGE_LIMITS.deadlineMs)
const error = z.object({
  code: z.string().max(64),
  message: z.string().max(1024).optional()
})

export const harnessHelloSchema = z.object({
  type: z.literal('hello'),
  versions: z.array(z.number().int().positive()).min(1).max(16),
  modules: z.array(name).max(64),
  sessionFile: z.string().min(1).max(4096),
  /** Pi's own reason for the load: `startup`, `reload` and so on. */
  reason: z.string().max(64),
  /** It follows the settings below. Without them, a module set to do nothing is left out instead. */
  settings: z.boolean().optional()
})
export type HarnessHello = z.infer<typeof harnessHelloSchema>

const replySchema = z.discriminatedUnion('ok', [
  z.object({ type: z.literal('reply'), ...scoped, ok: z.literal(true), result: z.unknown() }),
  z.object({ type: z.literal('reply'), ...scoped, ok: z.literal(false), error })
])

/** What the extension sends once it is welcome. */
export const harnessExtensionFrameSchema = z.union([
  z.object({ type: z.literal('request'), ...addressed, deadlineMs, params: z.unknown() }),
  z.object({ type: z.literal('event'), ...addressed, payload: z.unknown() }),
  z.object({ type: z.literal('cancel'), ...scoped }),
  replySchema
])
export type HarnessExtensionFrame = z.infer<typeof harnessExtensionFrameSchema>
export type HarnessCall = Extract<HarnessExtensionFrame, { type: 'request' | 'event' }>
export type HarnessReply = z.infer<typeof replySchema>

type FrameError = { code: HarnessBridgeErrorCode; message?: string }
type Scoped = { id: string; scope: HarnessBridgeScope }

/** What the host sends. */
export type HarnessHostFrame =
  | {
      type: 'welcome'
      version: number
      scope: HarnessBridgeScope
      modules: string[]
      settings?: HarnessModuleSettings
      limits: typeof HARNESS_BRIDGE_LIMITS
    }
  | { type: 'refused'; reason: HarnessBridgeRefusal; versions: readonly number[] }
  /** The modules that are on and how they are set, sent whenever either changes. */
  | {
      type: 'modules'
      scope: HarnessBridgeScope
      modules: string[]
      settings?: HarnessModuleSettings
    }
  | ({ type: 'reply'; ok: true; result: unknown } & Scoped)
  | ({ type: 'reply'; ok: false; error: FrameError } & Scoped)
  | ({ type: 'ack' } & Scoped)
  | ({ type: 'nack'; error: FrameError } & Scoped)
  | ({
      type: 'command'
      run: number | null
      module: string
      name: string
      deadlineMs: number
      params: unknown
    } & Scoped)
  /** Asks what became of a command that must not run twice. */
  | ({ type: 'ask' } & Scoped)

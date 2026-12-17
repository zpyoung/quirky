import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  statSync
} from 'node:fs'
import type { Socket } from 'node:net'
import { join } from 'node:path'
import { z } from 'zod'
import { createNdjsonParser, NDJSON_MAX_LINE_BYTES } from '../main-process-ndjson-framer'
import { unixSocketPathFits } from '../unix-socket-path-limit'
import {
  LocalModuleActivationActionSchema,
  LocalModuleActivationPlanSchema,
  LocalModuleTargetSchema,
  LocalModuleWindowEntrySchema
} from './activation-plan'
import { LocalModuleRevisionSchema } from './artifacts'
import type { LocalCliHandshake } from './cli-build'
import { LocalModuleCommandSchema, type LocalModuleResult } from './control'

export const LOCAL_MODULE_CLI_PROTOCOL = 1
export const LOCAL_MODULE_CLI_REQUEST_BYTES = 64 * 1024
export const LOCAL_MODULE_CLI_RESPONSE_BYTES = NDJSON_MAX_LINE_BYTES
export const LOCAL_MODULE_CLI_CONNECT_MS = 5_000
export const LOCAL_MODULE_CLI_COMMAND_MS = 5 * 60_000
export const LOCAL_MODULE_CLI_ENDPOINT_PREFIX = 'desktop-'

export const LocalModuleCliInstanceSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/i)
const token = z.string().regex(/^[0-9a-f]{64}$/)
const LocalModuleCliMetadataSchema = z.strictObject({
  version: z.literal(LOCAL_MODULE_CLI_PROTOCOL),
  instance: LocalModuleCliInstanceSchema,
  profile: z.string().regex(/^\d+:\d+$/),
  token
})
export type LocalModuleCliMetadata = z.infer<typeof LocalModuleCliMetadataSchema>

/** Mirrors LocalCliHandshakeSchema; defined here because cli-build imports this module. */
export const LocalModuleCliHandshakeSchema = z.strictObject({
  buildId: z.string().regex(/^[a-f0-9]{64}$/),
  protocol: z.int().positive(),
  instance: LocalModuleCliInstanceSchema
}) satisfies z.ZodType<LocalCliHandshake>

export const LocalModuleCliRequestSchema = z.strictObject({
  version: z.literal(LOCAL_MODULE_CLI_PROTOCOL),
  token,
  command: LocalModuleCommandSchema,
  // older hosts reject unknown fields, so only local CLI builds send it
  handshake: LocalModuleCliHandshakeSchema.optional()
})

const revision = LocalModuleRevisionSchema.optional()
const moduleIds = z.array(z.string())
const selection = { root: z.string(), selection: z.string(), moduleIds }
const diagnostic = z.object({
  message: z.string(),
  moduleId: z.string().optional(),
  importChain: moduleIds.optional()
})
const timing = z.object({
  compileMs: z.number().optional(),
  deliveryMs: z.number().optional(),
  commitMs: z.number().optional()
})
const revisionStates = z.object({
  desired: revision,
  staged: revision,
  active: revision,
  lastGood: revision
})
const explanation = z.object({
  moduleId: z.string(),
  target: LocalModuleTargetSchema,
  installed: z.boolean(),
  digest: z.string().optional(),
  kind: z.string().optional(),
  reason: z.string().optional(),
  line: z.number().optional(),
  loaderVariants: z.array(z.string()),
  importers: z.number(),
  action: LocalModuleActivationActionSchema,
  chain: moduleIds,
  windows: z.array(LocalModuleWindowEntrySchema)
})
export const LocalModuleResultSchema = z.object({
  status: z.object({
    enabled: z.boolean(),
    available: z.boolean(),
    instance: LocalModuleCliInstanceSchema,
    // host identity for local CLI builds; hosts that predate these fields omit them
    protocol: z.int().positive().optional(),
    version: z.string().optional(),
    isolated: z.boolean().optional(),
    revision: LocalModuleRevisionSchema,
    bindings: z.array(
      z.object({
        ...selection,
        id: z.string(),
        impactedModuleIds: moduleIds.optional(),
        state: z.enum(['building', 'active', 'paused', 'error']),
        activeRevision: revision,
        pendingRevision: revision,
        diagnostics: z.array(diagnostic).optional(),
        timing: timing.optional(),
        revisions: revisionStates.optional(),
        // A newer host's plan shape must not make an older CLI reject the whole status.
        plan: LocalModuleActivationPlanSchema.optional().catch(undefined)
      })
    ),
    windows: z.array(
      z.object({
        id: z.number(),
        entry: z.enum(['index', 'popout', 'space']).optional(),
        activeRevision: revision,
        pendingRevision: revision,
        timing: timing.optional(),
        error: z.string().optional()
      })
    ),
    error: z.string().optional()
  }),
  bindingId: z.string().optional(),
  preview: z
    .object({
      ...selection,
      impactedModuleIds: moduleIds.optional(),
      conflicts: z.array(z.object({ moduleId: z.string(), bindingId: z.string() })).optional(),
      diagnostics: z.array(diagnostic).optional()
    })
    .optional(),
  blockers: moduleIds.optional(),
  plan: LocalModuleActivationPlanSchema.optional().catch(undefined),
  explanations: z.array(explanation).optional().catch(undefined)
}) satisfies z.ZodType<LocalModuleResult>

export const LocalModuleCliResponseSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), result: LocalModuleResultSchema }),
  z.strictObject({ ok: z.literal(false), error: z.string() })
])
export type LocalModuleCliResponse = z.infer<typeof LocalModuleCliResponseSchema>

export function localModuleCliProfileKey(profileDirectory: string): string {
  const entry = statSync(profileDirectory, { bigint: true })
  if (!entry.isDirectory()) {
    throw new Error('The Quirky profile is not a directory.')
  }
  return `${entry.dev}:${entry.ino}`
}

function isPrivate(entry: { uid: number; mode: number }, uid: number): boolean {
  return entry.uid === uid && (entry.mode & 0o077) === 0
}

export function localModuleCliRegistry(create: boolean): { directory: string; uid: number } | null {
  const uid = process.geteuid?.()
  if (uid === undefined) {
    throw new Error('Local modules require a local desktop user.')
  }
  // Keep the bind path short even when Electron's profile path is long or contains multibyte text.
  const directory = `/tmp/.quirky-local-modules-${uid}`
  if (create) {
    mkdirSync(directory, { mode: 0o700, recursive: true })
  }
  const entry = lstatSync(directory, { throwIfNoEntry: false })
  if (!entry) {
    return null
  }
  if (!entry.isDirectory() || !isPrivate(entry, uid)) {
    throw new Error('The local modules CLI registry is not a private directory owned by this user.')
  }
  return { directory, uid }
}

export function localModuleCliPaths(directory: string): { metadata: string; socket: string } {
  const socket = join(directory, 'control.sock')
  if (!unixSocketPathFits(socket, 'darwin')) {
    throw new Error('The local modules CLI socket path is too long.')
  }
  return { metadata: join(directory, 'endpoint.json'), socket }
}

export function readLocalModuleCliMetadata(
  path: string,
  uid: number
): LocalModuleCliMetadata | null {
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (!entry?.isFile() || !isPrivate(entry, uid)) {
    return null
  }
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ELOOP' || error.code === 'EACCES')
    ) {
      return null
    }
    throw error
  }
  try {
    const file = fstatSync(fd)
    if (!file.isFile() || !isPrivate(file, uid) || file.size === 0 || file.size > 1024) {
      return null
    }
    const bytes = Buffer.allocUnsafe(file.size)
    if (readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) {
      return null
    }
    let raw: unknown
    try {
      raw = JSON.parse(bytes.toString('utf8'))
    } catch {
      return null
    }
    const parsed = LocalModuleCliMetadataSchema.safeParse(raw)
    return parsed.success ? parsed.data : null
  } finally {
    closeSync(fd)
  }
}

export type LocalModuleCliEndpoint = LocalModuleCliMetadata & { socket: string }

export function discoverLocalModuleCliEndpoints(
  target: { instance: string } | { profile: string }
): LocalModuleCliEndpoint[] {
  const registry = localModuleCliRegistry(false)
  if (!registry) {
    return []
  }
  const endpoints: LocalModuleCliEndpoint[] = []
  for (const name of readdirSync(registry.directory)) {
    if (
      !name.startsWith(LOCAL_MODULE_CLI_ENDPOINT_PREFIX) ||
      !/^[a-z0-9]{6}$/i.test(name.slice(LOCAL_MODULE_CLI_ENDPOINT_PREFIX.length))
    ) {
      continue
    }
    const directory = join(registry.directory, name)
    const entry = lstatSync(directory, { throwIfNoEntry: false })
    if (!entry?.isDirectory() || !isPrivate(entry, registry.uid)) {
      continue
    }
    const paths = localModuleCliPaths(directory)
    const metadata = readLocalModuleCliMetadata(paths.metadata, registry.uid)
    if (
      !metadata ||
      ('instance' in target
        ? metadata.instance !== target.instance
        : metadata.profile !== target.profile)
    ) {
      continue
    }
    const socket = lstatSync(paths.socket, { throwIfNoEntry: false })
    if (socket?.isSocket() && isPrivate(socket, registry.uid)) {
      endpoints.push({ ...metadata, socket: paths.socket })
    }
  }
  return endpoints
}

// Each connection carries at most one request and one response, with an absolute frame deadline.
export function readLocalModuleCliFrame(
  socket: Socket,
  maxBytes: number,
  timeoutMs: number
): Promise<unknown> {
  const { promise, resolve, reject } = Promise.withResolvers<unknown>()
  let settled = false

  function finish(complete: () => void): void {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timeout)
    socket.off('data', onData)
    socket.off('close', onClose)
    socket.off('end', onClose)
    complete()
  }

  function onClose(): void {
    finish(() => reject(new Error('The local modules CLI connection closed.')))
  }

  function onData(chunk: string): void {
    const newline = chunk.indexOf('\n')
    if (newline !== -1 && newline !== chunk.length - 1) {
      finish(() => reject(new Error('Expected one local modules CLI frame.')))
      return
    }
    parser.feed(chunk)
    if (newline !== -1 && !settled) {
      finish(() => reject(new Error('Expected a local modules CLI frame.')))
    }
  }

  const parser = createNdjsonParser(
    (frame) => finish(() => resolve(frame)),
    (error) => finish(() => reject(error)),
    { maxLineBytes: maxBytes }
  )
  const timeout = setTimeout(() => {
    finish(() => reject(new Error('The local modules CLI connection timed out.')))
  }, timeoutMs)
  socket.setEncoding('utf8')
  socket.on('data', onData)
  socket.once('close', onClose)
  socket.once('end', onClose)
  return promise
}

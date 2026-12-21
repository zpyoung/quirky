import { z } from 'zod'
import { isSafePluginRelativePath } from '../plugins/plugin-path-safety'

export const LOCAL_MODULE_ABI = 1
export const LOCAL_MODULE_FONT_WORKER_ID = 'src/main/local-modules/font-list.worker.ts'
export const LOCAL_MODULE_SCHEME = 'quirky-local-module'
export const LOCAL_MODULE_ORIGIN = `${LOCAL_MODULE_SCHEME}://artifact`

const MAX_ID_LENGTH = 1024
const MAX_MODULES = 32_768
const MAX_ARTIFACT_LENGTH = 32 * 1024 * 1024
const QUERY_PATTERN =
  /^[a-z0-9_-]+(?:=[a-z0-9_-][a-z0-9_.-]*)?(?:&[a-z0-9_-]+(?:=[a-z0-9_-][a-z0-9_.-]*)?)*$/i
const BASE64_PATTERN = /^[a-z0-9+/]*={0,2}$/i

function isSafeModulePath(path: string): boolean {
  return (
    path !== '__proto__' &&
    path !== 'constructor' &&
    path !== 'prototype' &&
    !/[\\%#]/.test(path) &&
    isSafePluginRelativePath(path)
  )
}

export function isSafeLocalModuleId(id: string): boolean {
  if (id.length > MAX_ID_LENGTH) {
    return false
  }
  const separator = id.indexOf('?')
  if (separator === -1) {
    return isSafeModulePath(id)
  }
  return isSafeModulePath(id.slice(0, separator)) && QUERY_PATTERN.test(id.slice(separator + 1))
}

export const LocalModuleIdSchema = z.string().refine(isSafeLocalModuleId, 'Unsafe local module ID')
export const LocalModuleBindingIdSchema = z.string().regex(/^[a-z0-9_-]{1,128}$/i)
export const LocalModuleRevisionSchema = z.int().nonnegative()
export const LocalModuleKindSchema = z.enum([
  'component',
  'helper',
  'stateful',
  'root',
  'style',
  'asset',
  'worker'
])
export type LocalModuleKind = z.infer<typeof LocalModuleKindSchema>

const dependencyKey = z
  .string()
  .max(MAX_ID_LENGTH)
  .refine((key) => {
    if (key.startsWith('virtual:') || key.startsWith('node:')) {
      return isSafeLocalModuleId(key.slice(key.indexOf(':') + 1))
    }
    return isSafeLocalModuleId(key)
  }, 'Unsafe local module dependency key')
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const exportNames = z.array(z.string().max(MAX_ID_LENGTH)).max(MAX_MODULES)
const artifactBody = z.string().max(MAX_ARTIFACT_LENGTH)

// Zod records discard __proto__ before validating keys; reject it at the boundary instead.
const recordInput = z
  .unknown()
  .refine(
    (value) => value !== null && typeof value === 'object' && !Object.hasOwn(value, '__proto__'),
    'Expected a record without prototype keys'
  )

export const LocalModuleImportSchema = z.strictObject({
  spec: z
    .string()
    .min(1)
    .max(MAX_ID_LENGTH)
    .refine((value) => !value.includes('\0')),
  key: dependencyKey,
  names: exportNames,
  lazy: z.boolean().optional(),
  reexport: z.boolean().optional(),
  bindings: z
    .array(
      z.strictObject({
        imported: z.string().max(MAX_ID_LENGTH),
        exported: z.string().max(MAX_ID_LENGTH)
      })
    )
    .max(MAX_MODULES)
    .optional()
})
export type LocalModuleImport = z.infer<typeof LocalModuleImportSchema>

export const LocalModuleEntrySchema = z.strictObject({
  id: LocalModuleIdSchema,
  digest,
  imports: z.array(LocalModuleImportSchema).max(MAX_MODULES),
  exports: exportNames,
  localBindings: z
    .array(
      z.strictObject({
        local: z.string().max(MAX_ID_LENGTH),
        exported: z.string().max(MAX_ID_LENGTH)
      })
    )
    .max(MAX_MODULES)
    .optional(),
  kind: LocalModuleKindSchema,
  chunk: LocalModuleIdSchema.optional(),
  annotated: z.boolean().optional(),
  compilerOutput: z.boolean().optional(),
  requires: exportNames.optional(),
  /** Why the build classified this module, such as the root reason for a protected module. */
  reason: z.string().max(8192).optional(),
  /** 1-based source line of the statement that forced the classification. */
  line: z.int().positive().optional(),
  /** A guarded boot can evaluate this module even if the edit adds initialization effects. */
  bootFactory: z.boolean().optional(),
  /** React refresh families with their full hook signature digest, for remount planning. */
  families: z
    .array(
      z.strictObject({
        name: z.string().max(MAX_ID_LENGTH),
        signature: digest,
        forceReset: z.boolean().optional()
      })
    )
    .max(MAX_MODULES)
    .optional()
})
export type LocalModuleEntry = z.infer<typeof LocalModuleEntrySchema>

export const LocalModuleGraphSchema = z
  .strictObject({
    abi: z.literal(LOCAL_MODULE_ABI),
    /** The companion ships boot factories; roots without one cannot change through a window boot. */
    boot: z.boolean().optional(),
    modules: recordInput.pipe(z.record(LocalModuleIdSchema, LocalModuleEntrySchema)),
    packages: recordInput.pipe(z.record(dependencyKey, exportNames))
  })
  .refine(
    ({ modules }) => {
      for (const id in modules) {
        if (modules[id]?.id !== id) {
          return false
        }
      }
      return true
    },
    { path: ['modules'], message: 'Module IDs must match their graph keys' }
  )
export type LocalModuleGraph = z.infer<typeof LocalModuleGraphSchema>

const buildVersion = {
  bindingId: LocalModuleBindingIdSchema,
  epoch: z.int().nonnegative(),
  sequence: z.int().nonnegative(),
  baseRevision: LocalModuleRevisionSchema
}

export const LocalModuleBuildInputSchema = z.strictObject({
  ...buildVersion,
  // Text sources are UTF-8 strings; binary source bytes are base64 strings.
  sources: recordInput.pipe(z.record(LocalModuleIdSchema, artifactBody))
})
export type LocalModuleBuildInput = z.infer<typeof LocalModuleBuildInputSchema>

export const LocalModuleCompiledEntrySchema = LocalModuleEntrySchema.extend({
  // JS and CSS bodies are text. Asset bodies are base64; hashes cover the decoded bytes.
  body: artifactBody,
  hash: digest,
  style: z.strictObject({ body: artifactBody, hash: digest }).optional()
}).refine(
  ({ kind, body }) => kind !== 'asset' || (body.length % 4 === 0 && BASE64_PATTERN.test(body)),
  { path: ['body'], message: 'Asset body must be base64' }
)
export type LocalModuleCompiledEntry = z.infer<typeof LocalModuleCompiledEntrySchema>

function hasUniqueModuleIds(modules: { id: string }[]): boolean {
  const ids = new Set<string>()
  for (const { id } of modules) {
    if (ids.has(id)) {
      return false
    }
    ids.add(id)
  }
  return true
}

export const LocalModuleBuildSchema = z
  .strictObject({
    ...buildVersion,
    modules: z.array(LocalModuleCompiledEntrySchema).max(MAX_MODULES)
  })
  .refine(({ modules }) => hasUniqueModuleIds(modules), {
    path: ['modules'],
    message: 'Duplicate build module IDs'
  })
export type LocalModuleBuild = z.infer<typeof LocalModuleBuildSchema>

const artifactUrlPrefix = `${LOCAL_MODULE_ORIGIN}/`
const artifactUrl = z
  .string()
  .max(2048)
  .refine((url) => {
    if (!url.startsWith(artifactUrlPrefix)) {
      return false
    }
    const path = url.slice(artifactUrlPrefix.length)
    return /^[a-z0-9._/-]+$/i.test(path) && isSafeModulePath(path)
  }, 'Expected a local module artifact URL')

export const LocalModuleSnapshotModuleSchema = z.strictObject({
  id: LocalModuleIdSchema,
  kind: LocalModuleKindSchema,
  bindingId: LocalModuleBindingIdSchema,
  digest,
  url: artifactUrl,
  imports: z.array(LocalModuleImportSchema).max(MAX_MODULES).optional(),
  requires: exportNames.optional(),
  styleUrl: artifactUrl.optional()
})
export type LocalModuleSnapshotModule = z.infer<typeof LocalModuleSnapshotModuleSchema>

export const LocalModuleSnapshotSchema = z
  .strictObject({
    revision: LocalModuleRevisionSchema,
    modules: z.array(LocalModuleSnapshotModuleSchema).max(MAX_MODULES),
    chatOverride: z.boolean(),
    /** Modules whose component identity may reset in this revision, approved by an activation plan. */
    remount: z.array(LocalModuleIdSchema).max(MAX_MODULES).optional(),
    /** Entries whose next boot evaluates this revision's root overlays; live windows defer them. */
    boot: z
      .strictObject({
        planId: digest,
        entries: z
          .array(z.enum(['index', 'popout', 'space']))
          .min(1)
          .max(3),
        /** The plan each entry booted with; a document started under another plan waits for its reload. */
        plans: z.partialRecord(z.enum(['index', 'popout', 'space']), digest).optional()
      })
      .optional()
  })
  .refine(({ modules }) => hasUniqueModuleIds(modules), {
    path: ['modules'],
    message: 'Duplicate snapshot module IDs'
  })
export type LocalModuleSnapshot = z.infer<typeof LocalModuleSnapshotSchema>

export const LocalModuleAckSchema = z
  .strictObject({
    revision: LocalModuleRevisionSchema,
    error: z.string().min(1).max(8192).optional(),
    failedId: LocalModuleIdSchema.optional(),
    deferred: z.boolean().optional(),
    installed: z.boolean().optional()
  })
  .refine(({ installed, deferred }) => installed === undefined || deferred === true, {
    path: ['installed'],
    message: 'Only a deferred revision may report a return to installed modules'
  })
  .refine(
    ({ deferred, error, failedId }) => !deferred || (error !== undefined && failedId === undefined),
    {
      path: ['deferred'],
      message: 'A deferred revision needs a reason, not a failing module'
    }
  )
  .refine(({ error, failedId }) => failedId === undefined || error !== undefined, {
    path: ['failedId'],
    message: 'A failed module ID requires an error'
  })
export type LocalModuleAck = z.infer<typeof LocalModuleAckSchema>

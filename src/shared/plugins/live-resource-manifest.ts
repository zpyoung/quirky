import { z } from 'zod'
import { resourceFieldPaths } from './live-resources'
import { pluginCommandIdSchema } from './plugin-manifest-fields'
import { isQualifiedPluginKey } from './plugin-tab-key'
import { workflowKey } from './workflow-key'

const qualifiedKey = z.string().refine(isQualifiedPluginKey, 'must be a publisher.id key')
const schemaVersion = z.number().int().positive()
const isUnique = (values: readonly unknown[]) => new Set(values).size === values.length

const fieldPaths = resourceFieldPaths.refine(
  (paths) => !paths.some((path) => paths.some((other) => other.startsWith(`${path}.`))),
  'must not declare both a field and a path inside it'
)

/** Agents read this, so it is one short line that hides nothing. */
const agentText = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u, 'must be one line of visible text')

/** The two manifest families, spread into `contributes`. */
export const liveResourceContributions = {
  liveResources: z
    .array(
      z.strictObject({
        type: workflowKey,
        keyspace: z.number().int().positive(),
        handler: pluginCommandIdSchema,
        versions: z
          .array(
            z.strictObject({
              schema: schemaVersion,
              fields: fieldPaths,
              /** The owner's paired devices may read this version. Without it they get none. */
              paired: z.literal(true).optional()
            })
          )
          .min(1)
          .max(4)
          .refine((versions) => isUnique(versions.map(({ schema }) => schema))),
        consumers: z.array(qualifiedKey).min(1).max(32).refine(isUnique),
        /** Lists the type in its consumers' agent catalogs. Without it, no catalog names the type. */
        catalog: z
          .strictObject({
            description: agentText,
            key: z.strictObject({
              description: agentText,
              /** The only keys there are, for a type with a fixed set. */
              only: z.array(workflowKey).min(1).max(16).refine(isUnique).optional()
            })
          })
          .optional(),
        /** Bounds the reads behind one derived view. */
        sources: z
          .array(
            z.strictObject({
              id: workflowKey,
              pluginKey: qualifiedKey,
              type: workflowKey,
              schemas: z.array(schemaVersion).min(1).max(4).refine(isUnique),
              fields: resourceFieldPaths
            })
          )
          .min(1)
          .max(4)
          .optional()
      })
    )
    .min(1)
    .max(16)
    .optional(),
  liveResourceReads: z
    .array(
      z.strictObject({
        pluginKey: qualifiedKey,
        type: workflowKey,
        schemas: z.array(schemaVersion).min(1).max(4).refine(isUnique)
      })
    )
    .min(1)
    .max(32)
    .optional()
}
type LiveResourceContributions = z.infer<z.ZodObject<Required<typeof liveResourceContributions>>>

type ProvidedResource = NonNullable<LiveResourceContributions['liveResources']>[number]

/** A path stands for itself and every path inside it. */
export function coversField(path: string, field: string): boolean {
  return field === path || field.startsWith(`${path}.`)
}

type LiveResourceManifest = {
  publisher: string
  id: string
  main?: string
  requires?: Record<string, number>
  contributes: Partial<LiveResourceContributions> & {
    commands: { id: string }[]
    tools?: string
    chatWorkflows?: { handler: string }[]
    provides?: { handler: string }[]
  }
}

/** Rejects a declaration without its contract or capability, and a handler anything else can run. */
export function validateLiveResources(
  manifest: LiveResourceManifest,
  has: (kind: string) => boolean,
  reject: (message: string) => void,
  commandLimit: number
): void {
  const { publisher, id, main, requires, contributes } = manifest
  const { liveResources: provided, liveResourceReads: reads } = contributes
  const isUsed = Boolean(provided || reads)
  if (
    has('liveResources:provide') !== Boolean(provided) ||
    has('liveResources:read') !== Boolean(reads) ||
    (requires?.liveResources === 1) !== isUsed
  ) {
    reject('liveResources@1 requires a declaration and the matching capability')
  }
  if (
    requires?.resourceCatalog &&
    (!reads || !contributes.tools || !has('toolSource:read') || requires.toolSource !== 1)
  ) {
    reject('resourceCatalog@1 requires liveResourceReads, a tool catalog and toolSource@1')
  }
  if (!isUsed) {
    return
  }
  if (!has('projects:read') || requires?.projects !== 1 || requires.invocation !== 1) {
    reject('liveResources requires projects@1, invocation@1 and projects:read')
  }
  const ownKey = `${publisher}.${id}`
  const publicHandlers = [
    ...contributes.commands.map((command) => command.id),
    ...(contributes.chatWorkflows ?? []).map(({ handler }) => handler),
    ...(contributes.provides ?? []).map(({ handler }) => handler)
  ]
  const handlers = (provided ?? []).map(({ handler }) => handler)
  if (
    (provided && (!main || requires?.commands !== 1)) ||
    !isUnique(handlers) ||
    handlers.some((handler) => publicHandlers.includes(handler)) ||
    publicHandlers.length + handlers.length > commandLimit
  ) {
    reject('Live resources require a worker, commands@1 and a handler nothing else uses')
  }
  if (
    !isUnique((provided ?? []).map(({ type }) => type)) ||
    !isUnique((reads ?? []).map(({ pluginKey, type }) => JSON.stringify([pluginKey, type]))) ||
    provided?.some(({ consumers }) => consumers.includes(ownKey)) ||
    reads?.some(({ pluginKey }) => pluginKey === ownKey)
  ) {
    reject('Live resources must name each type once and only other plugins')
  }
  if (provided?.some((resource) => !hasValidSources(resource, ownKey, contributes))) {
    reject('A derived live resource must name sources it can read and the fields each one fills')
  }
}

/** A derived source would allow cycles, so sources are only types that read their own data. */
function hasValidSources(
  { sources = [], versions }: ProvidedResource,
  ownKey: string,
  { liveResources = [], liveResourceReads = [] }: LiveResourceManifest['contributes']
): boolean {
  const declared = versions.flatMap(({ fields }) => fields)
  return (
    isUnique(sources.map(({ id }) => id)) &&
    isUnique(sources.map(({ pluginKey, type }) => JSON.stringify([pluginKey, type]))) &&
    sources.every(({ pluginKey, type, schemas, fields }) => {
      const own = liveResources.find((resource) => resource.type === type)
      const read = liveResourceReads.find(
        (candidate) => candidate.pluginKey === pluginKey && candidate.type === type
      )
      const known =
        pluginKey === ownKey
          ? own && !own.sources && own.versions.map(({ schema }) => schema)
          : read?.schemas
      return (
        schemas.every((schema) => known && known.includes(schema)) &&
        fields.every((field) => declared.some((path) => coversField(field, path)))
      )
    })
  )
}

import { z } from 'zod'
import { pluginCommandIdSchema } from './plugin-manifest-fields'
import { isQualifiedPluginKey } from './plugin-tab-key'
import { workflowKey } from './workflow-key'

/** The host itself, as a consumer of a provider. No plugin can have this key. */
export const HOST_REQUEST_CONSUMER = 'quirky.host'

const remoteCommand = z.strictObject({
  pluginKey: workflowKey,
  name: workflowKey,
  version: z.number().int().positive()
})
export const requestContributions = {
  provides: z
    .array(
      z.strictObject({
        name: workflowKey,
        version: z.number().int().positive(),
        handler: pluginCommandIdSchema,
        consumers: z.array(workflowKey).min(1).max(32)
      })
    )
    .min(1)
    .max(64)
    .optional(),
  requests: z
    .array(
      remoteCommand.extend({
        dependencies: z.array(remoteCommand).min(1).max(8).optional()
      })
    )
    .min(1)
    .max(64)
    .optional(),
  exports: z
    .array(
      z.strictObject({
        name: workflowKey,
        version: z.number().int().positive(),
        command: pluginCommandIdSchema,
        consumers: z.array(workflowKey).min(1).max(16),
        input: z.enum(['empty', 'id']),
        output: z.enum(['status-list', 'text', 'number'])
      })
    )
    .max(32)
    .optional(),
  calls: z.array(remoteCommand).max(32).optional()
}

type RequestTarget = z.infer<typeof remoteCommand>
function uniqueTargets(targets: RequestTarget[]) {
  return (
    new Set(targets.map((r) => JSON.stringify([r.pluginKey, r.name, r.version]))).size ===
    targets.length
  )
}

function validRequestTargets(
  requests: NonNullable<z.infer<typeof requestContributions.requests>>,
  owner: string
) {
  return (
    uniqueTargets(requests) &&
    requests.every(
      ({ pluginKey, dependencies = [] }) =>
        isQualifiedPluginKey(pluginKey) &&
        uniqueTargets(dependencies) &&
        dependencies.every(
          (target) =>
            isQualifiedPluginKey(target.pluginKey) &&
            target.pluginKey !== pluginKey &&
            target.pluginKey !== owner
        )
    )
  )
}

type RequestManifest = {
  publisher: string
  id: string
  main?: string
  requires?: Record<string, number>
  contributes: {
    commands: { id: string }[]
    chatWorkflows?: { handler: string }[]
    provides?: z.infer<typeof requestContributions.provides>
    requests?: z.infer<typeof requestContributions.requests>
  }
}

/** Whether the plugin declares that the host may ask it this operation. */
export function answersHost(
  { contributes: { provides = [] } }: Pick<RequestManifest, 'contributes'>,
  operation: { name: string; version: number }
): boolean {
  return provides.some(
    ({ name, version, consumers }) =>
      name === operation.name &&
      version === operation.version &&
      consumers.includes(HOST_REQUEST_CONSUMER)
  )
}

export function validateRequestDeclarations(
  manifest: RequestManifest,
  has: (kind: string) => boolean,
  reject: (message: string) => void,
  commandLimit: number
): void {
  const {
    commands,
    chatWorkflows: routes = [],
    provides = [],
    requests = []
  } = manifest.contributes
  if (
    requests.some((r) => r.dependencies) !==
    (manifest.requires?.['requests.dependencies'] === 1)
  ) {
    reject('Request dependencies require requests.dependencies@1')
  }
  if (provides.length || requests.length) {
    const handlers = provides.map((p) => p.handler)
    if (
      !manifest.main ||
      !has('projects:read') ||
      manifest.requires?.invocation !== 1 ||
      manifest.requires.requests !== 1 ||
      manifest.requires.commands !== 1 ||
      (requests.length && !has('requests:send')) ||
      new Set(handlers).size !== handlers.length ||
      commands.length + routes.length + handlers.length > commandLimit ||
      commands.some((c) => handlers.includes(c.id)) ||
      routes.some((r) => handlers.includes(r.handler)) ||
      new Set(provides.map((p) => JSON.stringify([p.name, p.version]))).size !== provides.length ||
      provides.some((p) => p.consumers.some((key) => !isQualifiedPluginKey(key))) ||
      !validRequestTargets(requests, `${manifest.publisher}.${manifest.id}`)
    ) {
      reject('Invalid scoped request declaration')
    }
  }
}

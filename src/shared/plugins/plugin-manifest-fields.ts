import { isQualifiedPluginKey } from './plugin-tab-key'
import { workflowKey } from './plugin-workflows'
import { z } from 'zod'
import { isSafePluginRelativePath } from './plugin-path-safety'
import { isSafePluginId } from './plugin-id-format'
import { toolName } from './plugin-tools'

export { isPluginManifestId, isSafePluginId, PLUGIN_ID_MAX_LENGTH } from './plugin-id-format'

export const pluginIdSchema = z
  .string()
  .refine(isSafePluginId, 'must be kebab-case (a-z, 0-9, dashes) and not a reserved name')

// Why: every declared artifact stays inside the immutable plugin root; realpath
// containment separately rejects symlink escapes when the artifact is read.
export const pluginRelativePathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(isSafePluginRelativePath, 'must be a portable relative path inside the plugin directory')

// Directory contributions accept the conventional trailing slash but store a
// canonical path so hashing, materialization, and cleanup use one identity.
export const pluginRelativeDirectorySchema = z
  .string()
  .min(1)
  .max(1024)
  .transform((value) => value.replace(/[\\/]+$/, ''))
  .refine(isSafePluginRelativePath, 'must be a portable relative path inside the plugin directory')

export const pluginCommandIdSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/, 'must be a portable command id')

export const pluginActionContributions = {
  botActions: z.array(toolName).min(1).max(16).optional(),
  avatarActions: z.array(toolName).min(1).max(16).optional(),
  avatarReadActions: z.array(toolName).min(1).max(16).optional(),
  /** Record creation authorized by the user turn's project scope, never by bot or inbox scope. */
  avatarCreateActions: z
    .array(
      z.strictObject({
        name: toolName,
        summary: z.string().trim().min(1).max(128)
      })
    )
    .min(1)
    .max(16)
    .optional(),
  /** Status-only edits with id, ifRevision, status and an optional cancellation reason. */
  avatarStatusActions: z
    .array(z.strictObject({ name: toolName, summary: z.string().trim().min(1).max(128) }))
    .min(1)
    .max(16)
    .optional(),
  /** Writes the owner always approves from what their `preview` read says they would change. */
  avatarPreviewActions: z
    .array(
      z.strictObject({
        name: toolName,
        summary: z.string().trim().min(1).max(128),
        preview: toolName
      })
    )
    .min(1)
    .max(16)
    .optional()
}

export function contributesPluginActions(contributes: {
  [Name in keyof typeof pluginActionContributions]?: unknown
}): boolean {
  return [
    contributes.botActions,
    contributes.avatarActions,
    contributes.avatarReadActions,
    contributes.avatarCreateActions,
    contributes.avatarStatusActions,
    contributes.avatarPreviewActions
  ].some(Boolean)
}

const slotTitle = z.string().trim().min(1).max(64)
const badgeTitle = slotTitle.refine((value) => value.includes('{count}'))
const panelBadge = z.strictObject({
  command: pluginCommandIdSchema,
  label: badgeTitle,
  slot: pluginCommandIdSchema.optional(),
  translations: z.partialRecord(z.enum(['en', 'es', 'fr', 'ko', 'ja', 'zh']), badgeTitle).optional()
})
export const panelContributionSchema = z.object({
  id: pluginIdSchema,
  title: z.string().min(1).max(256),
  /** Lucide icon name rendered in application chrome. */
  icon: z.string().min(1).max(64).optional(),
  /** HTML entry rendered inside a sandboxed panel frame. */
  entry: pluginRelativePathSchema,
  /** Where the panel renders; an absent value means `sidebar`. */
  clientApi: z.literal(1).optional(),
  badge: panelBadge.optional(),
  dock: z.literal(true).optional(),
  location: z.enum(['sidebar', 'main', 'page']).optional()
})

export const commandContributionSchema = z.object({
  id: pluginCommandIdSchema,
  title: z.string().min(1).max(256),
  context: z.enum(['global', 'worktree']).optional(),
  openPanel: pluginIdSchema.optional(),
  /** Opens the panel over the current view instead of in a tab. */
  presentation: z.literal('dialog').optional(),
  selection: z.enum(['project', 'editor']).optional(),
  /** Built-in action aliases remain declarative and do not activate a worker. */
  internal: z.literal(true).optional(),
  action: pluginCommandIdSchema.optional()
})

export const nativeSlot = z.strictObject({
  id: pluginCommandIdSchema,
  location: z.enum([
    'workspace',
    'workspace-badge',
    'status',
    'settings',
    'project',
    'group',
    'projectSettings'
  ]),
  icon: z.enum(['history', 'list', 'check', 'settings', 'clock', 'play', 'layers', 'shield']),
  when: z.enum(['always', 'workspace', 'folder', 'worktree']),
  title: slotTitle,
  keywords: z.array(slotTitle).max(12).optional(),
  translations: z.partialRecord(z.enum(['en', 'es', 'fr', 'ko', 'ja', 'zh']), slotTitle).optional(),
  command: pluginCommandIdSchema,
  panel: pluginIdSchema.optional(),
  sidebar: z.strictObject({ command: pluginCommandIdSchema }).optional()
})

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

export function validRequestTargets(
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

export const PLUGIN_V2_CONTRACTS = new Map([
  ['commands', 1],
  ['tools', 1],
  ['avatarActions', 1],
  ['avatarReadActions', 1],
  ['avatarCreateActions', 1],
  ['avatarStatusActions', 1],
  ['avatarPreviewActions', 1],
  ['botActions', 1],
  ['botItems', 1],
  ['projectAlerts', 1],
  ['toolSource', 1],
  ['editorLocation', 1],
  ['executionSnapshots', 1],
  ['sourceSnapshots', 1],
  ['agentUsage', 1],
  ['workspaces', 1],
  ['sessions', 1],
  ['sessions.directory', 1],
  ['sessions.children', 1],
  ['executionLeases', 1],
  ['jobs.waits', 1],
  ['checks', 1],
  ['ownerApprovals', 1],
  ['ownerApprovals.updates', 1],
  ['ownerApprovals.occurredAt', 1],
  ['panels.project', 1],
  ['panels.mobile', 1],
  ['panels.shortcuts', 1],
  ['panels.slots', 1],
  ['panels.menus', 1],
  ['panels.settings', 1],
  ['panels.badges', 1],
  ['panels.dock', 1],
  ['panels.dialog', 1],
  ['invocation', 1],
  ['chat.workflows', 1],
  ['ui.slots', 1],
  ['sidebar', 1],
  ['consultExports', 1],
  ['storage', 1],
  ['secrets', 1],
  ['services', 1],
  ['projects', 1],
  ['projects.relatedReads', 1],
  ['pullRequests', 1],
  ['repositoryReviews', 1],
  ['profile', 1],
  ['profile.setup', 1],
  ['records', 1],
  ['jobs', 1],
  ['schedules', 1],
  ['agents', 1],
  ['agentHarness', 1],
  ['chatView', 1],
  ['requests', 1],
  ['requests.dependencies', 1],
  ['availability', 1],
  ['plugins', 1]
])

// Why: v0 supports only the ">=x.y.z" form. A closed grammar keeps the gate
// predictable; richer ranges can be added without breaking old manifests.
export const quirkyEngineRangeSchema = z
  .string()
  .max(64)
  .regex(/^>=\d+\.\d+\.\d+$/, 'must be a ">=x.y.z" version range')

/** v0 engines gate: supports the ">=x.y.z" grammar the schema enforces.
 *  Prerelease/build suffixes on the host version are ignored for ordering. */
export function satisfiesQuirkyEngineRange(hostVersion: string, range: string): boolean {
  const minimum = range.slice(2)
  const parse = (value: string): number[] =>
    value
      .split(/[-+]/)[0]!
      .split('.')
      .map((part) => Number.parseInt(part, 10) || 0)
  const host = parse(hostVersion)
  const min = parse(minimum)
  for (let i = 0; i < 3; i++) {
    const a = host[i] ?? 0
    const b = min[i] ?? 0
    if (a !== b) {
      return a > b
    }
  }
  return true
}

export const pluginDataSchema = z.strictObject({
  min: z.number().int().positive(),
  max: z.number().int().positive(),
  write: z.number().int().positive(),
  additions: z
    .array(
      z.strictObject({
        version: z.number().int().min(2),
        collection: workflowKey,
        field: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/),
        value: z.union([z.boolean(), z.number(), z.string().max(1024), z.null()])
      })
    )
    .max(64)
    .optional()
})

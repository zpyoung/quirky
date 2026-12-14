import { toolName } from './plugin-tools'
import { isQualifiedPluginKey } from './plugin-tab-key'
import { chatContribution, chatScopes } from './chat-workflow'
import { workflowKey, workflowCapabilities } from './plugin-workflows'
import { z } from 'zod'
import { pluginCapabilitySchema } from './plugin-capabilities'
import {
  PLUGIN_AGENT_PROFILE_LIMIT,
  PLUGIN_KEYBINDING_LIMIT,
  PLUGIN_LANGUAGE_PACK_LIMIT,
  PLUGIN_VM_RECIPE_LIMIT,
  pluginAgentProfileContributionSchema,
  pluginKeybindingContributionSchema,
  pluginLanguagePackContributionSchema,
  pluginVmRecipeContributionSchema
} from './plugin-content-pack-contributions'
import {
  PLUGIN_V2_CONTRACTS,
  quirkyEngineRangeSchema,
  nativeSlot,
  panelContributionSchema,
  commandContributionSchema,
  requestContributions,
  validRequestTargets,
  pluginCommandIdSchema,
  pluginIdSchema,
  pluginRelativePathSchema
} from './plugin-manifest-fields'
import { validatePluginManifestContributions } from './plugin-manifest-contribution-validation'
import { serviceContributionSchema } from './plugin-service-manifest'

/**
 * Plugin manifest v1 (`quirky-plugin.json` at the plugin root). The
 * `contributes` key names deliberately mirror common Electron-ecosystem
 * manifest conventions so future adapters stay cheap.
 *
 * Lives in `shared` so the desktop app, the headless `quirky serve` runtime,
 * the relay, and the CLI validate manifests identically (SSH/remote parity).
 *
 * Everything here is EXPERIMENTAL: no compatibility promises until pluginApi
 * v1 freezes (see the plugin roadmap).
 */

const SEMVER_RE =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
export const PLUGIN_PANEL_LIMIT = 64
export const PLUGIN_COMMAND_LIMIT = 256
export const PLUGIN_SERVICE_LIMIT = 4

/** Domain events a plugin can subscribe to in v0. Closed set: server-side
 *  filtering means plugins only ever receive what they subscribed to. */
export const PLUGIN_EVENT_NAMES = [
  'worktree.created',
  'worktree.removed',
  'agent.status.changed'
] as const
export const PLUGIN_EVENT_SUBSCRIPTION_LIMIT = PLUGIN_EVENT_NAMES.length

export const PLUGIN_WORKER_EVENT_NAMES = [
  ...PLUGIN_EVENT_NAMES,
  'pipeline.run.changed',
  'agent.session.completed',
  'pullRequest.observed'
] as const
export type PluginEventName = (typeof PLUGIN_WORKER_EVENT_NAMES)[number]

const eventContributionSchema = z.object({
  on: z.enum(PLUGIN_WORKER_EVENT_NAMES)
})

export { PLUGIN_V2_CONTRACTS }

export type PluginSlot = z.infer<typeof nativeSlot>

const pluginManifestObject = z.object({
  manifestVersion: z.literal(1),
  id: pluginIdSchema,
  /** Publisher slug; canonical identity is `<publisher>.<id>` — bare-id
   *  global uniqueness is unverifiable without a registry. */
  publisher: pluginIdSchema,
  name: z.string().min(1).max(256),
  version: z.string().regex(SEMVER_RE, 'must be semver'),
  description: z.string().max(4096).optional(),
  author: z
    .object({ name: z.string().min(1).max(256), url: z.string().max(2048).optional() })
    .optional(),
  repository: z.string().max(2048).optional(),
  icon: pluginRelativePathSchema.optional(),
  /** Minimum host version gate; the host refuses to load below it. */
  engines: z.object({ quirky: quirkyEngineRangeSchema }),
  /** Host-API major version this plugin targets. */
  pluginApi: z.union([z.literal(1), z.literal(2)]),
  dataSchema: z
    .strictObject({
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
    .optional(),
  requires: z.record(z.string().min(1).max(128), z.number().int().positive()).optional(),
  /** Node entry executed inside the out-of-process plugin worker. */
  main: pluginRelativePathSchema.optional(),
  profileSetup: z.literal('setup.mjs').optional(),
  contributes: z
    .object({
      tools: pluginCommandIdSchema.optional(),
      botActions: z.array(toolName).min(1).max(16).optional(),
      avatarActions: z.array(toolName).min(1).max(16).optional(),
      chatWorkflows: z.array(chatContribution).min(1).max(8).optional(),
      slots: z.array(nativeSlot).max(16).optional(),
      jobs: z
        .array(
          z.strictObject({
            id: workflowKey,
            onActivation: z.literal(true).optional(),
            version: z.number().int().positive(),
            command: pluginCommandIdSchema
          })
        )
        .max(32)
        .optional(),
      ...requestContributions,
      consultExports: nativeSlot
        .pick({ title: true, translations: true, command: true })
        .optional(),
      panelCommands: z
        .array(
          z.strictObject({
            id: pluginCommandIdSchema,
            access: z.enum(['read', 'preferences', 'projects', 'project'])
          })
        )
        .max(PLUGIN_COMMAND_LIMIT)
        .optional(),
      panels: z.array(panelContributionSchema).max(PLUGIN_PANEL_LIMIT).default([]),
      services: z.array(serviceContributionSchema).max(PLUGIN_SERVICE_LIMIT).optional(),
      commands: z.array(commandContributionSchema).max(PLUGIN_COMMAND_LIMIT).default([]),
      events: z.array(eventContributionSchema).max(PLUGIN_EVENT_SUBSCRIPTION_LIMIT).default([]),
      languagePacks: z
        .array(pluginLanguagePackContributionSchema)
        .max(PLUGIN_LANGUAGE_PACK_LIMIT)
        .default([]),
      keybindings: z
        .array(pluginKeybindingContributionSchema)
        .max(PLUGIN_KEYBINDING_LIMIT)
        .default([]),
      vmRecipes: z.array(pluginVmRecipeContributionSchema).max(PLUGIN_VM_RECIPE_LIMIT).default([]),
      agents: z
        .array(pluginAgentProfileContributionSchema)
        .max(PLUGIN_AGENT_PROFILE_LIMIT)
        .default([])
    })
    .strict()
    // Why prefault: runs `{}` through the schema, so every family's own default applies.
    .prefault({}),
  capabilities: z.array(pluginCapabilitySchema).max(32).default([])
})

export const pluginManifestSchema = pluginManifestObject.superRefine((manifest, ctx) => {
  validatePluginManifestContributions(manifest, ctx)
  const {
    panelCommands,
    commands,
    services,
    events,
    agents,
    vmRecipes,
    keybindings,
    languagePacks
  } = manifest.contributes
  const has = (kind: string) => manifest.capabilities.some((c) => c.kind === kind)
  const reject = (message: string) => ctx.addIssue({ code: 'custom', message })
  const { jobs, exports: exportsList, calls } = manifest.contributes
  const scoped = manifest.capabilities.filter((c) => Object.hasOwn(workflowCapabilities, c.kind))
  const routes = manifest.contributes.chatWorkflows ?? []
  const chatGrants = Object.keys(chatScopes).filter(has)
  if (manifest.pluginApi === 1) {
    if (
      commands.some((c) => c.internal || c.openPanel || c.selection) ||
      manifest.contributes.panels.some((p) => p.clientApi !== undefined || p.badge || p.dock) ||
      routes.length ||
      chatGrants.length ||
      manifest.contributes.slots ||
      scoped.length ||
      jobs ||
      calls ||
      exportsList ||
      manifest.contributes.consultExports ||
      manifest.contributes.tools ||
      manifest.contributes.botActions ||
      manifest.contributes.avatarActions ||
      manifest.contributes.provides ||
      manifest.contributes.requests ||
      manifest.profileSetup ||
      manifest.dataSchema ||
      panelCommands ||
      manifest.requires ||
      has('pipelines:read') ||
      events.some(
        (event) =>
          event.on === 'pipeline.run.changed' ||
          event.on === 'agent.session.completed' ||
          event.on === 'pullRequest.observed'
      )
    ) {
      reject('requires pluginApi 2')
    }
    return
  }
  for (const [name, major] of Object.entries(manifest.requires ?? {})) {
    if (PLUGIN_V2_CONTRACTS.get(name) !== major) {
      reject(`unsupported_contract: ${name}@${major}`)
    }
  }
  if (routes.length || chatGrants.length || manifest.requires?.['chat.workflows']) {
    if (
      !manifest.main ||
      !routes.length ||
      manifest.requires?.['chat.workflows'] !== 1 ||
      manifest.requires.commands !== 1 ||
      chatGrants.length !== Object.keys(chatScopes).length ||
      commands.length + routes.length > PLUGIN_COMMAND_LIMIT
    ) {
      reject(
        'Chat workflows require a worker, commands@1, chat.workflows@1 and all chat permissions'
      )
    }
    for (const field of ['handler', 'slashCommand', 'id'] as const) {
      if (new Set(routes.map((r) => r[field])).size !== routes.length) {
        reject(`Duplicate workflow ${field}`)
      }
    }
    if (routes.some((r) => commands.some((c) => c.id === r.handler))) {
      reject('A chat handler cannot be a public command')
    }
  }
  const { provides = [], requests = [] } = manifest.contributes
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
      commands.length + routes.length + handlers.length > PLUGIN_COMMAND_LIMIT ||
      commands.some((c) => handlers.includes(c.id)) ||
      routes.some((r) => handlers.includes(r.handler)) ||
      new Set(provides.map((p) => JSON.stringify([p.name, p.version]))).size !== provides.length ||
      provides.some((p) => p.consumers.some((key) => !isQualifiedPluginKey(key))) ||
      !validRequestTargets(requests, qualifiedPluginKey(manifest))
    ) {
      reject('Invalid scoped request declaration')
    }
  }
  const { tools, consultExports } = manifest.contributes
  if (has('editorLocation:read') !== commands.some((c) => c.selection === 'editor')) {
    reject('Editor locations require a dedicated panel command and explicit permission')
  }
  for (const command of commands) {
    if (
      command.selection &&
      (!command.openPanel || !has('projects:read') || manifest.requires?.projects !== 1)
    ) {
      reject('Command context requires an approved project panel')
    }
    if (!command.openPanel) {
      continue
    }
    const panel = manifest.contributes.panels.find((p) => p.id === command.openPanel)
    if (
      manifest.requires?.['panels.shortcuts'] !== 1 ||
      manifest.requires.commands !== 1 ||
      command.context !== 'worktree' ||
      command.internal ||
      command.id === tools ||
      panel?.location !== 'main' ||
      panelCommands?.some((c) => c.id === command.id) ||
      jobs?.some((j) => j.command === command.id) ||
      exportsList?.some((e) => e.command === command.id) ||
      manifest.contributes.slots?.some((s) => s.command === command.id)
    ) {
      reject('Panel shortcuts require a dedicated workspace command and a main panel')
    }
  }
  if (consultExports || manifest.requires?.consultExports) {
    const id = consultExports?.command
    if (
      !id ||
      !manifest.main ||
      manifest.requires?.projects !== 1 ||
      manifest.requires.consultExports !== 1 ||
      !has('projects:read') ||
      manifest.requires.commands !== 1 ||
      manifest.requires.invocation !== 1 ||
      !commands.some((c) => c.id === id && c.internal && !c.action) ||
      id === tools ||
      panelCommands?.some((p) => p.id === id) ||
      jobs?.some((j) => j.command === id) ||
      exportsList?.some((e) => e.command === id) ||
      manifest.contributes.slots?.some((slot) => slot.command === id) ||
      keybindings.some((binding) => binding.command === id)
    ) {
      reject(
        'Consult exports require a dedicated internal command and authenticated project access'
      )
    }
  }
  for (const feature of ['avatarActions', 'botActions'] as const) {
    const names = manifest.contributes[feature]
    if (
      (names || manifest.requires?.[feature]) &&
      (!tools ||
        !names ||
        manifest.requires?.[feature] !== 1 ||
        new Set(names).size !== names.length)
    ) {
      reject(`${feature} requires a unique tool list and ${feature}@1`)
    }
  }
  if (
    tools &&
    (!has('projects:read') ||
      manifest.requires?.tools !== 1 ||
      manifest.requires.invocation !== 1 ||
      manifest.requires.projects !== 1 ||
      manifest.requires.commands !== 1 ||
      manifest.contributes.slots?.some((slot) => slot.command === tools) ||
      !commands.some((c) => c.id === tools && !c.action) ||
      keybindings.some((binding) => binding.command === tools) ||
      jobs?.some((j) => j.command === tools) ||
      panelCommands?.some((c) => c.id === tools) ||
      exportsList?.some((e) => e.command === tools))
  ) {
    reject('Tool catalogs require a separate scoped worker command')
  }
  if (
    (has('toolSource:read') || manifest.requires?.toolSource) &&
    (!tools || !has('toolSource:read') || manifest.requires?.toolSource !== 1)
  ) {
    reject('Verified sources require a scoped tool catalog and permission')
  }
  const slotIds = new Set<string>()
  for (const s of manifest.contributes.slots ?? []) {
    if (
      slotIds.has(s.id) ||
      (s.location === 'projectSettings'
        ? manifest.requires?.['panels.settings'] !== 1 || s.when !== 'always' || !s.panel
        : s.keywords !== undefined) ||
      ((s.location === 'project' || s.location === 'group') &&
        (manifest.requires?.['panels.menus'] !== 1 || s.when !== 'always' || !s.panel)) ||
      (s.panel !== undefined &&
        (manifest.requires?.['panels.slots'] !== 1 ||
          !panelCommands?.some((c) => c.access === 'projects') ||
          !manifest.contributes.panels.some((p) => p.id === s.panel && p.location === 'main'))) ||
      manifest.requires?.['ui.slots'] !== 1 ||
      manifest.requires.commands !== 1 ||
      !commands.some((c) => c.id === s.command) ||
      jobs?.some((j) => j.command === s.command) ||
      (s.location === 'settings' && s.when !== 'always') ||
      (s.location === 'workspace-badge' && s.when === 'always')
    ) {
      reject(`Invalid slot or conflicting slot ID: ${s.id}`)
    }
    slotIds.add(s.id)
  }
  for (const cap of scoped) {
    if (manifest.requires?.[cap.kind.split(':')[0]!] !== 1) {
      reject(`Missing required workflow contract for ${cap.kind}`)
    }
  }
  if (
    (has('projectAlerts:send') || has('botItems:send')) &&
    (!jobs?.length || !has('projects:read') || manifest.requires?.invocation !== 1)
  ) {
    reject('Project alerts and bot items require an authenticated job and project access')
  }
  for (const [contract, cap] of [
    ['executionSnapshots', 'executionSnapshots:run'],
    ['agentUsage', 'agentUsage:read']
  ] as const) {
    if (
      (has(cap) || manifest.requires?.[contract]) &&
      (!has(cap) ||
        manifest.requires?.[contract] !== 1 ||
        !has('projects:read') ||
        manifest.requires?.projects !== 1 ||
        manifest.requires?.invocation !== 1)
    ) {
      reject(`${contract} requires ${contract}@1, projects@1, invocation@1 and grants`)
    }
  }
  if (manifest.profileSetup && (!has('profile:own') || manifest.main === manifest.profileSetup)) {
    reject('A separate setup entry requires private profile storage')
  }
  const schema = manifest.dataSchema
  if (schema && (schema.min > schema.write || schema.max < schema.write)) {
    reject('Invalid schema range')
  }
  if (
    schema?.additions?.some((a) => a.version > schema.write) ||
    (schema?.additions?.length && !has('records:own'))
  ) {
    reject('Invalid additive migration')
  }
  if (calls?.length && !has('plugins:call')) {
    reject('Plugin calls require permission')
  }
  for (const job of jobs ?? []) {
    if (
      !has('jobs:own') ||
      (job.onActivation &&
        (manifest.requires?.schedules !== 1 ||
          manifest.requires.invocation !== 1 ||
          !has('projects:read'))) ||
      !commands.some((c) => c.id === job.command) ||
      panelCommands?.some((c) => c.id === job.command) ||
      jobs?.filter((j) => j.id === job.id).length !== 1
    ) {
      reject('Invalid job handler')
    }
  }
  for (const item of exportsList ?? []) {
    if (
      !commands.some((c) => c.id === item.command) ||
      jobs?.some((j) => j.command === item.command) ||
      exportsList?.filter((e) => e.name === item.name).length !== 1
    ) {
      reject('Invalid export')
    }
  }
  if (has('storage') && manifest.requires?.storage !== 1) {
    reject('storage requires storage@1')
  }
  if (has('pipelines:read') && manifest.requires?.['pipelines.runs'] !== 1) {
    reject('pipelines:read requires pipelines.runs@1')
  }
  if (
    manifest.capabilities.some(
      (c) =>
        !Object.hasOwn(chatScopes, c.kind) &&
        !Object.hasOwn(workflowCapabilities, c.kind) &&
        !['pipelines:read', 'events:subscribe', 'panel:invoke', 'storage', 'service'].includes(
          c.kind
        )
    ) ||
    (has('service') && manifest.requires?.services !== 1) ||
    services?.some((s) => !s.port || !s.health || (s.prepareSafe && s.port !== 'auto')) ||
    events.length > 2 ||
    events.some(
      (event) =>
        !has('events:subscribe') ||
        (event.on === 'pipeline.run.changed'
          ? !has('pipelines:read')
          : event.on === 'pullRequest.observed'
            ? !has('pullRequests:read') || !has('projects:read')
            : event.on !== 'agent.session.completed' || !has('agents:read'))
    ) ||
    agents.length ||
    vmRecipes.length ||
    keybindings.some((binding) => !commands.some((c) => c.id === binding.command && c.openPanel)) ||
    languagePacks.length ||
    commands.some((c) => c.action)
  ) {
    reject('unsupported API 2 contribution or capability')
  }
  for (const { badge, location, id, dock } of manifest.contributes.panels) {
    if (dock && (manifest.requires?.['panels.dock'] !== 1 || location !== 'main')) {
      reject('Dock contributions require a main panel')
    }
    if (
      badge &&
      (location === 'page' ||
        (badge.slot &&
          !manifest.contributes.slots?.some(
            (slot) => slot.id === badge.slot && slot.panel === id && slot.location === 'project'
          )) ||
        manifest.requires?.['panels.badges'] !== 1 ||
        !panelCommands?.some((c) => c.id === badge.command && c.access === 'project') ||
        !commands.some((c) => c.id === badge.command && c.internal))
    ) {
      reject('Panel badges require an internal project command')
    }
  }
  const allowed = new Set<string>()
  for (const { id, access } of panelCommands ?? []) {
    if (
      (access === 'project' || access === 'projects') &&
      (manifest.requires?.['panels.project'] !== 1 ||
        manifest.requires.projects !== 1 ||
        manifest.requires.invocation !== 1 ||
        manifest.requires.commands !== 1 ||
        !has('projects:read') ||
        exportsList?.some((e) => e.command === id) ||
        manifest.contributes.slots?.some((slot) => slot.command === id))
    ) {
      reject('Project panels require authenticated project commands')
    }
    if (
      access === 'preferences' &&
      !has('storage') &&
      !(has('profile:own') && manifest.requires?.invocation === 1)
    ) {
      reject('Preferences require plugin storage')
    }
    if (!has('panel:invoke') || allowed.has(id) || !commands.some((c) => c.id === id)) {
      reject(`invalid panel command: ${id}`)
    }
    allowed.add(id)
  }
})

export type PluginManifest = z.infer<typeof pluginManifestSchema>
export type PluginPanelContribution = z.infer<typeof panelContributionSchema>
export type PluginCommandContribution = z.infer<typeof commandContributionSchema>
export type PluginEventContribution = z.infer<typeof eventContributionSchema>

export {
  isSafePluginId,
  PLUGIN_ID_MAX_LENGTH,
  pluginCommandIdSchema
} from './plugin-manifest-fields'

export const PLUGIN_MANIFEST_FILENAME = 'quirky-plugin.json'

/** Canonical install identity: `<publisher>.<id>` (also the install dir name). */
export function qualifiedPluginKey(manifest: Pick<PluginManifest, 'publisher' | 'id'>): string {
  return `${manifest.publisher}.${manifest.id}`
}

export type PluginManifestParseResult =
  | { ok: true; manifest: PluginManifest }
  | { ok: false; error: string }

export function parsePluginManifest(raw: unknown): PluginManifestParseResult {
  const parsed = pluginManifestSchema.safeParse(raw)
  if (parsed.success) {
    return { ok: true, manifest: parsed.data }
  }
  const issue = parsed.error.issues[0]
  const path = issue?.path.join('.') || '(root)'
  return { ok: false, error: `${path}: ${issue?.message ?? 'invalid manifest'}` }
}

export { quirkyEngineRangeSchema, satisfiesQuirkyEngineRange } from './plugin-manifest-fields'
export { isPluginPanelTabKey, isQualifiedPluginKey, pluginPanelTabKey } from './plugin-tab-key'

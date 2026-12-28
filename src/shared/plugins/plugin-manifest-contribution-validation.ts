import type { RefinementCtx } from 'zod'
import type { PluginSlot } from './plugin-manifest'
import { isPluginCommandAliasActionId } from './plugin-command-actions'
import { HOST_REQUEST_CONSUMER } from './plugin-request-manifest'
import { getKeybindingConflictIdentity } from '../keybindings'
import {
  validatePluginAgentDeclarations,
  type PluginAgentHarness,
  type PluginChatViewContribution
} from './plugin-agent-manifest'

type IdentifiedContribution = { id: string }
type PathContribution = { path: string }

type ContributionValidationManifest = {
  publisher: string
  id: string
  main?: string
  contributes: {
    panels: IdentifiedContribution[]
    services?: (IdentifiedContribution & { port?: number | 'auto' })[]
    commands: (IdentifiedContribution & {
      action?: string
      openPanel?: string
      context?: 'global' | 'worktree'
    })[]
    events: { on: string }[]
    languagePacks: { locale: string }[]
    keybindings: { command: string; key: string; when?: 'global' | 'worktree' }[]
    vmRecipes: PathContribution[]
    agents: PathContribution[]
  }
  capabilities: { kind: string }[]
}

function rejectDuplicateValues(
  entries: readonly unknown[],
  valueOf: (entry: unknown) => string,
  path: string,
  label: string,
  ctx: RefinementCtx
): void {
  const seen = new Set<string>()
  for (const [index, entry] of entries.entries()) {
    const value = valueOf(entry)
    if (seen.has(value)) {
      ctx.addIssue({
        code: 'custom',
        path: ['contributes', path, index],
        message: `duplicate ${label}: ${value}`
      })
    }
    seen.add(value)
  }
}

export function validatePluginManifestContributions(
  manifest: ContributionValidationManifest,
  ctx: RefinementCtx
): void {
  const services = manifest.contributes.services ?? []
  if (`${manifest.publisher}.${manifest.id}` === HOST_REQUEST_CONSUMER) {
    ctx.addIssue({ code: 'custom', path: ['id'], message: 'reserved for the host' })
  }
  for (const path of ['panels', 'commands'] as const) {
    rejectDuplicateValues(
      manifest.contributes[path],
      (entry) => (entry as IdentifiedContribution).id,
      path,
      `${path} id`,
      ctx
    )
  }
  rejectDuplicateValues(
    services,
    (entry) => (entry as IdentifiedContribution).id,
    'services',
    'services id',
    ctx
  )
  rejectDuplicateValues(
    manifest.contributes.languagePacks,
    (entry) => (entry as { locale: string }).locale.toLowerCase(),
    'languagePacks',
    'language pack locale',
    ctx
  )
  for (const path of ['vmRecipes', 'agents'] as const) {
    rejectDuplicateValues(
      manifest.contributes[path],
      (entry) => (entry as PathContribution).path,
      path,
      `${path} path`,
      ctx
    )
  }
  const keybindingIdentities = new Set<string>()
  for (const [index, keybinding] of manifest.contributes.keybindings.entries()) {
    const identities = (['darwin', 'linux', 'win32'] as const).map((platform) =>
      getKeybindingConflictIdentity(keybinding.key, platform)
    )
    if (identities.some((identity) => keybindingIdentities.has(identity))) {
      ctx.addIssue({
        code: 'custom',
        path: ['contributes', 'keybindings', index],
        message: `duplicate keybinding: ${keybinding.key.toLowerCase()}`
      })
    }
    identities.forEach((identity) => keybindingIdentities.add(identity))
  }

  const commands = new Map(manifest.contributes.commands.map((command) => [command.id, command]))
  for (const [index, command] of manifest.contributes.commands.entries()) {
    if (command.action !== undefined && !isPluginCommandAliasActionId(command.action)) {
      ctx.addIssue({
        code: 'custom',
        path: ['contributes', 'commands', index, 'action'],
        message: `unknown built-in action: ${command.action}`
      })
    }
  }
  for (const [index, keybinding] of manifest.contributes.keybindings.entries()) {
    const command = commands.get(keybinding.command)
    if (!command) {
      ctx.addIssue({
        code: 'custom',
        path: ['contributes', 'keybindings', index, 'command'],
        message: `unknown contributed command: ${keybinding.command}`
      })
      continue
    }
    const commandContext = command.context ?? 'global'
    if (keybinding.when !== undefined && keybinding.when !== commandContext) {
      ctx.addIssue({
        code: 'custom',
        path: ['contributes', 'keybindings', index, 'when'],
        message: 'keybinding context must match its command context'
      })
    }
  }

  if (
    !manifest.main &&
    manifest.contributes.commands.some((command) => !command.action && !command.openPanel)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['main'],
      message: 'required when contributes.commands contains a worker command'
    })
  }
  if (!manifest.main && manifest.contributes.events.length > 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['main'],
      message: 'required when contributes.events is non-empty'
    })
  }
  if (
    manifest.contributes.events.length > 0 &&
    !manifest.capabilities.some((capability) => capability.kind === 'events:subscribe')
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['capabilities'],
      message: 'events:subscribe capability required when contributes.events is non-empty'
    })
  }
  if (
    services.length > 0 &&
    !manifest.capabilities.some((capability) => capability.kind === 'service')
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['capabilities'],
      message: 'service capability required when contributes.services is non-empty'
    })
  }
  const ports = new Set<number>()
  for (const [index, service] of services.entries()) {
    if (typeof service.port !== 'number') {
      continue
    }
    if (ports.has(service.port)) {
      ctx.addIssue({
        code: 'custom',
        path: ['contributes', 'services', index, 'port'],
        message: `duplicate service port: ${service.port}`
      })
    }
    ports.add(service.port)
  }
}

export function validateApi2HostContracts(
  manifest: {
    requires?: Record<string, number>
    profileSetup?: string
    contributes: {
      commands: {
        id: string
        internal?: boolean
        action?: string
        openPanel?: string
        presentation?: 'dialog'
        selection?: string
      }[]
      captureReview?: { panel: string }
      panels: { id: string; location?: string }[]
      panelCommands?: { id: string; access: string }[]
      exports?: { command: string }[]
      slots?: PluginSlot[]
      agentHarnesses?: PluginAgentHarness[]
      chatViews?: PluginChatViewContribution[]
      avatarActions?: string[]
      avatarReadActions?: string[]
      avatarCreateActions?: { name: string; summary: string }[]
      avatarStatusActions?: { name: string; summary: string }[]
      avatarPreviewActions?: { name: string; summary: string; preview: string }[]
    }
  },
  has: (kind: string) => boolean,
  reject: (message: string) => void
): void {
  if (has('secrets') !== (manifest.requires?.secrets === 1)) {
    reject('secrets requires secrets@1 and the secrets capability')
  }
  const creates = manifest.contributes.avatarCreateActions
  if (
    (creates || manifest.requires?.avatarCreateActions) &&
    (!creates ||
      manifest.requires?.avatarCreateActions !== 1 ||
      new Set(creates.map(({ name }) => name)).size !== creates.length ||
      creates.some(
        ({ name }) =>
          !manifest.contributes.avatarActions?.includes(name) ||
          manifest.contributes.avatarReadActions?.includes(name)
      ))
  ) {
    reject(
      'avatarCreateActions requires a unique non-read subset of avatarActions and avatarCreateActions@1'
    )
  }
  const statuses = manifest.contributes.avatarStatusActions
  if (
    (statuses || manifest.requires?.avatarStatusActions) &&
    (!statuses ||
      manifest.requires?.avatarStatusActions !== 1 ||
      new Set(statuses.map(({ name }) => name)).size !== statuses.length ||
      statuses.some(
        ({ name }) =>
          !manifest.contributes.avatarActions?.includes(name) ||
          manifest.contributes.avatarReadActions?.includes(name) ||
          creates?.some((creation) => creation.name === name)
      ))
  ) {
    reject(
      'avatarStatusActions requires a unique non-read, non-create subset of avatarActions and avatarStatusActions@1'
    )
  }
  const previews = manifest.contributes.avatarPreviewActions
  if (
    (previews || manifest.requires?.avatarPreviewActions) &&
    (!previews ||
      manifest.requires?.avatarPreviewActions !== 1 ||
      new Set(previews.map(({ name }) => name)).size !== previews.length ||
      previews.some(
        ({ name, preview }) =>
          !manifest.contributes.avatarActions?.includes(name) ||
          manifest.contributes.avatarReadActions?.includes(name) ||
          !manifest.contributes.avatarReadActions?.includes(preview) ||
          [...(creates ?? []), ...(statuses ?? [])].some((other) => other.name === name)
      ))
  ) {
    reject(
      'avatarPreviewActions requires a unique subset of avatarActions that are not reads, creations or status edits, an avatarReadActions preview for each, and avatarPreviewActions@1'
    )
  }
  const readActions = manifest.contributes.avatarReadActions
  if (
    (readActions || manifest.requires?.avatarReadActions) &&
    (!readActions ||
      manifest.requires?.avatarReadActions !== 1 ||
      new Set(readActions).size !== readActions.length ||
      readActions.some((name) => !manifest.contributes.avatarActions?.includes(name)))
  ) {
    reject('avatarReadActions requires a unique subset of avatarActions and avatarReadActions@1')
  }
  for (const [contract, cap] of [
    ['executionSnapshots', 'executionSnapshots:run'],
    ['sourceSnapshots', 'sourceSnapshots:read'],
    ['fileReferences', 'fileReferences:use'],
    ['captures', 'captures:review'],
    ['projectActivity', 'projectActivity:read'],
    ['languageNavigation', 'languageNavigation:read'],
    ['reviewNotes', 'reviewNotes:add'],
    ['approvedRequirements', 'approvedRequirements:read'],
    ['workEvidence', 'workEvidence:read'],
    ['workspaceTabs', 'workspaceTabs:open'],
    ['agentUsage', 'agentUsage:read'],
    ['loopHistory', 'loopHistory:read'],
    ['workspaces', 'workspaces:manage'],
    ['sessions', 'sessions:manage'],
    ['executionLeases', 'executionLeases:own'],
    ['ownerApprovals', 'ownerApprovals:request']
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
  for (const [extension, contract] of [
    ['projects.relatedReads', 'projects'],
    ['editorLocation.range', 'editorLocation'],
    ['workspaces.discard', 'workspaces'],
    ['fileReferences.source', 'fileReferences'],
    ['sourceSnapshots.pinned', 'sourceSnapshots'],
    ['approvedRequirements.verdicts', 'approvedRequirements'],
    ['sessions.directory', 'sessions'],
    ['sessions.catalog', 'sessions'],
    ['sessions.turnControl', 'sessions'],
    ['sessions.reviewedStart', 'sessions'],
    ['sessions.children', 'sessions'],
    ['sessions.chats', 'sessions'],
    ['sessions.limits', 'sessions.chats'],
    ['sessions.isolated', 'sessions.chats'],
    ['sessions.readOnly', 'sessions.chats'],
    ['sessions.restricted', 'sessions.chats'],
    ['sessions.continue', 'sessions.chats'],
    ['ownerApprovals.updates', 'ownerApprovals'],
    ['ownerApprovals.acknowledge', 'ownerApprovals'],
    ['jobs.waits', 'jobs'],
    ['panels.session', 'invocation']
  ] as const) {
    if (manifest.requires?.[extension] && manifest.requires[contract] !== 1) {
      reject(`${extension}@1 requires ${contract}@1`)
    }
  }
  if (
    manifest.requires?.checks &&
    (manifest.requires['jobs.waits'] !== 1 ||
      manifest.requires.projects !== 1 ||
      manifest.requires.invocation !== 1 ||
      !(['jobs:own', 'projects:read', 'pullRequests:read'] as const).every(has))
  ) {
    reject(
      'checks@1 requires jobs.waits@1, projects@1, pullRequests@1 and invocation@1 with jobs:own, projects:read and pullRequests:read'
    )
  }
  // Without a grant no project can own a signal, so every wait would be refused.
  if (
    manifest.requires?.['jobs.waits'] &&
    !manifest.requires.projects &&
    !manifest.requires.profile
  ) {
    reject('jobs.waits@1 requires projects@1 or profile@1')
  }
  if (
    manifest.requires?.['projects.relatedReads'] === 1 &&
    (manifest.requires.invocation !== 1 || !has('projects:read'))
  ) {
    reject('projects.relatedReads@1 requires invocation@1 and projects:read')
  }
  if (manifest.requires?.['profile.setup'] && !manifest.profileSetup) {
    reject('profile.setup@1 requires a setup entry')
  }
  validatePluginAgentDeclarations(manifest, has, reject)
  const { captureReview, commands, panels, panelCommands, slots } = manifest.contributes
  if (
    !!captureReview !== (manifest.requires?.captures === 1) ||
    (captureReview &&
      !panels.some((panel) => panel.id === captureReview.panel && panel.location === 'main'))
  ) {
    reject('Saving selections requires captures@1 and a main panel to review them in')
  }
  if (has('editorLocation:read') !== commands.some((c) => c.selection?.startsWith('editor'))) {
    reject('Editor locations require a dedicated panel command and explicit permission')
  }
  if (
    (manifest.requires?.['editorLocation.range'] === 1) !==
    commands.some((c) => c.selection === 'editorRange')
  ) {
    reject('Editor ranges require editorLocation.range@1')
  }
  if (
    commands.some((command) => command.presentation) !==
      (manifest.requires?.['panels.dialog'] === 1) ||
    commands.some((command) => command.presentation && !command.openPanel)
  ) {
    reject('Panel dialogs require panels.dialog@1 and a command that opens a panel')
  }
  for (const [name, access] of [
    ['sidebar', 'projects'],
    ['search', 'search']
  ] as const) {
    const readers = slots?.filter((slot) => slot[name]) ?? []
    const used = readers.length > 0
    if (used !== has(`${name}:contribute`) || used !== (manifest.requires?.[name] === 1)) {
      reject(`Slots with ${name} require ${name}@1 and the ${name}:contribute capability`)
    }
    for (const slot of readers) {
      const command = slot[name]?.command
      if (
        slot.location !== 'workspace' ||
        slot.when === 'always' ||
        !slot.panel ||
        !panelCommands?.some((c) => c.id === command && c.access === access) ||
        !commands.some((c) => c.id === command && c.internal && !c.action && !c.openPanel)
      ) {
        reject(`Slot ${slot.id} requires a workspace panel and an internal ${access} command`)
      }
    }
  }
  const allowed = new Set<string>()
  for (const { id, access } of panelCommands ?? []) {
    if (
      (access === 'project' || access === 'projects' || access === 'search') &&
      (manifest.requires?.['panels.project'] !== 1 ||
        manifest.requires.projects !== 1 ||
        manifest.requires.invocation !== 1 ||
        manifest.requires.commands !== 1 ||
        !has('projects:read') ||
        manifest.contributes.exports?.some((e) => e.command === id) ||
        manifest.contributes.slots?.some((slot) => slot.command === id))
    ) {
      reject('Project panels require authenticated project commands')
    }
    if (access === 'search' && manifest.requires?.search !== 1) {
      reject('Search commands require search@1')
    }
    if (
      access === 'preferences' &&
      !has('storage') &&
      !(has('profile:own') && manifest.requires?.invocation === 1)
    ) {
      reject('Preferences require plugin storage')
    }
    if (
      !has('panel:invoke') ||
      allowed.has(id) ||
      !manifest.contributes.commands.some((c) => c.id === id)
    ) {
      reject(`invalid panel command: ${id}`)
    }
    allowed.add(id)
  }
}

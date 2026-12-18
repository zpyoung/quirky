import { z } from 'zod'
import {
  LocalModuleBindingIdSchema,
  LocalModuleIdSchema,
  LocalModuleRevisionSchema
} from './artifacts'

export const LOCAL_MODULE_ACTIVATION_PLAN_VERSION = 1

/** Activation routes, ordered from least to most disruptive. */
export const LOCAL_MODULE_ACTIVATION_ACTIONS = [
  'refresh',
  'remount',
  'replace-service',
  'reload-windows',
  'isolated-build',
  'blocked'
] as const
export const LocalModuleActivationActionSchema = z.enum(LOCAL_MODULE_ACTIVATION_ACTIONS)
export type LocalModuleActivationAction = z.infer<typeof LocalModuleActivationActionSchema>

export const LocalModuleWindowEntrySchema = z.enum(['index', 'popout', 'space'])
export type LocalModuleWindowEntry = z.infer<typeof LocalModuleWindowEntrySchema>

export const LOCAL_MODULE_TARGETS = [
  'renderer',
  'main',
  'preload',
  'worker',
  'web',
  'mobile',
  'cli',
  'native'
] as const
export const LocalModuleTargetSchema = z.enum(LOCAL_MODULE_TARGETS)
export type LocalModuleTarget = z.infer<typeof LocalModuleTargetSchema>

export const LocalModuleStateRiskSchema = z.enum([
  'component-state',
  'unsaved-draft',
  'editor-model',
  'store',
  'persisted-data',
  'terminal',
  'agent-session',
  'browser-contents',
  'worker-request',
  'window-document'
])
export type LocalModuleStateRisk = z.infer<typeof LocalModuleStateRiskSchema>

/** Approvals a plan can require; source trust is granted separately from permission to disrupt. */
export const LocalModuleConsentSchema = z.enum([
  'source-trust',
  'reset-state',
  'reload-windows',
  'privileged-code'
])
export type LocalModuleConsent = z.infer<typeof LocalModuleConsentSchema>

const MAX_LIST = 4096
const MAX_CHAINS = 16
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const capability = z
  .string()
  .max(1024)
  .regex(/^[a-z0-9][a-z0-9._:-]*$/i)
const moduleIds = z.array(LocalModuleIdSchema).max(MAX_LIST)
const chain = z.array(LocalModuleIdSchema).max(MAX_LIST)

export const LocalModuleActivationGroupSchema = z.strictObject({
  moduleIds: moduleIds.min(1),
  action: LocalModuleActivationActionSchema,
  reason: z.string().min(1).max(8192),
  /** Shortest import chain from a changed module to the boundary that forced the action. */
  chain,
  /** Every distinct blocking chain, shortest first; one safe path never cancels an unsafe one. */
  chains: z.array(chain).max(MAX_CHAINS),
  owners: z.array(LocalModuleBindingIdSchema).max(MAX_LIST),
  windows: z.array(LocalModuleWindowEntrySchema).max(3),
  services: z.array(LocalModuleIdSchema).max(MAX_LIST),
  stateAtRisk: z.array(LocalModuleStateRiskSchema).max(16),
  missingCapabilities: z.array(capability).max(MAX_LIST),
  /** Other routes proven safe for this group, least disruptive first. Keep current is always allowed. */
  alternatives: z
    .array(LocalModuleActivationActionSchema)
    .max(LOCAL_MODULE_ACTIVATION_ACTIONS.length)
})
export type LocalModuleActivationGroup = z.infer<typeof LocalModuleActivationGroupSchema>

export const LocalModulePlanSourceSchema = z.strictObject({
  bindingId: LocalModuleBindingIdSchema,
  /** Grant epoch: a re-approval, replacement or revocation changes it. */
  epoch: z.int().nonnegative(),
  digests: z.array(z.strictObject({ id: LocalModuleIdSchema, digest })).max(MAX_LIST)
})
export type LocalModulePlanSource = z.infer<typeof LocalModulePlanSourceSchema>

export const LocalModuleActivationPlanSchema = z.strictObject({
  version: z.literal(LOCAL_MODULE_ACTIVATION_PLAN_VERSION),
  id: digest,
  installedBuild: digest,
  graphRevision: LocalModuleRevisionSchema,
  sources: z.array(LocalModulePlanSourceSchema).max(MAX_LIST),
  groups: z.array(LocalModuleActivationGroupSchema).max(MAX_LIST),
  action: LocalModuleActivationActionSchema,
  consent: z.array(LocalModuleConsentSchema).max(4),
  automatic: z.boolean()
})
export type LocalModuleActivationPlan = z.infer<typeof LocalModuleActivationPlanSchema>

export type LocalModuleActivationPins = Pick<
  LocalModuleActivationPlan,
  'installedBuild' | 'graphRevision' | 'sources' | 'groups'
>

/** Per-binding revision lifecycle: a dependent edit waits on its prerequisites without blocking peers. */
export type LocalModuleRevisionStates = {
  desired?: number
  staged?: number
  active?: number
  lastGood?: number
}

export type LocalModuleExplanation = {
  moduleId: string
  target: LocalModuleTarget
  installed: boolean
  digest?: string
  kind?: string
  /** Why the installed build classified the module this way, with its source line when known. */
  reason?: string
  line?: number
  loaderVariants: string[]
  importers: number
  action: LocalModuleActivationAction
  chain: string[]
  windows: LocalModuleWindowEntry[]
}

export function activationRank(action: LocalModuleActivationAction): number {
  return LOCAL_MODULE_ACTIVATION_ACTIONS.indexOf(action)
}

export function mostDisruptive(
  actions: Iterable<LocalModuleActivationAction>
): LocalModuleActivationAction {
  let worst: LocalModuleActivationAction = 'refresh'
  for (const action of actions) {
    if (activationRank(action) > activationRank(worst)) {
      worst = action
    }
  }
  return worst
}

/** Consent a plan needs beyond the default automatic policy of compatible changes only. */
export function requiredConsent(
  groups: readonly Pick<LocalModuleActivationGroup, 'action'>[]
): LocalModuleConsent[] {
  const consent = new Set<LocalModuleConsent>()
  for (const { action } of groups) {
    if (action === 'remount') {
      consent.add('reset-state')
    } else if (action === 'reload-windows') {
      consent.add('reset-state').add('reload-windows')
    } else if (action === 'replace-service' || action === 'isolated-build') {
      consent.add('privileged-code')
    }
  }
  return LocalModuleConsentSchema.options.filter((value) => consent.has(value))
}

/** Routes a plan may be applied through: its own, or an alternative every deciding group allows. */
export function allowedRoutes(plan: LocalModuleActivationPlan): LocalModuleActivationAction[] {
  if (plan.action === 'refresh' || plan.action === 'blocked') {
    return []
  }
  const deciding = plan.groups.filter((group) => group.action === plan.action)
  if (deciding.length === 0) {
    return []
  }
  const alternatives = LOCAL_MODULE_ACTIVATION_ACTIONS.filter((action) =>
    deciding.every((group) => group.alternatives.includes(action))
  )
  return [plan.action, ...alternatives.filter((action) => action !== plan.action)]
}

function sortedSources(sources: readonly LocalModulePlanSource[]): LocalModulePlanSource[] {
  return [...sources]
    .map((source) => ({
      ...source,
      digests: [...source.digests].sort((left, right) => (left.id < right.id ? -1 : 1))
    }))
    .sort((left, right) => (left.bindingId < right.bindingId ? -1 : 1))
}

/** Canonical text that a plan ID hashes; any change to a pin yields a different plan. */
export function canonicalActivationPins(pins: LocalModuleActivationPins): string {
  return JSON.stringify([
    LOCAL_MODULE_ACTIVATION_PLAN_VERSION,
    pins.installedBuild,
    pins.graphRevision,
    sortedSources(pins.sources),
    pins.groups
  ])
}

/**
 * Returns why an approved plan no longer matches the plan recomputed now, or undefined when the
 * approval still holds. Any change to bytes, ownership, dependencies, affected state or target
 * invalidates the approval.
 */
export function staleActivationReason(
  approved: LocalModuleActivationPlan,
  current: LocalModuleActivationPlan
): string | undefined {
  if (approved.installedBuild !== current.installedBuild) {
    return 'The installed build changed.'
  }
  if (approved.graphRevision !== current.graphRevision) {
    return 'Another local module change was published.'
  }
  if (
    JSON.stringify(sortedSources(approved.sources)) !==
    JSON.stringify(sortedSources(current.sources))
  ) {
    return 'Source bytes, ownership or grants changed.'
  }
  if (JSON.stringify(approved.groups) !== JSON.stringify(current.groups)) {
    return 'The affected modules, windows or state changed.'
  }
  return approved.id === current.id ? undefined : 'The plan changed.'
}

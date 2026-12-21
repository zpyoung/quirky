import { createHash } from 'node:crypto'
import {
  allowedRoutes,
  requiredConsent,
  staleActivationReason,
  type LocalModuleActivationAction,
  type LocalModuleActivationPlan,
  type LocalModuleWindowEntry
} from '../../shared/local-modules/activation-plan'
import { isSafeLocalModuleId } from '../../shared/local-modules/artifacts'
import type { LocalModuleResult, LocalModuleStatus } from '../../shared/local-modules/control'
import {
  describeAction,
  unavailableRoute,
  type ActivationCommitOptions,
  type ActivationExecutor,
  type ActivationOutcome
} from './activation-executors'
import { explainModule } from './activation-planner'
import type { BindingRecovery } from './binding-recovery'
import { matchIds, type Binding, type BindingVersion } from './binding-state'
import type { LocalModuleBuildHost } from './build-host'
import type { LocalModuleCoordinatorOptions } from './coordinator'
import { planGraph } from './graph-plan'
import { RETRY, type RevisionActivation, type RevisionPublication } from './revision-publication'
import { resolveSelection } from './selection'

const MAX_EXPLAINED = 512

type CandidatePrior = Pick<Binding, 'active' | 'previous' | 'staged'>

type ActivationCommandOptions = {
  options: LocalModuleCoordinatorOptions
  activation: RevisionActivation
  bindings: Map<string, Binding>
  host: () => LocalModuleBuildHost
  status: (error?: string) => LocalModuleStatus
  publication: Pick<RevisionPublication, 'activationPlan' | 'bootApproved' | 'approveBoot'>
  recovery: Pick<BindingRecovery, 'transact'>
}

/** Explain, plan and apply: the commands that turn a staged change into an approved route. */
export function createActivationCommands({
  options,
  activation,
  bindings,
  host,
  status,
  publication,
  recovery
}: ActivationCommandOptions) {
  async function explain(root: string, path: string): Promise<LocalModuleResult> {
    if (!options.available()) {
      return { status: status('The installed build has no local module graph to explain.') }
    }
    const graph = host().graph
    let ids: string[]
    try {
      const scope = await resolveSelection({
        cwd: root,
        root,
        selectors: [path],
        installedResourceIds: host().installedResourceIds
      })
      ids = matchIds(scope)
    } catch (error) {
      // Selections cover replaceable sources only; explain still reports host-only paths.
      const id = path.replace(/^\.\//u, '')
      if (!isSafeLocalModuleId(id)) {
        throw error
      }
      ids = [id]
    }
    if (ids.length === 0) {
      return { status: status(`No source modules match ${path}.`), explanations: [] }
    }
    return {
      status: status(),
      explanations: ids.slice(0, MAX_EXPLAINED).map((id) => explainModule(graph, id))
    }
  }

  function proposedVersions(binding: Binding, staged: BindingVersion): Map<string, BindingVersion> {
    const versions = new Map(activation.current().versions)
    versions.set(binding.id, staged)
    return versions
  }

  function planFor(id: string): LocalModuleResult {
    const binding = bindings.get(id)
    if (!binding || binding.revoked) {
      return { status: status(`No local module binding ${id}.`) }
    }
    const staged = binding.staged
    if (!staged && !binding.active) {
      return {
        status: status(
          binding.diagnostics?.[0]?.message ?? 'No build of this binding is active yet.'
        ),
        bindingId: id
      }
    }
    const current = activation.current()
    // with nothing staged, explain how the running version was activated over the rest
    const others = new Map([...current.versions].filter(([bindingId]) => bindingId !== id))
    const plan = staged
      ? publication.activationPlan(proposedVersions(binding, staged.version))
      : publication.activationPlan(current.versions, { ...current, versions: others })
    if (staged && plan.id !== staged.plan.id) {
      // a peer publication moved the pins; the refreshed plan is what a new approval must name
      binding.staged = { version: staged.version, plan }
    }
    return { status: status(), bindingId: id, plan }
  }

  async function commitPlan(
    binding: Binding,
    version: BindingVersion,
    approved: LocalModuleActivationPlan,
    commitOptions: ActivationCommitOptions,
    current: () => boolean
  ): Promise<ActivationOutcome> {
    const outcome = await recovery.transact<ActivationOutcome>(current, async (valid) => {
      if (
        binding.staged?.plan !== approved ||
        bindings.get(binding.id) !== binding ||
        binding.revoked ||
        binding.paused
      ) {
        return { ok: false, reason: 'The staged change was replaced before it could apply.' }
      }
      const versions = proposedVersions(binding, version)
      const stale = staleActivationReason(approved, publication.activationPlan(versions))
      if (stale) {
        return { ok: false, reason: `Plan ${approved.id} is stale: ${stale}` }
      }
      const boot = commitOptions.bootEntries?.length ? commitOptions.bootEntries : undefined
      const graphPlan = planGraph(
        host().graph,
        new Map([...versions].map(([id, { build }]) => [id, build])),
        {
          bootBindings: boot ? new Set([binding.id]) : undefined,
          bootApproved: publication.bootApproved()
        }
      )
      if (commitOptions.remount?.length) {
        graphPlan.remount = [...commitOptions.remount].sort()
      }
      if (boot) {
        graphPlan.boot = { planId: approved.id, entries: boot }
      }
      const reloaded = new Set(
        approved.groups
          .filter(({ action }) => action === 'reload-windows')
          .flatMap(({ moduleIds }) => moduleIds)
      )
      const bootModules = boot
        ? new Set([...reloaded, ...publication.bootApproved().keys()])
        : undefined
      const prior: CandidatePrior = {
        active: binding.active,
        previous: binding.previous,
        staged: binding.staged
      }
      let committed: number | undefined
      let undoApproval: (() => void) | undefined
      const applied = await activation.apply(
        versions,
        graphPlan,
        valid,
        (revision) => {
          binding.previous = binding.active
          binding.active = version
          binding.activeRevision = revision
          binding.staged = undefined
          binding.diagnostics = undefined
          if (boot) {
            undoApproval = publication.approveBoot(binding.id, version, reloaded)
          }
          committed = revision
        },
        bootModules
      )
      if (!applied) {
        return RETRY
      }
      return {
        ok: true,
        revision: committed,
        live: () =>
          bindings.get(binding.id) === binding && binding.active === version && !binding.revoked,
        ...(boot && {
          restore: (reason: string) =>
            restoreCandidate(
              binding,
              version,
              prior,
              boot,
              approved.id,
              reason,
              current,
              undoApproval
            )
        })
      }
    })
    return outcome ?? { ok: false, reason: 'Local module request was invalidated.' }
  }

  /**
   * Returns a booted candidate's binding to the version, staged plan and boot approvals it had
   * before its commit, published as a boot of the same entries so every window that ran or tried
   * the candidate restarts on that version. Other bindings keep their live versions.
   */
  async function restoreCandidate(
    binding: Binding,
    version: BindingVersion,
    prior: CandidatePrior,
    entries: LocalModuleWindowEntry[],
    planId: string,
    reason: string,
    current: () => boolean,
    undoApproval: (() => void) | undefined
  ): Promise<number | undefined> {
    return recovery.transact<number | undefined>(current, async (valid) => {
      if (bindings.get(binding.id) !== binding || binding.active !== version || binding.revoked) {
        return undefined
      }
      undoApproval?.()
      undoApproval = undefined
      const versions = new Map(activation.current().versions)
      if (prior.active) {
        versions.set(binding.id, prior.active)
      } else {
        versions.delete(binding.id)
      }
      const graphPlan = planGraph(
        host().graph,
        new Map([...versions].map(([id, { build }]) => [id, build])),
        { bootBindings: new Set([binding.id]), bootApproved: publication.bootApproved() }
      )
      graphPlan.boot = {
        planId: createHash('sha256').update(`${planId}\nrestore`).digest('hex'),
        entries
      }
      let restored: number | undefined
      const applied = await activation.apply(
        versions,
        graphPlan,
        valid,
        (revision) => {
          binding.active = prior.active
          binding.previous = prior.previous
          binding.activeRevision = prior.active ? revision : undefined
          binding.staged = prior.staged
          binding.diagnostics = [{ message: reason }]
          restored = revision
        },
        new Set(publication.bootApproved().keys())
      )
      return applied ? restored : RETRY
    })
  }

  const remount: ActivationExecutor = ({ groups, commit }) =>
    commit({
      remount: groups
        .filter(({ action }) => action === 'remount')
        .flatMap(({ moduleIds }) => moduleIds)
    })

  function executorFor(route: LocalModuleActivationAction): ActivationExecutor | undefined {
    switch (route) {
      case 'remount':
        return remount
      case 'refresh':
      case 'blocked':
        return undefined
      default:
        return options.executors?.[route]
    }
  }

  async function apply(
    planId: string,
    requestedRoute: LocalModuleActivationAction | undefined,
    current: () => boolean
  ): Promise<LocalModuleResult> {
    const binding = [...bindings.values()].find((candidate) => candidate.staged?.plan.id === planId)
    const staged = binding?.staged
    if (!binding || !staged) {
      return {
        status: status(
          'No staged plan has that ID. It was applied, replaced by a newer save or discarded; run quirky dev plan <binding-id> for the current plan.'
        )
      }
    }
    const approved = staged.plan
    const epoch = binding.epoch
    const recheck = (): string | undefined => {
      if (
        !current() ||
        bindings.get(binding.id) !== binding ||
        binding.staged !== staged ||
        binding.epoch !== epoch ||
        binding.revoked ||
        binding.paused
      ) {
        return 'The staged change was replaced, revoked or paused.'
      }
      return staleActivationReason(
        approved,
        publication.activationPlan(proposedVersions(binding, staged.version))
      )
    }
    const refuse = (message: string, blockers?: string[]): LocalModuleResult => ({
      status: status(message),
      bindingId: binding.id,
      plan: approved,
      ...(blockers?.length ? { blockers } : {})
    })
    let stale = recheck()
    if (stale) {
      return refuse(`Plan ${planId} is stale: ${stale} Review the current plan.`)
    }
    const routes = allowedRoutes(approved)
    const route = requestedRoute ?? routes[0]
    if (route === undefined || !routes.includes(route)) {
      return refuse(
        routes.length
          ? `Plan ${planId} can only apply through: ${routes.map(describeAction).join(', ')}.`
          : `Plan ${planId} has no route to apply; keep the current version.`
      )
    }
    const executor = executorFor(route)
    if (!executor) {
      const unavailable = unavailableRoute(route)
      return refuse(unavailable.ok ? '' : unavailable.reason)
    }
    const consentPlan: LocalModuleActivationPlan = {
      ...approved,
      action: route,
      consent: requiredConsent([...approved.groups, { action: route }])
    }
    const before = (await options.safety?.(consentPlan)) ?? []
    if (before.length) {
      return refuse(`Cannot ${describeAction(route)} yet.`, before)
    }
    if (!((await options.consent?.(consentPlan)) ?? false)) {
      return refuse('The activation plan was not approved.')
    }
    stale = recheck()
    if (stale) {
      return refuse(`Plan ${planId} changed during approval: ${stale} Review the current plan.`)
    }
    const after = (await options.safety?.(consentPlan)) ?? []
    if (after.length) {
      return refuse(`Cannot ${describeAction(route)} yet.`, after)
    }
    const version = staged.version
    const outcome = await executor({
      plan: consentPlan,
      groups: approved.groups,
      builds: new Map(
        [...proposedVersions(binding, version)].map(([id, { build }]) => [id, build])
      ),
      isCurrent: () => recheck() === undefined,
      commit: (commitOptions = {}) => commitPlan(binding, version, approved, commitOptions, current)
    })
    return outcome.ok
      ? { status: status(), bindingId: binding.id, plan: approved }
      : refuse(outcome.reason)
  }

  return { explain, planFor, apply }
}

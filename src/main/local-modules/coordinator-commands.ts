import { randomUUID } from 'node:crypto'
import {
  allowedRoutes,
  requiredConsent,
  staleActivationReason,
  type LocalModuleActivationAction,
  type LocalModuleActivationPlan
} from '../../shared/local-modules/activation-plan'
import { isSafeLocalModuleId } from '../../shared/local-modules/artifacts'
import type {
  LocalModuleCommand,
  LocalModulePreview,
  LocalModuleResult,
  LocalModuleStatus
} from '../../shared/local-modules/control'
import {
  describeAction,
  unavailableRoute,
  type ActivationCommitOptions,
  type ActivationExecutor,
  type ActivationOutcome
} from './activation-executors'
import { explainModule } from './activation-planner'
import type { BindingBuildQueue } from './binding-build-queue'
import { describeError, type BindingRecovery } from './binding-recovery'
import {
  bindingConflicts,
  createBinding,
  grantSelection,
  matchIds,
  sameRoot,
  type Binding,
  type BindingVersion,
  type Grant
} from './binding-state'
import {
  LocalModuleRootLostError,
  verifyLocalModuleRoot,
  type LocalModuleBuildHost
} from './build-host'
import type { LocalModuleCoordinatorOptions } from './coordinator'
import { planGraph, previewImpact } from './graph-plan'
import {
  checkOverlap,
  RETRY,
  type Replacement,
  type RevisionActivation,
  type RevisionPublication
} from './revision-publication'
import { rescan, resolveSelection, type LocalModuleSelection } from './selection'

const MAX_EXPLAINED = 512

type SelectionCommand = Extract<LocalModuleCommand, { action: 'preview' | 'attach' }>

type CommandOptions = {
  options: LocalModuleCoordinatorOptions
  activation: RevisionActivation
  bindings: Map<string, Binding>
  replacements: Map<string, Replacement>
  registrations: () => Iterable<Binding>
  host: () => LocalModuleBuildHost
  nextEpoch: () => number
  status: (error?: string) => LocalModuleStatus
  invalidate: (binding: Binding, reason: string, stopWatch?: boolean) => void
  dropReplacement: (id: string, reason: string) => void
  pin: (binding: Binding, version: BindingVersion | undefined, revision: number) => void
  publication: Pick<RevisionPublication, 'plan' | 'planWithout' | 'activationPlan'>
  recovery: Pick<
    BindingRecovery,
    'reset' | 'currentGeneration' | 'revokeRoot' | 'transact' | 'hasFault' | 'clearError'
  >
  builds: Pick<
    BindingBuildQueue,
    'watch' | 'watchFailed' | 'scheduleBuild' | 'retryBlockedBindings'
  >
}

export function createCoordinatorCommands({
  options,
  activation,
  bindings,
  replacements,
  registrations,
  host,
  nextEpoch,
  status,
  invalidate,
  dropReplacement,
  pin,
  publication,
  recovery,
  builds
}: CommandOptions) {
  const approvals = new Map<string, Promise<LocalModuleResult>>()

  function checkReplacement(request: SelectionCommand, existing?: Binding): Binding | undefined {
    if (!request.replaceId) {
      return undefined
    }
    const original = bindings.get(request.replaceId)
    if (!original) {
      throw new Error(`No local module binding ${request.replaceId} to replace.`)
    }
    if (
      existing !== original &&
      request.expectedRevision !== activation.current().snapshot.revision
    ) {
      throw new Error(
        'The local module revision changed. Preview again before replacing a binding.'
      )
    }
    return original
  }

  async function approveAndAttach(
    request: SelectionCommand,
    grant: Grant,
    preview: LocalModulePreview,
    current: () => boolean,
    original: Binding | undefined
  ): Promise<LocalModuleResult> {
    if (
      !(await options.approve(
        preview.root,
        preview.selection,
        preview.moduleIds,
        preview.impactedModuleIds ?? []
      ))
    ) {
      return { status: status('Local module approval was declined.'), preview }
    }
    if (!current()) {
      return { status: status('Local module approval was invalidated.'), preview }
    }
    let scope: LocalModuleSelection
    try {
      scope = await rescan(grant.scope)
    } catch (error) {
      if (current() && error instanceof LocalModuleRootLostError) {
        recovery.revokeRoot(grant, error)
      }
      throw error
    }
    if (!current()) {
      return { status: status('Local module approval was invalidated.'), preview }
    }
    checkReplacement(request)
    const ids = matchIds(scope)
    checkOverlap(
      bindingConflicts(registrations(), ids, original?.id),
      `${grant.scope.root} (${grant.selection})`
    )
    if (original && replacements.has(original.id)) {
      throw new Error(`Binding ${original.id} already has a replacement in progress.`)
    }
    const binding = createBinding(original?.id ?? randomUUID(), { ...grant, scope }, nextEpoch())
    const first = Promise.withResolvers<string | undefined>()
    binding.first = first
    if (original && request.expectedRevision !== undefined) {
      replacements.set(binding.id, {
        binding,
        original,
        expectedRevision: request.expectedRevision
      })
    } else {
      bindings.set(binding.id, binding)
    }
    try {
      builds.watch(binding)
      builds.scheduleBuild(binding, true, scope)
    } catch (error) {
      builds.watchFailed(binding, error)
    }
    const error = await first.promise
    return {
      status: status(error),
      bindingId: bindings.has(binding.id) ? binding.id : undefined,
      preview
    }
  }

  async function select(
    request: SelectionCommand,
    current: () => boolean
  ): Promise<LocalModuleResult> {
    if (!options.available() || !options.enabled()) {
      return {
        status: status('Enable the installed Local development renderer before attaching modules.')
      }
    }
    const grant = grantSelection(
      await resolveSelection({
        cwd: request.root,
        root: request.root,
        selectors: [request.selection],
        installedResourceIds: host().installedResourceIds
      })
    )
    if (!current()) {
      return { status: status('Local module request was invalidated.') }
    }
    for (const binding of registrations()) {
      if (binding.grant.scope.root === grant.scope.root && !sameRoot(binding.grant, grant)) {
        recovery.revokeRoot(
          binding.grant,
          new Error(`Local module root changed identity: ${grant.scope.root}`)
        )
      }
    }
    const existing = [...bindings.values()].find(
      (binding) => !binding.revoked && binding.grant.key === grant.key
    )
    const original = checkReplacement(request, existing)
    const ids = matchIds(grant.scope)
    const conflicts = bindingConflicts(registrations(), ids, original?.id ?? existing?.id)
    const preview = {
      root: grant.scope.root,
      selection: grant.selection,
      moduleIds: ids,
      impactedModuleIds: previewImpact(host().graph, ids),
      conflicts
    }
    if (request.action === 'preview') {
      return { status: status(), preview }
    }
    if (existing && (!original || original === existing)) {
      const error = await existing.first?.promise
      return {
        status: status(error),
        bindingId: bindings.get(existing.id) === existing ? existing.id : undefined,
        preview
      }
    }
    if (existing) {
      throw new Error(`This source selection is already attached as ${existing.id}.`)
    }
    checkOverlap(conflicts, `${grant.scope.root} (${grant.selection})`)
    const key = JSON.stringify([grant.key, request.replaceId, request.expectedRevision])
    const pending = approvals.get(key)
    if (pending) {
      return pending
    }
    const approval = approveAndAttach(
      request,
      grant,
      preview,
      () => current() && options.enabled() && (!original || bindings.get(original.id) === original),
      original
    )
    approvals.set(key, approval)
    try {
      return await approval
    } finally {
      if (approvals.get(key) === approval) {
        approvals.delete(key)
      }
    }
  }

  async function detach(
    id: string,
    cascade: boolean,
    current: () => boolean
  ): Promise<LocalModuleResult> {
    return (
      (await recovery.transact<LocalModuleResult>(current, async (valid) => {
        const binding = bindings.get(id)
        if (!binding) {
          return { status: status() }
        }
        const remove = (idToRemove: string) => {
          const removed = bindings.get(idToRemove)
          if (removed) {
            bindings.delete(idToRemove)
            invalidate(removed, 'Local module binding was detached.', true)
            dropReplacement(idToRemove, 'Local module binding was detached.')
          }
        }
        if (!binding.active) {
          remove(id)
          builds.retryBlockedBindings()
          return { status: status() }
        }
        const versions = new Map(activation.current().versions)
        versions.delete(id)
        const proposal = publication.planWithout(versions, new Set([id]))
        const blockers = [...proposal.removed].filter((removed) => removed !== id)
        if (!cascade && blockers.length) {
          return {
            status: status(
              `Cannot detach ${id}; required by bindings ${blockers.join(', ')}. ${proposal.blocker?.message ?? ''}`
            ),
            blockers
          }
        }
        const applied = await activation.apply(proposal.versions, proposal.plan, valid, () => {
          for (const removed of proposal.removed) {
            remove(removed)
          }
        })
        return applied ? { status: status() } : RETRY
      })) ?? { status: status('Local module request was invalidated.') }
    )
  }

  async function rollback(id: string, current: () => boolean): Promise<LocalModuleResult> {
    return (
      (await recovery.transact<LocalModuleResult>(current, async (valid) => {
        const binding = bindings.get(id)
        if (!binding || binding.revoked) {
          throw new Error(`No approved local module binding ${id} to roll back.`)
        }
        if (binding.paused) {
          return { status: status(), bindingId: id }
        }
        const previous = binding.previous
        if (previous) {
          await verifyLocalModuleRoot(previous.grant.scope)
          if (!valid()) {
            return RETRY
          }
          checkOverlap(bindingConflicts(registrations(), previous.ids, id), `binding ${id}`)
        }
        const versions = new Map(activation.current().versions)
        if (previous) {
          versions.set(id, previous)
        } else {
          versions.delete(id)
        }
        if (!binding.active) {
          dropReplacement(id, 'Local module binding was rolled back.')
          pin(binding, undefined, activation.current().snapshot.revision)
          return { status: status(), bindingId: id }
        }
        const proposed = publication.plan(versions)
        const applied = await activation.apply(versions, proposed, valid, (revision) => {
          dropReplacement(id, 'Local module binding was rolled back.')
          pin(binding, previous, revision)
        })
        return applied ? { status: status(), bindingId: id } : RETRY
      })) ?? { status: status('Local module request was invalidated.') }
    )
  }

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
    const versions = binding.staged
      ? proposedVersions(binding, binding.staged.version)
      : new Map(activation.current().versions)
    return { status: status(), bindingId: id, plan: publication.activationPlan(versions) }
  }

  async function commitPlan(
    binding: Binding,
    version: BindingVersion,
    approved: LocalModuleActivationPlan,
    commitOptions: ActivationCommitOptions,
    current: () => boolean
  ): Promise<ActivationOutcome> {
    const outcome = await recovery.transact<ActivationOutcome>(current, async (valid) => {
      if (binding.staged?.plan !== approved || bindings.get(binding.id) !== binding) {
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
        { bootBindings: boot ? new Set([binding.id]) : undefined }
      )
      if (commitOptions.remount?.length) {
        graphPlan.remount = [...commitOptions.remount].sort()
      }
      if (boot) {
        graphPlan.boot = { planId: approved.id, entries: boot }
      }
      let committed: number | undefined
      const applied = await activation.apply(versions, graphPlan, valid, (revision) => {
        binding.previous = binding.active
        binding.active = version
        binding.activeRevision = revision
        binding.staged = undefined
        binding.diagnostics = undefined
        committed = revision
      })
      return applied ? { ok: true, revision: committed } : RETRY
    })
    return outcome ?? { ok: false, reason: 'Local module request was invalidated.' }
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
    const recheck = (): string | undefined => {
      if (!current() || bindings.get(binding.id) !== binding || binding.staged !== staged) {
        return 'The staged change was replaced.'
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

  async function command(request: LocalModuleCommand): Promise<LocalModuleResult> {
    const current = recovery.currentGeneration()
    try {
      if (!current()) {
        return { status: status('The local module coordinator is closed.') }
      }
      switch (request.action) {
        case 'status':
          return { status: status() }
        case 'mode':
          await options.mode(request.enabled)
          if (request.enabled) {
            recovery.clearError()
          }
          return { status: status() }
        case 'reset':
          recovery.reset()
          return { status: status() }
        case 'explain':
          return await explain(request.root, request.path)
        case 'plan':
          return planFor(request.id)
        case 'apply':
          return await apply(request.planId, request.route, current)
        case 'preview':
        case 'attach':
          return await select(request, current)
        case 'detach':
          return await detach(request.id, request.cascade ?? false, current)
        case 'rollback':
          return await rollback(request.id, current)
        case 'resume': {
          const binding = bindings.get(request.id)
          if (!binding || binding.revoked) {
            return { status: status(`No approved local module binding ${request.id} to resume.`) }
          }
          if (binding.paused) {
            if (recovery.hasFault(binding.id)) {
              return {
                status: status(
                  'Wait for the failing local module revision to be removed before resuming.'
                )
              }
            }
            binding.paused = false
            binding.first = Promise.withResolvers<string | undefined>()
            builds.scheduleBuild(binding, true)
          }
          const error = await binding.first?.promise
          return {
            status: status(error),
            bindingId: bindings.has(binding.id) ? binding.id : undefined
          }
        }
      }
    } catch (error) {
      return { status: status(describeError(error).message) }
    }
  }

  return { command, clearApprovals: () => approvals.clear() }
}

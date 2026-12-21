import { randomUUID } from 'node:crypto'
import type {
  LocalModuleCommand,
  LocalModulePreview,
  LocalModuleResult,
  LocalModuleStatus
} from '../../shared/local-modules/control'
import { createActivationCommands } from './activation-commands'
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
import { previewImpact } from './graph-plan'
import {
  checkOverlap,
  RETRY,
  type Replacement,
  type RevisionActivation,
  type RevisionPublication
} from './revision-publication'
import { rescan, resolveSelection, type LocalModuleSelection } from './selection'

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
  publication: Pick<
    RevisionPublication,
    'plan' | 'planWithout' | 'activationPlan' | 'bootApproved' | 'approveBoot'
  >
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
      builds.scheduleBuild(binding, true)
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
      const error = existing.first
        ? await existing.first.promise
        : !existing.active && !existing.staged
          ? existing.diagnostics?.[0]?.message
          : undefined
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

  const activationCommands = createActivationCommands({
    options,
    activation,
    bindings,
    host,
    status,
    publication,
    recovery
  })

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
          return await activationCommands.explain(request.root, request.path)
        case 'plan':
          return activationCommands.planFor(request.id)
        case 'apply':
          return await activationCommands.apply(request.planId, request.route, current)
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

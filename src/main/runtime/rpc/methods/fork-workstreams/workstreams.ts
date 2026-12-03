import {
  workstreamAttachFileParams,
  workstreamAttachMemberParams,
  workstreamCloseCommitParams,
  workstreamClosePreviewParams,
  workstreamCreateParams,
  workstreamDetachMemberParams,
  workstreamEscalateParams,
  workstreamEscalationAnswerParams,
  workstreamGetParams,
  workstreamListParams,
  workstreamLogParams,
  workstreamMilestoneParams,
  workstreamReadDocParams,
  workstreamReopenParams,
  workstreamTodoAddParams,
  workstreamTodoReorderParams,
  workstreamTodoUpdateParams,
  workstreamUpdateSettingsParams
} from '../../../../../shared/fork-workstreams/workstream-rpc-contract'
import { projectWorkstreamForWire } from '../../../../../shared/fork-workstreams/workstream-activity-wire'
import type { RuntimeConstructionServices } from '../../../construction/runtime-construction-services'
import { getWorkstreamEscalationHandler } from '../../../../fork-workstreams/workstream-escalation-port'
import type { WorkstreamCaller } from '../../../../fork-workstreams/workstream-escalation-port'
import type { WorkstreamService } from '../../../../fork-workstreams/workstream-service'
import { defineMethod, type RpcContext } from '../../core'
import { resolveBoundaryCaller } from '../../orchestration-session-caller'
import { PublicRpcError } from '../../public-rpc-error'

// keyed by the root runtime class so mixin layers below QuirkyRuntimeService can look it up
const workstreamServices = new WeakMap<RuntimeConstructionServices, WorkstreamService>()

export function bindWorkstreamService(
  runtime: RuntimeConstructionServices,
  service: WorkstreamService
): void {
  workstreamServices.set(runtime, service)
}

export function requireWorkstreamService(runtime: RuntimeConstructionServices): WorkstreamService {
  const service = workstreamServices.get(runtime)
  if (!service) {
    throw new PublicRpcError(
      'unavailable',
      'runtime_unavailable',
      [],
      undefined,
      'Workstreams are unavailable on this runtime.'
    )
  }
  return service
}

/**
 * The verified orchestration session behind a call; a self-declared hint never counts. The
 * dispatcher resolves the session caller for orchestration methods only, so a workstream method
 * verifies the claimed session itself with the same resolver the workstream boundary uses.
 */
async function callerOf(
  context: RpcContext,
  method: string,
  params: unknown
): Promise<WorkstreamCaller> {
  if (context.orchestrationCaller) {
    return { agentSessionId: context.orchestrationCaller.sessionId }
  }
  const evidence = context.orchestrationCompatibilityEvidence
  if (evidence?.agentSessionId === undefined) {
    return { agentSessionId: null }
  }
  const caller = await resolveBoundaryCaller(
    context.runtime,
    {
      id: `workstream-${method}`,
      authToken: '',
      method,
      params,
      orchestrationCompatibilityEvidence: evidence
    },
    context.pairedDeviceId === undefined ? undefined : { pairedDeviceId: context.pairedDeviceId }
  )
  return { agentSessionId: caller?.sessionId ?? null }
}

/**
 * Resolves the workstream a mutating call acts on and refuses an orchestrator that names another
 * one: those params carry a workstream id, so the public gate never resolves a target for them.
 */
async function resolveMutationTarget(
  context: RpcContext,
  method: string,
  params: unknown,
  requestedId: string | undefined
): Promise<{ service: WorkstreamService; caller: WorkstreamCaller; id: string }> {
  const service = requireWorkstreamService(context.runtime)
  const caller = await callerOf(context, method, params)
  const id = service.resolveId(requestedId, caller)
  const own = service.orchestratedWorkstreamId(caller)
  if (own !== null && own !== id) {
    throw new PublicRpcError(
      'unauthorized',
      'other_workstream',
      [],
      { workstreamId: id },
      'An orchestrator can change only its own workstream.'
    )
  }
  return { service, caller, id }
}

/**
 * RPC surface of the workstream service. Calls an orchestrator makes about its own workstream omit
 * `id`; it is then resolved from the verified session, and the actor recorded for a todo is
 * derived the same way, never from params.
 */
export const WORKSTREAM_METHODS = [
  defineMethod({
    name: 'workstream.list',
    permission: 'workspace',
    params: workstreamListParams,
    handler: async (params, { runtime }) => ({
      workstreams: await requireWorkstreamService(runtime).list(params)
    })
  }),
  defineMethod({
    name: 'workstream.get',
    permission: 'workspace',
    params: workstreamGetParams,
    handler: async (params, context) => {
      const service = requireWorkstreamService(context.runtime)
      const shown = await service.get(
        service.resolveId(params.id, await callerOf(context, 'workstream.get', params))
      )
      return { ...shown, workstream: projectWorkstreamForWire(shown.workstream) }
    }
  }),
  defineMethod({
    name: 'workstream.readDoc',
    permission: 'workspace',
    params: workstreamReadDocParams,
    handler: async (params, { runtime }) => ({
      text: await requireWorkstreamService(runtime).readDoc(params.id, params.doc)
    })
  }),
  defineMethod({
    name: 'workstream.create',
    permission: 'workspace',
    params: workstreamCreateParams,
    handler: async (params, { runtime }) => ({
      workstream: projectWorkstreamForWire(await requireWorkstreamService(runtime).create(params))
    })
  }),
  defineMethod({
    name: 'workstream.updateSettings',
    permission: 'workspace',
    params: workstreamUpdateSettingsParams,
    handler: async (params, context) => {
      const { service, id } = await resolveMutationTarget(
        context,
        'workstream.updateSettings',
        params,
        params.id
      )
      return { workstream: projectWorkstreamForWire(await service.updateSettings(id, params)) }
    }
  }),
  defineMethod({
    name: 'workstream.attachMember',
    permission: 'workspace',
    params: workstreamAttachMemberParams,
    handler: async (params, context) => {
      const { service, caller } = await resolveMutationTarget(
        context,
        'workstream.attachMember',
        params,
        params.id
      )
      const actor = service.actorFor(params.id, caller)
      if (actor === 'orchestrator') {
        // attaching is the user's call; an orchestrator creates owned members through worker-start
        throw new PublicRpcError(
          'unauthorized',
          'orchestrator_cannot_attach',
          [],
          { workstreamId: params.id },
          'An orchestrator cannot attach workspaces to its own workstream.'
        )
      }
      return {
        workstream: projectWorkstreamForWire(
          await service.attachMember(
            params.id,
            { hostId: params.hostId, workspaceKey: params.workspaceKey },
            actor
          )
        )
      }
    }
  }),
  defineMethod({
    name: 'workstream.detachMember',
    permission: 'workspace',
    params: workstreamDetachMemberParams,
    handler: async (params, context) => {
      const { service, id } = await resolveMutationTarget(
        context,
        'workstream.detachMember',
        params,
        params.id
      )
      return {
        workstream: projectWorkstreamForWire(
          await service.detachMember(id, {
            hostId: params.hostId,
            workspaceKey: params.workspaceKey
          })
        )
      }
    }
  }),
  defineMethod({
    name: 'workstream.todoAdd',
    permission: 'workspace',
    params: workstreamTodoAddParams,
    handler: async (params, context) => {
      const { service, caller, id } = await resolveMutationTarget(
        context,
        'workstream.todoAdd',
        params,
        params.id
      )
      return {
        workstream: projectWorkstreamForWire(
          await service.addTodo(id, {
            text: params.text,
            by: service.actorFor(id, caller)
          })
        )
      }
    }
  }),
  defineMethod({
    name: 'workstream.todoUpdate',
    permission: 'workspace',
    params: workstreamTodoUpdateParams,
    handler: async (params, context) => {
      const { service, caller, id } = await resolveMutationTarget(
        context,
        'workstream.todoUpdate',
        params,
        params.id
      )
      return {
        workstream: projectWorkstreamForWire(
          await service.updateTodo(
            id,
            params.todoId,
            { text: params.text, state: params.state, ownerSessionId: params.ownerSessionId },
            service.actorFor(id, caller)
          )
        )
      }
    }
  }),
  defineMethod({
    name: 'workstream.todoReorder',
    permission: 'workspace',
    params: workstreamTodoReorderParams,
    handler: async (params, context) => {
      const { service, caller, id } = await resolveMutationTarget(
        context,
        'workstream.todoReorder',
        params,
        params.id
      )
      return {
        workstream: projectWorkstreamForWire(
          await service.reorderTodos(id, params.todoIds, service.actorFor(id, caller))
        )
      }
    }
  }),
  defineMethod({
    name: 'workstream.log',
    permission: 'workspace',
    params: workstreamLogParams,
    handler: async (params, context) => {
      const { service, id } = await resolveMutationTarget(
        context,
        'workstream.log',
        params,
        params.id
      )
      await service.log(id, params.text)
    }
  }),
  defineMethod({
    name: 'workstream.milestone',
    permission: 'workspace',
    params: workstreamMilestoneParams,
    handler: async (params, context) => {
      const { service, id } = await resolveMutationTarget(
        context,
        'workstream.milestone',
        params,
        params.id
      )
      await service.milestone(id, params.text)
    }
  }),
  defineMethod({
    name: 'workstream.escalate',
    permission: 'workspace',
    params: workstreamEscalateParams,
    handler: async (params, context) => {
      const {
        service,
        caller,
        id: workstreamId
      } = await resolveMutationTarget(context, 'workstream.escalate', params, params.workstreamId)
      await service.assertWorkerMember(workstreamId, params.workerSessionId)
      return getWorkstreamEscalationHandler().escalate({ ...params, workstreamId }, caller)
    }
  }),
  defineMethod({
    name: 'workstream.escalationAnswer',
    permission: 'workspace',
    params: workstreamEscalationAnswerParams,
    handler: async (params, context) => {
      const caller = await callerOf(context, 'workstream.escalationAnswer', params)
      if (requireWorkstreamService(context.runtime).orchestratedWorkstreamId(caller) !== null) {
        throw new PublicRpcError(
          'unauthorized',
          'orchestrator_cannot_answer_escalation',
          [],
          undefined,
          'An escalation is answered by the user, never by an orchestrator.'
        )
      }
      return getWorkstreamEscalationHandler().answer(params)
    }
  }),
  defineMethod({
    name: 'workstream.attachFile',
    permission: 'workspace',
    params: workstreamAttachFileParams,
    handler: async (params, context) => {
      const { service, id } = await resolveMutationTarget(
        context,
        'workstream.attachFile',
        params,
        params.id
      )
      return service.attachFile(id, params)
    }
  }),
  defineMethod({
    name: 'workstream.closePreview',
    permission: 'workspace',
    params: workstreamClosePreviewParams,
    handler: (params, { runtime }) => requireWorkstreamService(runtime).closePreview(params.id)
  }),
  defineMethod({
    name: 'workstream.closeCommit',
    permission: 'workspace',
    params: workstreamCloseCommitParams,
    handler: async (params, context) => {
      const { service, id } = await resolveMutationTarget(
        context,
        'workstream.closeCommit',
        params,
        params.id
      )
      return { workstream: projectWorkstreamForWire(await service.closeCommit(id, params)) }
    }
  }),
  defineMethod({
    name: 'workstream.reopen',
    permission: 'workspace',
    params: workstreamReopenParams,
    handler: async (params, context) => {
      const { service, id } = await resolveMutationTarget(
        context,
        'workstream.reopen',
        params,
        params.id
      )
      return { workstream: projectWorkstreamForWire(await service.reopen(id)) }
    }
  })
]

import type { AgentLaunchResult } from '../../../../shared/agent-launch-intent'
import { LedgerError } from '../../../../shared/ledger'
import { MOBILE_BRIDGE_MAX_FRAME_BYTES } from '../../../../shared/mobile-bridge-frame-bytes'
import { CHAT_WORKFLOW_CAPABILITY } from '../../../../shared/plugins/chat-workflow'
import { remoteRpcContentBudget } from '../../../../shared/remote-rpc-content-budget'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../../shared/remote-runtime-memory-limits'
import {
  WorkflowActParams,
  WorkflowReadParams,
  WorkflowExitParams,
  WorkflowToolParams,
  WorkflowArtifactParams,
  type WorkflowSnapshot
} from '../../../../shared/rpc-contract/agent-session-workflow-params'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import type { ChatAuthority } from '../../../native-chat/workflows/chat-engine'
import { CODE_PATH_TOOL, readCodePath } from '../../../native-chat/workflows/code-path-tool'
import { scratch } from '../../../native-chat/workflows/chat-host'
import { readWorkflowScratchText } from '../../../native-chat/workflows/workflow-scratch'
import { AgentLaunch } from '../../../../shared/rpc-contract/agent-launch-params'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { defineMethod, type RpcContext } from '../core'
import { requireChatOwner } from './chat-owner-caller'
import { refuseStaleOwnerFence } from './structured-agent-session-owner-fence'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'

type WorkflowLaunch = (input: {
  agent: string
  target: { kind: 'existing' | 'create-worktree'; workspaceId: string }
  prompt: string
  sessionId: string
  sessionOptions?: Record<string, string>
}) => Promise<{ sessionId: string; worktreeId: string }>
function agentLaunchFor(ctx: RpcContext): WorkflowLaunch {
  return async (request) => {
    // loaded on use: the launch graph is large and only a hand-off or a resume needs it
    const { AGENT_LAUNCH_METHODS } = await import('./agent-launch')
    const launchMethod = AGENT_LAUNCH_METHODS.find(
      (
        method
      ): method is Extract<(typeof AGENT_LAUNCH_METHODS)[number], { name: 'agent.launch' }> =>
        method.name === 'agent.launch'
    )
    if (!launchMethod) {
      throw new Error('agent.launch is not registered')
    }
    const params = AgentLaunch.parse({
      agent: request.agent,
      target:
        request.target.kind === 'existing'
          ? { kind: 'existing', worktree: `id:${request.target.workspaceId}` }
          : {
              kind: 'create-worktree',
              create: { repo: `id:${getRepoIdFromWorktreeId(request.target.workspaceId)}` }
            },
      prompt: { text: request.prompt, delivery: 'submit' },
      surface: 'chat',
      ...(request.sessionId ? { sessionId: request.sessionId } : {}),
      ...(request.sessionOptions ? { sessionOptions: request.sessionOptions } : {})
    })
    const launched: AgentLaunchResult = await launchMethod.handler(params, ctx)
    if (launched.outcome.kind !== 'structured') {
      throw new Error('The agent started as a terminal, not as a chat.')
    }
    return { sessionId: launched.outcome.sessionId, worktreeId: launched.worktreeId }
  }
}

export function verifyWorkflowOwner(ctx: RpcContext) {
  requireChatOwner(ctx)
  if (ctx.clientKind !== undefined && !ctx.clientCapabilities?.includes(CHAT_WORKFLOW_CAPABILITY)) {
    throw new LedgerError('unsupported', 'Update your client to access chat workflows')
  }
}

export const STRUCTURED_AGENT_SESSION_WORKFLOW_METHODS = [
  defineMethod({
    name: 'agentSession.workflow.read',
    permission: 'workspace',
    params: WorkflowReadParams,
    handler: async ({ sessionId, includePanel }, ctx): Promise<WorkflowSnapshot | null> => {
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      verifyWorkflowOwner(ctx)
      let maxSnapshotBytes: number | undefined
      if (includePanel && (ctx.clientKind === 'mobile' || ctx.caller?.kind === 'paired-device')) {
        maxSnapshotBytes = remoteRpcContentBudget(ctx.requestId ?? '')
        if (ctx.clientKind === 'mobile') {
          maxSnapshotBytes = Math.max(
            0,
            maxSnapshotBytes -
              (REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES - MOBILE_BRIDGE_MAX_FRAME_BYTES)
          )
        }
      }
      const snapshot = await host.workflows.engine.snapshot(
        sessionId,
        includePanel,
        maxSnapshotBytes
      )
      return includePanel && getStructuredAgentSessionHost() !== host ? null : snapshot
    }
  }),
  defineMethod({
    name: 'agentSession.workflow.artifact',
    permission: 'workspace',
    params: WorkflowArtifactParams,
    handler: async ({ sessionId, id, revision, instanceId }, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      verifyWorkflowOwner(ctx)
      const current = await host.workflows.engine.read(sessionId)
      if (
        !current ||
        current.record.revision !== revision ||
        current.record.id !== instanceId ||
        ![...current.record.view.blocks, ...(current.record.view.rail ?? [])].some(
          (b) => b.artifact?.id === id
        )
      ) {
        throw new LedgerError('unavailable', 'No such workflow artifact')
      }
      return current.record.artifacts[id]
    }
  }),
  defineMethod({
    name: 'agentSession.workflow.exit',
    permission: 'workspace',
    params: WorkflowExitParams,
    handler: async ({ envelope, expectedRevision, instanceId }, ctx) => {
      const { sessionId } = envelope
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      const check = () => {
        verifyWorkflowOwner(ctx)
        const session = host.deps.store.getRecord(sessionId)
        if (!session) {
          throw new LedgerError('unavailable', 'Unknown chat')
        }
        refuseStaleOwnerFence(session, envelope)
      }
      check()
      const { records, ports } = host.workflows.engine
      return records.run(sessionId, async () => {
        const record = await records.read(sessionId)
        if (!record || record.revision !== expectedRevision || record.id !== instanceId) {
          throw new Error('stale_step')
        }
        record.policy = 'finished'
        record.revision++
        record.fence = envelope.expectedRuntimeFence!
        record.effects = []
        record.receipts = record.receipts.filter((r) => r.state === 'complete')
        await ports.serialize(sessionId, () => records.write(record, check))
        await ports.policy(record)
        await ports.publish(record)
        return { revision: record.revision }
      })
    }
  }),
  defineMethod({
    name: 'agentSession.workflow.act',
    permission: 'workspace',
    params: WorkflowActParams,
    handler: async ({ envelope, ...fields }, ctx) => {
      const { sessionId } = envelope
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      const panel = fields.instanceId !== undefined || fields.panelRevision !== undefined
      const verify = () => {
        verifyWorkflowOwner(ctx)
        if (panel && getStructuredAgentSessionHost() !== host) {
          throw new LedgerError('unavailable', 'The chat host changed')
        }
        const session = host.deps.store.getRecord(sessionId)
        if (!session) {
          throw new LedgerError('unavailable', 'Unknown chat')
        }
        refuseStaleOwnerFence(session, envelope)
      }
      verify()
      const { engine } = host.workflows
      const authority: ChatAuthority = { actor: 'owner', verify }
      if (!panel) {
        authority.launch = async (request) => {
          const session = host.deps.store.getRecord(sessionId)!
          const result = await agentLaunchFor(ctx)({
            agent: session.provider,
            target: { kind: 'create-worktree', workspaceId: session.location.workspaceId },
            prompt: request.prompt,
            sessionId: request.sessionId
          })
          return result.sessionId
        }
        authority.reconcile = (id) => host.sessionAgent(id) !== null
      }
      const { event, ...rest } = fields
      const request = { ...rest, sessionId, fence: envelope.expectedRuntimeFence! }
      return event.kind === 'reconcile'
        ? engine.reconcile({ ...request, operationId: event.operationId }, authority)
        : engine.dispatch({ ...request, event, operationId: envelope.clientOperationId }, authority)
    }
  }),
  defineMethod({
    name: 'agentSession.workflow.tool',
    permission: 'workspace',
    params: WorkflowToolParams,
    handler: async ({ envelope, tool, file }, ctx) => {
      const { sessionId } = envelope
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      const verify = () => {
        if (ctx.orchestrationCaller?.sessionId !== sessionId || !host.sessionAgent(sessionId)) {
          throw new LedgerError(
            'session-refused',
            'quirky plugin chat acts only on the chat it runs in'
          )
        }
      }
      verify()
      const { engine } = host.workflows
      const current = await engine.read(sessionId)
      if (!current || current.record.policy !== 'restricted') {
        throw new LedgerError('unavailable', 'No active workflow')
      }
      const { route, record } = current
      if (tool === 'list') {
        return { tools: route.workflow.tools }
      }
      const descriptor = route.workflow.tools.find((t) => t.id === tool)
      if (!descriptor || Boolean(file) !== (descriptor.input !== 'none')) {
        throw new LedgerError(
          'invalid_argument',
          'Check the tool and its input with quirky plugin chat list'
        )
      }
      const { lease, location } = host.deps.store.getRecord(sessionId)!
      const data = file ? await readWorkflowScratchText(scratch(sessionId), file, 524288) : null
      const input = descriptor.input === 'json' ? JSON.parse(data!) : data
      if (tool === CODE_PATH_TOOL) {
        const { currentPluginService } = await import('./plugins')
        const answer = await readCodePath(
          { input, workspaceId: location.workspaceId, signal: ctx.signal },
          currentPluginService()
        )
        verify()
        return answer
      }
      const result = await engine.dispatch(
        {
          operationId: envelope.clientOperationId,
          sessionId,
          fence: lease.runtimeFence,
          pluginKey: route.pluginKey,
          workflowId: record.workflowId,
          generation: route.generation,
          stepId: record.view.stepId,
          expectedRevision: record.revision,
          event: { kind: 'tool', id: tool, input }
        },
        { actor: 'agent', verify }
      )
      return result.result ?? { ok: true }
    }
  })
]

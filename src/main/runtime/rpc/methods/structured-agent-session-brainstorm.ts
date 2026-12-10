// `agentSession.brainstorm.*`: the owner's and the agent's calls into a chat's brainstorm.
//
// Agent side (`step`, `status`, `decide`, `reply`, `mock`, `spec`): what `quirky brainstorm` calls.
// Like `quirky view`, each acts only on the chat it runs in. The caller is resolved at the dispatch
// entry (`orchestration-session-caller.ts`), so a request that names another session, comes from
// another host, or has no session is refused with `session-refused` before anything is written.
// File params are paths in the chat's scratch folder; the host reads and validates them.
//
// Client side (`start`, `submit`, ... `readDraft`): what the desktop and a phone call. Every owner
// action reaches the host the same way and queues at most one turn for the agent.
//
// Errors travel as `LedgerError`, the one error type the dispatcher forwards with its own code.

import { z } from 'zod'
import type { BrainstormOwnerAction } from '../../../../shared/agent-session-brainstorm/brainstorm-events'
import { Decision } from '../../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import { BRAINSTORM_INSTRUCTIONS_MAX_LENGTH } from '../../../../shared/agent-session-brainstorm/brainstorm-events'
import { BRAINSTORM_STEP_MAX_BYTES } from '../../../../shared/agent-session-brainstorm/brainstorm-steps'
import type { AgentLaunchResult } from '../../../../shared/agent-launch-intent'
import type { AgentSessionMutationEnvelope } from '../../../../shared/agent-session-wire'
import { LedgerError } from '../../../../shared/ledger'
import {
  AgentSessionBrainstormChangeParams,
  AgentSessionBrainstormCommentParams,
  AgentSessionBrainstormConfirmEditParams,
  AgentSessionBrainstormContinueParams,
  AgentSessionBrainstormDecideParams,
  AgentSessionBrainstormDraftParams,
  AgentSessionBrainstormMockParams,
  AgentSessionBrainstormReadDraftParams,
  AgentSessionBrainstormReadMockParams,
  AgentSessionBrainstormReadSpecParams,
  AgentSessionBrainstormRemindParams,
  AgentSessionBrainstormReplyParams,
  AgentSessionBrainstormResumeParams,
  AgentSessionBrainstormSpecParams,
  AgentSessionBrainstormStartParams,
  AgentSessionBrainstormStatusParams,
  AgentSessionBrainstormStepParams,
  AgentSessionBrainstormSubmitParams,
  BRAINSTORM_MOCK_READ_MAX_BYTES,
  type AgentSessionBrainstormChangeResult,
  type AgentSessionBrainstormCommentResult,
  type AgentSessionBrainstormConfirmEditResult,
  type AgentSessionBrainstormContinueResult,
  type AgentSessionBrainstormDecideResult,
  type AgentSessionBrainstormDraftResult,
  type AgentSessionBrainstormMockResult,
  type AgentSessionBrainstormReadDraftResult,
  type AgentSessionBrainstormReadMockResult,
  type AgentSessionBrainstormReadSpecResult,
  type AgentSessionBrainstormRemindResult,
  type AgentSessionBrainstormReplyResult,
  type AgentSessionBrainstormResumeResult,
  type AgentSessionBrainstormSpecResult,
  type AgentSessionBrainstormStartResult,
  type AgentSessionBrainstormStatusResult,
  type AgentSessionBrainstormStepResult,
  type AgentSessionBrainstormSubmitResult
} from '../../../../shared/rpc-contract/agent-session-brainstorm-params'
import { AgentLaunch } from '../../../../shared/rpc-contract/agent-launch-params'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { BrainstormPathError } from '../../../native-chat/brainstorm/brainstorm-session-store'
import type { BrainstormAgentLaunch } from '../../../native-chat/brainstorm/brainstorm-host-types'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import { defineMethod, type RpcContext } from '../core'
import { refuseStaleOwnerFence } from './structured-agent-session-owner-fence'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'

const SCREENS_MAX_BYTES = 1024 * 1024
const SPEC_MAX_BYTES = 1024 * 1024
const DECISIONS_MAX_BYTES = 256 * 1024
const STEP_FILE_MAX_BYTES = BRAINSTORM_STEP_MAX_BYTES * 2

const REFUSAL_MESSAGES: Record<string, string> = {
  'already-active': 'This chat already has a brainstorm in progress.',
  unwritable: 'The brainstorm folder could not be written.',
  'no-workspace': 'This chat has no workspace folder to hold a brainstorm.',
  'no-brainstorm': 'This chat has no brainstorm in progress.',
  'step-open': 'A step is still open. Wait for the owner to answer it before posting another.',
  'stale-step': 'That step is no longer open.',
  'not-open': 'That is not open for this action.',
  'bad-path': 'The file is not a readable file inside the chat scratch folder.'
}

/** A refused brainstorm call. `code` is the refusal reason the CLI and the clients branch on. */
class BrainstormMethodError extends LedgerError {
  constructor(code: string, message?: string, details?: Record<string, unknown>) {
    super(code, message ?? REFUSAL_MESSAGES[code] ?? code, details)
    this.name = 'BrainstormMethodError'
  }
}

/** The caller's own session on a host that holds it; anything else is `session-refused`. */
async function callerSessionHost(
  ctx: RpcContext,
  sessionId: string
): Promise<StructuredAgentSessionHost> {
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  if (ctx.orchestrationCaller?.sessionId !== sessionId) {
    throw new BrainstormMethodError(
      'session-refused',
      'quirky brainstorm acts only on the chat it runs in. Nothing was changed.'
    )
  }
  if (host.sessionAgent(sessionId) === null) {
    throw new BrainstormMethodError('session-refused', `Chat ${sessionId} is not on this host.`)
  }
  return host
}

async function readScratch(
  host: StructuredAgentSessionHost,
  sessionId: string,
  file: string,
  maxBytes: number
): Promise<string> {
  try {
    return await host.brainstorms.readScratch(sessionId, file, maxBytes)
  } catch (error) {
    if (error instanceof BrainstormPathError) {
      throw new BrainstormMethodError(
        'bad-path',
        `${REFUSAL_MESSAGES['bad-path']} ${error.message}`
      )
    }
    throw error
  }
}

function parseJson(text: string, file: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new BrainstormMethodError('invalid-step', `${file} is not valid JSON.`, {
      error: `${file} is not valid JSON`,
      field: ''
    })
  }
}

function refused(reason: string): BrainstormMethodError {
  return new BrainstormMethodError(reason)
}

/** `agent.launch` as the caller's own context would run it, for a hand-off or a resume. */
function agentLaunchFor(ctx: RpcContext): BrainstormAgentLaunch {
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

function savedInstructions(ctx: RpcContext): string {
  const { brainstormInstructions = '' } = ctx.runtime.requireStore().getSettings()
  return brainstormInstructions.length <= BRAINSTORM_INSTRUCTIONS_MAX_LENGTH
    ? brainstormInstructions
    : ''
}

/** The chat's host, once the owner's envelope names the chat's current runtime. */
async function ownerSessionHost(
  ctx: RpcContext,
  envelope: AgentSessionMutationEnvelope
): Promise<StructuredAgentSessionHost> {
  const host = await requireInstalledStructuredHost(ctx, envelope.sessionId)
  requireCurrentOwnerFence(host, envelope)
  return host
}

function requireCurrentOwnerFence(
  host: StructuredAgentSessionHost,
  envelope: AgentSessionMutationEnvelope
): void {
  const record = host.deps.store.getRecord(envelope.sessionId)
  if (record) {
    refuseStaleOwnerFence(record, envelope)
  }
}

async function ownerAction(
  ctx: RpcContext,
  envelope: AgentSessionMutationEnvelope,
  action: BrainstormOwnerAction
): Promise<{ threadId?: string; sessionId?: string }> {
  const { sessionId } = envelope
  const host = await ownerSessionHost(ctx, envelope)
  host.brainstormAgentLaunch = agentLaunchFor(ctx)
  const result =
    action.kind === 'resume'
      ? await host.brainstorms.ownerAction(sessionId, action, {
          instructions: savedInstructions(ctx)
        })
      : await host.brainstorms.ownerAction(sessionId, action)
  if (!result.ok) {
    throw refused(result.reason)
  }
  return result
}

export const STRUCTURED_AGENT_SESSION_BRAINSTORM_METHODS = [
  defineMethod({
    name: 'agentSession.brainstorm.step',
    permission: 'workspace',
    params: AgentSessionBrainstormStepParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormStepResult> => {
      const { sessionId } = params.envelope
      const host = await callerSessionHost(ctx, sessionId)
      const text = await readScratch(host, sessionId, params.file, STEP_FILE_MAX_BYTES)
      const result = await host.brainstorms.postStep(sessionId, parseJson(text, params.file))
      if (!result.ok) {
        throw result.reason === 'invalid-step'
          ? new BrainstormMethodError('invalid-step', `Invalid step: ${result.error}`, {
              error: result.error,
              field: result.field
            })
          : refused(result.reason)
      }
      return { stepId: result.stepId }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.status',
    permission: 'workspace',
    params: AgentSessionBrainstormStatusParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormStatusResult> => {
      const { sessionId } = params.envelope
      const host = await callerSessionHost(ctx, sessionId)
      const { envelope: _envelope, ...input } = params
      const result = await host.brainstorms.status(sessionId, input)
      if (!result.ok) {
        throw refused(result.reason)
      }
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.decide',
    permission: 'workspace',
    params: AgentSessionBrainstormDecideParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormDecideResult> => {
      const { sessionId } = params.envelope
      const host = await callerSessionHost(ctx, sessionId)
      const text = await readScratch(host, sessionId, params.file, DECISIONS_MAX_BYTES)
      const decisions = z.array(Decision).safeParse(parseJson(text, params.file))
      if (!decisions.success) {
        const issue = decisions.error.issues[0]
        const field = issue?.path.join('.') ?? ''
        throw new BrainstormMethodError(
          'invalid-step',
          `Invalid decisions: ${field} ${issue?.message ?? ''}`,
          {
            error: issue?.message ?? 'invalid decisions',
            field
          }
        )
      }
      const result = await host.brainstorms.decide(sessionId, decisions.data)
      if (!result.ok) {
        if (result.reason === 'decision-confirmed') {
          const ids = result.decisionIds.join(', ')
          throw new BrainstormMethodError(
            'invalid-step',
            `Decisions already confirmed by the owner: ${ids}. Post an edit-card step and wait for the owner to confirm it before changing them.`,
            { error: `confirmed decision: ${ids}`, field: 'decisions' }
          )
        }
        throw refused(result.reason)
      }
      return { count: result.count }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.reply',
    permission: 'workspace',
    params: AgentSessionBrainstormReplyParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormReplyResult> => {
      const { sessionId } = params.envelope
      const host = await callerSessionHost(ctx, sessionId)
      const result = await host.brainstorms.reply(sessionId, {
        threadId: params.threadId,
        text: params.text,
        ...(params.resolve ? { resolve: params.resolve } : {})
      })
      if (!result.ok) {
        throw refused(result.reason)
      }
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.mock',
    permission: 'workspace',
    params: AgentSessionBrainstormMockParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormMockResult> => {
      const { sessionId } = params.envelope
      const host = await callerSessionHost(ctx, sessionId)
      const html = await readScratch(host, sessionId, params.file, BRAINSTORM_MOCK_READ_MAX_BYTES)
      const screens = parseJson(
        await readScratch(host, sessionId, params.screensFile, SCREENS_MAX_BYTES),
        params.screensFile
      )
      const changed = params.changedFile
        ? parseJson(
            await readScratch(host, sessionId, params.changedFile, SCREENS_MAX_BYTES),
            params.changedFile
          )
        : undefined
      const result = await host.brainstorms.mock(sessionId, {
        html,
        version: params.version,
        screens,
        ...(changed === undefined ? {} : { changed })
      })
      if (!result.ok) {
        throw refused(result.reason)
      }
      return { version: result.version }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.spec',
    permission: 'workspace',
    params: AgentSessionBrainstormSpecParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormSpecResult> => {
      const { sessionId } = params.envelope
      const host = await callerSessionHost(ctx, sessionId)
      const markdown = await readScratch(host, sessionId, params.file, SPEC_MAX_BYTES)
      const result = await host.brainstorms.spec(sessionId, markdown)
      if (!result.ok) {
        throw refused(result.reason)
      }
      return { path: result.path }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.start',
    permission: 'workspace',
    params: AgentSessionBrainstormStartParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormStartResult> => {
      const { envelope } = params
      const host = await requireInstalledStructuredHost(ctx, envelope.sessionId)
      // the start itself moves the fence, so a retry is matched by operation id before the fence check
      const result = await host.brainstorms.start(envelope.sessionId, {
        idea: params.idea,
        instructions: savedInstructions(ctx),
        operationId: envelope.clientOperationId,
        admit: () => requireCurrentOwnerFence(host, envelope)
      })
      if (!result.ok) {
        throw refused(result.reason)
      }
      return { brainstormId: result.brainstormId }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.submit',
    permission: 'workspace',
    params: AgentSessionBrainstormSubmitParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormSubmitResult> => {
      await ownerAction(ctx, params.envelope, {
        kind: 'submit',
        stepId: params.stepId,
        answer: params.answer
      })
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.draft',
    permission: 'workspace',
    params: AgentSessionBrainstormDraftParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormDraftResult> => {
      await ownerAction(ctx, params.envelope, {
        kind: 'draft',
        stepId: params.stepId,
        draft: params.draft
      })
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.comment',
    permission: 'workspace',
    params: AgentSessionBrainstormCommentParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormCommentResult> => {
      const result = await ownerAction(ctx, params.envelope, {
        kind: 'comment',
        blockId: params.blockId,
        text: params.text,
        ...(params.threadId ? { threadId: params.threadId } : {})
      })
      return { threadId: result.threadId ?? '' }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.change',
    permission: 'workspace',
    params: AgentSessionBrainstormChangeParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormChangeResult> => {
      await ownerAction(ctx, params.envelope, {
        kind: 'change',
        decisionId: params.decisionId,
        ...(params.to === undefined ? {} : { to: params.to }),
        ...(params.note === undefined ? {} : { note: params.note })
      })
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.confirmEdit',
    permission: 'workspace',
    params: AgentSessionBrainstormConfirmEditParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormConfirmEditResult> => {
      await ownerAction(ctx, params.envelope, {
        kind: 'confirm-edit',
        stepId: params.stepId,
        decision: params.decision
      })
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.continue',
    permission: 'workspace',
    params: AgentSessionBrainstormContinueParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormContinueResult> => {
      await ownerAction(ctx, params.envelope, { kind: 'continue' })
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.remind',
    permission: 'workspace',
    params: AgentSessionBrainstormRemindParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormRemindResult> => {
      await ownerAction(ctx, params.envelope, { kind: 'remind' })
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.resume',
    permission: 'workspace',
    params: AgentSessionBrainstormResumeParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormResumeResult> => {
      const { sessionId } = params.envelope
      const result = await ownerAction(ctx, params.envelope, {
        kind: 'resume',
        ...(params.agent ? { agent: params.agent } : {})
      })
      return { sessionId: result.sessionId ?? sessionId }
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.readMock',
    permission: 'workspace',
    params: AgentSessionBrainstormReadMockParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormReadMockResult> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      const mock = await host.brainstorms.readMock(params.sessionId, params.version)
      if (!mock || mock.html.length > BRAINSTORM_MOCK_READ_MAX_BYTES) {
        throw refused(mock ? 'bad-path' : 'no-brainstorm')
      }
      return mock
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.readSpec',
    permission: 'workspace',
    params: AgentSessionBrainstormReadSpecParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormReadSpecResult> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      const spec = await host.brainstorms.readSpec(params.sessionId)
      if (!spec) {
        throw refused('no-brainstorm')
      }
      return spec
    }
  }),
  defineMethod({
    name: 'agentSession.brainstorm.readDraft',
    permission: 'workspace',
    params: AgentSessionBrainstormReadDraftParams,
    handler: async (params, ctx): Promise<AgentSessionBrainstormReadDraftResult> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      const read = await host.brainstorms
        .readDraft(params.sessionId, params.stepId)
        .catch((error: unknown) => {
          if (error instanceof BrainstormPathError) {
            throw refused('bad-path')
          }
          throw error
        })
      if (!read) {
        throw refused('no-brainstorm')
      }
      return { draft: read.draft ?? null }
    }
  })
]

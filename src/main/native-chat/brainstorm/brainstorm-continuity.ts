// What carries a brainstorm past the chat it started in: the hand-off to implementation, and a
// resume after the agent stopped, in this chat or in a new one.

import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { BrainstormAnswer } from '../../../shared/agent-session-brainstorm/brainstorm-events'
import { createStructuredAgentSessionId } from '../../../shared/structured-agent-session-create'
import { formatBrainstormEventTurn } from '../../../shared/agent-session-brainstorm/brainstorm-events'
import type { ActiveBrainstorm, BrainstormOwnerActionResult } from './brainstorm-host-types'
import { brainstormHandOffPrompt, brainstormProcessOffered } from './brainstorm-hand-off'
import type { BrainstormSessionRuntime } from './brainstorm-session-runtime'
import { resumeSnapshot } from './brainstorm-state-transitions'

const ASK_MODE = 'ask'
const NOT_OPEN: BrainstormOwnerActionResult = { ok: false, reason: 'not-open' }
const STALE: BrainstormOwnerActionResult = { ok: false, reason: 'stale-step' }

type HandOffAnswer = Extract<BrainstormAnswer, { kind: 'hand-off' }>

/** Whether the chat's Claude permission mode is the one the read-only gate needs. */
function needsModeSwitch(active: ActiveBrainstorm): boolean {
  return active.workspace.agent === 'claude'
}

/** Puts the chat back in the permission mode it had before the brainstorm took it to Ask. */
async function restorePermissionMode(
  runtime: BrainstormSessionRuntime,
  active: ActiveBrainstorm
): Promise<void> {
  const prior = active.session.priorPermissionMode
  if (!needsModeSwitch(active) || prior === undefined) {
    return
  }
  try {
    await runtime.deps.permissionModes.set(active.sessionId, prior)
  } catch (error) {
    runtime.warn('restoring the chat permission mode after a brainstorm failed', {
      sessionId: active.sessionId,
      error
    })
  }
}

/** Switches a Claude chat to Ask, the one mode that consults the read-only gate. */
export async function askModeForBrainstorm(
  runtime: BrainstormSessionRuntime,
  sessionId: string,
  agent: string
): Promise<{ prior: string | undefined }> {
  const prior = runtime.deps.permissionModes.read(sessionId)
  if (agent === 'claude' && prior !== ASK_MODE) {
    await runtime.deps.permissionModes.set(sessionId, ASK_MODE)
  }
  return { prior: prior === ASK_MODE ? undefined : prior }
}

export async function handOffBrainstorm(
  runtime: BrainstormSessionRuntime,
  active: ActiveBrainstorm,
  stepId: string,
  answer: HandOffAnswer
): Promise<BrainstormOwnerActionResult> {
  const item = active.steps.get(stepId)
  if (!item || item.state !== 'open' || item.step.kind !== 'hand-off') {
    return STALE
  }
  const offered =
    brainstormProcessOffered(answer.process, active.state.agentHasQuirk) &&
    (answer.where === 'here' || active.workspace.kind === 'git')
  if (!offered) {
    return NOT_OPEN
  }
  const specPath = active.state.specPath ?? join(active.dir, 'logic.md')
  const handedOff =
    answer.where === 'worktree'
      ? await launchWorktree(runtime, active, answer, specPath)
      : { where: 'here' as const, sessionId: active.sessionId }
  await restorePermissionMode(runtime, active)
  active.state = {
    ...active.state,
    stage: 'hand-off',
    readOnly: false,
    done: true,
    handedOff
  }
  await runtime.persist(active, [{ ...item, state: 'answered', answer, answeredAt: runtime.iso() }])
  if (answer.where === 'here') {
    runtime.deliver(active, {
      kind: 'brainstorm-handoff',
      brainstormId: active.state.brainstormId,
      payload: { where: 'here', process: answer.process, specPath }
    })
  } else {
    await appendHandedOffRow(runtime, active)
  }
  return { ok: true }
}

async function launchWorktree(
  runtime: BrainstormSessionRuntime,
  active: ActiveBrainstorm,
  answer: HandOffAnswer,
  specPath: string
) {
  const launched = await runtime.deps.agentLaunch({
    agent: active.workspace.agent,
    target: { kind: 'create-worktree', workspaceId: active.workspace.workspaceId },
    prompt: brainstormHandOffPrompt(answer.process, specPath)
  })
  return {
    where: 'worktree' as const,
    worktreeId: launched.worktreeId,
    sessionId: launched.sessionId
  }
}

async function appendHandedOffRow(
  runtime: BrainstormSessionRuntime,
  active: ActiveBrainstorm
): Promise<void> {
  const journal = await runtime.deps.journal(active.sessionId)
  await journal.appendItem(
    {
      provider: 'quirky',
      clientMessageId: `brainstorm-handed-off:${active.state.brainstormId}`
    },
    { kind: 'status', text: 'Handed off: implementation started in a new worktree.' },
    { fence: runtime.deps.fence(active.sessionId), turnScope: { kind: 'thread' } }
  )
}

/**
 * Continues a paused brainstorm: in this chat after restarting its agent, or in a new chat with
 * `agent`, which takes over the session folder and the read-only gate before it starts. The resume
 * envelope carries the owner's current `instructions`, which a fresh agent session has not seen.
 */
export async function resumeBrainstorm(
  runtime: BrainstormSessionRuntime,
  active: ActiveBrainstorm,
  agent: string | undefined,
  instructions?: string
): Promise<BrainstormOwnerActionResult> {
  if (!active.state.paused) {
    return NOT_OPEN
  }
  const resumed = { ...active.state }
  delete resumed.paused
  const event = {
    kind: 'brainstorm-resume' as const,
    brainstormId: active.state.brainstormId,
    payload: {
      snapshot: resumeSnapshot(active.state, active.steps.values()),
      ...(instructions === undefined ? {} : { instructions })
    }
  }
  if (agent === undefined) {
    await runtime.deps.restartAgent(active.sessionId).catch((error: unknown) =>
      runtime.warn('restarting the agent to resume a brainstorm failed', {
        sessionId: active.sessionId,
        error
      })
    )
    active.state = resumed
    active.turnsWithoutStep = 0
    await runtime.persist(active)
    runtime.deliver(active, event)
    return { ok: true, sessionId: active.sessionId }
  }
  return resumeInNewChat(runtime, active, agent, resumed, formatBrainstormEventTurn(event))
}

async function resumeInNewChat(
  runtime: BrainstormSessionRuntime,
  active: ActiveBrainstorm,
  agent: string,
  resumed: ActiveBrainstorm['state'],
  prompt: string
): Promise<BrainstormOwnerActionResult> {
  const previous = {
    sessionId: active.sessionId,
    session: active.session,
    workspace: active.workspace
  }
  const sessionId = createStructuredAgentSessionId(agent, randomUUID)
  active.sessionId = sessionId
  active.session = { ...active.session, chatSessionId: sessionId, agent }
  active.workspace = { ...active.workspace, agent }
  runtime.bind(sessionId, active)
  try {
    await runtime.store.writeSession(active.dir, active.session)
    await runtime.deps.agentLaunch({
      agent,
      target: { kind: 'existing', workspaceId: active.workspace.workspaceId },
      prompt,
      sessionId,
      sessionOptions: { permissionMode: ASK_MODE }
    })
  } catch (error) {
    Object.assign(active, previous)
    runtime.bind(sessionId, null)
    await runtime.store.writeSession(active.dir, active.session).catch(() => undefined)
    throw error
  }
  runtime.bind(previous.sessionId, null)
  active.state = resumed
  active.turnsWithoutStep = 0
  await runtime.store.writeState(active.dir, active.state)
  await runtime.reviseJournal(
    active,
    [...active.steps.values()].filter((each) => each.state === 'open')
  )
  return { ok: true, sessionId }
}

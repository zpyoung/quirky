import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { stageSide } from './domain/stage-sides'
import { sha256Hex } from './store/sha256-hex'
import {
  TOKEN_ID,
  StageToolError,
  requireCoordinator,
  resolveTarget,
  type StageTarget,
  type StageToolDeps
} from './stage-tool-target'

const launchInput = z.strictObject({
  scopeId: z.string().regex(TOKEN_ID).optional(),
  runId: z.string().regex(TOKEN_ID).optional(),
  stageId: z.string().min(1).max(128).optional(),
  role: z.enum(['work', 'check', 'fix']),
  memberKey: z.string().min(1).max(512).optional(),
  memberHostId: z.string().min(1).max(256).optional(),
  brief: z.string().min(1),
  relaunch: z.boolean().optional(),
  operationId: z.string().regex(TOKEN_ID).optional()
})

function resolveMember(
  target: StageTarget,
  memberKey: string | undefined,
  memberHostId: string | undefined
) {
  const members = target.snapshot.members
  if (memberKey) {
    const byKey = members.find(function (m) {
      return m.memberKey === memberKey
    })
    if (!byKey) {
      throw new StageToolError(
        'member_not_in_scope',
        `Workspace "${memberKey}" is not in this workstream.`
      )
    }
    return byKey
  }
  const onHost = memberHostId
    ? members.filter(function (m) {
        return m.hostId === memberHostId
      })
    : members
  if (onHost.length === 1) {
    return onHost[0]!
  }
  const home = onHost.find(function (m) {
    return m.ownership === 'home'
  })
  if (home) {
    return home
  }
  throw new StageToolError(
    'member_ambiguous',
    `Name the workspace with memberKey. Choices: ${members
      .map(function (m) {
        return m.memberKey
      })
      .join(', ')}.`
  )
}

function requireLaunchOrdering(
  target: StageTarget,
  role: 'work' | 'check' | 'fix',
  memberKey: string,
  relaunch: boolean | undefined
) {
  const stage = target.stage
  const state = target.state
  if (stage.interactive) {
    throw new StageToolError(
      'interactive_engine_launched',
      'Interactive stages are launched by Pipelines automatically. Open the stage session instead of launching one here.'
    )
  }
  const stageStatus = state.status
  if (stageStatus !== 'open' ? stageStatus !== 'in-round' : false) {
    throw new StageToolError(
      'stage_not_open',
      `Stage "${stage.id}" is ${stageStatus}, not open for session launches.`
    )
  }
  const rounds = stage.rounds
  if (rounds) {
    const cap = rounds.max + state.extraRounds
    if (Math.sign(state.round - cap) === 1) {
      throw new StageToolError(
        'round_cap_reached',
        `Stage "${stage.name}" has reached its round cap (${cap}).`
      )
    }
  }
  if (rounds ? rounds.mode === 'check-then-fix' : false) {
    if (role === 'work') {
      throw new StageToolError(
        'invalid_role',
        'A check-then-fix stage launches check and fix sessions, not work.'
      )
    }
    if (role === 'fix') {
      const hasFail = state.verdicts.some(function (verdict) {
        if (verdict.round !== state.round) {
          return false
        }
        if (verdict.status !== 'fail') {
          return false
        }
        return verdict.memberKey === memberKey
      })
      if (!hasFail) {
        throw new StageToolError(
          'round_check_required',
          'Cannot launch fix until a check fail verdict is recorded in the current round.'
        )
      }
    }
    if (role === 'check' ? !relaunch : false) {
      const judged = state.verdicts.some(function (verdict) {
        if (verdict.round !== state.round) {
          return false
        }
        return verdict.memberKey === memberKey
      })
      if (judged) {
        throw new StageToolError(
          'round_already_judged',
          'This round was already checked. Launch fix, advance, or relaunch the check explicitly.'
        )
      }
    }
  }
  if (rounds ? (rounds.mode === 'single-agent' ? role !== 'work' : false) : false) {
    throw new StageToolError('invalid_role', 'A single-agent stage launches work sessions only.')
  }
  if (rounds ? false : role === 'fix') {
    throw new StageToolError('invalid_role', 'Fix sessions exist only in check-then-fix rounds.')
  }
}

/** Launches one session on the current stage, for the verified coordinator of an attached run only. */
export async function launchStageTool(
  deps: StageToolDeps,
  context: Context,
  projectKey: string,
  rawInput: unknown
) {
  const input = launchInput.parse(rawInput)
  const target = await resolveTarget(deps, projectKey, input)
  requireCoordinator(context, target.snapshot.orchestratorSessionId)
  if (target.run.oneOff) {
    throw new StageToolError(
      'one_off_not_supported',
      'One-off runs launch their own stages. stage_launch is for pipelines attached to a workstream.'
    )
  }
  if (target.run.status !== 'running' || target.run.currentStageId !== target.stage.id) {
    throw new StageToolError(
      'stage_not_current',
      `Stage "${target.stage.id}" is not the current stage.`
    )
  }
  const member = resolveMember(target, input.memberKey, input.memberHostId)
  requireLaunchOrdering(target, input.role, member.memberKey, input.relaunch)
  const sidePrompt = stageSide(target.stage, input.role).prompt
  const promptOverride = [sidePrompt, input.brief].filter(Boolean).join('\n\n')
  let relaunchOf: string | null = null
  if (input.relaunch) {
    const ended = target.state.sessions.filter(function (binding) {
      if (binding.role !== input.role) {
        return false
      }
      if (binding.memberKey !== member.memberKey) {
        return false
      }
      return binding.endedAt !== null
    })
    relaunchOf = ended.at(-1)?.sessionId ?? null
  }
  const digestSource = [
    target.run.runId,
    target.stage.id,
    input.role,
    member.memberKey,
    `r${target.state.round}`,
    `a${target.state.attempts}`,
    relaunchOf ?? ''
  ].join(':')
  const operationId = input.operationId ?? `stage_launch_${sha256Hex(digestSource).slice(0, 32)}`
  const result = await deps.engine.launchStageWorker(projectKey, {
    runId: target.run.runId,
    stageId: target.stage.id,
    memberKey: member.memberKey,
    role: input.role,
    operationId,
    promptOverride,
    relaunchOf
  })
  if (result.status === 'started') {
    return {
      ok: true,
      runId: target.run.runId,
      stageId: target.stage.id,
      role: input.role,
      memberKey: member.memberKey,
      sessionId: result.sessionId,
      status: 'started' as const
    }
  }
  if (result.status === 'decision-filed') {
    return {
      ok: false,
      code: 'decision_filed',
      runId: target.run.runId,
      stageId: target.stage.id,
      role: input.role,
      memberKey: member.memberKey,
      decisionId: result.decisionId,
      message: `The launch was blocked and the owner was asked (decision ${result.decisionId}).`
    }
  }
  if (result.status === 'superseded') {
    return {
      ok: false,
      code: 'superseded',
      runId: target.run.runId,
      stageId: target.stage.id,
      sessionId: result.sessionId,
      message:
        'The session started, but the stage had already moved on, so the run does not name it.'
    }
  }
  return {
    ok: false,
    code: 'kept',
    runId: target.run.runId,
    stageId: target.stage.id,
    message: 'The stage keeps its current session, so no new session was started.'
  }
}

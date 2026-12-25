import {
  LOOPS_AGENTS_RUNTIME_CAPABILITY,
  LOOPS_RACES_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import { LOOP_AGENT_CHANNELS, type LoopAgentApi } from '../../shared/fork-loops/loop-agent-api'
import { LOOP_RACE_CHANNELS, type LoopRaceApi } from '../../shared/fork-loops/loop-race-api'
import type { HandlerContext } from '../dispatch'
import type { RuntimeRpcSuccess } from '../runtime-client'
import { requireLoopCapability } from './loop-host-capability'

const UNSUPPORTED_TEXT = {
  [LOOPS_AGENTS_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't show who works on a loop or review findings. Update Quirky on the host.",
  [LOOPS_RACES_RUNTIME_CAPABILITY]:
    "The running Quirky runtime can't race approaches. Update Quirky on the host."
} as const

type Requests<Api extends Record<keyof Api, (...args: never[]) => Promise<unknown>>> = {
  [Name in keyof Api]: (
    ...args: Parameters<Api[Name]>
  ) => Promise<RuntimeRpcSuccess<Awaited<ReturnType<Api[Name]>>>>
}

/** What the CLI asks a host about a loop's agents and races, sent only once the host says it can. */
export function loopAgentRaceRequests(
  context: Pick<HandlerContext, 'client'>
): Requests<LoopAgentApi & LoopRaceApi> {
  const ask = async <TResult>(
    capability: keyof typeof UNSUPPORTED_TEXT,
    method: string,
    params: Record<string, unknown>
  ): Promise<RuntimeRpcSuccess<TResult>> => {
    await requireLoopCapability(context, capability, UNSUPPORTED_TEXT[capability])
    return context.client.call<TResult>(method, params)
  }
  const askAgents = <TResult>(method: string, params: Record<string, unknown>) =>
    ask<TResult>(LOOPS_AGENTS_RUNTIME_CAPABILITY, method, params)
  const askRaces = <TResult>(method: string, params: Record<string, unknown>) =>
    ask<TResult>(LOOPS_RACES_RUNTIME_CAPABILITY, method, params)
  return {
    agents: (loopId) => askAgents(LOOP_AGENT_CHANNELS.agents, { loopId }),
    dismissFinding: (params) => askAgents(LOOP_AGENT_CHANNELS.dismissFinding, params),
    races: (loopId, opts) => askRaces(LOOP_RACE_CHANNELS.races, { loopId, ...opts }),
    startRace: (params) => askRaces(LOOP_RACE_CHANNELS.startRace, params),
    answerRace: (params) => askRaces(LOOP_RACE_CHANNELS.answerRace, params)
  }
}

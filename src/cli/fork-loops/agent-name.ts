import type { LoopAgentSessionView } from '../../shared/fork-loops/loop-agent-report'

export function memberName(member: string, agent: string | undefined): string {
  return agent === undefined ? member : `${agent} (${member})`
}

/** A terminal agent doesn't say which model it runs, so this is only what was asked for. */
export function requestedModel(model: string | null): string {
  return model === null ? 'default model' : `${model} requested`
}

export function agentAndModel({ member, agent, model }: LoopAgentSessionView): string {
  return `${memberName(member, agent)}, ${requestedModel(model)}`
}

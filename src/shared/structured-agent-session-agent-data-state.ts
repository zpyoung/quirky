import type { AgentDataValue, AgentSessionAgentDataFields } from './agent-session-agent-data'

function sameValue(a: AgentDataValue, b: AgentDataValue): boolean {
  return (
    a.format === b.format &&
    a.updatedAt === b.updatedAt &&
    a.itemId === b.itemId &&
    a.payload.digest === b.payload.digest &&
    a.payload.head === b.payload.head &&
    a.payload.truncated === b.payload.truncated
  )
}

/**
 * The agent's published values after a page or frame: `agentData` states them all and
 * `agentDataChange` what moved. A value that did not move keeps its object, and a list none of
 * whose values moved keeps its identity.
 */
export function agentDataAfterFields(
  held: readonly AgentDataValue[] | undefined,
  fields: AgentSessionAgentDataFields
): readonly AgentDataValue[] | undefined {
  const { agentData, agentDataChange } = fields
  if (agentData === undefined && agentDataChange === undefined) {
    return held
  }
  const before = new Map(held?.map((value) => [value.key, value]))
  const keep = (value: AgentDataValue): AgentDataValue => {
    const prior = before.get(value.key)
    return prior && sameValue(prior, value) ? prior : value
  }
  const next = new Map(agentData ? agentData.map((value) => [value.key, keep(value)]) : before)
  for (const key of agentDataChange?.removed ?? []) {
    next.delete(key)
  }
  for (const value of agentDataChange?.set ?? []) {
    next.set(value.key, keep(value))
  }
  const values = [...next.values()]
  return held?.length === values.length && values.every((value, index) => value === held[index])
    ? held
    : values
}

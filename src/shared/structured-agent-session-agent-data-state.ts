import {
  AGENT_DATA_SESSION_KEY_LIMIT,
  AGENT_DATA_SESSION_MAX_BYTES,
  AGENT_DATA_VALUE_MAX_BYTES,
  agentDataValueSchema,
  type AgentDataValue,
  type AgentSessionAgentDataFields
} from './agent-session-agent-data'
import { getClipboardTextByteLength, isClipboardTextByteLengthOverLimit } from './clipboard-text'

// the one string of a value that the value and session limits do not weigh
const ITEM_ID_MAX_LENGTH = 2048

const weights = new WeakMap<AgentDataValue, number>()

/** What a value counts against the session's limit; never more than its host counted. */
function weightOf(value: AgentDataValue): number {
  let weight = weights.get(value)
  if (weight === undefined) {
    const { key, format, payload } = value
    weight = getClipboardTextByteLength(JSON.stringify({ key, format, payload }))
    weights.set(value, weight)
  }
  return weight
}

/** What a host sent as one value; null when it is malformed or past the value limit. */
function admittedValue(entry: unknown): AgentDataValue | null {
  const parsed = agentDataValueSchema.safeParse(entry)
  if (
    !parsed.success ||
    isClipboardTextByteLengthOverLimit(parsed.data.payload.head, AGENT_DATA_VALUE_MAX_BYTES)
  ) {
    return null
  }
  const { itemId } = parsed.data
  return itemId && itemId.length > ITEM_ID_MAX_LENGTH
    ? { ...parsed.data, itemId: undefined }
    : parsed.data
}

function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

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
 * whose values moved keeps its identity. A host is not trusted: a malformed entry is left out,
 * and one past the session's limits is refused, keeping what is held.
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
  const stated = Array.isArray(agentData)
  const next = new Map(stated ? [] : before)
  for (const key of listOf(agentDataChange?.removed)) {
    if (typeof key === 'string') {
      next.delete(key)
    }
  }
  let bytes = [...next.values()].reduce((total, value) => total + weightOf(value), 0)
  for (const entry of [...listOf(agentData), ...listOf(agentDataChange?.set)]) {
    const value = admittedValue(entry)
    if (!value) {
      continue
    }
    const current = next.get(value.key)
    const total = bytes - (current ? weightOf(current) : 0) + weightOf(value)
    if (
      (!current && next.size >= AGENT_DATA_SESSION_KEY_LIMIT) ||
      total > AGENT_DATA_SESSION_MAX_BYTES
    ) {
      continue
    }
    const prior = before.get(value.key)
    next.set(value.key, prior && sameValue(prior, value) ? prior : value)
    bytes = total
  }
  const values = [...next.values()]
  return held?.length === values.length && values.every((value, index) => value === held[index])
    ? held
    : values
}

import type { AgentDataValue } from '../../../../shared/agent-session-agent-data'
import type { ChatViewAgentData } from '../../../../packages/plugin-sdk/chat-view'

const projected = new WeakMap<AgentDataValue, ChatViewAgentData>()

function read(value: AgentDataValue): Pick<ChatViewAgentData, 'value' | 'truncated'> {
  const { head, truncated } = value.payload
  // A cut value no longer has its format's shape, so the cut is asked first.
  if (truncated || (value.format !== 'json' && value.format !== 'lines')) {
    return { value: head, truncated }
  }
  if (value.format === 'lines') {
    return { value: head.split('\n'), truncated }
  }
  try {
    return { value: JSON.parse(head), truncated: false }
  } catch {
    return { value: head, truncated: true }
  }
}

function chatViewAgentDatum(value: AgentDataValue): ChatViewAgentData {
  let datum = projected.get(value)
  if (!datum) {
    const { key, format, updatedAt } = value
    datum = { key, format, updatedAt, ...read(value) }
    projected.set(value, datum)
  }
  return datum
}

/** The agent's published values as a view reads them; an unchanged value keeps its object. */
export function chatViewAgentData(values: readonly AgentDataValue[]): ChatViewAgentData[] {
  return values.map(chatViewAgentDatum)
}

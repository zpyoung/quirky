/** What stands where in a request body, in characters; null for a part that wasn't found. */
type RequestParts = {
  system: number | null
  tools: number | null
  toolCount: number | null
  conversation: number | null
}

type Fields = Record<string, unknown>

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const fieldsOf = (value: unknown): Fields => (isFields(value) ? value : {})
const lengthOf = (value: unknown): number => JSON.stringify(value).length
const totalOf = (values: readonly unknown[]): number | null =>
  values.length === 0 ? null : values.reduce<number>((total, value) => total + lengthOf(value), 0)

const isInstruction = (message: unknown): boolean =>
  ['system', 'developer'].includes(String(fieldsOf(message).role))

/** Google lists its tools inside groups. */
const toolsIn = (list: unknown): unknown[] =>
  Array.isArray(list)
    ? list.flatMap((tool) => {
        const { functionDeclarations } = fieldsOf(tool)
        return Array.isArray(functionDeclarations) ? functionDeclarations : [tool]
      })
    : []

const CONVERSATIONS = ['messages', 'input', 'contents'] as const

/** The conversation a request carries, in every format `requestParts` knows. */
export function requestMessages(payload: unknown): readonly unknown[] {
  const body = fieldsOf(payload)
  const list = body.messages ?? body.input ?? body.contents ?? fieldsOf(body.context).messages
  return Array.isArray(list) ? list : typeof list === 'string' ? [list] : []
}

/** `payload` with another conversation. The rest stays the same objects, since a format can keep
 *  live ones there, such as the signal that stops it. */
export function withRequestMessages(payload: unknown, messages: readonly unknown[]): unknown {
  const body = fieldsOf(payload)
  const key = CONVERSATIONS.find((name) => Array.isArray(body[name]))
  return key
    ? { ...body, [key]: messages }
    : { ...body, context: { ...fieldsOf(body.context), messages } }
}

/** What stands where in the formats Pi-Bolt speaks: Anthropic's, OpenAI's two, Google's, Bedrock's,
 *  Mistral's and its own. With `onlyLeading`, instructions given later stay in the conversation,
 *  since a provider reads them there. */
export function requestPieces(
  payload: unknown,
  { onlyLeading = false } = {}
): {
  instructions: readonly unknown[]
  tools: readonly unknown[]
  conversation: readonly unknown[]
} {
  const body = fieldsOf(payload)
  const config = fieldsOf(body.config)
  const messages = requestMessages(payload)
  const start = messages.findIndex((message) => !isInstruction(message))
  const stands = (message: unknown, at: number): boolean =>
    isInstruction(message) && !(onlyLeading && start !== -1 && at > start)
  const instructions = [
    body.system,
    body.instructions,
    body.systemInstruction,
    config.systemInstruction
  ].filter((part) => part !== undefined && part !== null)
  const toolLists = [body.tools, config.tools, fieldsOf(body.toolConfig).tools]
  for (const message of messages.filter(stands)) {
    // Pi-Bolt's own format has the tools stand in this message.
    const { toolsAdded, ...rest } = fieldsOf(message)
    instructions.push(rest)
    toolLists.push(toolsAdded)
  }
  return {
    instructions,
    tools: toolLists.flatMap(toolsIn),
    conversation: messages.filter((message, at) => !stands(message, at))
  }
}

export function requestParts(payload: unknown): RequestParts {
  const { instructions, tools, conversation } = requestPieces(payload)
  return {
    system: totalOf(instructions),
    tools: totalOf(tools),
    toolCount: tools.length || null,
    conversation: totalOf(conversation)
  }
}

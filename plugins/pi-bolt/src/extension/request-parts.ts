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

/** Finds the parts in the formats Pi-Bolt speaks: Anthropic's, OpenAI's two, Google's, Bedrock's,
 *  Mistral's and its own. */
export function requestParts(payload: unknown): RequestParts {
  const body = fieldsOf(payload)
  const config = fieldsOf(body.config)
  const messages = requestMessages(payload)
  const instructions = [
    body.system,
    body.instructions,
    body.systemInstruction,
    config.systemInstruction
  ].filter((part) => part !== undefined && part !== null)
  const toolLists = [body.tools, config.tools, fieldsOf(body.toolConfig).tools]
  for (const message of messages.filter(isInstruction)) {
    // Pi-Bolt's own format has the tools stand in this message.
    const { toolsAdded, ...rest } = fieldsOf(message)
    instructions.push(rest)
    toolLists.push(toolsAdded)
  }
  const tools = toolLists.flatMap(toolsIn)
  return {
    system: totalOf(instructions),
    tools: totalOf(tools),
    toolCount: tools.length || null,
    conversation: totalOf(messages.filter((message) => !isInstruction(message)))
  }
}

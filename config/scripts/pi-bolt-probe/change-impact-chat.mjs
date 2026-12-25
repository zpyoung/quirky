import { ask, blocks, call, callsAsTold } from './told-tool-calls.mjs'

export const IMPACT = 'quirky_change_impact'
export const TRACE = 'quirky_trace_flow'
const STATUS = 'status:quirky:change-impact'
/** A model writes the cursor or a step ID it was given; the script takes them from the last answer. */
export const [CURSOR, STEP] = ['<cursor>', '<step>']

export const edit = (path, oldText, newText) =>
  call('edit', { path, edits: [{ oldText, newText }] })

const results = (body) =>
  blocks(body).flatMap(({ type, content }) =>
    type === 'tool_result' ? [Array.isArray(content) ? content[0].text : content] : []
  )
export async function told(chat, ...calls) {
  await ask(chat, ...calls)
  return results(chat.requests().at(-1)).slice(-calls.length)
}
export const toolsShown = (chat) =>
  chat
    .requests()
    .at(-1)
    .tools.map(({ name }) => name)
    .filter((name) => name.startsWith('quirky_'))
export const status = async (chat) => (await chat.agentData(STATUS))?.head

/** What Pi keeps of each call beside its text, oldest first. */
export const details = (chat, name) =>
  Object.entries(JSON.parse(chat.savedSessions()))
    .toSorted()
    .flatMap(([, text]) => text.split('\n').filter(Boolean))
    .map((line) => JSON.parse(line).message)
    .filter((message) => message?.role === 'toolResult' && message.toolName === name)
    .map((message) => message.details)

/** Opens a chat on `files` whose host has the plugin and the language servers. */
export async function open(
  { host, openAnother, plugin },
  files,
  { modules = ['change-impact'], worktree = false, remote = false, beforeCall, ...options } = {}
) {
  const chat = await openAnother({
    files,
    worktree,
    capabilities: host.pluginHarnessSources(plugin.service),
    reply: async (request) => {
      const reply = callsAsTold(request)
      const [next] = reply.toolCalls ?? []
      if (!next) {
        return reply
      }
      await beforeCall?.(next)
      const given = results(request.body).join('\n')
      const cursor = given
        .match(/cursor "([^"]+)"/g)
        ?.at(-1)
        ?.slice(8, -1)
      const step = given
        .match(/\[([a-f0-9]{12})\]/g)
        ?.at(-1)
        ?.slice(1, -1)
      const input = JSON.stringify(next.input).replace(CURSOR, cursor).replace(STEP, step)
      return { toolCalls: [{ ...next, input: JSON.parse(input) }] }
    },
    ...options
  })
  plugin.place(worktree ? 'git-worktree' : 'folder', chat.project, { remote })
  await chat.decide('extension', { modules, allowUntested: true })
  await chat.start()
  return chat
}

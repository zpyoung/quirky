// Quirky's side of tool selection: which of Pi's own tools fit a task, and which granted reads a
// chat may be shown. This decides what a request costs, never what is allowed.

import type { AgentSessionWorkspaceKind } from '../../../shared/agent-session-record'
import {
  TOOL_SELECTION_CONTRACT,
  type ToolChoice,
  type ToolSelectionTask
} from '../../../shared/harness-bridge/tool-selection-contract'
import { rankByWords } from './capability-search-rank'
import { defineHostModule, hostEvent, hostRequest, type HostHarnessModule } from './host-module'

const { requests, events } = TOOL_SELECTION_CONTRACT

/** The tools Pi-Bolt starts with. Anything else that is on is somebody's choice and stays on. */
const PI_TOOLS = [
  { name: 'read', description: 'open and show the content of a file' },
  { name: 'bash', description: 'run a shell terminal command: test, build, lint, git, install' },
  {
    name: 'edit',
    description: 'change, modify, replace, fix or refactor text in an existing file'
  },
  { name: 'write', description: 'create, add or save a new file' },
  { name: 'grep', description: 'search for text or a pattern in file contents' },
  { name: 'find', description: 'search for files by name or path' }
] as const

type PiTool = (typeof PI_TOOLS)[number]['name']

function toolsFor(task: ToolSelectionTask, kind: AgentSessionWorkspaceKind): readonly PiTool[] {
  switch (task) {
    case 'explore':
      return ['read', 'grep', 'find']
    case 'edit':
      return ['read', 'grep', 'find', 'edit', 'write']
    case 'verify':
      return ['read', 'grep', 'bash']
    case 'review':
      // A plain folder has no git history to compare with.
      return kind === 'folder' ? ['read', 'grep', 'find'] : ['read', 'grep', 'find', 'bash']
  }
}

/** The active tools of Pi's own that the task can do without. */
export function toolsToHoldBack(
  { task, pins }: ToolChoice,
  active: readonly { name: string; owner: 'pi' | 'extension' }[],
  kind: AgentSessionWorkspaceKind
): string[] {
  if (!task) {
    return []
  }
  const kept = new Set<string>([...toolsFor(task, kind), ...pins])
  const on = new Set(active.map(({ name }) => name))
  // Without Pi's search tools, the shell is the only way to look around.
  if (!on.has('grep') || !on.has('find')) {
    kept.add('bash')
  }
  const own = new Set(active.flatMap(({ name, owner }) => (owner === 'pi' ? [name] : [])))
  return PI_TOOLS.flatMap(({ name }) => (own.has(name) && !kept.has(name) ? [name] : []))
}

export const toolSelection: HostHarnessModule = defineHostModule(TOOL_SELECTION_CONTRACT, {
  requests: {
    plan: hostRequest(requests.plan, async ({ choice: given, loaded, tools }, call) => {
      const { capabilities, signal } = call
      const choice = given ??
        call.reported('chosen', events.chosen).at(-1) ?? { task: null, pins: [] }
      const kind = capabilities?.chat.workspaceKind ?? 'folder'
      const [stillOffered, findable] = await Promise.all([
        capabilities?.stillOffered(
          new Set([...choice.pins, ...loaded].filter((name) => name.startsWith('quirky__'))),
          signal
        ),
        capabilities?.findable()
      ])
      return {
        choice,
        holdBack: toolsToHoldBack(choice, tools, kind),
        capabilities: stillOffered ?? [],
        findable: findable ?? false
      }
    }),
    find: hostRequest(
      requests.find,
      async ({ query, task, heldBack }, { capabilities, signal }) => {
        const held = PI_TOOLS.filter(({ name }) => heldBack.includes(name))
        const found = await capabilities?.find(query, task, signal)
        return {
          restore: rankByWords(query, held).map(({ name }) => name),
          ...(found ?? { capabilities: [], withheld: [], complete: true })
        }
      }
    ),
    invoke: hostRequest(
      requests.invoke,
      async ({ id, input }, { capabilities, signal }) =>
        (await capabilities?.read(id, input, signal)) ?? { kind: 'refused', reason: 'not-granted' }
    )
  },
  events: { chosen: hostEvent(events.chosen, () => {}) }
})

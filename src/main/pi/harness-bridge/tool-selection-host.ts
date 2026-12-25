// Quirky's side of tool selection: which of Pi's own tools fit a task, and which granted reads a
// chat may be shown. This decides what a request costs, never what is allowed.

import type { AgentSessionWorkspaceKind } from '../../../shared/agent-session-record'
import type { CHANGE_IMPACT_TOOL_NAMES } from '../../../shared/harness-bridge/change-impact-contract'
import type { LANGUAGE_TOOL_NAMES } from '../../../shared/harness-bridge/language-tools-contract'
import {
  GRANTED_READ_PREFIX,
  TOOL_SELECTION_CONTRACT,
  type ToolChoice,
  type ToolSelectionTask
} from '../../../shared/harness-bridge/tool-selection-contract'
import { rankByWords } from './capability-search-rank'
import { defineHostModule, hostEvent, hostRequest, type HostHarnessModule } from './host-module'

const { requests, events } = TOOL_SELECTION_CONTRACT

/** The tools Pi-Bolt starts with. Anything else that is on is somebody's choice and stays on.
 *  `words` are what people ask for them with, without the ones that fit them all, such as "file". */
const PI_TOOLS = [
  { name: 'read', does: 'shows what is in a file', words: 'open show view content' },
  {
    name: 'bash',
    does: 'runs any shell command: tests, builds, git, scripts, moving and deleting files',
    words:
      'run execute start launch shell terminal command script program process server ' +
      'test build make compile lint check verify format install download fetch curl git commit ' +
      'push branch diff log delete remove move copy rename folder directory python node npm'
  },
  {
    name: 'edit',
    does: 'changes text in an existing file',
    words: 'change modify replace update fix refactor rename insert patch rewrite correct implement'
  },
  { name: 'write', does: 'creates or overwrites a file', words: 'create add save new generate' },
  {
    name: 'grep',
    does: 'searches what files contain',
    words: 'search pattern regex match occurrence'
  },
  { name: 'find', does: 'finds files by name', words: 'search path locate glob list directory' }
] as const

/** Quirky's own tools that not every task needs. The extension lists them only where it added them. */
const OPTIONAL_TOOLS = [
  {
    name: 'quirky_symbol',
    does: 'shows the type and documentation of a name in code',
    words: 'type signature documentation hover symbol function class typescript javascript'
  },
  {
    name: 'quirky_definition',
    does: 'finds where a name in code is defined',
    words: 'definition declaration defined symbol function class typescript javascript'
  },
  {
    name: 'quirky_references',
    does: 'finds every use of a name in code',
    words: 'reference usage caller used symbol function class typescript javascript'
  },
  {
    name: 'quirky_implementations',
    does: 'finds what implements an interface',
    words: 'implementation implements interface abstract class typescript'
  },
  {
    name: 'quirky_diagnostics',
    does: 'checks edited code for new compiler errors',
    words: 'diagnostic problem error warning type check typecheck lint typescript javascript'
  },
  {
    name: 'quirky_change_impact',
    does: 'finds the code, tests and checks that depend on a change',
    words:
      'change impact affected depend dependent consumer caller break breaking downstream test ' +
      'check contract interface api ownership owner refactor'
  },
  {
    name: 'quirky_trace_flow',
    does: 'follows a call or message to the code that handles it',
    words:
      'trace flow call follow path handler channel message event ipc rpc request route process ' +
      'architecture'
  },
  {
    // Not in automatic mode, where the extension always lists it.
    name: 'present',
    does: 'shows a short report or a list to choose from as a card in the chat',
    words: 'report card table chart metric comparison compare option choose pick present progress'
  }
] as const satisfies readonly {
  name: (typeof LANGUAGE_TOOL_NAMES | typeof CHANGE_IMPACT_TOOL_NAMES)[number] | 'present'
  does: string
  words: string
}[]

const TOOLS = [...PI_TOOLS, ...OPTIONAL_TOOLS]
type SelectableTool = (typeof TOOLS)[number]['name']

const DIAGNOSTICS = 'quirky_diagnostics'
const NAVIGATION = [
  'quirky_symbol',
  'quirky_definition',
  'quirky_references',
  'quirky_implementations',
  'quirky_change_impact',
  'quirky_trace_flow'
] as const

function toolsFor(
  task: ToolSelectionTask,
  kind: AgentSessionWorkspaceKind
): readonly SelectableTool[] {
  switch (task) {
    case 'explore':
      return ['read', 'grep', 'find', ...NAVIGATION]
    case 'edit':
      return ['read', 'grep', 'find', 'edit', 'write', ...NAVIGATION, DIAGNOSTICS]
    case 'verify':
      return ['read', 'grep', 'bash', DIAGNOSTICS, 'quirky_change_impact']
    case 'review':
      // A plain folder has no git history to compare with.
      return [
        'read',
        'grep',
        'find',
        ...(kind === 'folder' ? [] : (['bash'] as const)),
        ...NAVIGATION,
        DIAGNOSTICS
      ]
  }
}

/** The active tools of Pi's own, and Quirky's optional ones, that the task can do without. */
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
  const owners = new Map(active.map(({ name, owner }) => [name, owner]))
  const isSpare = (name: string, owner: 'pi' | 'extension') =>
    owners.get(name) === owner && !kept.has(name)
  return [
    ...PI_TOOLS.filter(({ name }) => isSpare(name, 'pi')),
    ...OPTIONAL_TOOLS.filter(({ name }) => isSpare(name, 'extension'))
  ].map(({ name }) => name)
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
          new Set(
            [...choice.pins, ...loaded].filter((name) => name.startsWith(GRANTED_READ_PREFIX))
          ),
          signal
        ),
        capabilities?.findable()
      ])
      return {
        choice,
        holdBack: toolsToHoldBack(choice, tools, kind),
        capabilities: stillOffered?.capabilities ?? [],
        complete: stillOffered?.complete ?? true,
        findable: findable ?? false
      }
    }),
    find: hostRequest(
      requests.find,
      async ({ query, task, heldBack }, { capabilities, signal }) => {
        const held = TOOLS.filter(({ name }) => heldBack.includes(name))
        const restore = rankByWords(
          query,
          held.map(({ name, words }) => ({ name, description: words }))
        ).map(({ name }) => name)
        const found = (await capabilities?.find(query, task, signal)) ?? {
          capabilities: [],
          withheld: [],
          others: [],
          complete: true
        }
        return {
          ...found,
          restore,
          others: [
            ...held
              .filter(({ name }) => !restore.includes(name))
              .map(({ name, does }) => ({ name, description: does })),
            ...(restore.length > 0 ? [] : found.others)
          ]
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

import type { RuntimeWorktreeAgentRow } from '../../../src/shared/runtime-types'
import type { Section, Worktree } from '../worktree/workspace-list-types'

const PROMPTED_AGENT: RuntimeWorktreeAgentRow = {
  paneKey: 'pane',
  parentPaneKey: null,
  state: 'working',
  agentType: 'codex',
  prompt: 'Fix the flaky test',
  taskTitle: null,
  displayName: null,
  lastAssistantMessage: null,
  toolName: null,
  toolInput: null,
  interrupted: false,
  stateStartedAt: 1,
  updatedAt: 1
}

export function phoneCardRow(name: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    worktreeId: `repo-1::${name}`,
    repoId: 'repo-1',
    repo: 'quirky',
    branch: `feature/${name}`,
    displayName: name,
    path: `/work/${name}`,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    status: 'inactive',
    ...overrides
  }
}

const LEADING_ROWS: Partial<Worktree>[] = [
  { status: 'permission' },
  { status: 'working', agents: [PROMPTED_AGENT] },
  {},
  { isActive: true },
  { status: 'working', agents: [PROMPTED_AGENT] },
  { status: 'permission' }
]

/** One project: w0 and w5 need the user, w1 and w4 are working, w3 is selected, the rest are quiet. */
export function phoneCardSections(count: number): Section[] {
  return [
    {
      key: 'repo:repo-1',
      title: 'quirky',
      data: Array.from({ length: count }, (_, index) =>
        phoneCardRow(`w${index}`, LEADING_ROWS[index] ?? {})
      )
    }
  ]
}

/** The names behind a set of row identities, in the order they were expanded. */
export function phoneCardNames(expanded: Iterable<string>): string[] {
  return [...expanded].map((key) => key.slice(key.lastIndexOf('::') + 2))
}

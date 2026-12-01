import { vi } from 'vitest'
import type { AgentJournalBrainstormStateItem } from '../../../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import type { BrainstormStep } from '../../../../../shared/agent-session-brainstorm/brainstorm-steps'
import { BrainstormEnvContext, type BrainstormEnv } from './brainstorm-env'
import type { BrainstormStepEntry } from './brainstorm-projection'
import type { BrainstormActions } from './use-brainstorm'

export function fakeActions(overrides: Partial<BrainstormActions> = {}): BrainstormActions {
  return {
    start: vi.fn(async () => true),
    submit: vi.fn(async () => true),
    saveDraft: vi.fn(async () => true),
    readDraft: vi.fn(async () => null),
    comment: vi.fn(async () => true),
    change: vi.fn(async () => true),
    confirmEdit: vi.fn(async () => true),
    continueResearch: vi.fn(async () => true),
    remind: vi.fn(async () => true),
    resume: vi.fn(async () => 'session-1'),
    readMock: vi.fn(async () => null),
    readSpec: vi.fn(async () => null),
    ...overrides
  }
}

export function brainstormState(
  overrides: Partial<AgentJournalBrainstormStateItem> = {}
): AgentJournalBrainstormStateItem {
  return {
    kind: 'brainstorm-state',
    brainstormId: '11111111-1111-4111-8111-111111111111',
    title: 'CSV export',
    slug: 'csv-export',
    workspaceKind: 'git',
    agentHasQuirk: true,
    stage: 'questions',
    stages: [
      'context',
      'gray-areas',
      'questions',
      'approaches',
      'ux-review',
      'design',
      'spec',
      'hand-off'
    ],
    readOnly: true,
    decisions: [],
    threads: [],
    mocks: [],
    done: false,
    ...overrides
  }
}

export function openStepEntry(stepId: string, step: BrainstormStep): BrainstormStepEntry {
  return {
    itemId: `item-${stepId}`,
    revision: 1,
    body: {
      kind: 'brainstorm-step',
      brainstormId: '11111111-1111-4111-8111-111111111111',
      stepId,
      step,
      state: 'open'
    }
  }
}

export function brainstormEnv(overrides: Partial<BrainstormEnv> = {}): BrainstormEnv {
  return {
    state: brainstormState(),
    steps: [],
    openStep: null,
    sessionId: 'session-1',
    target: { kind: 'local' },
    agent: 'claude',
    agentLabel: 'Claude Code',
    actions: fakeActions(),
    markdown: { assets: undefined, onOpenLink: vi.fn() },
    openUxReview: vi.fn(),
    openSpecReview: vi.fn(),
    ...overrides
  }
}

export function WithBrainstorm({
  env,
  children
}: {
  env: BrainstormEnv
  children: React.ReactNode
}): React.JSX.Element {
  return <BrainstormEnvContext.Provider value={env}>{children}</BrainstormEnvContext.Provider>
}

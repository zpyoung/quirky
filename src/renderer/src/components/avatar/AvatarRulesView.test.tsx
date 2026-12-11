// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AvatarDesktopData } from './use-avatar-state'
import { avatarRule } from './avatar.test-fixture'

type MockState = {
  data: AvatarDesktopData
  confirmAvatarRule: ReturnType<typeof vi.fn>
  removeAvatarRule: ReturnType<typeof vi.fn>
  runWorkstreamMutation: ReturnType<typeof vi.fn>
}

const mocks = vi.hoisted((): MockState => ({
  data: { available: false, state: null, rules: { kind: 'pending' }, log: [], thread: null },
  confirmAvatarRule: vi.fn(async () => undefined),
  removeAvatarRule: vi.fn(async () => undefined),
  runWorkstreamMutation: vi.fn(async () => undefined)
}))

vi.mock('@/store', () => {
  const state = {
    projects: [{ id: 'project-payments', displayName: 'Same ID from another host' }],
    repos: [{ id: 'repo-payments', displayName: 'acme/payments' }],
    workstreamsById: { ws1: { name: 'ACME-412' } },
    runWorkstreamMutation: mocks.runWorkstreamMutation,
    setActiveView: vi.fn(),
    setRightSidebarTab: vi.fn(),
    setRightSidebarOpen: vi.fn()
  }
  const useAppStore = (selector: (s: typeof state) => unknown) => selector(state)
  useAppStore.getState = () => state
  return { useAppStore }
})

vi.mock('./use-avatar-state', () => ({
  useAvatarState: () => mocks.data,
  confirmAvatarRule: mocks.confirmAvatarRule,
  removeAvatarRule: mocks.removeAvatarRule
}))

import AvatarRulesView from './AvatarRulesView'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

let container: HTMLDivElement
let root: Root

function render(): void {
  act(() => {
    root.render(<AvatarRulesView />)
  })
}

function rows(): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-testid="avatar-rule-row"]')]
}

function rowWith(text: string): HTMLElement {
  const row = rows().find((candidate) => candidate.textContent?.includes(text))
  if (!row) {
    throw new Error(`no rule row with ${text}`)
  }
  return row
}

function button(row: HTMLElement, label: string): HTMLButtonElement {
  const found = [...row.querySelectorAll('button')].find((b) => b.textContent === label)
  if (!found) {
    throw new Error(`no ${label} button`)
  }
  return found
}

beforeEach(() => {
  mocks.data = {
    available: true,
    state: null,
    log: [],
    thread: null,
    rules: {
      kind: 'ready',
      result: {
        projectScopeNames: { 'project-payments': 'Payments infrastructure' },
        rules: [
          avatarRule(),
          avatarRule({
            id: 'arule_2',
            text: 'Restart failed loops without asking',
            kind: 'judgment',
            action: null,
            scope: { kind: 'global', id: null },
            state: 'proposed',
            createdBy: 'avatar',
            confirmedAt: null,
            createdAt: Date.UTC(2026, 11, 4, 12)
          }),
          avatarRule({
            id: 'arule_3',
            text: 'Answer test-flake questions with a rerun',
            kind: 'judgment',
            action: null,
            coversKinds: ['ask', 'failed'],
            scope: { kind: 'project', id: 'project-payments' },
            createdAt: Date.UTC(2026, 11, 3, 12)
          }),
          avatarRule({ id: 'arule_gone', text: 'Removed rule', state: 'removed' })
        ],
        workstreamRules: [
          {
            workstreamId: 'ws1',
            rules: [
              {
                id: 'rule_1',
                text: 'No new dependencies without asking',
                createdBy: 'user',
                fromDecisionId: null,
                createdAt: '2026-12-02T12:00:00.000Z',
                removedAt: null
              }
            ]
          }
        ]
      }
    }
  }
  mocks.confirmAvatarRule.mockClear()
  mocks.removeAvatarRule.mockClear()
  mocks.runWorkstreamMutation.mockClear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('AvatarRulesView', () => {
  it('lists live avatar and workstream rules oldest first, with scope chip and enforced or shown tag', () => {
    render()

    expect(rows().map((row) => row.querySelector('span')?.textContent)).toEqual([
      'Never merge in acme/payments',
      'No new dependencies without asking',
      'Answer test-flake questions with a rerun',
      'Restart failed loops without asking'
    ])
    const merge = rowWith('Never merge in acme/payments')
    expect(merge.querySelector('[data-testid="avatar-rule-scope"]')?.textContent).toBe(
      'repo: acme/payments'
    )
    expect(merge.querySelector('[data-testid="avatar-rule-tag"]')?.textContent).toBe(
      'Enforced by Quirky'
    )
    const restart = rowWith('Restart failed loops without asking')
    expect(restart.querySelector('[data-testid="avatar-rule-scope"]')?.textContent).toBe(
      'all projects'
    )
    expect(
      rowWith('Answer test-flake questions').querySelector('[data-testid="avatar-rule-scope"]')
        ?.textContent
    ).toBe('project: Payments infrastructure')
    expect(restart.querySelector('[data-testid="avatar-rule-tag"]')?.textContent).toBe(
      'Shown to the avatar'
    )
    const dependencies = rowWith('No new dependencies without asking')
    expect(dependencies.querySelector('[data-testid="avatar-rule-scope"]')?.textContent).toBe(
      'workstream: ACME-412'
    )
    expect(dependencies.querySelector('[data-testid="avatar-rule-tag"]')?.textContent).toBe(
      'Shown to the avatar and liaison'
    )
    expect(container.textContent).not.toContain('Removed rule')
    expect(container.querySelector('[data-testid="avatar-rules-floor"]')?.textContent).toContain(
      'Always comes to you (fixed)'
    )
  })

  it('labels an older owner’s project scope as unavailable despite a sidebar ID match', () => {
    const rules = mocks.data.rules
    if (rules.kind !== 'ready') {
      throw new Error('Expected rules')
    }
    delete rules.result.projectScopeNames
    render()
    const scope = rowWith('Answer test-flake questions').querySelector(
      '[data-testid="avatar-rule-scope"]'
    )
    expect(scope?.textContent).toBe('project unavailable')
  })

  it('shows the kinds a judgment rule settles, and says when it covers none', () => {
    render()

    expect(
      rowWith('Answer test-flake questions').querySelector('[data-testid="avatar-rule-coverage"]')
        ?.textContent
    ).toBe('Can settle:QuestionFailed')
    expect(
      rowWith('Restart failed loops').querySelector('[data-testid="avatar-rule-covers-nothing"]')
        ?.textContent
    ).toContain('Can’t settle anything')
    const merge = rowWith('Never merge')
    expect(merge.querySelector('[data-testid="avatar-rule-coverage"]')).toBeNull()
    expect(merge.querySelector('[data-testid="avatar-rule-covers-nothing"]')).toBeNull()
  })

  it('shows the pattern, condition and fixed limit of action rules, and when a script change holds', () => {
    mocks.data = {
      ...mocks.data,
      rules: {
        kind: 'ready',
        result: {
          workstreamRules: [],
          rules: [
            avatarRule({
              id: 'arule_cmd',
              text: 'Approve pnpm test runs',
              createdAt: Date.UTC(2026, 11, 1, 12),
              action: {
                verb: 'approval.respond',
                effect: 'allowFloor',
                pattern: { kind: 'command', value: 'pnpm test', scriptDigest: 'sha256:abc' }
              }
            }),
            avatarRule({
              id: 'arule_tool',
              text: 'Approve web search',
              createdAt: Date.UTC(2026, 11, 2, 12),
              action: {
                verb: 'approval.respond',
                effect: 'allowFloor',
                pattern: { kind: 'tool', value: 'WebSearch' }
              }
            }),
            avatarRule({
              id: 'arule_rm',
              text: 'Remove merged worktrees',
              createdAt: Date.UTC(2026, 11, 3, 12),
              action: { verb: 'worktree.rm', effect: 'allowFloor', condition: 'merged' }
            })
          ]
        }
      }
    }
    render()

    const command = rowWith('Approve pnpm test runs')
    expect(command.querySelector('[data-testid="avatar-rule-pattern"]')?.textContent).toBe(
      'approve pnpm test'
    )
    expect(command.querySelector('[data-testid="avatar-rule-pattern"]')?.tagName).toBe('CODE')
    expect(command.textContent).toContain('Holds if the script changes')
    expect(command.querySelector('[data-testid="avatar-rule-condition"]')).toBeNull()

    const tool = rowWith('Approve web search')
    expect(tool.querySelector('[data-testid="avatar-rule-pattern"]')?.textContent).toBe('WebSearch')
    expect(tool.textContent).not.toContain('Holds if the script changes')

    const removal = rowWith('Remove merged worktrees')
    expect(removal.querySelector('[data-testid="avatar-rule-condition"]')?.textContent).toBe(
      'only merged worktrees'
    )
    expect(removal.querySelector('[data-testid="avatar-rule-limit"]')?.textContent).toBe(
      'Never removes unmerged work'
    )
    expect(removal.querySelector('[data-testid="avatar-rule-pattern"]')).toBeNull()
  })

  it('shows no rule fields on a rule without a pattern or condition', () => {
    render()

    const merge = rowWith('Never merge')
    expect(merge.querySelector('[data-testid="avatar-rule-pattern"]')).toBeNull()
    expect(merge.querySelector('[data-testid="avatar-rule-condition"]')).toBeNull()
    expect(merge.querySelector('[data-testid="avatar-rule-limit"]')).toBeNull()
  })

  it('offers Confirm only on a proposed rule and confirms it', () => {
    render()

    const restart = rowWith('Restart failed loops without asking')
    expect(restart.querySelector('[data-testid="avatar-rule-proposed"]')).not.toBeNull()
    expect(rowWith('Never merge').querySelector('[data-testid="avatar-rule-proposed"]')).toBeNull()
    act(() => button(restart, 'Confirm').click())

    expect(mocks.confirmAvatarRule).toHaveBeenCalledWith({ ruleId: 'arule_2', coversKinds: [] })
  })

  it('confirms a judgment proposal with only the kinds left enabled', () => {
    const { rules } = mocks.data
    if (rules.kind !== 'ready') {
      throw new Error('Expected a rule proposal')
    }
    rules.result.rules = rules.result.rules.map((rule) =>
      rule.id === 'arule_2' ? { ...rule, coversKinds: ['ask', 'failed'] } : rule
    )
    render()
    const restart = rowWith('Restart failed loops')
    act(() => button(restart, 'Failed').click())
    act(() => button(restart, 'Confirm').click())
    expect(mocks.confirmAvatarRule).toHaveBeenCalledWith({
      ruleId: 'arule_2',
      coversKinds: ['ask']
    })
  })

  it('removes an avatar rule through the avatar and a workstream rule through its workstream', () => {
    render()

    act(() => button(rowWith('Never merge'), 'Remove').click())
    act(() => button(rowWith('No new dependencies'), 'Remove').click())

    expect(mocks.removeAvatarRule).toHaveBeenCalledWith('arule_1')
    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws1', 'ruleRemove', {
      id: 'ws1',
      ruleId: 'rule_1'
    })
  })

  it('shows the empty state above the fixed floor when there are no rules', () => {
    mocks.data = {
      ...mocks.data,
      rules: { kind: 'ready', result: { rules: [], workstreamRules: [] } }
    }
    render()

    expect(rows()).toHaveLength(0)
    expect(container.querySelector('[data-testid="avatar-rules-empty"]')?.textContent).toContain(
      'No rules yet'
    )
    expect(container.querySelector('[data-testid="avatar-rules-floor"]')).not.toBeNull()
  })
})

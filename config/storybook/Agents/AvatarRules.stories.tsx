import { useCallback, useMemo } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import AvatarRulesView from '@/components/avatar/AvatarRulesView'
import { AvatarRuleConfirm } from '@/components/avatar/blocks/AvatarRuleConfirm'
import { AvatarRuleSuggestion } from '@/components/avatar/blocks/AvatarRuleSuggestion'
import {
  avatarRuleSuggestionChosenKinds,
  avatarRuleSuggestionDismissals
} from '@/components/avatar/blocks/avatar-rule-suggestion-dismissals'
import {
  refreshAvatarState,
  useAvatarDesktopStore,
  useAvatarState
} from '@/components/avatar/use-avatar-state'
import { AvatarChatContext } from '@/components/avatar/blocks/avatar-chat-context'
import { AVATAR_RUNTIME_CAPABILITY } from '../../../src/shared/avatar/avatar-capability'
import type { AvatarRule } from '../../../src/shared/avatar/avatar-types'
import {
  AvatarRuleConfirmParams,
  AvatarRuleRemoveParams,
  type AvatarStateResult
} from '../../../src/shared/rpc-contract/avatar-params'
import { storyEnvironment } from '../environment'
import {
  dashboardRepos,
  installAppStoryState,
  installRuntimeStory,
  runtimeFailure,
  runtimeResult,
  ScopedStory
} from './dashboard-data'

const at = Date.UTC(2026, 10, 3, 12)
const active: AvatarRule = {
  id: 'arule_storybook_merged',
  text: 'Remove only merged worktrees.',
  kind: 'action',
  action: { verb: 'worktree.rm', effect: 'allowFloor', condition: 'merged' },
  scope: { kind: 'global', id: null },
  coversKinds: null,
  state: 'active',
  createdBy: 'user',
  createdAt: at,
  confirmedAt: at,
  removedAt: null
}
const proposal: AvatarRule = {
  id: 'arule_storybook_invoice',
  text: 'For invoice questions, prefer keeping customer-visible IDs stable.',
  kind: 'judgment',
  action: null,
  scope: { kind: 'global', id: null },
  coversKinds: ['ask', 'loop-needs-you'],
  state: 'proposed',
  createdBy: 'avatar',
  createdAt: at + 1,
  confirmedAt: null,
  removedAt: null
}
const avatar: AvatarStateResult = {
  session: {
    status: 'running',
    downReason: null,
    sessionId: null,
    tabId: null,
    providerSessionId: null,
    homeWorkspaceKey: null,
    engine: 'claude',
    fallbackUntil: null,
    restarts: [],
    turnOriginsByTurnId: {},
    pendingWakes: {},
    updatedAt: at
  },
  needsYou: 0,
  items: []
}

type RuleScenario = 'typical' | 'empty' | 'refused' | 'pending' | 'scope' | 'coverage'

function installRules(scenario: RuleScenario) {
  const previous = useAvatarDesktopStore.getState()
  let rules = scenario === 'empty' ? [] : [active, proposal]
  let refuse = scenario === 'refused'
  useAvatarDesktopStore.setState({
    available: true,
    state: avatar,
    readError: null,
    rules: { rules, workstreamRules: [] },
    thread: null,
    log: []
  })
  const restoreStore = installAppStoryState({ repos: dashboardRepos })
  const restoreRuntime = installRuntimeStory([AVATAR_RUNTIME_CAPABILITY], {
    call: async ({ method, params }) => {
      switch (method) {
        case 'avatar.state':
          return runtimeResult(avatar)
        case 'avatar.rules':
          return runtimeResult({ rules, workstreamRules: [] })
        case 'avatar.log':
          return runtimeResult({ entries: [] })
        case 'avatar.thread':
          return runtimeResult(null)
        case 'avatar.ruleConfirm': {
          const parsed = AvatarRuleConfirmParams.safeParse(params)
          const rule = parsed.success && rules.find(({ id }) => id === parsed.data.ruleId)
          if (!parsed.success || !rule) {
            return runtimeFailure('rule_not_found', 'That rule is no longer available.')
          }
          if (refuse) {
            refuse = false
            return runtimeFailure('rule_scope', 'Avatar could not save this rule. Try again.')
          }
          if (scenario === 'pending') {
            return new Promise(() => {})
          }
          const confirmed: AvatarRule = {
            ...rule,
            scope: parsed.data.scope ?? rule.scope,
            coversKinds: parsed.data.coversKinds ?? rule.coversKinds,
            state: 'active',
            confirmedAt: at + 2
          }
          rules = rules.map((item) => (item.id === confirmed.id ? confirmed : item))
          return runtimeResult({ rule: confirmed })
        }
        case 'avatar.ruleRemove': {
          const parsed = AvatarRuleRemoveParams.safeParse(params)
          if (!parsed.success) {
            return runtimeFailure('rule_not_found', 'That rule is no longer available.')
          }
          rules = rules.filter(({ id }) => id !== parsed.data.ruleId)
          return runtimeResult(undefined)
        }
        default:
          return runtimeFailure('method_not_found', method)
      }
    }
  })
  return () => {
    restoreRuntime()
    restoreStore()
    useAvatarDesktopStore.setState(previous)
    if (scenario === 'coverage') {
      avatarRuleSuggestionDismissals.forget(proposal.id)
      avatarRuleSuggestionChosenKinds.forget(proposal.id)
    }
  }
}

function RuleEditor({ ruleId }: { ruleId: string }) {
  const data = useAvatarState({ detail: true })
  const contextValue = useMemo(() => ({ ...data, refresh: refreshAvatarState }), [data])
  const rule = data.rules?.rules.find(({ id }) => id === ruleId)
  return rule ? (
    <div className="mx-auto max-w-xl p-8">
      <AvatarChatContext.Provider value={contextValue}>
        {rule.state === 'proposed' ? (
          <AvatarRuleSuggestion rule={rule} />
        ) : (
          <AvatarRuleConfirm rule={rule} />
        )}
      </AvatarChatContext.Provider>
    </div>
  ) : null
}

function RulesSurface({ scenario }: { scenario: RuleScenario }) {
  const install = useCallback(() => installRules(scenario), [scenario])
  return (
    <ScopedStory key={scenario} install={install}>
      <div className="flex min-h-screen flex-col bg-background text-foreground">
        {scenario === 'scope' || scenario === 'coverage' ? (
          <RuleEditor ruleId={scenario === 'scope' ? active.id : proposal.id} />
        ) : (
          <AvatarRulesView />
        )}
      </div>
    </ScopedStory>
  )
}

const meta = {
  title: 'Agents/Avatar Rules',
  component: AvatarRulesView,
  render: (_, { globals }) => (
    <RulesSurface scenario={storyEnvironment(globals).data === 'empty' ? 'empty' : 'typical'} />
  )
} satisfies Meta<typeof AvatarRulesView>

export default meta
type Story = StoryObj<typeof meta>

export const RulesList: Story = {
  async play({ canvas }) {
    await expect(await canvas.findByRole('heading', { name: 'Rules' })).toBeVisible()
    await expect(canvas.getByText('Never removes unmerged work')).toBeVisible()
    await expect(canvas.getByText(proposal.text)).toBeVisible()
    await expect(canvas.getByText('Proposed')).toBeVisible()
    await expect(canvas.getByRole('heading', { name: 'Always comes to you (fixed)' })).toBeVisible()
  }
}

export const EmptyRules: Story = {
  render: () => <RulesSurface scenario="empty" />,
  async play({ canvas }) {
    await expect(await canvas.findByText(/No rules yet/)).toBeVisible()
    await expect(canvas.getByRole('heading', { name: 'Always comes to you (fixed)' })).toBeVisible()
  }
}

export const ConfirmAndRemove: Story = {
  async play({ canvas, userEvent }) {
    const confirm = await canvas.findByRole('button', { name: 'Confirm' })
    const proposed = within(canvas.getByRole('list'))
    await userEvent.click(confirm)
    await expect(await proposed.findByText(/Accepted suggestion/)).toBeVisible()
    const accepted = proposed.getByText(proposal.text).closest('li')
    if (!accepted) {
      throw new Error('The confirmed rule is not in the rules list')
    }
    await userEvent.click(within(accepted).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(canvas.queryByText(proposal.text)).not.toBeInTheDocument())
    await expect(canvas.getByText(active.text)).toBeVisible()
  }
}

export const ConfirmationRefused: Story = {
  render: () => <RulesSurface scenario="refused" />,
  async play({ canvas, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Confirm' }))
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'Avatar could not save this rule. Try again.'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Confirm' }))
    await expect(await canvas.findByText(/Accepted suggestion/)).toBeVisible()
    await expect(canvas.queryByRole('alert')).not.toBeInTheDocument()
  }
}

export const ConfirmationPending: Story = {
  render: () => <RulesSurface scenario="pending" />,
  async play({ canvas, userEvent }) {
    const confirm = await canvas.findByRole('button', { name: 'Confirm' })
    await userEvent.click(confirm)
    await expect(confirm).toBeDisabled()
    await expect(canvas.getByText('Proposed')).toBeVisible()
  }
}

export const RuleCoverageEditor: Story = {
  render: () => <RulesSurface scenario="coverage" />,
  async play({ canvas, userEvent }) {
    const loopCoverage = await canvas.findByRole('button', { name: 'Loop needs you' })
    await userEvent.click(loopCoverage)
    await expect(loopCoverage).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(canvas.getByRole('button', { name: 'Make it a rule' }))
    await expect(await canvas.findByText('Rule saved:')).toBeVisible()
    await expect(canvas.getByText('Question')).toBeVisible()
    await expect(canvas.queryByText('Loop needs you')).not.toBeInTheDocument()
  }
}

export const RuleScopeEditor: Story = {
  render: () => <RulesSurface scenario="scope" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Scope: all projects' }))
    const menu = await within(canvasElement.ownerDocument.body).findByRole('menu')
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: 'repo: Orchard' }))
    await expect(await canvas.findByRole('button', { name: 'Scope: repo: Orchard' })).toBeVisible()
  }
}

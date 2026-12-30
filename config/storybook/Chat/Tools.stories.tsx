import { useMemo, useState, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import { TestResults } from '@/components/chat/cards/TestResults'
import { VerificationChecklistCard } from '@/components/chat/cards/VerificationChecklistCard'
import type { RenderItemOf } from '@/components/chat/chat-turns'
import { Activity } from '@/components/chat/turn/Activity'
import { AskRow } from '@/components/chat/turn/AskRow'
import { ChatTurnEnvContext } from '@/components/chat/turn/chat-turn-env'
import { chatTime, chatTurnEnvironment, journalItem, verificationChecklist } from './chat-data'

type Scenario =
  | 'activity'
  | 'running-tool'
  | 'failed-tool'
  | 'interrupted-tool'
  | 'passing-tests'
  | 'failing-tests'
  | 'running-tests'
  | 'checks-passed'
  | 'checks-failed'
  | 'checks-pending'
  | 'checks-empty'
  | 'checks-superseded'
  | 'permission'
  | 'permission-denied'

const command = 'pnpm test workspace-picker'
const failureOutput = 'Expected focus on the workspace picker opener.'

function ApprovalExample({ denied }: { denied: boolean }) {
  const [selected, setSelected] = useState<string | null>(denied ? 'deny' : null)
  const item = journalItem<'approval'>('workspace-approval', {
    kind: 'approval',
    title: 'Run workspace picker tests?',
    description: 'The agent needs permission to run a local test command.',
    detail: command,
    options: [
      { id: 'allow', label: 'Allow once' },
      { id: 'deny', label: 'Deny' }
    ],
    resolution: {
      state: selected === null ? 'pending' : 'resolved',
      selectedOptionId: selected,
      resolvedBy: selected === null ? null : 'storybook-owner',
      resolvedAt: selected === null ? null : chatTime
    }
  })
  const environment = useMemo<typeof chatTurnEnvironment>(
    () => ({
      ...chatTurnEnvironment,
      answerableAskIds: new Set([item.itemId]),
      respond: async (_item, response) => {
        if (response.kind === 'option') {
          setSelected(response.optionId)
        }
      }
    }),
    [item.itemId]
  )
  return (
    <ChatTurnEnvContext.Provider value={environment}>
      <AskRow item={item} />
    </ChatTurnEnvContext.Provider>
  )
}

function ToolExample({ scenario }: { scenario: Scenario }) {
  let content: ReactNode
  switch (scenario) {
    case 'permission':
    case 'permission-denied':
      content = <ApprovalExample denied={scenario === 'permission-denied'} />
      break
    case 'checks-passed':
    case 'checks-failed':
    case 'checks-pending':
    case 'checks-empty':
    case 'checks-superseded': {
      const states = {
        'checks-passed': 'passed',
        'checks-failed': 'failed',
        'checks-pending': 'pending',
        'checks-empty': 'empty',
        'checks-superseded': 'superseded'
      } satisfies Record<typeof scenario, Parameters<typeof verificationChecklist>[0]>
      content = <VerificationChecklistCard checklist={verificationChecklist(states[scenario])} />
      break
    }
    case 'passing-tests':
    case 'failing-tests':
    case 'running-tests': {
      const state =
        scenario === 'passing-tests'
          ? 'passed'
          : scenario === 'failing-tests'
            ? 'failed'
            : 'running'
      content = (
        <TestResults
          item={journalItem<'test-result'>('picker-tests', {
            kind: 'test-result',
            callId: 'picker-call',
            command,
            state,
            ...(state === 'running' ? {} : { passed: 8, skipped: 1 }),
            ...(state === 'failed' ? { failed: 1, tail: failureOutput } : {})
          })}
        />
      )
      break
    }
    default: {
      const state =
        scenario === 'activity' ? 'completed' : scenario === 'failed-tool' ? 'failed' : 'running'
      const output = state === 'failed' ? failureOutput : '8 keyboard navigation tests passed.'
      const call: RenderItemOf<'tool-call'> = journalItem<'tool-call'>('picker-call', {
        kind: 'tool-call',
        name: 'Bash',
        input: { command },
        state,
        ...(state === 'running'
          ? {}
          : {
              durationMs: 1200,
              output: {
                head: output,
                byteLength: output.length,
                digest: 'storybook-output',
                truncated: false
              }
            })
      })
      content = <Activity calls={[call]} turnEnded={scenario !== 'running-tool'} />
    }
  }
  return (
    <div className="mx-auto max-w-3xl bg-chat-canvas p-4 text-chat-foreground">
      <ChatTurnEnvContext.Provider value={chatTurnEnvironment}>
        {content}
      </ChatTurnEnvContext.Provider>
    </div>
  )
}

const meta = {
  title: 'Chat/Tools',
  component: ToolExample,
  args: { scenario: 'activity' },
  render: (args) => <ToolExample key={args.scenario} {...args} />
} satisfies Meta<typeof ToolExample>

export default meta
type Story = StoryObj<typeof meta>

export const ToolOutput: Story = {
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByText(/Ran 1 command/))
    await userEvent.click(canvas.getByText(/^Bash/))
    await expect(canvas.getByText(/8 keyboard navigation tests passed/)).toBeVisible()
    await userEvent.click(canvas.getByText(/Ran 1 command/))
    await expect(canvas.getByText(/8 keyboard navigation tests passed/)).not.toBeVisible()
  }
}

export const ToolRunning: Story = {
  args: { scenario: 'running-tool' },
  async play({ canvas }) {
    await expect(canvas.getByRole('img', { name: 'Running' })).toBeVisible()
    await expect(canvas.getByText(/^Bash/)).toBeVisible()
  }
}

export const ToolFailed: Story = {
  args: { scenario: 'failed-tool' },
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByText(/1 failed/))
    await expect(canvas.getByRole('img', { name: 'Failed' })).toBeVisible()
    await userEvent.click(canvas.getByText(/^Bash/))
    await expect(canvas.getByText(new RegExp(failureOutput))).toBeVisible()
  }
}

export const ToolInterrupted: Story = {
  args: { scenario: 'interrupted-tool' },
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByText(/1 interrupted/))
    await expect(canvas.getByRole('img', { name: 'Interrupted' })).toBeVisible()
  }
}

export const TestsPassed: Story = {
  args: { scenario: 'passing-tests' },
  async play({ canvas }) {
    await expect(canvas.getByRole('article', { name: `Tests: ${command}` })).toHaveTextContent(
      '8 passed'
    )
    await expect(canvas.getByText('1 skipped')).toBeVisible()
  }
}

export const TestsFailed: Story = {
  args: { scenario: 'failing-tests' },
  async play({ canvas }) {
    await expect(canvas.getByText('1 failed')).toBeVisible()
    await expect(canvas.getByText(failureOutput)).toBeVisible()
  }
}

export const TestsRunning: Story = {
  args: { scenario: 'running-tests' },
  async play({ canvas }) {
    await expect(canvas.getByText('Running tests')).toBeVisible()
  }
}

export const ChecklistPassed: Story = {
  args: { scenario: 'checks-passed' },
  async play({ canvas }) {
    await expect(canvas.getByText('2 of 2 passed')).toBeVisible()
  }
}

export const ChecklistFailed: Story = {
  args: { scenario: 'checks-failed' },
  async play({ canvas }) {
    await expect(canvas.getByText('1 of 2 passed')).toBeVisible()
    await expect(canvas.getByText('Keyboard navigation').closest('li')).toHaveTextContent(/failed/i)
  }
}

export const ChecklistPending: Story = {
  args: { scenario: 'checks-pending' },
  async play({ canvas }) {
    await expect(canvas.getByText('Keyboard navigation').closest('li')).toHaveTextContent(
      /running/i
    )
  }
}

export const ChecklistEmpty: Story = {
  args: { scenario: 'checks-empty' },
  async play({ canvas }) {
    await expect(canvas.getByText('Nothing left to check')).toBeVisible()
  }
}

export const ChecklistSuperseded: Story = {
  args: { scenario: 'checks-superseded' },
  async play({ canvas }) {
    await expect(canvas.getByText('Replaced by a later turn')).toBeVisible()
    await expect(canvas.queryByText('Keyboard navigation')).not.toBeInTheDocument()
  }
}

export const PermissionRequested: Story = {
  args: { scenario: 'permission' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('group', { name: 'Run workspace picker tests?' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Allow once' }))
    await expect(canvas.getByText('Allow once')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Allow once' })).not.toBeInTheDocument()
  }
}

export const PermissionDenied: Story = {
  args: { scenario: 'permission-denied' },
  async play({ canvas }) {
    await expect(canvas.getByText('Deny')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Allow once' })).not.toBeInTheDocument()
  }
}

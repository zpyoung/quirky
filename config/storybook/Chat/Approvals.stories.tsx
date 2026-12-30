import { useMemo, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { AskRow } from '@/components/chat/turn/AskRow'
import type { RenderItemOf } from '@/components/chat/chat-turns'
import { ChatTurnEnvContext, type ChatTurnEnv } from '@/components/chat/turn/chat-turn-env'
import { NativeChatPermissionModePicker } from '@/components/native-chat/NativeChatPermissionModePicker'
import { NativeChatStructuredQuestionCard } from '@/components/native-chat/NativeChatStructuredQuestionCard'
import {
  AGENT_CHAT_PERMISSION_MODES,
  type AgentChatPermissionMode
} from '../../../src/shared/agent-chat-permission-mode'
import type { AgentJournalQuestion } from '../../../src/shared/agent-session-journal-types'

const approval: RenderItemOf<'approval'> = {
  itemId: 'approval',
  revision: 0,
  sequence: 0,
  observedAt: 0,
  body: {
    kind: 'approval',
    title: 'Read release notes?',
    description: 'The file is outside this workspace.',
    blockedPath: '/projects/handbook/releases.md',
    detail: 'Read project release notes',
    options: [
      { id: 'once', label: 'Allow once' },
      { id: 'deny', label: 'Deny' }
    ],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
}

function Approval({
  plan = false,
  unavailable = false
}: {
  plan?: boolean
  unavailable?: boolean
}) {
  const [item, setItem] = useState<RenderItemOf<'approval'>>(() =>
    plan
      ? {
          ...approval,
          body: {
            ...approval.body,
            title: 'Approve release plan?',
            description: 'Review the proposed steps.',
            blockedPath: undefined,
            detail: null,
            subject: {
              kind: 'plan',
              text: '1. Verify the release candidate.\n2. Run the smoke checks.',
              filePath: 'plans/release.md'
            },
            options: [
              { id: 'approve', label: 'Approve plan' },
              { id: 'deny', label: 'Request changes' }
            ]
          }
        }
      : approval
  )
  const env = useMemo<ChatTurnEnv>(
    () => ({
      sessionId: 'release-chat',
      target: { kind: 'local' },
      roster: new Map(),
      rewind: undefined,
      answerableAskIds: new Set(unavailable ? [] : [item.itemId]),
      respond: async (_item, response) => {
        if (response.kind === 'option') {
          setItem({
            ...item,
            body: {
              ...item.body,
              resolution: {
                state: 'resolved',
                selectedOptionId: response.optionId,
                resolvedBy: 'storybook',
                resolvedAt: 1
              }
            }
          })
        }
      },
      cancelAsk: () =>
        setItem({
          ...item,
          body: {
            ...item.body,
            resolution: {
              state: 'cancelled',
              selectedOptionId: null,
              resolvedBy: 'storybook',
              resolvedAt: 1
            }
          }
        }),
      markdown: { assets: undefined, onOpenLink: () => undefined },
      onOpenPlan: undefined,
      onOpenVisual: undefined,
      onSendComments: undefined,
      hostServesV1ChatMethods: false
    }),
    [item, unavailable]
  )
  return (
    <ChatTurnEnvContext.Provider value={env}>
      <AskRow item={item} />
    </ChatTurnEnvContext.Provider>
  )
}

const questions: AgentJournalQuestion[] = [
  {
    id: 'checks',
    question: 'Which checks should run?',
    multiSelect: true,
    options: [
      { id: 'unit', label: 'Unit tests' },
      { id: 'docs', label: 'Documentation checks' }
    ]
  },
  {
    id: 'note',
    question: 'What should the release note say?',
    multiSelect: false,
    options: [],
    freeTextQuestionId: 'note',
    freeTextInput: { placeholder: 'Enter release note' }
  }
]

function ProviderQuestion({ busy = false }: { busy?: boolean }) {
  const [open, setOpen] = useState(true)
  return open ? (
    <NativeChatStructuredQuestionCard
      questions={questions}
      isSubmitting={busy}
      onAnswer={(response) => {
        if (response.kind === 'answers' && response.answers.length === questions.length) {
          setOpen(false)
        }
      }}
      onCancel={() => setOpen(false)}
    />
  ) : null
}

function Permissions({ disabled = false }: { disabled?: boolean }) {
  const [mode, setMode] = useState<AgentChatPermissionMode>('ask')
  return (
    <NativeChatPermissionModePicker
      current={mode}
      modes={AGENT_CHAT_PERMISSION_MODES}
      agent="claude"
      disabled={disabled}
      onSelect={setMode}
    />
  )
}

const meta = {
  title: 'Chat/Approvals',
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-xl p-4">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta

type Story = StoryObj<typeof meta>

export const ToolApproval: Story = {
  render: () => <Approval />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText('/projects/handbook/releases.md')).toBeVisible()
    const allow = canvas.getByRole('button', { name: 'Allow once' })
    allow.focus()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByText('Allow once')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Allow once' })).not.toBeInTheDocument()
  }
}

export const PlanApproval: Story = {
  render: () => <Approval plan />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText('Verify the release candidate.')).toBeVisible()
    await expect(canvas.getByText('plans/release.md')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Request changes' }))
    await expect(canvas.getByText('Request changes')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Approve plan' })).not.toBeInTheDocument()
  }
}

export const WaitingInAnotherTurn: Story = {
  render: () => <Approval unavailable />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Waiting', { exact: true })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Allow once' })).not.toBeInTheDocument()
  }
}

export const StructuredQuestion: Story = {
  render: () => <ProviderQuestion />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole('button', { name: 'Next' })).toBeDisabled()
    await userEvent.click(canvas.getByRole('button', { name: /Unit tests/ }))
    await userEvent.click(canvas.getByRole('button', { name: /Documentation checks/ }))
    await userEvent.click(canvas.getByRole('button', { name: 'Next' }))
    const submit = canvas.getByRole('button', { name: 'Submit' })
    await expect(submit).toBeDisabled()
    await userEvent.type(
      canvas.getByRole('textbox', { name: 'Enter release note' }),
      'Update the checklist.'
    )
    await userEvent.keyboard('{Enter}')
    await expect(
      canvas.queryByRole('group', { name: 'What should the release note say?' })
    ).not.toBeInTheDocument()
  }
}

export const SendingQuestionAnswer: Story = {
  render: () => <ProviderQuestion busy />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('group', { name: 'Which checks should run?' })).toHaveAttribute(
      'aria-busy',
      'true'
    )
    await expect(canvas.getByRole('button', { name: 'Sending…' })).toBeDisabled()
  }
}

export const PermissionModes: Story = {
  render: () => <Permissions />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Permissions Ask for approval' }))
    const body = within(canvasElement.ownerDocument.body)
    const menu = await body.findByRole('menu')
    const fullAccess = await waitFor(async () => {
      const option = within(menu).getByRole('menuitemradio', { name: /^Full access\b/ })
      await expect(option).toBeVisible()
      return option
    })
    await userEvent.click(fullAccess)
    await waitFor(() => expect(menu).not.toBeInTheDocument())
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: 'Permissions Full access' })).toBeVisible()
    )
  }
}

export const PermissionModeLocked: Story = {
  render: () => <Permissions disabled />,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole('button', { name: 'Permissions Ask for approval' })
    ).toBeDisabled()
  }
}

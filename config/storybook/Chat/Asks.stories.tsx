import { useLayoutEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fireEvent } from 'storybook/test'
import { AskCard } from '@/components/fork-ask-question-tool/AskCard'
import { GlobalAskPrompt } from '@/components/fork-ask-question-tool/GlobalAskPrompt'
import { useAppStore } from '@/store'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../src/shared/structured-agent-session-projection'
import { followupAsk, installAskRuntime, releaseAsk, rpcSuccess } from '../Agents/ask-data'

function AskForm({ busy = false, failure = false }: { busy?: boolean; failure?: boolean }) {
  const [model, setModel] = useState(releaseAsk)
  const [submitError, setSubmitError] = useState(
    failure ? 'The answer could not be delivered.' : null
  )
  return (
    <AskCard
      model={model}
      isSubmitting={busy}
      submitError={submitError}
      onSubmit={(answers, skipped) => {
        setSubmitError(null)
        setModel({
          ...model,
          status: 'answered',
          result: { answers, skipped, summary: 'Release answers sent.' }
        })
      }}
      onCancel={() => {
        setSubmitError(null)
        setModel({
          ...model,
          status: 'declined',
          result: { answers: {}, skipped: [], summary: 'Release request declined.' }
        })
      }}
    />
  )
}

function AskQueue() {
  const [ready, setReady] = useState(false)
  useLayoutEffect(() => {
    const sessionId = 'storybook-release'
    const paneKey = structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId)
    const previous = useAppStore.getState()
    const restore = installAskRuntime(async ({ method, params }) => {
      if (
        (method === 'ask.cancel' || method === 'ask.answer') &&
        typeof params === 'object' &&
        params !== null &&
        'askId' in params &&
        typeof params.askId === 'string'
      ) {
        useAppStore.getState().dismissAsk(paneKey, params.askId)
        return rpcSuccess({ committed: true })
      }
      throw new Error(`Unexpected story RPC: ${method}`)
    })
    useAppStore.setState({
      globalAsks: [],
      pendingAsksByPaneKey: {
        [paneKey]: [
          { ...releaseAsk, paneKey },
          { ...followupAsk, paneKey }
        ]
      }
    })
    setReady(true)
    return () => {
      restore()
      useAppStore.setState({
        globalAsks: previous.globalAsks,
        pendingAsksByPaneKey: previous.pendingAsksByPaneKey
      })
    }
  }, [])
  return ready ? <GlobalAskPrompt /> : null
}

const meta = {
  title: 'Chat/Asks',
  component: AskCard,
  decorators: [
    (Story) => (
      <div className="mx-auto flex max-w-xl flex-col rounded-md border bg-background">
        <Story />
      </div>
    )
  ]
} satisfies Meta<typeof AskCard>
export default meta

type Story = StoryObj

export const AllFields: Story = {
  render: () => <AskForm />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText('7 questions')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Canary' }))
    await userEvent.click(canvas.getByRole('button', { name: 'macOS' }))
    await userEvent.click(canvas.getByRole('button', { name: 'Linux' }))
    await expect(canvas.getByRole('button', { name: 'Linux' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await userEvent.type(
      canvas.getByRole('textbox', { name: 'Owner email' }),
      'release@example.test'
    )
    await userEvent.type(canvas.getByRole('textbox', { name: 'Release notes' }), 'Canary first.')
    await userEvent.type(canvas.getByRole('spinbutton', { name: 'Replica count' }), '3')
    const releaseDate = canvas.getByLabelText('Release date')
    fireEvent.change(releaseDate, { target: { value: '2030-06-15' } })
    await expect(releaseDate).toHaveValue('2030-06-15')
    await userEvent.click(canvas.getByRole('button', { name: 'No' }))
    await userEvent.click(canvas.getByRole('button', { name: 'Submit' }))
    await expect(canvas.getByText('Release answers sent.')).toBeVisible()
  }
}

export const Validation: Story = {
  render: () => <AskForm />,
  play: async ({ canvas, userEvent }) => {
    const submit = canvas.getByRole('button', { name: 'Submit' })
    await expect(submit).toBeDisabled()
    const email = canvas.getByRole('textbox', { name: 'Owner email' })
    await userEvent.type(email, 'not-an-email')
    await userEvent.click(submit)
    await expect(canvas.getByText('This question is required.')).toBeVisible()
    await expect(email).toHaveAttribute('aria-invalid', 'true')
    await userEvent.clear(email)
    await userEvent.type(email, 'release@example.test')
    await userEvent.click(canvas.getByRole('button', { name: 'Canary' }))
    await expect(email).toHaveAttribute('aria-invalid', 'false')
    await expect(canvas.queryAllByRole('alert')).toHaveLength(0)
  }
}

export const Submitting: Story = {
  render: () => <AskForm busy />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'Submitting…' })).toBeDisabled()
    await expect(canvas.getByRole('textbox', { name: 'Owner email' })).toBeDisabled()
  }
}

export const DeliveryFailure: Story = {
  render: () => <AskForm failure />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole('alert')).toHaveTextContent('The answer could not be delivered.')
    await userEvent.click(canvas.getByRole('button', { name: 'Canary' }))
    await userEvent.type(
      canvas.getByRole('textbox', { name: 'Owner email' }),
      'release@example.test'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Submit' }))
    await expect(canvas.getByText('Release answers sent.')).toBeVisible()
  }
}

export const Unavailable: Story = {
  render: () => (
    <AskCard
      model={{
        ...releaseAsk,
        status: 'unavailable',
        result: {
          answers: {},
          skipped: [],
          summary: 'The agent is no longer waiting for this answer.'
        }
      }}
      onSubmit={() => undefined}
      onCancel={() => undefined}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Unavailable', { exact: true })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Submit' })).not.toBeInTheDocument()
  }
}

export const Queue: Story = {
  render: () => <AskQueue />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText('7 questions')).toBeVisible()
    await expect(
      canvas.queryByRole('textbox', { name: 'Who will own the follow-up?' })
    ).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }))
    await expect(canvas.getByRole('textbox', { name: 'Who will own the follow-up?' })).toHaveValue(
      ''
    )
    await expect(canvas.getByRole('button', { name: 'Submit' })).toBeDisabled()
  }
}

import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import AgentLaunchPicker, { type AgentLaunchPick } from '@/components/agent/AgentLaunchPicker'
import { PluginAgentApprovalDialog } from '@/components/settings/PluginAgentApprovalDialog'
import { forgetHostModelCatalogSnapshots } from '@/runtime/host-model-catalog-snapshots'
import {
  loadHostStructuredAgents,
  markHostStructuredAgentsMissed,
  readHostStructuredAgentsForRuntime
} from '@/runtime/host-structured-agents'
import { ChatViewKitProvider } from '@/components/chat-view-kit/ChatViewKitProvider'
import { retireStructuredAgentSessionReadOwner } from '@/components/native-chat/structured-agent-session-read-owner'
import { ChatView } from '../../../plugins/pi-bolt/src/chat-view/pi-bolt'
import manifest from '../../../plugins/pi-bolt/quirky-plugin.json'
import type { AgentDataValue } from '../../../src/shared/agent-session-agent-data'
import type {
  AgentSessionHistoryPage,
  AgentSessionSubscribeEvent
} from '../../../src/shared/agent-session-wire'
import { PI_BOLT_AGENT_ID } from '../../../src/shared/plugins/pi-bolt-agent-id'
import type { PluginApprovalRow } from '../../../src/shared/plugins/plugin-approval'
import { pluginAgentHarnessSchema } from '../../../src/shared/plugins/plugin-agent-manifest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../src/shared/protocol-version'
import { rpcSuccess, sampleRuntimeStatus, seedAgentBridge } from '../Agents/agent-data'
import { PluginStoryHost } from '../Settings/plugin-data'

const target = { kind: 'local' } as const
const updatedAt = Date.UTC(2026, 11, 1, 12)
const consoleColor = String.fromCharCode(27)

function agentData(key: string, format: AgentDataValue['format'], head: string): AgentDataValue {
  return {
    key,
    format,
    payload: {
      head,
      byteLength: new TextEncoder().encode(head).length,
      digest: `story:${key}`,
      truncated: false
    },
    updatedAt
  }
}

const status = agentData(
  'status:review',
  'text',
  `${consoleColor}[32mChecks passed${consoleColor}[0m`
)
const counts = { calls: 5, failed: 1, recovered: 1, redundant: 0 }
const evidenceEvents = [
  { id: 'call-1', actor: 'lead', kind: 'check', outcome: 'failed', attempt: 'lint pass', at: 1 },
  { id: 'call-2', actor: 'lead', kind: 'check', outcome: 'succeeded', attempt: 'lint pass', at: 2 }
]
const finding = {
  pattern: 'Check recovery',
  status: 'resolved',
  confidence: 'high',
  reason: 'Lint passed after correcting an unused import.',
  attempts: ['lint pass'],
  evidence: evidenceEvents.map(({ id }) => id),
  evidenceEvents,
  evidenceTotal: evidenceEvents.length,
  count: 1
}

type ChatState = 'complete' | 'partial' | 'status-only' | 'empty'
type State = ChatState | 'launch' | 'approval'

const harness = pluginAgentHarnessSchema.parse(manifest.contributes.agentHarnesses[0])
const pluginKey = `${manifest.publisher}.${manifest.id}`
const commandLine = [harness.command, '--mode', 'rpc', ...harness.args]
const approval: PluginApprovalRow = {
  pluginKey,
  pluginName: manifest.name,
  pluginVersion: manifest.version,
  subject: { kind: 'agent', id: harness.id },
  title: harness.title,
  state: 'pending',
  fingerprint: 'pi-bolt-harness-story',
  agent: {
    driver: harness.driver,
    commandLine,
    resolvedPath: '/storybook/bin/pi-bolt',
    fullAccess: true,
    install: harness.install
  }
}
const detected = ['codex'] as const

function HarnessPicker() {
  const [pick, setPick] = useState<AgentLaunchPick>({ agent: 'codex' })
  return (
    <div className="w-full max-w-lg p-4">
      <AgentLaunchPicker
        allowPiBolt
        value={pick}
        onValueChange={setPick}
        target={target}
        detectedAgents={detected}
      />
    </div>
  )
}

function HarnessApproval() {
  const [open, setOpen] = useState(true)
  const close = () => setOpen(false)
  return (
    <PluginStoryHost
      createMethods={() => ({
        decideApproval: async ({ pluginKey, subject, reviewedFingerprint, decision }) => {
          if (
            pluginKey !== approval.pluginKey ||
            subject.kind !== 'agent' ||
            subject.id !== approval.subject.id ||
            reviewedFingerprint !== approval.fingerprint
          ) {
            throw new Error('plugin_approval_stale')
          }
          return {
            kind: 'decided',
            row: { ...approval, state: decision === 'approve' ? 'approved' : 'declined' }
          }
        }
      })}
    >
      {open && (
        <PluginAgentApprovalDialog
          row={approval}
          reload={async () => [approval]}
          onClose={close}
          onApproved={close}
        />
      )}
    </PluginStoryHost>
  )
}

function PiBoltHost({ state = 'complete' }: { state?: State }) {
  if (state === 'launch') {
    return <HarnessPicker />
  }
  if (state === 'approval') {
    return <HarnessApproval />
  }
  return <PiBoltChat state={state} />
}

function PiBoltChat({ state }: { state: ChatState }) {
  const sessionId = `pi-bolt-story-${state}`
  return (
    <div
      className="flex h-[34rem] w-full max-w-4xl flex-col border bg-background text-foreground"
      data-chat-view=""
      data-native-chat-root="true"
    >
      <ChatViewKitProvider
        tabId={sessionId}
        sessionId={sessionId}
        target={target}
        agent={PI_BOLT_AGENT_ID}
        isVisible
        isFocusedGroup={false}
        View={ChatView}
      />
    </div>
  )
}

function historyPage(state: ChatState): AgentSessionHistoryPage {
  const sessionId = `pi-bolt-story-${state}`
  const agentDataRows = state === 'empty' ? [] : [status]
  if (state === 'complete' || state === 'partial') {
    agentDataRows.push(
      agentData(
        'trajectory:summary',
        'json',
        JSON.stringify({
          version: 1,
          totals:
            state === 'complete' ? counts : { calls: 2, failed: 0, recovered: 0, redundant: 0 },
          coverage:
            state === 'complete'
              ? { complete: true, ending: 'completed' }
              : { complete: false, gaps: ['observation started mid-run'], ending: 'running' },
          context: { usedTokens: 2400, windowTokens: 32000 },
          spend: state === 'complete' ? { usd: 0.004 } : {},
          findings: state === 'complete' ? [finding] : []
        })
      )
    )
  }
  const cursor = { epoch: sessionId, sequence: 0 }
  return {
    sessionId,
    epoch: cursor.epoch,
    direction: 'tail',
    items: [],
    removedItemIds: [],
    submissions: [],
    window: { oldest: null, newest: null, nextCursor: cursor },
    liveCursor: cursor,
    hasOlder: false,
    hasNewer: false,
    agentData: agentDataRows
  }
}

async function seedHarnessHost() {
  const capabilities = [STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY]
  const previous = readHostStructuredAgentsForRuntime(LOCAL_EXECUTION_HOST_ID, null)
  const storage = ['quirky:pluginAgentNames:v1', 'quirky:pluginAgentDrivers:v2'].map(
    (key) => [key, localStorage.getItem(key)] as const
  )
  let agents: readonly unknown[] = [
    {
      agent: PI_BOLT_AGENT_ID,
      capabilities: {},
      driver: harness.driver,
      displayName: harness.title,
      plugin: { key: pluginKey, name: manifest.name },
      fullAccessOnly: true
    }
  ]
  const restore = seedAgentBridge({
    runtime: {
      getStatus: async () => ({ ...sampleRuntimeStatus, capabilities }),
      call: async ({ method }) => {
        switch (method) {
          case 'agentSession.agents':
            return rpcSuccess({ agents })
          case 'agentSession.modelCatalog':
            return rpcSuccess({ origin: 'probe', models: [], fetchedAt: updatedAt })
          default:
            throw new Error(`Unexpected Pi-Bolt picker story request: ${method}`)
        }
      }
    }
  })
  markHostStructuredAgentsMissed(LOCAL_EXECUTION_HOST_ID, null)
  await loadHostStructuredAgents(LOCAL_EXECUTION_HOST_ID, capabilities, null)
  return async () => {
    agents = previous ?? []
    markHostStructuredAgentsMissed(LOCAL_EXECUTION_HOST_ID, null)
    await loadHostStructuredAgents(LOCAL_EXECUTION_HOST_ID, capabilities, null)
    forgetHostModelCatalogSnapshots(target, ['codex', PI_BOLT_AGENT_ID])
    for (const [key, value] of storage) {
      if (value === null) {
        localStorage.removeItem(key)
      } else {
        localStorage.setItem(key, value)
      }
    }
    restore()
  }
}

const meta = {
  title: 'Plugins/Pi Bolt',
  component: PiBoltHost,
  tags: ['optional'],
  parameters: {
    docs: {
      description: {
        component: `${manifest.name} is an optional agent harness and custom Chat View. The host reviews the exact command, offers the approved harness in the picker, and presents extension status and trajectory evidence in Chat.`
      }
    }
  },
  beforeEach: ({ args }) => {
    if (args.state === 'approval') {
      return
    }
    if (args.state === 'launch') {
      return seedHarnessHost()
    }
    const page = historyPage(args.state ?? 'complete')
    const snapshot: AgentSessionSubscribeEvent = {
      type: 'snapshot',
      sessionId: page.sessionId,
      page,
      fence: 1
    }
    const restore = seedAgentBridge({
      runtime: {
        getStatus: async () => sampleRuntimeStatus,
        call: async ({ method }) => {
          switch (method) {
            case 'agentSession.history':
              return rpcSuccess({ ok: true, page })
            case 'agentSession.commands':
              return rpcSuccess({ commands: [] })
            case 'agentSession.modelCatalog':
              return rpcSuccess({ origin: 'unknown' })
            case 'agentSession.options':
              return rpcSuccess({ models: [], current: {} })
            case 'agentSession.hold':
            case 'agentSession.release':
              return rpcSuccess(undefined)
            default:
              throw new Error(`Unexpected Pi-Bolt story request: ${method}`)
          }
        },
        subscribe: async ({ method }, onResponse) => {
          if (method === 'agentSession.subscribe') {
            onResponse(rpcSuccess(snapshot))
          } else if (method === 'agentSession.subscribeStatus') {
            onResponse(rpcSuccess({ type: 'snapshot', sessions: [] }))
          } else {
            throw new Error(`Unexpected Pi-Bolt story subscription: ${method}`)
          }
          return {
            unsubscribe: () => undefined,
            sendBinary: () => {
              throw new Error('Pi-Bolt story subscriptions do not accept binary input')
            }
          }
        }
      }
    })
    return () => {
      retireStructuredAgentSessionReadOwner(page.sessionId, target)
      restore()
    }
  }
} satisfies Meta<typeof PiBoltHost>
export default meta

type Story = StoryObj<typeof meta>

export const ExtensionStatus: Story = {
  args: { state: 'status-only' },
  play: async ({ canvas }) => {
    const extensions = within(await canvas.findByRole('region', { name: 'Extensions' }))
    await expect(extensions.getByRole('listitem')).toHaveTextContent(/^review: Checks passed$/)
    await expect(canvas.queryByRole('region', { name: 'Trajectory' })).not.toBeInTheDocument()
  }
}

export const TrajectoryEvidence: Story = {
  play: async ({ canvas, userEvent }) => {
    const trajectory = within(await canvas.findByRole('region', { name: 'Trajectory' }))
    const summary = trajectory.getByRole('button', {
      name: /1 failed · 1 recovered.*coverage complete/
    })
    summary.focus()
    await userEvent.keyboard('{Enter}')
    const finding = trajectory.getByRole('button', { name: /Check recovery/ })
    await userEvent.click(finding)
    await expect(trajectory.getByText(/Selected call call-1:/)).toBeVisible()
    await userEvent.click(trajectory.getByRole('button', { name: 'Next call' }))
    await expect(trajectory.getByText(/Selected call call-2:/)).toBeVisible()
    await userEvent.click(finding)
    await userEvent.click(finding)
    await expect(trajectory.getByRole('button', { name: 'Previous call' })).toBeDisabled()
  }
}

export const PartialTrajectory: Story = {
  args: { state: 'partial' },
  play: async ({ canvas, userEvent }) => {
    const trajectory = within(await canvas.findByRole('region', { name: 'Trajectory' }))
    await userEvent.click(
      trajectory.getByRole('button', { name: /spend unknown.*coverage partial/ })
    )
    await expect(trajectory.getByText('Coverage gaps: observation started mid-run')).toBeVisible()
    await expect(trajectory.getByText('No open findings.')).toBeVisible()
  }
}

export const NoExtensionData: Story = {
  args: { state: 'empty' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByTitle(/pi-bolt/i)).toBeVisible()
    await expect(canvas.queryByRole('region', { name: 'Extensions' })).not.toBeInTheDocument()
    await expect(canvas.queryByRole('region', { name: 'Trajectory' })).not.toBeInTheDocument()
  }
}

export const ReviewHarnessCommand: Story = {
  args: { state: 'approval' },
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', {
      name: `Allow ${harness.title} to run an agent?`
    })
    const review = within(dialog)
    await waitFor(async () => {
      await expect(review.getByText(commandLine.join(' '))).toBeVisible()
      await expect(review.getByText('Full access to this Mac.')).toBeVisible()
    })
    await userEvent.click(review.getByRole('button', { name: 'Allow agent' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}

export const ApprovedHarness: Story = {
  args: { state: 'launch' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const trigger = canvas.getByRole('button', { name: /^Codex/ })
    await userEvent.click(trigger)
    const body = within(canvasElement.ownerDocument.body)
    const setup = within(await body.findByRole('dialog', { name: 'Agent launch setup' }))
    const option = setup.getByRole('button', { name: harness.title })
    await userEvent.click(option)
    await expect(option).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(setup.getByRole('button', { name: 'Done' }))
    await expect(canvas.getByRole('button', { name: /^Pi-Bolt/ })).toBeVisible()
  }
}

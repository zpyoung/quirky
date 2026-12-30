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
import manifest from '../../../plugins/pi-durable/quirky-plugin.json'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import type {
  PluginApprovalOutcome,
  PluginApprovalRow
} from '../../../src/shared/plugins/plugin-approval'
import { pluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import { pluginAgentHarnessSchema } from '../../../src/shared/plugins/plugin-agent-manifest'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../src/shared/protocol-version'
import { rpcSuccess, sampleRuntimeStatus, seedAgentBridge } from '../Agents/agent-data'
import { pending, PluginStoryHost } from '../Settings/plugin-data'

const harness = pluginAgentHarnessSchema.parse(manifest.contributes.agentHarnesses[0])
const pluginKey = `${manifest.publisher}.${manifest.id}`
const agentId = pluginAgentId(pluginKey, harness.id)
const commandLine = [harness.command, ...harness.args]
const approval: PluginApprovalRow = {
  pluginKey,
  pluginName: manifest.name,
  pluginVersion: manifest.version,
  subject: { kind: 'agent', id: harness.id },
  title: harness.title,
  state: 'pending',
  fingerprint: 'pi-durable-practice-story',
  agent: {
    driver: harness.driver,
    commandLine,
    resolvedPath: '/storybook/plugins/pi-durable/bin/pi-durable-worker.mjs',
    fullAccess: true
  }
}

const capabilities = [STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY]
const target = { kind: 'local' } as const
const detected = ['codex'] as const
const registered = [
  { agent: 'codex', capabilities: {} },
  {
    agent: agentId,
    capabilities: {},
    driver: harness.driver,
    displayName: harness.title,
    plugin: { key: pluginKey, name: manifest.name },
    fullAccessOnly: true
  }
]

type State = 'launch' | 'review' | 'retry' | 'busy' | 'missing'

function DurableLaunch() {
  const [pick, setPick] = useState<AgentLaunchPick>({ agent: 'chat', engine: 'codex' })
  return (
    <div className="w-full max-w-lg p-4">
      <AgentLaunchPicker
        allowChat
        value={pick}
        onValueChange={setPick}
        target={target}
        detectedAgents={detected}
      />
    </div>
  )
}

function DurableApproval({ state }: { state: Exclude<State, 'launch'> }) {
  const [open, setOpen] = useState(true)
  const agent = approval.agent
  const row: PluginApprovalRow =
    state === 'missing'
      ? {
          ...approval,
          fingerprint: null,
          problem: 'program-missing',
          agent: agent && { ...agent, resolvedPath: null }
        }
      : approval
  const close = () => setOpen(false)
  return (
    <PluginStoryHost
      createMethods={() => {
        let failed = false
        return {
          decideApproval: async ({ pluginKey, subject, reviewedFingerprint, decision }) => {
            if (
              pluginKey !== row.pluginKey ||
              subject.id !== row.subject.id ||
              subject.kind !== 'agent' ||
              reviewedFingerprint !== row.fingerprint
            ) {
              throw new Error('plugin_approval_stale')
            }
            if (state === 'busy') {
              return pending<PluginApprovalOutcome>()
            }
            if (state === 'retry' && !failed) {
              failed = true
              throw new Error('Story approval write failed')
            }
            return {
              kind: 'decided',
              row: { ...row, state: decision === 'approve' ? 'approved' : 'declined' }
            }
          }
        }
      }}
    >
      {open && (
        <PluginAgentApprovalDialog
          row={row}
          reload={async () => [row]}
          onClose={close}
          onApproved={close}
        />
      )}
    </PluginStoryHost>
  )
}

function DurableHost({ state = 'launch' }: { state?: State }) {
  return state === 'launch' ? <DurableLaunch /> : <DurableApproval state={state} />
}

const meta = {
  title: 'Plugins/Pi Durable',
  component: DurableHost,
  tags: ['optional'],
  parameters: {
    docs: {
      description: {
        component: `${manifest.name} is an optional, experimental harness. The host reviews its exact worker command before it is allowed and offers the approved harness as a Chat engine.`
      }
    }
  },
  beforeEach: async ({ args }) => {
    if (args.state !== undefined && args.state !== 'launch') {
      return
    }
    const previous = readHostStructuredAgentsForRuntime(LOCAL_EXECUTION_HOST_ID, null)
    let agents: readonly unknown[] = registered
    const storeKeys = ['quirky:pluginAgentNames:v1', 'quirky:pluginAgentDrivers:v2']
    const storage = storeKeys.map((key) => [key, localStorage.getItem(key)] as const)
    const restore = seedAgentBridge({
      runtime: {
        getStatus: async () => ({ ...sampleRuntimeStatus, capabilities }),
        call: async ({ method }) => {
          switch (method) {
            case 'agentSession.agents':
              return rpcSuccess({ agents })
            case 'agentSession.modelCatalog':
              return rpcSuccess({ origin: 'probe', models: [], fetchedAt: 1767225600000 })
            default:
              throw new Error(`Unexpected Pi Durable story request: ${method}`)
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
      forgetHostModelCatalogSnapshots(target, ['codex', agentId])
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
} satisfies Meta<typeof DurableHost>
export default meta

type Story = StoryObj<typeof meta>

export const ApprovedHarness: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.click(canvas.getByRole('button', { name: /^Chat · Codex · / }))
    const dialog = await body.findByRole('dialog', { name: 'Agent launch setup' })
    const setup = within(dialog)
    const engine = await waitFor(async () => {
      const engines = within(setup.getByRole('radiogroup', { name: 'Chat engine' }))
      const radio = engines.getByRole('radio', { name: `${harness.title} plugin` })
      await expect(radio).toBeVisible()
      return radio
    })
    await userEvent.click(engine)
    await expect(engine).toBeChecked()
    await userEvent.click(setup.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await expect(
      canvas.getByRole('button', { name: /^Chat · Pi Durable \(practice\) · / })
    ).toBeVisible()
  }
}

export const ReviewWorkerCommand: Story = {
  args: { state: 'review' },
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', {
      name: `Allow ${harness.title} to run an agent?`
    })
    const review = within(dialog)
    await waitFor(async () => {
      await expect(review.getByText(harness.command)).toBeVisible()
      await expect(review.getByText('Full access to this Mac.')).toBeVisible()
    })
    await userEvent.click(review.getByRole('button', { name: 'Allow agent' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}

export const RetryApproval: Story = {
  args: { state: 'retry' },
  play: async ({ canvasElement, userEvent }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog')
    const review = within(dialog)
    const allow = review.getByRole('button', { name: 'Allow agent' })
    await userEvent.click(allow)
    await waitFor(() =>
      expect(review.getByText('Your choice wasn’t saved. Try again.')).toBeVisible()
    )
    await userEvent.click(allow)
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}

export const SavingApproval: Story = {
  args: { state: 'busy' },
  play: async ({ canvasElement, userEvent }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog')
    const review = within(dialog)
    const allow = review.getByRole('button', { name: 'Allow agent' })
    await userEvent.click(allow)
    await expect(allow).toBeDisabled()
    await expect(review.getByRole('button', { name: 'Keep disabled' })).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).toBeVisible())
  }
}

export const WorkerUnavailable: Story = {
  args: { state: 'missing' },
  play: async ({ canvasElement }) => {
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    await waitFor(() => expect(dialog.getByText(/couldn’t find this program/)).toBeVisible())
    await expect(dialog.getByRole('button', { name: 'Allow agent' })).toBeDisabled()
  }
}

import { useEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { z } from 'zod'
import LiveRunsDialog from '@/components/plugin-tab/LiveRunsDialog'
import {
  PluginSettingsSlots,
  WorkspaceBadgePluginSlots,
  WorkspacePluginSlots
} from '@/components/plugin-tab/PluginNativeSlots'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { pluginPageTabId } from '@/lib/ensure-plugin-tab'
import { attachPanelNavigation, type PanelSlotTarget } from '@/lib/plugin-panel-navigation'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import manifest from '../../../plugins/pipelines/quirky-plugin.json'
import type { ResourceSnapshot } from '../../../src/packages/plugin-sdk/live-resources'
import type { PluginHostListEntry } from '../../../src/preload/api-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../src/shared/execution-host'
import { PLUGIN_LIVE_RESOURCES_CAPABILITY } from '../../../src/shared/host-runtime-capabilities'
import { pluginPanelTabKey, qualifiedPluginKey } from '../../../src/shared/plugins/plugin-manifest'
import { nativeSlot } from '../../../src/shared/plugins/plugin-manifest-fields'
import { RUNTIME_PROTOCOL_VERSION } from '../../../src/shared/protocol-version'
import type { RuntimeRpcSuccess } from '../../../src/shared/runtime-rpc-envelope'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import { pipelineName, pipelineProject, pipelineRun } from './Pipelines-data'
import { renderPipelinesPanel } from './Pipelines-views'

type LiveState = 'list' | 'empty' | 'waiting' | 'not-shared' | 'stale' | 'unsupported'
type Surface = 'actions' | 'actions-disabled' | 'badge' | 'settings' | LiveState
type Args = { surface: Surface }
type Context = { id: string; globals: Record<string, unknown> }

const pluginKey = qualifiedPluginKey(manifest)
const panelId = 'pipelines'
const tabKey = pluginPanelTabKey(pluginKey, panelId)
const generation = 'storybook-pipelines'
const panelSlot = z.object({ slot: z.string() })
const plugin: PluginHostListEntry = {
  pluginKey,
  generation,
  name: manifest.name,
  publisher: manifest.publisher,
  version: manifest.version,
  description: manifest.description,
  consentFingerprint: null,
  needsReconsent: false,
  pluginApi: 2,
  status: 'running',
  restarts: 0,
  isDev: false,
  official: true,
  bundled: true,
  capabilities: [],
  projectScopes: [pipelineProject],
  panels: [{ id: panelId, title: manifest.name, icon: 'layers', location: 'main', tabKey }],
  hasWorker: true,
  slots: z.array(nativeSlot).parse(manifest.contributes.slots),
  commands: []
}

let pendingBridgeRestore: (() => void) | undefined

function installBridge(patch: object) {
  pendingBridgeRestore?.()
  const previous = Object.getOwnPropertyDescriptor(window, 'api')
  const api = { ...window.api, ...patch }
  Object.defineProperty(window, 'api', { configurable: true, value: api })
  return () => {
    // Live Runs releases its resource leases in descendant passive cleanups.
    const restore = () => {
      if (pendingBridgeRestore !== restore) {
        return
      }
      pendingBridgeRestore = undefined
      if (window.api !== api) {
        return
      }
      if (previous) {
        Object.defineProperty(window, 'api', previous)
      } else {
        Reflect.deleteProperty(window, 'api')
      }
    }
    pendingBridgeRestore = restore
    queueMicrotask(restore)
  }
}

function NativeSlotsPreview({
  surface,
  context
}: {
  surface: 'actions' | 'actions-disabled' | 'badge' | 'settings'
  context: Context
}) {
  const [ready, setReady] = useState(false)
  const [selectedSlot, setSelectedSlot] = useState<PanelSlotTarget>()
  const [settingsOpen, setSettingsOpen] = useState(false)

  useEffect(() => {
    const plugins = usePluginPanelsStore.getState().plugins
    const { activeView, activePluginPage, activeWorktreeId } = useAppStore.getState()
    usePluginPanelsStore.setState({ plugins: [plugin] })
    useAppStore.setState({ activeView: 'terminal', activeWorktreeId: null })
    const detach = attachPanelNavigation(
      { tabId: pluginPageTabId(tabKey), generation },
      (target) => {
        if (typeof target !== 'string' && 'slotId' in target) {
          setSelectedSlot(target)
        }
      }
    )
    const restore = installBridge({
      plugins: {
        ...window.api?.plugins,
        async invokeCommand(request: Parameters<typeof window.api.plugins.invokeCommand>[0]) {
          const { slot } = panelSlot.parse(request.args)
          if (
            request.pluginKey !== pluginKey ||
            !plugin.slots?.some((entry) => entry.id === slot && entry.command === request.commandId)
          ) {
            throw new Error('Unknown Pipelines contribution')
          }
          if (request.commandId === 'open') {
            setSettingsOpen(true)
          }
          return { panelId }
        }
      }
    })
    setReady(true)
    return () => {
      detach()
      restore()
      usePluginPanelsStore.setState({ plugins })
      useAppStore.setState({ activeView, activePluginPage, activeWorktreeId })
    }
  }, [])

  if (!ready) {
    return null
  }
  return (
    <div className="space-y-4">
      {surface === 'settings' ? (
        <PluginSettingsSlots plugin={plugin} />
      ) : surface === 'badge' ? (
        <WorkspaceBadgePluginSlots workspace={pipelineProject} host={LOCAL_EXECUTION_HOST_ID} />
      ) : (
        <DropdownMenu defaultOpen>
          <DropdownMenuTrigger asChild>
            <Button variant="outline">Workspace actions</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <WorkspacePluginSlots
              workspace={pipelineProject}
              host={LOCAL_EXECUTION_HOST_ID}
              disabled={surface === 'actions-disabled'}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {selectedSlot
        ? renderPipelinesPanel({ screen: 'library', slot: selectedSlot }, context)
        : null}
      {settingsOpen ? renderPipelinesPanel({ screen: 'library' }, context) : null}
    </div>
  )
}

const resourceInput = z.object({
  resource: z.object({
    provider: z.literal(pluginKey),
    type: z.enum(['recent-runs', 'run-delivery']),
    key: z.enum(['recent', pipelineRun])
  }),
  reader: z.literal('lab.run-history'),
  workspace: z.literal(pipelineProject)
})

function liveBridge(state: LiveState) {
  const environmentId = `storybook-pipelines-${state}`
  const response = (result: unknown): RuntimeRpcSuccess<unknown> => ({
    id: environmentId,
    ok: true,
    result,
    _meta: { runtimeId: environmentId }
  })
  const checkTarget = (selector: string) => {
    if (selector !== environmentId) {
      throw new Error('Unknown Live Runs preview host')
    }
  }
  const methods: Pick<typeof window.api.runtimeEnvironments, 'call' | 'subscribe'> = {
    async call({ selector, method }) {
      checkTarget(selector)
      switch (method) {
        case 'status.get':
          return response({
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
            capabilities: state === 'unsupported' ? [] : [PLUGIN_LIVE_RESOURCES_CAPABILITY]
          })
        case 'plugins.liveResources.acknowledge':
          return response({ held: true })
        case 'plugins.liveResources.release':
          return response({ released: true })
        default:
          throw new Error(`Unknown Live Runs preview method: ${method}`)
      }
    },
    async subscribe({ selector, method, params }, { onResponse }) {
      checkTarget(selector)
      if (method !== 'plugins.liveResources.subscribe') {
        throw new Error(`Unknown Live Runs preview subscription: ${method}`)
      }
      const { resource } = resourceInput.parse(params)
      if (state === 'not-shared') {
        onResponse(response({ type: 'unavailable', reason: 'not_enabled' }))
      } else if (state !== 'waiting') {
        const stream = crypto.randomUUID()
        const sentAt = Date.now()
        const progress = { done: 1, total: 2 }
        const frame: ResourceSnapshot = {
          contract: 1,
          kind: 'snapshot',
          reset: null,
          address: {
            ...resource,
            version: 1,
            hostId: environmentId,
            projectKey: pipelineProject,
            keyspace: 1,
            schema: 1
          },
          cursor: { schema: 1, epoch: stream, revision: 3 },
          expiresAt: sentAt + 120_000,
          freshness: {
            observedAt: sentAt - 60_000,
            staleAt: state === 'stale' ? sentAt - 1_000 : sentAt + 60_000
          },
          coverage: { state: 'complete', missing: [] },
          health: { state: 'healthy', reason: null },
          records:
            state === 'empty'
              ? []
              : resource.type === 'recent-runs'
                ? [
                    {
                      id: 'recent.0',
                      value: {
                        runId: pipelineRun,
                        pipelineName,
                        status: 'running',
                        stageName: 'Review release',
                        progress
                      }
                    }
                  ]
                : [
                    {
                      id: 'summary',
                      value: {
                        delivery: 'running',
                        status: 'running',
                        currentStageId: 'review',
                        progress,
                        sources: [{ id: 'run', state: 'current', revision: 3 }]
                      }
                    },
                    {
                      id: 'stage.review',
                      value: { stageId: 'review', name: 'Review release', attempt: 1 }
                    }
                  ]
        }
        onResponse(
          response({
            type: 'ready',
            stream,
            projectKey: pipelineProject,
            resumed: false,
            leaseMs: 90_000
          })
        )
        onResponse(
          response({ type: 'frame', sequence: 1, grant: 'storybook-grant', sentAt, frame })
        )
      }
      return {
        unsubscribe() {},
        sendBinary() {
          throw new Error('Live Runs does not accept binary input')
        }
      }
    }
  }
  return { environmentId, methods }
}

function LiveRunsPreview({ state }: { state: LiveState }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const before = useAppStore.getState()
    const { environmentId, methods } = liveBridge(state)
    const restore = installBridge({
      runtimeEnvironments: { ...window.api?.runtimeEnvironments, ...methods }
    })
    useAppStore.setState({
      activeWorktreeId: pipelineProject,
      activeWorkspaceExecutionHostId: toRuntimeExecutionHostId(environmentId),
      modalData: { worktreeId: pipelineProject },
      closeModal: () => setOpen(false)
    })
    setOpen(true)
    return () => {
      useAppStore.setState({
        activeWorktreeId: before.activeWorktreeId,
        activeWorkspaceExecutionHostId: before.activeWorkspaceExecutionHostId,
        modalData: before.modalData,
        closeModal: before.closeModal
      })
      restore()
    }
  }, [state])
  return open ? <LiveRunsDialog /> : null
}

function globalsState(surface: LiveState, environment: StoryEnvironment): LiveState {
  if (surface !== 'list') {
    return surface
  }
  if (environment.connection === 'offline' || environment.connection === 'reconnecting') {
    return 'waiting'
  }
  return environment.data === 'empty'
    ? 'empty'
    : environment.data === 'error'
      ? 'not-shared'
      : surface
}

const meta: Meta<Args> = {
  title: 'Plugins/Pipelines/Host Contributions',
  tags: ['bundled'],
  parameters: {
    docs: {
      description: {
        component:
          'Native workspace actions, status badge and settings contributions from bundled Pipelines; Live Runs reads the paired host’s project through Run History access.'
      }
    }
  },
  render({ surface }, context) {
    if (
      surface === 'actions' ||
      surface === 'actions-disabled' ||
      surface === 'badge' ||
      surface === 'settings'
    ) {
      return <NativeSlotsPreview key={context.id} surface={surface} context={context} />
    }
    const state = globalsState(surface, storyEnvironment(context.globals))
    return <LiveRunsPreview key={`${context.id}:${state}`} state={state} />
  }
}

export default meta
type Story = StoryObj<Args>

export const WorkspaceActions: Story = {
  args: { surface: 'actions' },
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(
        within(body.getByRole('menu')).getByRole('menuitem', { name: 'Run pipeline…' })
      ).toBeVisible()
    )
    const history = within(body.getByRole('menu')).getByRole('menuitem', {
      name: 'Pipeline runs…'
    })
    history.focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(body.queryByRole('menu', { hidden: true })).not.toBeInTheDocument())
    await expect(await within(canvasElement).findByTitle('Pipelines')).toBeVisible()
  }
}

export const DisabledWorkspaceActions: Story = {
  args: { surface: 'actions-disabled' },
  async play({ canvasElement }) {
    const menu = within(await within(canvasElement.ownerDocument.body).findByRole('menu'))
    await expect(menu.getByRole('menuitem', { name: 'Run pipeline…' })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
    await expect(menu.getByRole('menuitem', { name: 'Pipeline runs…' })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
  }
}

export const WorkspaceBadge: Story = {
  args: { surface: 'badge' },
  async play({ canvas, userEvent }) {
    const badge = canvas.getByRole('button', { name: 'Pipeline' })
    await expect(badge).toBeVisible()
    await userEvent.click(badge)
    await expect(await canvas.findByTitle('Pipelines')).toBeVisible()
  }
}

export const SettingsContribution: Story = {
  args: { surface: 'settings' },
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Pipelines' }))
    await expect(await canvas.findByTitle('Pipelines')).toBeVisible()
  }
}

function liveDialog(canvasElement: HTMLElement) {
  const body = within(canvasElement.ownerDocument.body)
  return () => within(body.getByRole('dialog'))
}

export const LiveRuns: Story = {
  args: { surface: 'list' },
  async play({ canvasElement, globals }) {
    const dialog = liveDialog(canvasElement)
    await waitFor(() =>
      expect(dialog().getByRole('heading', { name: 'Pipeline runs' })).toBeVisible()
    )
    if (globalsState('list', storyEnvironment(globals)) === 'list') {
      await waitFor(() =>
        expect(dialog().getByRole('button', { name: new RegExp(pipelineName) })).toBeVisible()
      )
    }
  }
}

export const LiveRunDetail: Story = {
  args: { surface: 'list' },
  async play({ canvasElement, userEvent, globals }) {
    const dialog = liveDialog(canvasElement)
    await waitFor(() =>
      expect(dialog().getByRole('heading', { name: 'Pipeline runs' })).toBeVisible()
    )
    if (globalsState('list', storyEnvironment(globals)) !== 'list') {
      return
    }
    await userEvent.click(await dialog().findByRole('button', { name: new RegExp(pipelineName) }))
    await waitFor(() => expect(dialog().getByRole('heading', { name: pipelineName })).toBeVisible())
    const back = dialog().getByRole('button', { name: 'All runs' })
    await expect(back).toBeVisible()
    await userEvent.click(back)
    const run = await dialog().findByRole('button', { name: new RegExp(pipelineName) })
    await expect(run).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(dialog().getByRole('heading', { name: pipelineName })).toBeVisible())
  }
}

function liveStatus(screen: LiveState, text: string): Story {
  return {
    args: { surface: screen },
    async play({ canvasElement }) {
      const dialog = liveDialog(canvasElement)
      await waitFor(() => expect(dialog().getByText(text)).toBeVisible())
    }
  }
}

export const EmptyLiveRuns: Story = liveStatus('empty', 'No runs in this project yet.')
export const WaitingForLiveRuns: Story = liveStatus('waiting', 'Waiting for the computer…')
export const LiveRunsNotShared: Story = liveStatus(
  'not-shared',
  'The computer isn’t sharing this project’s runs with your device. Turn on Pipelines and Run History there, and allow this device to use Run History.'
)
export const StaleLiveRuns: Story = liveStatus('stale', 'This may be out of date.')
export const UnsupportedLiveRunsHost: Story = liveStatus(
  'unsupported',
  'Update Quirky on the computer to follow its runs here.'
)

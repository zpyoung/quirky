import type { ChatEvent, ChatValues, ChatView } from '../../../shared/plugins/chat-workflow'
import { buildPluginPanelShellHtml } from '../../../shared/plugins/plugin-panel-shell'
import { isPanelBlock, panelGroups } from '../../../shared/plugins/workflow-panel'
import { remoteRpcResultExceedsContentBudget } from '../../../shared/remote-rpc-content-budget'
import type { WorkflowSnapshot } from '../../../shared/rpc-contract/agent-session-workflow-params'
import type { ChatRouteBinding } from '../../plugins/plugin-chat-registry'
import type { ChatBinding, ChatPorts, ChatRequest } from './chat-engine'
import type { ChatRecord, ChatRecords } from './chat-records'

export const MAX_WORKFLOW_EVENT_BYTES = 524288

type ViewPorts = Pick<ChatPorts, 'registry' | 'context' | 'check'>

export function hasWorkflowPanel({ plugin, route }: ChatRouteBinding) {
  return plugin.manifest.workflowPanels?.some(({ workflowId }) => workflowId === route.workflow.id)
}

export function matchesWorkflowScope(
  record: ChatRecord,
  context: ChatBinding,
  binding: ChatRouteBinding
) {
  return (
    record.project === context.project &&
    record.workspaceId === context.workspaceId &&
    record.pluginKey === binding.route.pluginKey &&
    record.workflowId === binding.route.workflow.id &&
    record.source === binding.source &&
    record.schemaVersion === binding.route.workflow.schemaVersion
  )
}

function resolveRecord(record: ChatRecord, context: ChatBinding, ports: ViewPorts) {
  const binding = ports.registry().resolve(record.pluginKey, record.workflowId, context.project)
  if (!matchesWorkflowScope(record, context, binding)) {
    throw new Error('scope_denied')
  }
  return binding
}

export async function readWorkflowRecord(records: ChatRecords, ports: ViewPorts, session: string) {
  const record = await records.read(session)
  if (!record) {
    return null
  }
  const { route } = resolveRecord(record, await ports.context(session), ports)
  return { record, route }
}

export async function readWorkflowSnapshot(
  records: ChatRecords,
  ports: ViewPorts,
  sessionId: string,
  includePanel: boolean,
  maxSnapshotBytes?: number
): Promise<WorkflowSnapshot | null> {
  return records.run(sessionId, async () => {
    const record = await records.read(sessionId)
    if (!record) {
      return null
    }
    const base = {
      instanceId: record.id,
      revision: record.revision,
      active: record.policy !== 'finished'
    }
    try {
      const context = await ports.context(sessionId)
      ports.check(sessionId, context)
      const binding = resolveRecord(record, context, ports)
      const { route, plugin } = binding
      const snapshot: WorkflowSnapshot = {
        ...base,
        suspended: false,
        route,
        view: record.view,
        draft: record.draft,
        paused: record.policy === 'paused',
        pendingOperation: record.receipts.find((r) => r.state !== 'complete')?.id
      }
      if (includePanel && base.active && hasWorkflowPanel(binding)) {
        const { generation, revision } = route
        const { rootDir } = plugin
        const html = await ports
          .registry()
          .readPanel(plugin, record.workflowId)
          .catch(() => null)
        ports.check(sessionId, context)
        const latest = resolveRecord(record, context, ports)
        if (
          latest.route.generation !== generation ||
          latest.route.revision !== revision ||
          latest.plugin.rootDir !== rootDir ||
          !hasWorkflowPanel(latest)
        ) {
          throw new Error('stale_generation')
        }
        if (html !== null && (maxSnapshotBytes === undefined || html.length <= maxSnapshotBytes)) {
          snapshot.panel = { html: buildPluginPanelShellHtml(html, 'workflow') }
          if (
            maxSnapshotBytes !== undefined &&
            remoteRpcResultExceedsContentBudget(snapshot, maxSnapshotBytes)
          ) {
            delete snapshot.panel
          }
        }
      }
      return snapshot
    } catch {
      return { ...base, suspended: true }
    }
  })
}

export function admitPanelEvent(
  record: ChatRecord | null,
  event: ChatEvent,
  request: ChatRequest,
  context: ChatBinding,
  binding: ChatRouteBinding
) {
  if ((event.kind !== 'action' && event.kind !== 'draft') || request.confirmed) {
    throw new Error('scope_denied')
  }
  if (
    !record ||
    record.policy !== 'restricted' ||
    record.id !== request.instanceId ||
    record.revision !== request.expectedRevision ||
    record.view.stepId !== request.stepId
  ) {
    throw new Error('stale_step')
  }
  if (!matchesWorkflowScope(record, context, binding)) {
    throw new Error('scope_denied')
  }

  const { view } = record
  const fieldIds = Object.keys(event.values)
  const surfaces = [view.blocks, view.rail]
  if (event.kind === 'draft') {
    if (
      fieldIds.some(
        (id) =>
          !surfaces.some((blocks) =>
            blocks?.some(
              (block) => block.fields?.some((field) => field.id === id) && isPanelBlock(block)
            )
          )
      )
    ) {
      throw new Error('Unknown workflow panel field')
    }
    return event
  }

  const { id: actionId } = event
  const actionGroup = (blocks: ChatView['blocks']) =>
    panelGroups(blocks).find(
      ({ panel, blocks: group }) =>
        panel && group.some((block) => block.actions?.some(({ id }) => id === actionId))
    )
  const group = actionGroup(view.blocks) ?? (view.rail && actionGroup(view.rail))
  if (!group) {
    throw new Error('Unknown workflow panel action')
  }
  if (
    fieldIds.some(
      (id) => !group.blocks.some((block) => block.fields?.some((field) => field.id === id))
    )
  ) {
    throw new Error('Unknown workflow panel field')
  }

  // Panel values are deltas, but the worker receives the complete form, including native fields.
  const values: ChatValues = {}
  for (const blocks of surfaces) {
    for (const block of blocks ?? []) {
      for (const field of block.fields ?? []) {
        const value = Object.hasOwn(record.draft, field.id) ? record.draft[field.id] : field.initial
        if (value !== undefined) {
          values[field.id] = value
        }
      }
    }
  }
  const action = { ...event, values: Object.assign(values, event.values) }
  if (Buffer.byteLength(JSON.stringify(action)) > MAX_WORKFLOW_EVENT_BYTES) {
    throw new Error('scope_denied')
  }
  return action
}

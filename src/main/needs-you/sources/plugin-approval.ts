import {
  holdKeyOf,
  parseHoldKey,
  PLUGIN_APPROVAL_SOURCE_KIND,
  type ParsedHoldKey
} from '../../../shared/avatar/avatar-hold-keys'
import {
  AVATAR_ORIGINAL_TEXT_MAX,
  INBOX_ITEM_TITLE_MAX,
  type InboxItemInput,
  type InboxItemOrigin
} from '../../../shared/avatar/avatar-types'
import type { OwnerApprovalSubmitParams } from '../../../shared/plugins/owner-approvals'
import { AVATAR_LOCAL_HOST_ID } from '../../avatar/avatar-rpc-port'
import { getActiveNotificationDeliveryService } from '../../notifications/notification-delivery-service'
import type {
  PluginOwnerApprovalBroker,
  OwnerApprovalsPort
} from '../../plugins/plugin-owner-approvals'
import type { PluginService } from '../../plugins/plugin-service'
import type { RuntimeConstructionServices } from '../../runtime/construction/runtime-construction-services'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import { getNeedsYouLedger, type NeedsYouLedger } from '../needs-you-ledger'

type PluginApprovalKey = Extract<ParsedHoldKey, { kind: 'plugin-approval' }>

type PluginApprovalRuntime = RuntimeConstructionServices &
  Pick<QuirkyRuntimeService, 'dispatchMobileNotification' | 'listProjects' | 'listFolderWorkspaces'>

export type PluginApprovalOwners = Pick<
  PluginService,
  'onChanged' | 'findValidPlugin' | 'activationState' | 'getDiscovered'
>

const brokers = new WeakMap<RuntimeConstructionServices, PluginOwnerApprovalBroker>()
const pluginNames = new WeakMap<PluginOwnerApprovalBroker, (pluginKey: string) => string | null>()

/** The broker `needsYou.answer` resolves against on this runtime. */
export function pluginApprovalBrokerFor(
  runtime: RuntimeConstructionServices
): PluginOwnerApprovalBroker | null {
  return brokers.get(runtime) ?? null
}

function pluginApprovalKeyOf(holdKey: string): PluginApprovalKey | null {
  const key = parseHoldKey(holdKey)
  return key?.kind === 'plugin-approval' ? key : null
}

/**
 * Ends approvals and updates whose hold key this build cannot read, left by a source that no
 * longer exists. Nothing could ever answer them, so they must not stay counted as waiting.
 */
function endUnreadableItems(ledger: NeedsYouLedger): void {
  for (const item of ledger.snapshot()) {
    if (
      (item.kind === 'approval' || item.kind === 'agent-finished') &&
      parseHoldKey(item.holdKey) === null
    ) {
      ledger.resolve(item.holdKey, { by: 'source', reason: 'source-gone', at: Date.now() })
    }
  }
}

/** Lets `needsYou.answer` reach the broker. Call once the Needs you ledger exists. */
export function bindNeedsYouPluginApprovals(
  runtime: RuntimeConstructionServices,
  broker: PluginOwnerApprovalBroker
): void {
  brokers.set(runtime, broker)
  const ledger = getNeedsYouLedger()
  if (ledger) {
    endUnreadableItems(ledger)
  }
}

/**
 * Names each item's plugin, and ends the open items of a plugin that is disabled, revoked or
 * uninstalled. Subscribe before the plugin service initializes. Returns the unsubscribe.
 */
export function followPluginApprovalOwners(
  broker: PluginOwnerApprovalBroker,
  plugins: PluginApprovalOwners
): () => void {
  pluginNames.set(broker, (pluginKey) => plugins.findValidPlugin(pluginKey)?.manifest.name ?? null)
  const sweep = (): void => {
    const ledger = getNeedsYouLedger()
    const open = (ledger?.snapshot() ?? []).flatMap(
      (item) => pluginApprovalKeyOf(item.holdKey)?.pluginKey ?? []
    )
    for (const pluginKey of new Set([...open, ...broker.pendingPluginKeys()])) {
      const plugin = plugins.findValidPlugin(pluginKey)
      if (plugin && plugins.activationState(plugin) === 'approved') {
        continue
      }
      broker.expirePlugin(pluginKey)
      ledger?.resolveWhere((holdKey) => pluginApprovalKeyOf(holdKey)?.pluginKey === pluginKey, {
        by: 'source',
        reason: 'source-gone',
        at: Date.now()
      })
    }
  }
  // an empty list before discovery would read as every plugin uninstalled
  if (plugins.getDiscovered().length > 0) {
    sweep()
  }
  return plugins.onChanged(sweep)
}

function projectLabelOf(runtime: PluginApprovalRuntime, projectKey: string): string | null {
  const id = projectKey.slice(projectKey.indexOf(':') + 1)
  try {
    return projectKey.startsWith('folder:')
      ? (runtime.listFolderWorkspaces().find((folder) => folder.id === id)?.name ?? null)
      : (runtime.listProjects().find((project) => project.id === id)?.displayName ?? null)
  } catch {
    // a label is presentation: an item without one still shows
    return null
  }
}

function originOf(pluginName: string, projectLabel: string | null): InboxItemOrigin {
  return {
    projectLabel,
    workspaceLabel: pluginName,
    workspaceKind: null,
    worktreeId: null,
    paneKey: null,
    workstreamId: null,
    workstreamLabel: null,
    loopLabel: null,
    agentLabel: null
  }
}

function itemOf(
  holdKey: string,
  params: OwnerApprovalSubmitParams,
  origin: InboxItemOrigin
): InboxItemInput {
  const question = params.question.trim()
  const [firstLine = question, ...rest] = question.split('\n')
  const context = firstLine.length > INBOX_ITEM_TITLE_MAX ? question : rest.join('\n').trim()
  const options = params.options ?? []
  // every client version derives approve-reject from `approval` and sends exactly these two ids;
  // `reopened` is the existing kind all of them answer with the item's own options or free text
  const isApproveReject =
    options.length === 2 &&
    options.some((option) => option.id === 'approve') &&
    options.some((option) => option.id === 'reject')
  const shared = {
    source: { kind: PLUGIN_APPROVAL_SOURCE_KIND, id: holdKey },
    originalText: question.slice(0, AVATAR_ORIGINAL_TEXT_MAX),
    holdKey,
    directNotice: null,
    origin,
    title: firstLine.slice(0, INBOX_ITEM_TITLE_MAX),
    ...(context === '' ? {} : { context })
  }
  if (params.informational) {
    return {
      ...shared,
      kind: 'agent-finished',
      floor: null,
      blocked: false,
      informational: true
    }
  }
  return {
    ...shared,
    kind: isApproveReject ? 'approval' : 'reopened',
    floor: params.floor ?? null,
    blocked: true,
    informational: false,
    answerOptions: options.map(({ id, label }) => ({ id, label }))
  }
}

/** Announces a new wait through the desktop's delivery service, else straight to paired phones. */
function alert(
  runtime: PluginApprovalRuntime,
  item: { id: string },
  input: InboxItemInput,
  pluginName: string
): void {
  const title = input.title ?? pluginName
  const request = { title, body: pluginName, attentionKey: input.holdKey }
  const warn = (error: unknown): void => console.warn('[plugin-approval] could not alert', error)
  try {
    const service = getActiveNotificationDeliveryService()
    if (service) {
      void Promise.resolve(
        service.dispatch({ source: 'needs-you', holdKey: input.holdKey, ...request })
      ).catch(warn)
      return
    }
    runtime.dispatchMobileNotification({
      type: 'notification',
      emittedAt: Date.now(),
      source: 'plugin',
      needsYouItemId: item.id,
      ...request
    })
  } catch (error) {
    warn(error)
  }
}

function requireLedger(): NeedsYouLedger {
  const ledger = getNeedsYouLedger()
  if (!ledger) {
    throw new Error('owner_approvals_unavailable')
  }
  return ledger
}

/**
 * Shows what a plugin asks its owner in Needs you. A resubmission of an item still open, as after
 * a host restart, updates it without alerting again.
 */
export function pluginApprovalAttention(
  runtime: PluginApprovalRuntime,
  broker: PluginOwnerApprovalBroker
): OwnerApprovalsPort {
  const holdKeyFor = (pluginKey: string, projectKey: string, correlationId: string): string =>
    holdKeyOf({
      kind: 'plugin-approval',
      hostId: AVATAR_LOCAL_HOST_ID,
      pluginKey,
      projectKey,
      correlationId
    })
  return {
    onSubmit: (pluginKey, _approvalId, params) => {
      const ledger = requireLedger()
      const holdKey = holdKeyFor(pluginKey, params.projectKey, params.correlationId)
      const pluginName = pluginNames.get(broker)?.(pluginKey) ?? pluginKey
      const input = itemOf(
        holdKey,
        params,
        originOf(pluginName, projectLabelOf(runtime, params.projectKey))
      )
      const open = ledger.openItemForHoldKey(holdKey)
      const same = open?.kind === input.kind && open.floor === input.floor
      // an update in place keeps the old kind and floor, so a changed question starts a new item
      if (open && !same) {
        ledger.resolve(holdKey, { by: 'source', reason: 'withdrawn', at: Date.now() })
      }
      ledger.record(input)
      const recorded = ledger.openItemForHoldKey(holdKey)
      if (!recorded) {
        throw new Error('owner_approvals_unavailable')
      }
      if (!same && !params.informational) {
        alert(runtime, recorded, input, pluginName)
      }
    },
    onWithdraw: (pluginKey, _approvalId, correlationId, projectKey) => {
      const ledger = requireLedger()
      const holdKey = holdKeyFor(pluginKey, projectKey, correlationId)
      const wasOpen = ledger.openItemForHoldKey(holdKey) !== null
      ledger.resolve(holdKey, { by: 'source', reason: 'withdrawn', at: Date.now() })
      return wasOpen
    }
  }
}

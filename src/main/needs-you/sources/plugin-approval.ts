import {
  holdKeyOf,
  parseHoldKey,
  PLUGIN_APPROVAL_SOURCE_KIND,
  PLUGIN_CHOICE_SOURCE_KIND,
  PLUGIN_CONSENT_SOURCE_KIND,
  type ParsedHoldKey
} from '../../../shared/avatar/avatar-hold-keys'
import {
  INBOX_ITEM_TITLE_MAX,
  type InboxItemInput,
  type InboxItemOrigin
} from '../../../shared/avatar/avatar-types'
import type { OwnerApprovalSubmitParams } from '../../../shared/plugins/owner-approvals'
import { needsReconsent } from '../../../shared/plugins/plugin-consent-state'
import { AVATAR_LOCAL_HOST_ID } from '../../avatar/avatar-rpc-port'
import { getActiveNotificationDeliveryService } from '../../notifications/notification-delivery-service'
import {
  pluginActivationState,
  snapshotPluginConsentLists
} from '../../plugins/plugin-activation-policy'
import {
  approveRejectSlots,
  type OwnerApprovalsPort,
  type PluginOwnerApprovalBroker
} from '../../plugins/plugin-owner-approvals'
import { isInvalidDiscoveredPlugin } from '../../plugins/plugin-discovery'
import type { PluginService } from '../../plugins/plugin-service'
import type { RuntimeConstructionServices } from '../../runtime/construction/runtime-construction-services'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import { getNeedsYouLedger, type NeedsYouLedger } from '../needs-you-ledger'
import { keepingOnFailedWrite, restoreOwnerAnswers } from '../owner-answer-delivery'
import { bindPluginApprovalBroker } from '../plugin-approval-brokers'

type PluginApprovalKey = Extract<ParsedHoldKey, { kind: 'plugin-approval' }>

type PluginApprovalRuntime = RuntimeConstructionServices &
  Pick<QuirkyRuntimeService, 'dispatchMobileNotification' | 'listProjects' | 'listFolderWorkspaces'>

export type PluginApprovalOwners = Pick<
  PluginService,
  'onChanged' | 'findValidPlugin' | 'getDiscovered'
> & {
  options: Pick<
    PluginService['options'],
    'isPluginSystemEnabled' | 'getDisabledPlugins' | 'getPluginConsents'
  >
}

const owners = new WeakMap<PluginOwnerApprovalBroker, PluginApprovalOwners>()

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
  bindPluginApprovalBroker(runtime, broker)
  const ledger = getNeedsYouLedger()
  if (ledger) {
    endUnreadableItems(ledger)
    restoreOwnerAnswers(ledger, broker)
  }
}

/**
 * Whether the owner disabled, revoked or uninstalled the plugin. Read from discovery and consent,
 * not from running state, so a reload, a new generation or a quit never ends an item.
 */
function isWithdrawnByOwner(plugins: PluginApprovalOwners, pluginKey: string): boolean {
  const plugin = plugins.findValidPlugin(pluginKey)
  return (
    !plugin ||
    pluginActivationState(
      plugins.options.isPluginSystemEnabled(),
      plugin,
      snapshotPluginConsentLists(plugins.options)
    ) !== 'approved'
  )
}

function revokeIfWithdrawn(broker: PluginOwnerApprovalBroker, pluginKey: string): void {
  const plugins = owners.get(broker)
  if (!plugins || !isWithdrawnByOwner(plugins, pluginKey)) {
    return
  }
  broker.expirePlugin(pluginKey)
  const ledger = getNeedsYouLedger()
  if (!ledger) {
    return
  }
  ledger.resolveWhere(
    (holdKey) =>
      pluginApprovalKeyOf(holdKey)?.pluginKey === pluginKey &&
      ledger.openItemForHoldKey(holdKey)?.source.kind !== PLUGIN_CONSENT_SOURCE_KIND,
    { by: 'source', reason: 'source-gone', at: Date.now() }
  )
}

/**
 * Whether the owner explicitly took away what an accepted answer was for: disabled or uninstalled
 * the plugin, or removed its project. Narrower than `isWithdrawnByOwner`, which also covers a
 * pending re-consent and the plugin system being off, when the answer must wait.
 */
function isAnswerRevoked(
  plugins: PluginApprovalOwners,
  pluginKey: string,
  projectKey: string
): boolean {
  if (plugins.options.getDisabledPlugins().includes(pluginKey)) {
    return true
  }
  const plugin = plugins.findValidPlugin(pluginKey)
  if (!plugin) {
    const discovered = plugins.getDiscovered()
    const own = discovered.filter((found) => found.pluginKey === pluginKey)
    if (
      own.some(
        (found) => isInvalidDiscoveredPlugin(found) && found.needsProjectGrants !== undefined
      )
    ) {
      return true
    }
    // a development build is consented under another key, and a broken one may not name itself
    return (
      own.length === 0 &&
      !(pluginKey in plugins.options.getPluginConsents()) &&
      !discovered.some((found) => found.isDev && found.pluginKey === undefined)
    )
  }
  return (
    pluginActivationState(
      plugins.options.isPluginSystemEnabled(),
      plugin,
      snapshotPluginConsentLists(plugins.options)
    ) === 'approved' && !plugin.projectScopes?.includes(projectKey)
  )
}

/**
 * Names each item's plugin, and ends the open items of a plugin that is disabled, revoked or
 * uninstalled. Subscribe before the plugin service initializes. Returns the unsubscribe.
 */
export function followPluginApprovalOwners(
  broker: PluginOwnerApprovalBroker,
  plugins: PluginApprovalOwners
): () => void {
  owners.set(broker, plugins)
  const sweep = (): void => {
    const open = (getNeedsYouLedger()?.snapshot() ?? []).flatMap(
      (item) => pluginApprovalKeyOf(item.holdKey)?.pluginKey ?? []
    )
    for (const pluginKey of new Set([...open, ...broker.pendingPluginKeys()])) {
      revokeIfWithdrawn(broker, pluginKey)
    }
    for (const { pluginKey, projectKey } of broker.unconfirmedAnswerSubjects()) {
      if (isAnswerRevoked(plugins, pluginKey, projectKey)) {
        keepingOnFailedWrite(null, () => broker.expireAnswers(pluginKey, projectKey))
      }
    }
  }
  // an empty list before discovery would read as every plugin uninstalled
  if (plugins.getDiscovered().length > 0) {
    sweep()
  }
  return plugins.onChanged(sweep)
}

/** Keeps changed approvals visible even though the plugin cannot run to ask for them itself. */
export function followPluginConsentReviews(
  runtime: Pick<PluginApprovalRuntime, 'dispatchMobileNotification'>,
  plugins: PluginApprovalOwners
): () => void {
  const sweep = (): void => {
    const ledger = getNeedsYouLedger()
    if (!ledger) {
      return
    }
    const lists = snapshotPluginConsentLists(plugins.options)
    const reviews = new Map<string, InboxItemInput>()
    for (const plugin of plugins.getDiscovered()) {
      if (
        isInvalidDiscoveredPlugin(plugin) ||
        pluginActivationState(plugins.options.isPluginSystemEnabled(), plugin, lists) !==
          'pending' ||
        !needsReconsent(plugin.grantKey ?? plugin.pluginKey, plugin.consentFingerprint, lists)
      ) {
        continue
      }
      const name = plugin.manifest.name
      const holdKey = holdKeyOf({
        kind: 'plugin-approval',
        hostId: AVATAR_LOCAL_HOST_ID,
        pluginKey: plugin.pluginKey,
        // host consent cannot collide with a plugin's project: or folder: approvals
        projectKey: 'host',
        correlationId: `consent:${plugin.consentFingerprint}`
      })
      const title = `${name} is paused until you review its update`
      const context =
        'Its access or content changed since your last approval. Open Plugins on this host to review the changes and enable it again, or keep it disabled.'
      reviews.set(holdKey, {
        kind: 'approval',
        source: { kind: PLUGIN_CONSENT_SOURCE_KIND, id: plugin.pluginKey },
        holdKey,
        title,
        context,
        originalText: `${title}\n${context}`,
        floor: 'approval',
        blocked: true,
        informational: false,
        directNotice: null,
        origin: originOf(name, null)
      })
    }
    for (const item of ledger.snapshot()) {
      if (item.source.kind === PLUGIN_CONSENT_SOURCE_KIND && !reviews.has(item.holdKey)) {
        ledger.resolve(item.holdKey, { by: 'source', reason: 'withdrawn', at: Date.now() })
      }
    }
    for (const [holdKey, input] of reviews) {
      if (ledger.openItemForHoldKey(holdKey)) {
        continue
      }
      const delivery = ledger.record(input)
      const item = ledger.openItemForHoldKey(holdKey)
      if (item && delivery !== 'held') {
        alert(runtime, item, input, input.origin?.workspaceLabel ?? input.source.id)
      }
    }
  }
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
  pluginKey: string,
  holdKey: string,
  params: OwnerApprovalSubmitParams,
  origin: InboxItemOrigin
): InboxItemInput {
  const question = params.question.trim()
  const [firstLine = question, ...rest] = question.split('\n')
  const context = firstLine.length > INBOX_ITEM_TITLE_MAX ? question : rest.join('\n').trim()
  const options = params.options ?? []
  const slots = approveRejectSlots(options)
  const isApproveReject = slots?.[0].id === 'approve' && slots[1].id === 'reject'
  // two options carry the ids released phones send, under the plugin's own labels
  const answerOptions = slots
    ? [
        { id: 'approve', label: slots[0].label },
        { id: 'reject', label: slots[1].label }
      ]
    : options.map(({ id, label }) => ({ id, label }))
  const shared = {
    source: {
      kind: isApproveReject ? PLUGIN_APPROVAL_SOURCE_KIND : PLUGIN_CHOICE_SOURCE_KIND,
      id: holdKey
    },
    originalText: question,
    holdKey,
    directNotice: null,
    origin,
    title: firstLine.slice(0, INBOX_ITEM_TITLE_MAX),
    ...(context === '' ? {} : { context })
  }
  if (params.informational) {
    return {
      ...shared,
      ...(params.occurredAt === undefined ? {} : { occurredAt: params.occurredAt }),
      kind: 'agent-finished',
      floor: null,
      blocked: false,
      informational: true
    }
  }
  const workstreamDecision = pluginKey === 'quirky.workstreams'
  return {
    ...shared,
    kind: workstreamDecision ? 'workstream-decision' : 'approval',
    floor: params.floor ?? null,
    blocked: true,
    informational: false,
    answerOptions,
    directNotice: workstreamDecision
      ? {
          channel: 'delivery-service',
          request: {
            source: 'needs-you',
            title: shared.title,
            body: origin.workspaceLabel ?? pluginKey,
            attentionKey: holdKey
          }
        }
      : null
  }
}

function sameOptions(
  before: InboxItemInput['answerOptions'],
  after: InboxItemInput['answerOptions']
): boolean {
  const labelled = (options: InboxItemInput['answerOptions']): string =>
    JSON.stringify((options ?? []).map(({ id, label }) => [id, label]))
  return labelled(before) === labelled(after)
}

/** Announces a new wait through the desktop's delivery service, else straight to paired phones. */
function alert(
  runtime: Pick<PluginApprovalRuntime, 'dispatchMobileNotification'>,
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
 * a host restart, updates it without alerting again. `revokePlugin` ends a plugin's items only if
 * the owner withdrew it, so it is safe to call whenever its run stops.
 */
export function pluginApprovalAttention(
  runtime: PluginApprovalRuntime,
  broker: PluginOwnerApprovalBroker
): OwnerApprovalsPort & { revokePlugin(pluginKey: string): void } {
  const holdKeyFor = (pluginKey: string, projectKey: string, correlationId: string): string =>
    holdKeyOf({
      kind: 'plugin-approval',
      hostId: AVATAR_LOCAL_HOST_ID,
      pluginKey,
      projectKey,
      correlationId
    })
  return {
    revokePlugin: (pluginKey) => revokeIfWithdrawn(broker, pluginKey),
    onSubmit: (pluginKey, _approvalId, params) => {
      const ledger = requireLedger()
      const holdKey = holdKeyFor(pluginKey, params.projectKey, params.correlationId)
      const pluginName = owners.get(broker)?.findValidPlugin(pluginKey)?.manifest.name ?? pluginKey
      const input = itemOf(
        pluginKey,
        holdKey,
        params,
        originOf(pluginName, projectLabelOf(runtime, params.projectKey))
      )
      const open = ledger.openItemForHoldKey(holdKey)
      const same =
        open?.kind === input.kind &&
        open.source.kind === input.source.kind &&
        open.floor === input.floor &&
        sameOptions(open.answerOptions, input.answerOptions)
      // a phone still showing the old options must not answer the new ones, so they get a new item
      if (open && !same) {
        ledger.resolve(holdKey, { by: 'source', reason: 'withdrawn', at: Date.now() })
      }
      const delivery = ledger.record(input)
      const recorded = ledger.openItemForHoldKey(holdKey)
      if (!recorded) {
        throw new Error('owner_approvals_unavailable')
      }
      if (!same && !params.informational && delivery !== 'held') {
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

import { isPluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import { switchItemAgentLabel } from '../../../src/shared/agent-session-switch-item'
import type { AgentSessionAgentAvailability } from '../../../src/shared/agent-session-agent-availability'
import {
  AGENT_SESSION_SWITCH_HARNESS_METHOD,
  AgentSessionSwitchHarnessResult,
  type AgentSessionSwitchHarnessParams
} from '../../../src/shared/rpc-contract/structured-agent-session-switch-params'
import { structuredAgentSessionPayloadFingerprint } from '../../../src/shared/structured-agent-session-mutation'
import type { RpcClient } from '../transport/rpc-client'
import { isRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import { translate } from '../i18n/mobile-i18n'
import { mobilePluginAgentName } from './mobile-host-agent-directory'
import type { StructuredAgentSessionHostSupport } from './mobile-structured-agent-session-host-support'
import { callAgentSession } from './mobile-structured-agent-session-rpc'
import { structuredSessionOperationId } from './structured-session-operation-id'

/** The sheet's page for choosing a harness; model pages are keyed by their descriptor id. */
export const MOBILE_HARNESS_PAGE = 'harness'

const SWITCH_TIMEOUT_MS = 60_000

export type MobileHarnessSwitchOffer = 'pending' | 'available' | 'older-host'

/**
 * Whether the host can switch a chat's harness. `pending` until the capability probe answers, so
 * the older-host note never flashes at a host that is merely slow to say.
 */
export function mobileHarnessSwitchOffer(
  hostSupport: Pick<StructuredAgentSessionHostSupport, 'switchHarness'> | null
): MobileHarnessSwitchOffer {
  if (hostSupport === null) {
    return 'pending'
  }
  return hostSupport.switchHarness === true ? 'available' : 'older-host'
}

export function mobileHarnessOlderHostNote(hostName: string): string {
  return `Update Quirky on ${hostName} to switch engine in this chat`
}

export function mobileHarnessSheetTitle(hostName: string): string {
  return `Switch engine on ${hostName}`
}

export function mobileHarnessLabel(agent: string, agentHostId?: string | null): string {
  return mobilePluginAgentName(agent, agentHostId) ?? switchItemAgentLabel(agent)
}

/** One harness the host lists, with what the sheet needs to preselect its model. */
export type MobileHarnessRosterEntry = {
  agent: string
  /** The host's name for a plugin's agent. */
  displayName?: string
  availability: AgentSessionAgentAvailability | null
  /** The model its listing marks as default, when the host has one. */
  defaultModelLabel: string | null
  /** The model this chat last used on it, when known. */
  lastUsedModelLabel: string | null
  /** Switched off in the host's Chat engines setting, so it is not offered as a switch target. */
  switchedOffInChat?: boolean
}

export type MobileHarnessRosterState =
  | { status: 'loading' }
  | { status: 'ready'; entries: readonly MobileHarnessRosterEntry[] }
  | { status: 'failed' }

export type MobileHarnessRow = {
  agent: string
  label: string
  current: boolean
  fromPlugin?: true
  /** The preselected model, or "Current" on the chat's own harness. */
  detail: string | null
  disabledReason: string | null
}

function unavailableReason(
  availability: AgentSessionAgentAvailability | null,
  hostName: string
): string | null {
  if (availability?.state !== 'refused') {
    return null
  }
  const { detail } = availability
  switch (detail?.kind) {
    case 'version-unsupported':
      return translate('session.pluginAgent.row.version', "Version {{found}} isn't supported", {
        found: detail.found ?? ''
      })
    case 'approval-needed':
      return translate('session.pluginAgent.row.approvalNeeded', 'Needs approval on {{host}}', {
        host: hostName
      })
    case 'plugin-off':
      return translate('session.pluginAgent.row.pluginOff', 'Plugin is off on {{host}}', {
        host: hostName
      })
    case 'program-missing':
      return `Not installed on ${hostName}`
  }
  switch (availability.reason) {
    case 'not-installed':
      return `Not installed on ${hostName}`
    case 'signed-out':
    case 'not-signed-in':
      return 'Signed out, sign in in Accounts'
    default:
      return `Unavailable on ${hostName}`
  }
}

/** The harness rows in the host's order; the current one is marked and never disabled or hidden. */
export function mobileHarnessRows(args: {
  hostName: string
  currentAgent: string
  entries: readonly MobileHarnessRosterEntry[]
  agentHostId?: string | null
}): MobileHarnessRow[] {
  const offered = args.entries.filter(
    (entry) => entry.agent === args.currentAgent || entry.switchedOffInChat !== true
  )
  return offered.map((entry) => {
    const current = entry.agent === args.currentAgent
    const modelDetail = entry.lastUsedModelLabel
      ? `${entry.lastUsedModelLabel} · last used`
      : entry.defaultModelLabel
    return {
      agent: entry.agent,
      label: entry.displayName ?? mobileHarnessLabel(entry.agent, args.agentHostId),
      current,
      ...(isPluginAgentId(entry.agent) ? { fromPlugin: true as const } : {}),
      detail: current ? 'Current' : modelDetail,
      disabledReason: current ? null : unavailableReason(entry.availability, args.hostName)
    }
  })
}

export type MobileHarnessSwitchMode = 'plain' | 'stop-and-switch'

/** A plain pick never interrupts; "Stop and switch" settles what runs and carries prompts over. */
export function mobileHarnessSwitchFlags(
  mode: MobileHarnessSwitchMode
): Pick<AgentSessionSwitchHarnessParams, 'interrupt' | 'carryPrompts'> {
  return mode === 'plain'
    ? { interrupt: 'none', carryPrompts: false }
    : { interrupt: 'stop-turn-and-background', carryPrompts: true }
}

export type MobileHarnessSwitchOutcome =
  | { status: 'switched' }
  | { status: 'busy'; title: string; message: string }
  | { status: 'refused'; message: string }
  | { status: 'failed'; message: string }

type Settlement = {
  fromLabel: string
  toLabel: string
  hostName: string
  /** The server a relayed chat runs on; null while it has no name, absent when not relayed. */
  relayedHostName?: string | null
}

function agentUnavailableText({ toLabel, hostName, relayedHostName }: Settlement): string {
  const host = relayedHostName === undefined ? hostName : relayedHostName
  return host === null
    ? translate('session.chat.switch.agentUnavailableNoHost', "{{agent}} isn't available.", {
        agent: toLabel
      })
    : `${toLabel} isn't available on ${host}.`
}

function refusalText(
  result: Extract<AgentSessionSwitchHarnessResult, { status: 'refused' }>,
  context: Settlement
): string {
  const { toLabel, hostName } = context
  switch (result.reason) {
    case 'same-agent':
      return `This chat is already on ${toLabel}.`
    case 'agent-unavailable':
      return agentUnavailableText(context)
    case 'not-signed-in':
      return `${toLabel} is signed out. Sign in in Accounts on ${hostName}.`
    case 'not-installed':
      return `${toLabel} isn't installed on ${hostName}.`
    case 'session-not-found':
      return `${hostName} no longer has this chat.`
    case 'unsupported':
      return "This chat can't switch engine."
    case 'rewind-in-progress':
      return 'Finish the rewind before switching engine.'
    case 'start-failed':
      return `Couldn't start ${toLabel}${result.detail ? `: ${result.detail}` : ''}. The chat stays on ${context.fromLabel}.`
  }
}

function busyCopy(
  result: Extract<AgentSessionSwitchHarnessResult, { status: 'busy' }>,
  context: Settlement
): { title: string; message: string } {
  const { fromLabel, toLabel } = context
  const lines: string[] = []
  if (result.turnRunning) {
    lines.push(
      `Stop this turn and switch to ${toLabel}? What ${fromLabel} has written so far stays.`
    )
  }
  if (result.background.length > 0) {
    lines.push(
      `Switching stops what ${fromLabel} is running:\n${result.background
        .map((task) => `${task.kind}: ${task.label}`)
        .join('\n')}`
    )
  }
  if (result.pendingPrompts.length > 0) {
    lines.push(
      `Switching cancels ${fromLabel}'s request. ${toLabel} gets it as an open item and asks again.`
    )
  }
  const title = result.turnRunning
    ? `${fromLabel} is still working`
    : result.background.length > 0
      ? 'Background work will stop'
      : `${fromLabel} is waiting on you`
  return { title, message: lines.join('\n\n') }
}

/** Reads the host's answer as the sheet acts on it; a reply this build cannot read is a failure. */
export function settleMobileHarnessSwitchResult(
  raw: unknown,
  context: Settlement
): MobileHarnessSwitchOutcome {
  const parsed = AgentSessionSwitchHarnessResult.safeParse(raw)
  if (!parsed.success) {
    return { status: 'failed', message: "Couldn't switch engine." }
  }
  const result = parsed.data
  switch (result.status) {
    case 'switched':
      return { status: 'switched' }
    case 'busy':
      return { status: 'busy', ...busyCopy(result, context) }
    case 'refused':
      return { status: 'refused', message: refusalText(result, context) }
  }
}

/**
 * Asks the host to move the chat to `agent`. Every call is its own operation: a "Stop and switch"
 * after a busy answer is a different request, not a replay of the first.
 */
export async function requestMobileHarnessSwitch(args: {
  client: RpcClient | null
  sessionId: string | null
  fence: number | null
  agent: string
  /** Null when the chat's own harness is not known yet; the copy then names no source. */
  currentAgent: string | null
  hostName: string
  relayedHostName?: string | null
  agentHostId?: string | null
  mode: MobileHarnessSwitchMode
}): Promise<MobileHarnessSwitchOutcome> {
  const { client, sessionId, fence, agent } = args
  if (!client || !sessionId || fence === null) {
    return { status: 'failed', message: "Couldn't switch engine. The chat isn't ready." }
  }
  const context: Settlement = {
    fromLabel: args.currentAgent
      ? mobileHarnessLabel(args.currentAgent, args.agentHostId)
      : 'This chat',
    toLabel: mobileHarnessLabel(agent, args.agentHostId),
    hostName: args.hostName,
    relayedHostName: args.relayedHostName
  }
  const fields = { agent, ...mobileHarnessSwitchFlags(args.mode) }
  try {
    const raw = await callAgentSession<unknown>(
      client,
      AGENT_SESSION_SWITCH_HARNESS_METHOD,
      {
        envelope: {
          sessionId,
          clientOperationId: structuredSessionOperationId(),
          expectedRuntimeFence: fence,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: AGENT_SESSION_SWITCH_HARNESS_METHOD,
            sessionId,
            fields
          })
        },
        ...fields
      },
      SWITCH_TIMEOUT_MS
    )
    return settleMobileHarnessSwitchResult(raw, context)
  } catch (error) {
    // The host may have switched and only the answer was lost, so a retry is not offered as safe.
    return {
      status: 'failed',
      message: isRpcDeliveryUnknown(error)
        ? 'Switch unconfirmed. Check the chat before retrying.'
        : "Couldn't switch engine."
    }
  }
}

/** What the sheet is given: the note for an older host, or the live roster and the switch action. */
export type MobileNativeChatHarnessSwitch =
  | { kind: 'older-host'; hostName: string }
  | {
      kind: 'available'
      hostName: string
      currentAgent: string
      roster: MobileHarnessRosterState
      messageAgent?: string | null
      pickMessageAgent?: (agent: string | null) => void
      /** The harness page opened; the roster loads from here. */
      onOpen: () => void
      switchTo: (
        agent: string,
        mode: MobileHarnessSwitchMode
      ) => Promise<MobileHarnessSwitchOutcome>
    }

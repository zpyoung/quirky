import { formatAgentTypeLabel } from '../../../src/shared/agent-type-label'
import { narrowStructuredLaunchSeedOptions } from '../../../src/shared/native-chat-session-option-defaults'
import {
  reserveMobileAgentLaunch,
  supportsMobileExistingAgentLaunch
} from './mobile-existing-agent-launch'
import { structuredSessionOperationId } from './structured-session-operation-id'
import { hostReadsAgentLaunchSurface } from '../tasks/agent-launch-request'
import type {
  MobileNewTabChatOption,
  MobileNewTabPiBoltOption
} from './mobile-new-tab-agent-options'
import type { NewTabChatLaunch, NewTabChatLaunchAttempt } from './new-tab-agent-host-launch'

export const NEW_CHAT_HOST_UPDATE_MESSAGE = 'Update Quirky on your computer to start a chat here.'
export const NEW_CHAT_NO_ENGINE_MESSAGE = 'No chat engine is installed on this workspace.'
export const NEW_CHAT_SSH_MESSAGE = 'Chats are not available on SSH workspaces.'

/** Whether the paired host takes `agent.launch` with a named surface, which is how a chat starts. */
export function hostStartsChatFromPhone(
  hostCapabilities: readonly string[] | null | undefined
): boolean {
  return (
    supportsMobileExistingAgentLaunch(hostCapabilities) &&
    hostReadsAgentLaunchSurface(hostCapabilities)
  )
}

/** Why the Chat entry can't open the composer, or null when it can. */
export function newChatUnavailableMessage(
  option: MobileNewTabChatOption,
  hostCapabilities: readonly string[] | null | undefined
): string | null {
  if (option.unavailable === 'ssh') {
    return NEW_CHAT_SSH_MESSAGE
  }
  if (option.unavailable === 'no-engine' || option.engine === null) {
    return NEW_CHAT_NO_ENGINE_MESSAGE
  }
  return hostStartsChatFromPhone(hostCapabilities) ? null : NEW_CHAT_HOST_UPDATE_MESSAGE
}

/** The engine and model hint on the Chat entry, e.g. "Claude · opus". */
export function newChatStartHint(option: MobileNewTabChatOption): string | undefined {
  if (option.engine === null) {
    return undefined
  }
  const engine =
    option.pluginAgents?.find((plugin) => plugin.agent === option.engine)?.name ??
    formatAgentTypeLabel(option.engine)
  return option.model ? `${engine} · ${option.model}` : engine
}

/** Why the direct Pi-Bolt entry can't open its composer, or null when it can. A host that
 *  cannot start a chat refuses here, so the tile never falls back to a terminal. */
export function piBoltUnavailableMessage(
  option: MobileNewTabPiBoltOption,
  hostCapabilities: readonly string[] | null | undefined
): string | null {
  if (option.unavailable === 'ssh') {
    return NEW_CHAT_SSH_MESSAGE
  }
  return hostStartsChatFromPhone(hostCapabilities) ? null : NEW_CHAT_HOST_UPDATE_MESSAGE
}

/** The name and saved model hint on the direct Pi-Bolt entry, e.g. "Pi-Bolt · opus". */
export function piBoltStartHint(option: MobileNewTabPiBoltOption): string {
  return option.model ? `${option.label} · ${option.model}` : option.label
}

/** The ids for one submission of a chat on `engine`. */
export function newChatLaunchAttempt(engine: string): NewTabChatLaunchAttempt {
  return {
    operationId: structuredSessionOperationId(),
    reservation: reserveMobileAgentLaunch(engine)
  }
}

/** The attempt an unconfirmed send left behind, and the submission it belongs to. */
export type HeldNewChatAttempt = { key: string; attempt: NewTabChatLaunchAttempt }

/** Names a submission: a send with the same engine, text, model and effort is a retry of it. */
export function newChatSubmissionKey(args: {
  engine: string
  message: string
  model?: string
  effort?: string
}): string {
  return JSON.stringify([args.engine, args.message, args.model ?? null, args.effort ?? null])
}

/** The ids to send under: the held attempt when this is its retry, else a fresh set. */
export function attemptForSubmission(
  held: HeldNewChatAttempt | null,
  key: string,
  engine: string
): NewTabChatLaunchAttempt {
  return held?.key === key ? held.attempt : newChatLaunchAttempt(engine)
}

/** Only the host settles an attempt: a reply either way ends it, while an unknown outcome or a
 *  refusal decided before any request went out keeps it, so the next send replays under its ids. */
export function attemptHeldAfter(
  outcome: string | undefined,
  key: string,
  attempt: NewTabChatLaunchAttempt
): HeldNewChatAttempt | null {
  return outcome === 'unknown' || outcome === 'busy' || outcome === 'unavailable'
    ? { key, attempt }
    : null
}

/** What a send starts: the first message and the model and effort the user picked, if any. */
export function newChatLaunch(args: {
  message: string
  model?: string
  effort?: string
  attempt?: NewTabChatLaunchAttempt
}): NewTabChatLaunch {
  const sessionOptions = narrowStructuredLaunchSeedOptions({
    model: args.model,
    effort: args.effort
  })
  return {
    prompt: args.message,
    ...(sessionOptions ? { sessionOptions } : {}),
    ...(args.attempt ? { attempt: args.attempt } : {})
  }
}

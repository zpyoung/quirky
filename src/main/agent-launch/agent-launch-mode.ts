/**
 * Which surface a launch gets — a structured chat session or a terminal agent — decided from the
 * caller's explicit pick and the executing host's answer.
 *
 * A launch is a terminal unless its caller asks for a chat (`agent.launch`'s `surface: 'chat'`,
 * which `agent: 'chat'` resolves to). No setting is consulted: an agent row always means a
 * terminal. An explicit chat is a demand: one this host cannot run is refused with the blocker
 * named, before or after a workspace is created, and never becomes a terminal in its place.
 *
 * The per-launch feasibility comes from `shared/structured-native-chat-launch-route`. This module
 * supplies placement facts and formats the receipt; it does not own a second feasibility policy.
 *
 * Callers differ only in what they call the thing being started, so the receipt's noun is
 * parameterized. Orchestration says "worker" because its receipts are read alongside dispatch
 * records; every other surface says "chat session" / "terminal agent".
 */

import { requestsCwdOutsideWorkspaceRoot } from '../../shared/terminal-startup-cwd'
import type {
  AgentLaunchMode,
  AgentLaunchModeReason,
  AgentLaunchModeReceipt
} from '../../shared/agent-launch-intent'
import { RUNTIME_CAPABILITIES } from '../../shared/protocol-version'
import { structuredAgentRoster } from '../runtime/structured-agent-roster'
import { isPluginAgentId } from '../../shared/plugins/plugin-agent-id'
import type { StructuredAgentId } from '../../shared/agent-session-provider-handle'
import { pluginAgentChatOnlyError } from './agent-launch-terminal-agent'
import {
  resolveStructuredNativeChatSupport,
  type StructuredNativeChatBlocker
} from '../../shared/structured-native-chat-launch-route'
import type { TuiAgent } from '../../shared/tui-agent'
import type { WorkspaceLaunchKind } from '../../shared/workspace-launch-kind'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { AgentLaunchSurface } from '../../shared/agent-launch-surface'
import { formatAgentTypeLabel } from '../../shared/agent-type-label'
import { AgentLaunchSurfaceUnavailableError } from './agent-launch-surface-refusal'
import { MERCURY_SUPERVISOR_AGENT } from '../../shared/mercury-profiles'

// The receipt is part of the launch contract, so it is declared with the rest of it; re-exported
// here because this module is where the decision that fills it lives.
export type { AgentLaunchMode, AgentLaunchModeReason, AgentLaunchModeReceipt }

type AgentLaunchRefusalReason = Exclude<AgentLaunchModeReason, 'user_default' | 'requested'>

/** What this caller calls the thing it is starting, so one decision serves every surface without
 *  a receipt reading "worker" on a phone. */
export type AgentLaunchModeVocabulary = {
  /** e.g. 'a structured chat session worker' */
  structured: string
  /** e.g. 'a terminal agent worker' */
  terminal: string
  /** Per-reason wording a surface states differently. Orchestration names the `--terminal` flag
   *  in its reused-terminal detail, which would be meaningless in a phone's receipt. */
  detailOverrides?: Partial<Record<AgentLaunchRefusalReason, string>>
}

export const DEFAULT_LAUNCH_VOCABULARY: AgentLaunchModeVocabulary = {
  structured: 'a structured chat session',
  terminal: 'a terminal agent'
}

/** The placement facts the decision reads. `worktree`, `model` and `effort` are deliberately not
 *  here: a structured launch honours all three, and a placement flag must never imply a mode. */
export type AgentLaunchModePlacement = {
  agent?: string
  /** A connected execution server; absent means local. */
  on?: string
  /** An existing terminal being reused. */
  terminal?: string
  /** Which kind of workspace the launch lands in, derived by the host from the workspace it
   *  resolved — never accepted from a caller, which would let one route around this decision.
   *  Absent means the kind was never established, and is not read as any particular kind. */
  workspaceKind?: WorkspaceLaunchKind
  /** A requested start directory. It belongs here, unlike `model` or `effort`, because a structured
   *  session has no way to apply one — it runs in its workspace — so honouring it and honouring the
   *  chat preference are mutually exclusive rather than merely awkward. Read against
   *  `workspacePath`: a cwd that names the root asks for nothing and decides nothing. */
  cwd?: string
  /** The root of the workspace the launch lands in, when the host has resolved it. Without it a
   *  requested `cwd` remains unresolved until materialization. */
  workspacePath?: string
  /** False when the client asking for the launch cannot show this agent's chat; absent for the
   *  host's own callers, which can. */
  callerRendersStructured?: boolean
}

/** The structured agents a user or worker may launch now. Only Quirky starts the Mercury
 *  supervisor, for the Avatar and Bots, so a generic launch of it is refused here before anything
 *  is created. */
export function registeredStructuredAgents(): readonly string[] {
  return structuredAgentRoster
    .metadata()
    .map(({ definition }) => definition.agent)
    .filter((agent) => agent !== MERCURY_SUPERVISOR_AGENT)
}

const DOWNGRADE_DETAIL: Record<AgentLaunchRefusalReason, string> = {
  remote_execution_host: 'this launch runs on a remote execution host',
  reused_terminal: 'it reuses a running terminal agent',
  agent_without_structured_session: 'this agent has no structured session',
  tui_launch_command: 'it asks to start in a folder other than its workspace',
  structured_sessions_unavailable: 'this runtime does not support structured agent sessions',
  structured_support_unknown: 'the execution host has not established structured session support',
  wsl_execution_runtime: 'this workspace runs under WSL',
  codex_on_windows: 'Codex has no structured session on Windows',
  structured_unsupported_on_host: 'the execution host cannot create one here'
}

const BLOCKER_REASON: Record<StructuredNativeChatBlocker, AgentLaunchRefusalReason> = {
  'reused-terminal': 'reused_terminal',
  'agent-without-structured-session': 'agent_without_structured_session',
  'custom-start-directory': 'tui_launch_command',
  'remote-execution-host': 'remote_execution_host',
  'project-runtime': 'wsl_execution_runtime',
  'runtime-capability': 'structured_sessions_unavailable',
  'runtime-capability-unknown': 'structured_support_unknown',
  'client-capability': 'structured_sessions_unavailable'
}

/** The host's own create-support verdict (`agentSession.createSupport`) in this vocabulary. */
const HOST_SUPPORT_REASON: Record<'agent' | 'remote' | 'wsl', AgentLaunchRefusalReason> = {
  agent: 'structured_unsupported_on_host',
  remote: 'remote_execution_host',
  wsl: 'wsl_execution_runtime'
}

/**
 * First half of the decision: the caller's pick, plus every feasibility fact knowable before a
 * workspace is resolved.
 */
export function decideAgentLaunchMode(args: {
  placement: AgentLaunchModePlacement
  /** Host-internal: the caller's contract is a terminal handle, so a chat cannot apply. */
  terminalOnly?: boolean
  /** The caller's explicit pick; without `chat` the launch is a terminal. */
  surface?: AgentLaunchSurface
  vocabulary?: AgentLaunchModeVocabulary
}): AgentLaunchModeReceipt {
  const { placement, surface } = args
  const vocabulary = args.vocabulary ?? DEFAULT_LAUNCH_VOCABULARY
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an unrecognized agent name is handled rather than trusted; the registered-agent check rejects it and an explicit chat is refused.
  const agent = placement.agent as TuiAgent
  if (isPluginAgentId(placement.agent) && (args.terminalOnly || surface !== 'chat')) {
    throw pluginAgentChatOnlyError()
  }
  if (surface === 'terminal' && !args.terminalOnly) {
    return {
      mode: 'terminal',
      preferred: 'terminal',
      reason: 'requested',
      detail: `Started ${vocabulary.terminal}, as requested.`
    }
  }
  const blocked = (reason: AgentLaunchRefusalReason): never =>
    refuseChatLaunch(reason, vocabulary, { phase: 'before-effects' })
  if (args.terminalOnly || surface !== 'chat') {
    return {
      mode: 'terminal',
      preferred: 'terminal',
      reason: 'user_default',
      detail: `Started ${placement.agent ? formatAgentTypeLabel(agent) : vocabulary.terminal} in a terminal.`
    }
  }
  // A worker placed on another runtime starts through federation, which creates terminal agents
  // only; this host cannot answer for that runtime's structured support.
  if (placement.on) {
    return blocked('remote_execution_host')
  }
  const cwdRelation = launchCwdRelation(placement)
  const support = resolveStructuredNativeChatSupport({
    agent,
    executionHostId: 'local',
    reusesTerminal: Boolean(placement.terminal),
    hostCapabilities: RUNTIME_CAPABILITIES,
    // This host is the one that will run the agent, so its own registrations answer.
    hostStructuredAgents: registeredStructuredAgents(),
    // The host resolves the floating workspace to its configured directory; create-support still
    // answers for the resolved workspace, including whether it uses WSL.
    ...(placement.workspaceKind ? { workspaceKind: placement.workspaceKind } : {}),
    // Mirrors the renderer's own route input (`agent-launch-route-input.ts`): a cwd is terminal-only
    // when it names somewhere other than the workspace root, by the same shared rule.
    startsOutsideWorkspaceRoot: cwdRelation === 'custom'
  })
  if (!support.supported) {
    return blocked(BLOCKER_REASON[support.blocker])
  }
  // A chat its caller can neither show nor close is no launch.
  if (placement.callerRendersStructured === false) {
    return blocked(BLOCKER_REASON['client-capability'])
  }
  return {
    mode: 'structured',
    preferred: 'structured',
    reason: 'requested',
    detail: `Started ${vocabulary.structured}, as requested.`
  }
}

/**
 * Second half, once the workspace is resolved: the host that will run the agent answers whether it
 * can create a structured session there. A conclusive refusal rejects the explicit chat, whether or
 * not its workspace was just created.
 */
export async function resolveAgentLaunchModeOnHost(
  runtime: Pick<QuirkyRuntimeService, 'getStructuredAgentSessionCreateSupport'>,
  receipt: AgentLaunchModeReceipt,
  worktreeId: string | undefined,
  agent: StructuredAgentId | undefined,
  vocabulary: AgentLaunchModeVocabulary = DEFAULT_LAUNCH_VOCABULARY,
  context?: AgentLaunchModeSettlement
): Promise<AgentLaunchModeReceipt> {
  if (receipt.mode !== 'structured' || !worktreeId) {
    return receipt
  }
  if (context && launchCwdRelation(context) !== 'root') {
    return refuseChatLaunch('tui_launch_command', vocabulary, context)
  }
  return refuseUnsupportedChatLaunch(
    receipt,
    await readStructuredCreateSupport(runtime, worktreeId, agent),
    vocabulary,
    context
  )
}

/** A host that cannot answer has not proved it can create one, so an explicit chat is refused. */
async function readStructuredCreateSupport(
  runtime: Pick<QuirkyRuntimeService, 'getStructuredAgentSessionCreateSupport'>,
  worktreeId: string,
  agent: StructuredAgentId | undefined
): Promise<{ supported: boolean; reason?: 'agent' | 'remote' | 'wsl' } | null> {
  if (!agent || !registeredStructuredAgents().includes(agent)) {
    return { supported: false, reason: 'agent' }
  }
  try {
    return await runtime.getStructuredAgentSessionCreateSupport(`id:${worktreeId}`, agent)
  } catch {
    return null
  }
}

/**
 * Applies the executing host's `agentSession.createSupport` answer, which is the authority on WSL,
 * remoteness and per-agent support for the resolved workspace.
 */
export function refuseUnsupportedChatLaunch(
  receipt: AgentLaunchModeReceipt,
  support: { supported: boolean; reason?: 'agent' | 'remote' | 'wsl' } | null,
  vocabulary: AgentLaunchModeVocabulary = DEFAULT_LAUNCH_VOCABULARY,
  context?: AgentLaunchModeSettlement
): AgentLaunchModeReceipt {
  if (receipt.mode !== 'structured' || support?.supported) {
    return receipt
  }
  if (support === null) {
    return refuseChatLaunch(BLOCKER_REASON['runtime-capability-unknown'], vocabulary, context)
  }
  return refuseChatLaunch(
    support.reason ? HOST_SUPPORT_REASON[support.reason] : 'structured_unsupported_on_host',
    vocabulary,
    context
  )
}

/** The host accepted the launch's chat and then refused to create it. */
export function refuseChatLaunchAfterStructuredRefusal(
  vocabulary: AgentLaunchModeVocabulary,
  context?: AgentLaunchModeSettlement
): never {
  return refuseChatLaunch('structured_unsupported_on_host', vocabulary, context)
}

/** Phase is derived from successful materialization, never from a support lookup's availability. */
export type AgentLaunchModeSettlement = {
  phase: 'before-effects' | 'created-workspace'
  agent?: StructuredAgentId
  workspacePath?: string
  cwd?: string
}

function launchCwdRelation(placement: Pick<AgentLaunchModePlacement, 'cwd' | 'workspacePath'>) {
  if (!placement.cwd?.trim()) {
    return 'root'
  }
  if (!placement.workspacePath) {
    return 'unknown'
  }
  return requestsCwdOutsideWorkspaceRoot(placement.workspacePath, placement.cwd) ? 'custom' : 'root'
}

function refuseChatLaunch(
  reason: AgentLaunchRefusalReason,
  vocabulary: AgentLaunchModeVocabulary,
  context?: Pick<AgentLaunchModeSettlement, 'phase'>
): never {
  const why = vocabulary.detailOverrides?.[reason] ?? DOWNGRADE_DETAIL[reason]
  throw new AgentLaunchSurfaceUnavailableError(`Chat can't start here: ${why}.`, {
    workspaceCreated: context?.phase === 'created-workspace'
  })
}

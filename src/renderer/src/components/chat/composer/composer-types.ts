import type { StructuredAgentId } from '../../../../../shared/agent-session-provider-handle'
import type { PluginAgentStatus } from '@/lib/plugin-agent-status'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { AgentType } from '../../../../../shared/agent-status-types'
import type { StructuredAgentSessionAttachment } from '../../../../../shared/structured-agent-session-send-mutation'
import type { AgentSessionModelOption } from '../../../../../shared/agent-session-wire'
import type {
  SessionOptionsSurface,
  SessionOptionValue
} from '../../../../../shared/native-chat-session-options'
import type { StructuredAgentSessionQueuedMessagesController } from '@/components/native-chat/use-structured-agent-session-queued-messages'
import type { NativeChatStructuredAttachmentSession } from '@/components/native-chat/native-chat-attachment-upload'
import type { NativeChatResolvedTarget } from '@/components/native-chat/native-chat-composer-target'
import type { AgentMentionTarget } from '../../../../../shared/agent-mention-types'
import type { ComposerCommand } from './composer-commands'
import type { PeerPickerSource } from './use-peer-suggestions'
import type { ChatForkActions } from '../session/use-chat-fork'

export type ComposerMode = 'chat' | 'terminal'

/** What `onSubmit` answers: `false` keeps the draft, anything else means the message was taken. */
export type ComposerSubmitResult = void | boolean | 'queued'

/** The send chord queues normally; the steer chord sends the non-empty draft immediately. */
export type ComposerSubmitOptions = { intent: 'send' | 'steer'; dictated?: true }

export type ComposerSubmit = (
  text: string,
  attachments: StructuredAgentSessionAttachment[],
  options?: ComposerSubmitOptions
) => ComposerSubmitResult | Promise<ComposerSubmitResult>

/** The session controller's queue (`useStructuredAgentSession().queuedMessages`). */
export type ComposerQueue = StructuredAgentSessionQueuedMessagesController

/** The session controller's option surface with its setter (`optionSurface`, `setStructuredOption`). */
export type ComposerSettings = {
  surface: SessionOptionsSurface
  setOption: (id: string, value: SessionOptionValue) => Promise<boolean>
}

/** What a picker says about a plugin's agent beyond its name. */
export type ComposerPluginAgent = {
  /** Why it can't run on this host; null when it can. */
  status: PluginAgentStatus | null
  /** Its model list: not asked for yet, being asked for, empty for want of a sign-in, or in. */
  models: 'unasked' | 'loading' | 'signed-out' | 'listed'
  hostLabel: string
  /** The host is another computer, with its own copy of the plugin and its program. */
  remote: boolean
  checkAgain: () => void
  openPlugins: () => void
}

/**
 * The engine a chat runs on, offered in the settings chip. `locked` shows it read-only once the
 * first message has gone; `current` is null when no listed engine is running the chat.
 */
export type ComposerEngineChoice = {
  engines: { id: StructuredAgentId; label: string; plugin?: ComposerPluginAgent }[]
  /** Replaces the plain "Engine" heading, to name a remote host. */
  heading?: string
  /** The stable execution host id the engines run on; absent where the host is not known. */
  hostId?: string
  /** Starts reading a plugin agent's models; the picker calls it when one is shown. */
  prepare?: (engine: StructuredAgentId) => void
  /** The models `agent` offers on this host, to browse before picking; absent where not offered. */
  choicesFor?(agent: string): ComposerHarnessChoices
  current: StructuredAgentId | null
  locked: boolean
  /** `options` carries an exact model (and effort, where supported) to seed the draft with. */
  onPick(engine: StructuredAgentId, options?: Record<string, string>): void
}

/** One harness the picker lists. */
export type ComposerHarnessRow = {
  agent: string
  label: string
  isCurrent: boolean
  /** Why it cannot be picked, in words; null when it can. */
  unavailableReason: string | null
  /** What picking it starts on: its remembered model in this chat, else its default; null if unknown. */
  startsOn: string | null
  /** This chat ran on the harness before, so a switch back resumes the model it last used here. */
  usedHere: boolean
  /** Present for a plugin's agent. */
  plugin?: ComposerPluginAgent
}

/** One pickable model of a harness; `options` absent leaves the model to the host's remembered one. */
export type ComposerHarnessChoice = {
  id: string
  label: string
  options?: Record<string, string>
  lastUsed: boolean
  /** The host catalog entry this choice was listed from, when the host listed one. */
  catalog?: AgentSessionModelOption
}

export type ComposerHarnessChoices =
  | { state: 'loading' }
  | { state: 'ready'; choices: readonly ComposerHarnessChoice[] }

/**
 * Switching the chat's harness from the composer. Present only on a host that serves the switch and
 * lists more than one harness; its absence is what hides the picker and `/switch`.
 */
export type ComposerHarnessSwitch = {
  /** "Engine", or "Harness on <host>" for a remote host. */
  heading: string
  /** The stable execution host id the harnesses run on. */
  hostId?: string
  harnesses: readonly ComposerHarnessRow[]
  choicesFor(agent: string): ComposerHarnessChoices
  /** The line under the list: when the switch lands, and a permission change it would make. */
  footerFor(agent: string): string
  /** Starts reading the harness's models; the picker calls it when a harness is looked at. */
  prepare(agent: string): void
  switchTo(agent: string, options?: Record<string, string>): void
  pickForMessage?: (agent: string, options?: Record<string, string>) => void
}

/** Where a queue reorder is sent; without it the queue offers no drag handle. */
export type ComposerQueueMove = {
  target: RuntimeClientTarget
  sessionId: string
  /** The runtime fence the queue was read under. */
  fence: number | null
}

/**
 * What the paste, drop and `@` file search hooks need to know about the pane the composer sits in.
 * Without it the composer takes no attachments and offers no file mentions.
 */
export type ComposerWorkspace = {
  paneKey: string
  terminalTabId: string
  agent: AgentType
  /** The worktree `@` searches; defaults to the terminal tab's. */
  worktreeId?: string
  /** The PTY this pane owns, when it has one. */
  targetPtyId?: string | null
  /** A structured chat: where its uploads are stored. */
  structuredSession?: NativeChatStructuredAttachmentSession
  /** A terminal dock: the PTY an attachment must be deliverable to. */
  resolveTarget?: () => NativeChatResolvedTarget | null
}

/** Other agents `@` can ping. */
export type ComposerMentions = {
  /** Every agent but this chat's. */
  agents: readonly AgentMentionTarget[]
  /** Asks for a fresh list; called when an `@@` list opens. */
  refresh(): void
}

export type ComposerProps = {
  mode: ComposerMode
  /** Receives the message; the composer clears its draft unless this returns `false`. */
  onSubmit: ComposerSubmit
  /** Chat only. */
  queue?: ComposerQueue
  /** Chat only. */
  settings?: ComposerSettings
  /** Chat only: replaces the permission picker when the host fixes the tool profile. */
  fixedPermissionLabel?: string
  /** Chat only: lists the engine in the settings chip, pickable until the first send. */
  engineChoice?: ComposerEngineChoice
  /** Owner of the unsent draft and its attachments. */
  draftScopeKey: string
  onUnsentTextEdit?: () => void
  disabled?: boolean
  /** False hides image chips; absent counts as true until the agent says otherwise. */
  acceptsImages?: boolean
  /** Chat only: present while the draft's own command waits for the chat to load before it goes. */
  cancelHeldCommand?: () => void
  /** The `/` list; host commands appear only when `onRunCommand` is given. */
  commands?: readonly ComposerCommand[]
  onRunCommand?: (command: ComposerCommand) => void
  fork?: ChatForkActions
  /** Chat only: the session has a plan mode. */
  planModeAvailable?: boolean
  /** Chat only: switching the chat to another harness; absent where it is not offered. */
  harness?: ComposerHarnessSwitch
  /** Chat only: where the `@@` peer picker reads its roster; absent leaves `@@` as plain text. */
  peers?: PeerPickerSource
  /** Chat only: shows a Debate button that runs `open`; absent where debates are not served. */
  debate?: { open: () => void }
  autoFocus?: boolean
  /** Chat only: the agent is working a turn, so Enter queues and Esc stops. */
  working?: boolean
  canStop?: boolean
  onStop?: () => void
  onDismissReply?: () => void
  /** Terminal only: sends are held, and `quarantineReason` says why. */
  quarantined?: boolean
  quarantineReason?: string
  queueMove?: ComposerQueueMove
  workspace?: ComposerWorkspace
  /** Chat only: present when the host serves agent pings. */
  mentions?: ComposerMentions
  sendKey?: 'enter' | 'mod-enter'
  agentLabel?: string
  /** Replaces the idle "Message <agent>…" prompt for a chat with its own voice, such as the avatar. */
  idlePlaceholder?: string
}

export type ComposerHandle = {
  focus(): void
  /** Opens the settings list on its harness choices; absent where the composer has none. */
  openHarnessPicker?(): void
}

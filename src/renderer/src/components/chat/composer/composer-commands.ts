import { translate } from '@/i18n/i18n'
import type { AgentSessionConversationCommand } from '../../../../../shared/agent-session-conversation-command'
import type { AgentSessionSlashCommand } from '../../../../../shared/agent-session-wire'
import type { SharedSkillSource } from '../../../../../shared/native-chat-shared-skills'
import { parsePeerMentions } from '../../../../../shared/consult/consult-peer-mention'
import { DEBATE_ROUNDS_MAX, DEBATE_ROUNDS_MIN } from '../../../../../shared/consult/consult-limits'
import type { PeerRefOrName } from '../../../../../shared/consult/consult-saved-peer'

/**
 * One entry of the `/` list. A `host` command (compact, clear) is run by the surrounding view through
 * `onRunCommand`; a `command` or `skill` is the agent's own and goes into the message as a pill.
 */
export type ComposerCommand = {
  name: string
  kind: 'host' | 'command' | 'skill'
  description?: string
  argumentHint?: string
  /** A host command that fills this text into the composer instead of acting when picked. */
  insertText?: string
  /** The skill file this skill row stands for. */
  path?: string
  /** Where the row's skill comes from; present only on a unified catalog row. */
  source?: SharedSkillSource
  /** Another skill shares this name; `paths` lists every copy. */
  clash?: { paths: string[] }
  /** The engine cannot load the skill, so picking it sends a pointer to its file. */
  pickToUse?: true
  /** Why the engine cannot load it; absent reads as `engine`. */
  pickToUseReason?: 'engine' | 'cli-version'
  /** The skill arrives or leaves at the chat's next start. */
  pending?: 'added' | 'removed'
}

/** The catalog fields a unified skill row carries, copied only when the host merges the catalog. */
function catalogFields(command: AgentSessionSlashCommand): Partial<ComposerCommand> {
  return {
    ...(command.path === undefined ? {} : { path: command.path }),
    ...(command.source === undefined ? {} : { source: command.source }),
    ...(command.clash === undefined ? {} : { clash: command.clash }),
    ...(command.pickToUse === undefined ? {} : { pickToUse: command.pickToUse }),
    ...(command.pickToUseReason === undefined ? {} : { pickToUseReason: command.pickToUseReason }),
    ...(command.pending === undefined ? {} : { pending: command.pending })
  }
}

/** What `/brainstorm` starts from, and the text picking it leaves in the composer. */
const BRAINSTORM_COMMAND = 'brainstorm'
const BRAINSTORM_PREFIX = `/${BRAINSTORM_COMMAND} `

const DEBATE_COMMAND = 'debate'
const DEBATE_PREFIX = `/${DEBATE_COMMAND} `

function hostCommandDescription(name: AgentSessionConversationCommand): string {
  return name === 'clear'
    ? translate('components.chat.composer.commandClear', 'Start over with an empty context')
    : translate(
        'components.chat.composer.commandCompact',
        'Summarize the conversation to free up context'
      )
}

/** Whether the row is a unified catalog skill: the host merged it, so it names its file and source. */
export function isCatalogSkill(
  command: ComposerCommand
): command is ComposerCommand & { path: string; source: SharedSkillSource } {
  return command.kind === 'skill' && command.path !== undefined && command.source !== undefined
}

/** Builds the `/` list from what the session controller reports; host commands come first. */
export function composerCommandsFor(source: {
  conversationCommands?: readonly AgentSessionConversationCommand[]
  sessionCommands?: readonly AgentSessionSlashCommand[]
  /** The chat's host serves brainstorms, so `/brainstorm` is offered. */
  brainstorm?: boolean
  /** The chat's host serves consults, so `/debate` is offered. */
  consult?: boolean
  /** The chat's host merges the unified skill catalog; without it the rows stay plain commands. */
  sharedSkills?: boolean
}): ComposerCommand[] {
  const host = (source.conversationCommands ?? []).map((name): ComposerCommand => ({
    name,
    kind: 'host',
    description: hostCommandDescription(name)
  }))
  if (source.brainstorm === true) {
    host.push({
      name: BRAINSTORM_COMMAND,
      kind: 'host',
      description: translate(
        'components.chat.composer.commandBrainstorm',
        'Start a brainstorm in this chat'
      ),
      argumentHint: translate('components.chat.composer.commandBrainstormHint', '<idea>'),
      insertText: BRAINSTORM_PREFIX
    })
  }
  if (source.consult === true) {
    host.push({
      name: DEBATE_COMMAND,
      kind: 'host',
      description: translate('components.chat.composer.commandDebate', 'Debate a peer on a topic'),
      argumentHint: translate(
        'components.chat.composer.commandDebateHint',
        '@@peer [rounds] <topic>'
      ),
      insertText: `${DEBATE_PREFIX}@@`
    })
  }
  const hostNames = new Set(host.map((command) => command.name))
  const agent = (source.sessionCommands ?? [])
    .filter((command) => !hostNames.has(command.name))
    .map((command): ComposerCommand => ({
      name: command.name,
      kind: command.kind,
      ...(command.description === undefined ? {} : { description: command.description }),
      ...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint }),
      ...(source.sharedSkills === true ? catalogFields(command) : {})
    }))
  return [...host, ...agent]
}

/**
 * The idea a submit starts a brainstorm from: the text after `/brainstorm `, or the whole text in
 * a new brainstorm chat that is still waiting for its idea. Null when the submit is an ordinary
 * message, including `/brainstorm ` with no idea after it.
 */
export function brainstormIdeaFrom(text: string, awaitingIdea: boolean): string | null {
  const body = text.startsWith(BRAINSTORM_PREFIX) ? text.slice(BRAINSTORM_PREFIX.length) : text
  const idea = body.trim()
  if (idea === '' || (body === text && !awaitingIdea)) {
    return null
  }
  return idea
}

/** Whether the draft starts a `/debate`, whether or not it is well formed. */
export function isDebateDraft(text: string): boolean {
  return /^\/debate(?:\s|$)/.test(text.trimStart())
}

/**
 * Reads a whole-draft `/debate @@peer [rounds] <topic>`. The peer is one `@@` token, a saved name or
 * `<harness>/<model>`, resolved by the host. A number right after the peer is the rounds only
 * when it is an integer in the allowed range and a topic follows; any other number belongs to the
 * topic, so `/debate @@neon 2024 plans` is not clamped or refused. Null when there is no peer or no topic.
 */
export function parseDebateCommand(
  text: string
): { peer: PeerRefOrName; rounds?: number; topic: string } | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith(DEBATE_PREFIX)) {
    return null
  }
  const rest = trimmed.slice(DEBATE_PREFIX.length).trimStart()
  const mention = parsePeerMentions(rest).mentions[0]
  if (!mention || mention.from !== 0) {
    return null
  }
  const afterPeer = rest.slice(mention.to).replace(/^[,:]?\s*/, '')
  const roundsMatch = /^(\d+)\s+(\S[\s\S]*)$/.exec(afterPeer)
  const rounds = roundsMatch ? Number(roundsMatch[1]) : null
  const peer = { kind: 'name' as const, name: mention.token }
  if (
    roundsMatch?.[2] !== undefined &&
    rounds !== null &&
    rounds >= DEBATE_ROUNDS_MIN &&
    rounds <= DEBATE_ROUNDS_MAX
  ) {
    return { peer, rounds, topic: roundsMatch[2].trim() }
  }
  return afterPeer === '' ? null : { peer, topic: afterPeer.trim() }
}

/** The `/` commands the composer handles itself; picking one acts at once instead of being sent. */
export type PickerCommandName = 'model' | 'effort' | 'mode'

export type LocalCommandName = PickerCommandName | 'stop' | 'switch'

export type LocalCommand = { name: LocalCommandName; description: string }

export function localCommands(): readonly LocalCommand[] {
  return [
    {
      name: 'model',
      description: translate('components.chat.composer.commandModel', 'Switch model')
    },
    {
      name: 'effort',
      description: translate('components.chat.composer.commandEffort', 'Set effort')
    },
    {
      name: 'mode',
      description: translate('components.chat.composer.commandMode', 'Choose permission mode')
    },
    {
      name: 'stop',
      description: translate('components.chat.composer.commandStop', 'Stop the running turn')
    },
    {
      name: 'switch',
      description: translate('components.chat.composer.commandSwitch', 'Switch engine')
    }
  ]
}

const SWITCH_ARGUMENT_QUERY = /^switch[ \t]+(\S*)$/

/** What was typed after `/switch `, or null when the slash query is not a `/switch` argument. */
export function switchArgumentQuery(slashQuery: string): string | null {
  return SWITCH_ARGUMENT_QUERY.exec(slashQuery)?.[1] ?? null
}

const PICKER_COMMAND_PATTERN = /^\/(model|effort|mode)(?:[ \t]+(\S.*))?$/

/**
 * Reads a whole-draft `/model`, `/effort` or `/mode`, with or without an argument. Anything else,
 * including a multi-line draft or another command that merely starts with those letters, is a message.
 */
export function parsePickerCommand(
  text: string
): { command: PickerCommandName; argument: string | null } | null {
  const found = PICKER_COMMAND_PATTERN.exec(text.trim())
  const [, name, argument] = found ?? []
  if (name !== 'model' && name !== 'effort' && name !== 'mode') {
    return null
  }
  return { command: name, argument: argument?.trim() ?? null }
}

import { translate } from '@/i18n/i18n'
import {
  claudeCommandClearsConversation,
  isAgentSessionConversationCommand,
  type AgentSessionConversationCommand
} from '../../../../../shared/agent-session-conversation-command'
import type { AgentSessionSlashCommand } from '../../../../../shared/agent-session-wire'
import type { SharedSkillSource } from '../../../../../shared/native-chat-shared-skills'
import { DEBATE_COMMAND_PREFIX } from '../../../../../shared/consult/consult-debate-command'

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
  forkCommand?: true
  disabledReason?: string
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

const DEBATE_COMMAND = 'debate'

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
  workflows?: readonly { slashCommand: string; title: string }[]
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
  for (const { slashCommand: name, title: description } of source.workflows ?? []) {
    host.push({ name, kind: 'host', description, insertText: `/${name} ` })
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
      insertText: `${DEBATE_COMMAND_PREFIX}@@`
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

/** The host row a draft runs when it is only that row's command, or a name Claude gives `/clear`. */
export function loneConversationCommand(
  text: string,
  commands: readonly ComposerCommand[],
  agent: string | undefined
): ComposerCommand | undefined {
  const typed = /^\/(\S+)$/.exec(text.trimEnd())?.[1]
  if (typed === undefined) {
    return undefined
  }
  // Until the agent's own commands are listed, one of the person's may have this name.
  const listed = commands.some((command) => command.kind !== 'host')
  const name =
    agent === 'claude' && listed && claudeCommandClearsConversation(typed, commands)
      ? 'clear'
      : typed
  return isAgentSessionConversationCommand(name)
    ? commands.find((command) => command.kind === 'host' && command.name === name)
    : undefined
}

export function workflowRequest(
  text: string,
  commands: readonly { slashCommand: string }[],
  pending?: string
) {
  const command = commands.find((c) => text.startsWith(`/${c.slashCommand} `))?.slashCommand
  const body = command ? text.slice(command.length + 2) : text
  const route = command ?? pending
  return route && body.trim() ? `/${route} ${body.trim()}` : null
}
/** The `/` commands the composer handles itself; picking one acts at once instead of being sent. */
export type PickerCommandName = 'model' | 'effort' | 'mode'

export type LocalCommandName = PickerCommandName | 'stop' | 'switch' | 'plan' | 'default'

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
      name: 'plan',
      description: translate('components.chat.composer.commandPlan', 'Switch to Plan mode')
    },
    {
      name: 'default',
      description: translate('components.chat.composer.commandBuild', 'Switch to Build mode')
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

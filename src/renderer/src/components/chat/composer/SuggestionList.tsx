import { AtSign, File } from 'lucide-react'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import type { SharedSkillSource } from '../../../../../shared/native-chat-shared-skills'
import type { AgentMentionTarget } from '../../../../../shared/agent-mention-types'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import type { PeerColorToken } from '../../../../../shared/consult/consult-saved-peer'
import { PEER_SWATCH_CLASS } from '../consult/peer-color-classes'
import {
  isCatalogSkill,
  localCommands,
  switchArgumentQuery,
  type ComposerCommand,
  type LocalCommandName
} from './composer-commands'
import type { ComposerHarnessRow, ComposerHarnessSwitch } from './composer-types'
import type { Trigger } from './editor/types'
import { harnessRowSummary } from './harness-row-summary'
import type { SkillMenuNotes } from './skill-menu-notes'
import { SkillClashNote, SkillPendingNote, SkillPickToUseNote } from './SkillMenuNotes'
import { SkillRowMarkers } from './SkillRowMarkers'

/** One pickable row of the list; `source` says what picking it does. */
export type Suggestion =
  | {
      id: string
      group: string
      label: string
      detail?: string
      tag?: string
      source: 'file'
      path: string
    }
  | {
      id: string
      group: string
      label: string
      detail?: string
      tag: string
      source: 'local'
      command: LocalCommandName
    }
  | {
      id: string
      group: string
      label: string
      detail?: string
      tag: string
      source: 'host'
      command: ComposerCommand
    }
  | {
      id: string
      group: string
      label: string
      detail?: string
      tag: string
      source: 'agent'
      name: string
    }
  | {
      id: string
      group: string
      label: string
      detail?: string
      tag: string
      source: 'switch'
      agent: string
    }
  | {
      id: string
      group: string
      label: string
      detail?: string
      tag?: string
      source: 'mention'
      handle: string
    }
  | {
      id: string
      group: string
      label: string
      detail?: string
      tag?: string
      source: 'skill'
      name: string
      path: string
      skillSource: SharedSkillSource
      clash?: { paths: string[] }
      pickToUse?: true
      pickToUseReason?: 'engine' | 'cli-version'
    }
  | {
      id: string
      group: string
      label: string
      detail?: string
      tag?: string
      source: 'peer'
      token: string
      insert: 'pill' | 'text'
      disabledReason?: string
      /** A saved peer's color; ad hoc and model rows have none. */
      color?: PeerColorToken
    }
  | {
      id: string
      group: string
      label: string
      detail?: string
      tag?: string
      source: 'note'
    }

/** Whether a click, Enter or Tab on the row does anything; notes and disabled peers are inert. */
export function isPickable(item: Suggestion): boolean {
  return (
    item.source !== 'note' &&
    !(item.source === 'peer' && item.disabledReason !== undefined) &&
    !(item.source === 'host' && item.command.disabledReason !== undefined)
  )
}

/** The row Enter would pick: `active` when pickable, else the next pickable one, else `active`. */
export function pickableIndex(items: readonly Suggestion[], active: number, step = 1): number {
  const size = items.length
  for (let offset = 0; offset < size; offset++) {
    const index = (((active + offset * step) % size) + size) % size
    const item = items[index]
    if (item && isPickable(item)) {
      return index
    }
  }
  return active
}

const AGENT_GROUPS: readonly { kind: 'command' | 'skill'; group: string }[] = [
  { kind: 'command', group: 'Commands' },
  { kind: 'skill', group: 'Skills' }
]

/**
 * The `/` rows matching `query`: the composer's own commands (only those in `available`), then the
 * host's, then the agent's grouped by kind. An agent entry sharing a name with a local command is
 * hidden, because picking that name acts in the composer. A catalog skill becomes a `skill` row
 * that picks as a pill naming its file; one that only arrives at the next start has no row.
 */
export function slashSuggestions(
  commands: readonly ComposerCommand[],
  query: string,
  available: ReadonlySet<LocalCommandName>
): Suggestion[] {
  const wanted = query.toLowerCase()
  const matches = (name: string) => name.toLowerCase().includes(wanted)
  const local = localCommands()
    .filter((command) => available.has(command.name) && matches(command.name))
    .map((command): Suggestion => ({
      id: `local:${command.name}`,
      group: 'Composer',
      label: `/${command.name}`,
      detail: command.description,
      tag: 'acts now',
      source: 'local',
      command: command.name
    }))
  const localNames = new Set<string>(
    localCommands()
      .filter(({ name }) => (name !== 'plan' && name !== 'default') || available.has(name))
      .map(({ name }) => name)
  )
  const offered = commands.filter(
    (command) =>
      matches(command.name) &&
      (!localNames.has(command.name) ||
        ((command.name === 'plan' || command.name === 'default') && isCatalogSkill(command)))
  )
  const host = offered
    .filter((command) => command.kind === 'host')
    .map((command): Suggestion => ({
      id: `host:${command.name}`,
      group: 'Conversation',
      label: command.argumentHint ? `/${command.name} ${command.argumentHint}` : `/${command.name}`,
      detail: command.description,
      tag: command.insertText === undefined ? 'acts now' : 'fills in',
      source: 'host',
      command
    }))
  const agent = AGENT_GROUPS.flatMap(({ kind, group }) =>
    offered
      .filter((command) => command.kind === kind && command.pending !== 'added')
      .map((command): Suggestion => {
        const label = command.argumentHint
          ? `/${command.name} ${command.argumentHint}`
          : `/${command.name}`
        if (isCatalogSkill(command)) {
          return {
            id: `skill:${command.path}`,
            group,
            label,
            detail: command.description,
            source: 'skill',
            name: command.name,
            path: command.path,
            skillSource: command.source,
            ...(command.clash ? { clash: command.clash } : {}),
            ...(command.pickToUse ? { pickToUse: true as const } : {}),
            ...(command.pickToUseReason ? { pickToUseReason: command.pickToUseReason } : {})
          }
        }
        return {
          id: `${kind}:${command.name}`,
          group,
          label,
          detail: command.description,
          tag: 'sent',
          source: 'agent',
          name: command.name
        }
      })
  )
  return [...local, ...host, ...agent]
}

/**
 * The `/switch <agent>` rows for what was typed after `/switch `: the harnesses a switch can go to
 * now, each with what it would start on. The chat's own harness and any the host cannot run are left out.
 */
export function switchSuggestions(
  harnesses: readonly ComposerHarnessRow[],
  argument: string
): Suggestion[] {
  const wanted = argument.toLowerCase()
  return harnesses
    .filter(
      (row) =>
        !row.isCurrent &&
        row.unavailableReason === null &&
        (row.agent.toLowerCase().includes(wanted) || row.label.toLowerCase().includes(wanted))
    )
    .map((row): Suggestion => {
      const detail = harnessRowSummary(row)
      return {
        id: `switch:${row.agent}`,
        group: translate('components.chat.composer.suggestionsSwitch', 'Switch engine'),
        label: `/switch ${row.agent}`,
        ...(detail ? { detail } : {}),
        tag: 'acts now',
        source: 'switch',
        agent: row.agent
      }
    })
}

/** The `/switch` rows when the slash query is `switch <argument>`, else null so the ordinary list shows. */
export function switchArgumentSuggestions(
  slashQuery: string,
  harness: ComposerHarnessSwitch | undefined
): Suggestion[] | null {
  const argument = switchArgumentQuery(slashQuery)
  if (argument === null) {
    return null
  }
  return harness ? switchSuggestions(harness.harnesses, argument) : []
}

/** The `@` rows for other agents: each handle with its engine and chat name. The directory lists
 *  the chats of `executionHostId`, which names their engines. */
export function agentMentionSuggestions(
  agents: readonly AgentMentionTarget[],
  executionHostId?: string
): Suggestion[] {
  return agents.map((agent): Suggestion => {
    const engine = agent.agent ? structuredAgentLabel(agent.agent, executionHostId) : null
    const detail = [engine, agent.name].filter((part) => part !== null && part !== '').join(' · ')
    return {
      id: `mention:${agent.handle}`,
      group: translate('components.chat.composer.mentionGroupLive', 'Live chats'),
      label: `@@${agent.handle}`,
      ...(detail ? { detail } : {}),
      ...(agent.kind === 'terminal'
        ? { tag: translate('components.chat.composer.mentionTerminalTag', 'terminal') }
        : {}),
      source: 'mention',
      handle: agent.handle
    }
  })
}

export function fileSuggestions(paths: readonly string[]): Suggestion[] {
  return paths.map((path) => ({
    id: `file:${path}`,
    group: 'Files',
    label: path,
    source: 'file',
    path
  }))
}

/**
 * The suggestion list attached above the composer card. `empty` is the line shown when nothing
 * matches and `unavailable` replaces the list when the source cannot answer; `active` is the
 * highlighted row. `notes` are the skill notes shown with the skill rows, and `engine` names the
 * engine the pick-to-use note speaks about.
 */
/** The suggestion list's heading for what the open trigger offers. */
export function suggestionListLabel(kind: Trigger['kind'] | undefined, agents: boolean): string {
  if (kind === '@@') {
    return agents
      ? translate('components.chat.composer.suggestionsAgents', 'Agents')
      : translate('components.chat.composer.suggestionsPeers', 'Peers')
  }
  return kind === '@'
    ? translate('components.chat.composer.suggestionsFiles', 'Files')
    : translate('components.chat.composer.suggestionsCommands', 'Commands')
}

export function SuggestionList({
  items,
  active,
  label,
  empty,
  unavailable,
  notes,
  engine = 'The agent',
  onPick
}: {
  items: readonly Suggestion[]
  active: number
  label: string
  empty: string
  unavailable?: string
  notes?: SkillMenuNotes | null
  engine?: string
  onPick: (item: Suggestion) => void
}): React.JSX.Element {
  const frame =
    'scrollbar-sleek max-h-64 overflow-y-auto rounded-t-xl border border-b-0 border-chat-composer-border bg-popover p-1 text-popover-foreground'
  if (unavailable) {
    return (
      <div className={frame} role="alert">
        <p className="px-2 py-1.5 text-xs text-destructive">{unavailable}</p>
      </div>
    )
  }
  if (items.length === 0) {
    return (
      <div className={frame} role="status">
        <p className="px-2 py-1.5 text-xs text-muted-foreground">{empty}</p>
      </div>
    )
  }
  const groups = items.reduce<{ group: string; rows: { item: Suggestion; index: number }[] }[]>(
    (found, item, index) => {
      const last = found.at(-1)
      if (last?.group === item.group) {
        last.rows.push({ item, index })
      } else {
        found.push({ group: item.group, rows: [{ item, index }] })
      }
      return found
    },
    []
  )
  return (
    <div className={frame}>
      {notes?.pickToUse ? (
        <SkillPickToUseNote engine={engine} reason={notes.pickToUseReason} />
      ) : null}
      <div role="listbox" aria-label={label}>
        {groups.map(({ group, rows }) => (
          <div key={group} role="group" aria-label={group}>
            <p className="px-2 pt-1 pb-0.5 text-xs font-medium text-muted-foreground">{group}</p>
            {rows.map(({ item, index }) =>
              item.source === 'note' ? (
                <p
                  key={item.id}
                  role="presentation"
                  className="px-2 py-1 text-xs text-muted-foreground"
                >
                  {item.label}
                </p>
              ) : (
                <div
                  key={item.id}
                  role="option"
                  aria-selected={index === active}
                  aria-disabled={isPickable(item) ? undefined : true}
                  className={cn(
                    'flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-sm',
                    isPickable(item) ? 'cursor-pointer' : 'cursor-not-allowed opacity-60',
                    index === active && isPickable(item) && 'bg-accent text-accent-foreground'
                  )}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (isPickable(item)) {
                      onPick(item)
                    }
                  }}
                >
                  {item.source === 'file' ? (
                    <File className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  ) : item.source === 'mention' ? (
                    <AtSign className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  ) : null}
                  {item.source === 'peer' && item.color ? (
                    <span
                      aria-hidden="true"
                      className={cn('size-2 shrink-0 rounded-full', PEER_SWATCH_CLASS[item.color])}
                    />
                  ) : null}
                  <span className="shrink-0 truncate">{item.label}</span>
                  {item.source !== 'file' && item.detail ? (
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                      {item.detail}
                    </span>
                  ) : (
                    <span className="flex-1" />
                  )}
                  {item.source === 'peer' && item.disabledReason ? (
                    <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
                      {item.disabledReason}
                    </span>
                  ) : item.tag ? (
                    <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
                      {item.tag}
                    </span>
                  ) : null}
                  {item.source === 'skill' ? (
                    <SkillRowMarkers
                      source={item.skillSource}
                      clash={item.clash}
                      pickToUse={item.pickToUse === true}
                    />
                  ) : null}
                </div>
              )
            )}
          </div>
        ))}
      </div>
      {notes?.clash ? <SkillClashNote /> : null}
      {notes && (notes.pendingAdded.length > 0 || notes.pendingRemoved.length > 0) ? (
        <SkillPendingNote added={notes.pendingAdded} removed={notes.pendingRemoved} />
      ) : null}
    </div>
  )
}

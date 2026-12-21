import type { AgentSessionConversationCommand } from '../../../src/shared/agent-session-conversation-command'
import type {
  AgentSessionModelOption,
  AgentSessionSlashCommand
} from '../../../src/shared/agent-session-wire'
import { isPeerEligibleAgent } from '../../../src/shared/consult/consult-peer-eligibility'
import {
  isAdHocHarnessRow,
  isSpellablePeerModel,
  rankSavedPeers
} from '../../../src/shared/consult/consult-peer-roster'
import type { ConsultRosterPeer } from '../../../src/shared/rpc-contract/consult-params'
import type { PeerColorToken } from '../../../src/shared/consult/consult-saved-peer'
import { getNativeChatAgentProfile } from '../../../src/shared/native-chat-agent-profiles'
import {
  buildNativeChatPickerItems,
  type NativeChatPickerItem
} from '../../../src/shared/native-chat-picker-items'
import {
  sessionReportedSkills,
  type SlashCommandSuggestion
} from '../../../src/shared/native-chat-slash-commands'
import { structuredSessionSlashCommands } from '../../../src/shared/structured-agent-session-composer'
import { mobileChatAgentName } from './mobile-host-agent-directory'
import { getMobileNativeChatCommands } from './mobile-native-chat-send-classification'

// Why: the menu is a plain ScrollView right above a streaming transcript, so it mounts a bounded
// number of rows; typing narrows the rest.
const MENU_ROWS_PER_GROUP = 10

export type MobileComposerStructuredCatalog = {
  /** What the session reported for its `/` menu; undefined until read or on an older host. */
  reported: readonly AgentSessionSlashCommand[] | undefined
  conversationCommands: readonly AgentSessionConversationCommand[]
  /** The host merges the shared skill catalog and translates picks, so a skill is `/name` on every
   *  engine. Absent on an older host, which keeps each engine's own sigil. */
  sharedSkills?: boolean
  /** The host serves consults, so `/debate` is offered. */
  consult?: boolean
  surfaceCommands?: readonly SlashCommandSuggestion[]
}

type SlashMenuInput = {
  agent: string | null
  structured: MobileComposerStructuredCatalog | undefined
  query: string
}

/**
 * The `/` menu, built by the same rules as desktop's. A structured chat offers the host's commands,
 * then the session's own commands and skills once it reported them; a terminal-backed chat keeps its
 * curated commands and no skills.
 */
function slashItems(
  { agent, structured, query }: SlashMenuInput,
  limit: number
): NativeChatPickerItem[] {
  if (!agent) {
    return []
  }
  const reported = structured?.reported
  const commands = structured
    ? structuredSessionSlashCommands(agent, structured.conversationCommands, reported, {
        consult: structured.consult === true
      })
    : getMobileNativeChatCommands(agent)
  const surfaceCommands = structured?.surfaceCommands
  const menuCommands = surfaceCommands?.length
    ? [
        ...surfaceCommands,
        ...commands.filter((command) => !surfaceCommands.some(({ name }) => name === command.name))
      ]
    : commands
  const skillSigil = structured?.sharedSkills
    ? '/'
    : (getNativeChatAgentProfile(agent)?.skillPrefix ?? '/')
  return buildNativeChatPickerItems(
    menuCommands,
    [],
    query,
    skillSigil,
    reported ? sessionReportedSkills(reported) : [],
    limit
  )
}

/** The rows the menu draws for a query: each group capped, since typing narrows the rest. */
export function mobileComposerSlashItems(input: SlashMenuInput): NativeChatPickerItem[] {
  return slashItems(input, MENU_ROWS_PER_GROUP)
}

/** Every skill the chat can invoke, as typed, by the menu's own rules but uncapped. */
export function mobileComposerSkillTokens(
  input: Omit<SlashMenuInput, 'query'>
): ReadonlySet<string> {
  return new Set(
    slashItems({ ...input, query: '' }, Infinity).flatMap((item) =>
      item.kind === 'skill' ? [item.token] : []
    )
  )
}

/** The menu narrowed to one kind, as the + sheet's Skills and Commands rows open it. A chat at rest
 *  may report its skills as plain commands, so a narrowing that leaves nothing shows everything. */
export function narrowedMenuItems(
  items: NativeChatPickerItem[],
  kind: NativeChatPickerItem['kind'] | null
): NativeChatPickerItem[] {
  const narrowed = kind ? items.filter((item) => item.kind === kind) : []
  return narrowed.length > 0 ? narrowed : items
}

/** The skill a draft leads with: a known skill token and a space. */
export function leadingSkillToken(draft: string, skillTokens: ReadonlySet<string>): string | null {
  const space = draft.indexOf(' ')
  if (space <= 0) {
    return null
  }
  const token = draft.slice(0, space)
  return skillTokens.has(token) ? token : null
}

/** An edit that cuts into the leading skill removes all of it: it is one unit, as desktop's
 *  skill pill is. Any other edit passes through as typed. */
export function draftAfterSkillEdit(previous: string, next: string, skillToken: string): string {
  const lead = `${skillToken} `
  if (next.startsWith(lead)) {
    return next
  }
  const rest = previous.slice(lead.length)
  return next.length < previous.length && next.endsWith(rest) ? rest : next
}

type SkillRow = Extract<NativeChatPickerItem, { kind: 'skill' }>

/** What a unified catalog skill row says beside its name; empty for a row the engine reported. */
export type MobileSkillRowMarkers = {
  sourceLabel: string | null
  /** The clash tag, or null when no other skill shares the name. */
  clashLabel: string | null
  clashPaths: readonly string[]
  pickToUse: boolean
}

export function mobileSkillRowMarkers(row: SkillRow): MobileSkillRowMarkers {
  const copies = row.clash?.paths.length ?? 0
  return {
    sourceLabel: row.source?.label ?? null,
    clashLabel: row.clash ? `${Math.max(copies, 2)} copies · this engine's runs` : null,
    clashPaths: row.clash?.paths ?? [],
    pickToUse: row.pickToUse === true
  }
}

export type MobileComposerMenuNotes = {
  pickToUse: string | null
  pending: string | null
}

const NO_NOTES: MobileComposerMenuNotes = { pickToUse: null, pending: null }

/** The copy above the skills when an engine can't load shared skills on its own. */
export function pickToUseNote(engineName: string): string {
  return `${engineName} can't load shared skills on its own. Picking one sends the agent a pointer to its SKILL.md; the agent won't choose shared skills by itself.`
}

/** The copy above the skills when this version of the engine is too old to load them. */
export function pickToUseVersionNote(engineName: string): string {
  return `This ${engineName} version can't load shared skills. Update it to use them without picking.`
}

/** The copy below the skills when the inventory moved on since this chat's engine started. */
export function pendingSkillChangesNote(
  reported: readonly AgentSessionSlashCommand[]
): string | null {
  const names = (pending: 'added' | 'removed'): string[] =>
    reported.flatMap((entry) =>
      entry.kind === 'skill' && entry.pending === pending ? [entry.name] : []
    )
  const added = names('added')
  const removed = names('removed')
  const count = added.length + removed.length
  if (count === 0) {
    return null
  }
  const parts = [
    ...(added.length > 0 ? [`${added.join(', ')} added`] : []),
    ...(removed.length > 0 ? [`${removed.join(', ')} no longer shared`] : [])
  ]
  const lead =
    count === 1
      ? "1 skill change applies on this chat's next start"
      : `${count} skill changes apply on this chat's next start`
  return `${lead}: ${parts.join(', ')}.`
}

/** The notes the menu draws around its skill rows; none unless a skill row is showing. */
export function mobileComposerMenuNotes(input: {
  agent: string | null
  agentHostId?: string | null
  structured: MobileComposerStructuredCatalog | undefined
  rows: readonly (NativeChatPickerItem | { kind: 'file' } | MobilePeerMenuRow)[]
}): MobileComposerMenuNotes {
  const skills = input.rows.filter((row): row is SkillRow => row.kind === 'skill')
  if (skills.length === 0 || !input.agent) {
    return NO_NOTES
  }
  const engineName = mobileChatAgentName(input.agent, input.agentHostId)
  const versionGated = input.structured?.reported?.some(
    (entry) => entry.kind === 'skill' && entry.pickToUseReason === 'cli-version'
  )
  return {
    pickToUse: skills.some((row) => row.pickToUse)
      ? versionGated
        ? pickToUseVersionNote(engineName)
        : pickToUseNote(engineName)
      : null,
    pending: input.structured?.reported ? pendingSkillChangesNote(input.structured.reported) : null
  }
}

/** One row of the `@@` menu: a peer to mention, or a line that explains what is (not) listed. */
export type MobilePeerMenuRow =
  | {
      kind: 'peer'
      id: string
      heading: string
      /** What follows `@@` once picked. */
      token: string
      detail: string | null
      /** The host's reason this peer can't be picked here; null when it can. */
      disabledReason: string | null
      /** The token is a harness waiting for its model, so the mention stays open. */
      open: boolean
      /** A saved peer's color; null on ad hoc and model rows. */
      color: PeerColorToken | null
    }
  | { kind: 'peer-note'; id: string; heading: string; text: string }

const SAVED_HEADING = 'Saved peers'
const AD_HOC_HEADING = 'Ad hoc on this host'

/** A harness's models, as the menu reads them: undefined while loading, null when none came. */
export type MobilePeerModels = readonly AgentSessionModelOption[] | null | undefined

/**
 * The `@@` menu for `query`, by desktop's rules. Without a `/` it lists the host's saved peers
 * (best match first, never filtered) then one ad hoc row per eligible harness; once the query holds
 * `<harness>/` it lists that harness's models. `roster` is undefined while the host is asked, and
 * null when it couldn't answer.
 */
export function mobileComposerPeerItems(input: {
  query: string
  roster: readonly ConsultRosterPeer[] | null | undefined
  modelsOf: (agent: string) => MobilePeerModels
}): MobilePeerMenuRow[] {
  const { query, roster } = input
  if (roster === undefined) {
    return [
      { kind: 'peer-note', id: 'peer:loading', heading: SAVED_HEADING, text: 'Loading peers…' }
    ]
  }
  if (roster === null) {
    return [
      {
        kind: 'peer-note',
        id: 'peer:unreachable',
        heading: SAVED_HEADING,
        text: "Couldn't read this host's peers. A @@name you type still reaches the host."
      }
    ]
  }
  const harnesses = roster.filter(
    (peer) => isAdHocHarnessRow(peer) && isPeerEligibleAgent(peer.agent)
  )
  const slash = query.indexOf('/')
  if (slash !== -1) {
    const agent = query.slice(0, slash)
    const harness = harnesses.find((peer) => peer.agent === agent)
    return harness && harness.unavailableReason === null
      ? peerModelRows(agent, query.slice(slash + 1), input.modelsOf(agent))
      : []
  }
  const saved = rankSavedPeers(
    roster.filter((peer) => peer.saved),
    query
  ).map((peer): MobilePeerMenuRow => ({
    kind: 'peer',
    id: `peer:saved:${peer.key}`,
    heading: SAVED_HEADING,
    token: peer.name,
    detail: [peer.agent, peer.model, peer.effort].filter(Boolean).join(' · '),
    disabledReason: peer.unavailableReason,
    open: false,
    color: peer.color
  }))
  const adHoc = harnesses.map((peer): MobilePeerMenuRow => ({
    kind: 'peer',
    id: `peer:harness:${peer.agent}`,
    heading: AD_HOC_HEADING,
    token: `${peer.agent}/`,
    detail: 'pick a model',
    disabledReason: peer.unavailableReason,
    open: true,
    color: null
  }))
  return [
    ...(saved.length > 0
      ? saved
      : [
          {
            kind: 'peer-note' as const,
            id: 'peer:no-saved',
            heading: SAVED_HEADING,
            text: 'No saved peers yet · save one in Settings on desktop'
          }
        ]),
    ...adHoc
  ]
}

function peerModelRows(
  agent: string,
  typedModel: string,
  models: MobilePeerModels
): MobilePeerMenuRow[] {
  const heading = `Models of ${agent}`
  if (!models) {
    return [
      {
        kind: 'peer-note',
        id: `peer:models:${agent}:status`,
        heading,
        text: models === undefined ? 'Loading models…' : `No models listed for ${agent}`
      }
    ]
  }
  const wanted = typedModel.toLowerCase()
  return models
    .filter((model) => isSpellablePeerModel(model.id) && model.id.toLowerCase().includes(wanted))
    .slice(0, MENU_ROWS_PER_GROUP)
    .map((model): MobilePeerMenuRow => ({
      kind: 'peer',
      id: `peer:model:${agent}/${model.id}`,
      heading,
      token: `${agent}/${model.id}`,
      detail: model.label && model.label !== model.id ? model.label : null,
      disabledReason: null,
      open: false,
      color: null
    }))
}

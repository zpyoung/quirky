import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AgentSessionModelOption } from '../../../src/shared/agent-session-wire'
import { DEBATE_COMMAND_PREFIX } from '../../../src/shared/consult/consult-debate-command'
import type { ConsultRosterPeer } from '../../../src/shared/rpc-contract/consult-params'
import {
  applyAutocomplete,
  detectAutocompleteTrigger,
  rankSuggestions
} from './mobile-native-chat-autocomplete'
import {
  draftAfterSkillEdit,
  narrowedMenuItems,
  leadingSkillToken,
  mobileComposerMenuNotes,
  mobileComposerPeerItems,
  mobileComposerSkillTokens,
  mobileComposerSlashItems,
  type MobileComposerStructuredCatalog,
  type MobilePeerModels
} from './mobile-native-chat-composer-menu'
import { useMobileHostAgentsVersion, useMobileScreenAgentHostId } from './use-mobile-plugin-agent'
import { composerMenuInsertText, type ComposerMenuRow } from './MobileNativeChatComposerMenu'

type Selection = { start: number; end: number }

/** What the `@@` menu asks the chat's host: its consult roster, and a harness's models. Each answers
 *  null when the host couldn't. */
export type MobileComposerPeerSource = {
  roster: () => Promise<readonly ConsultRosterPeer[] | null>
  models: (agent: string) => Promise<readonly AgentSessionModelOption[] | null>
}

/**
 * The roster and models behind the `@@` menu. The roster is read each time the menu opens, since a
 * saved peer or an install may have changed since; a harness's models once per opening.
 */
function usePeerMenuSource(source: MobileComposerPeerSource | undefined, query: string | null) {
  const open = source !== undefined && query !== null
  const [roster, setRoster] = useState<readonly ConsultRosterPeer[] | null | undefined>(undefined)
  const [models, setModels] = useState<ReadonlyMap<string, MobilePeerModels>>(new Map())
  useEffect(() => {
    if (!open || !source) {
      return
    }
    let stale = false
    setRoster(undefined)
    setModels(new Map())
    void source.roster().then((peers) => {
      if (!stale) {
        setRoster(peers)
      }
    })
    return () => {
      stale = true
    }
  }, [open, source])
  const slash = query?.indexOf('/') ?? -1
  const modelAgent = query !== null && slash !== -1 ? query.slice(0, slash) : null
  const asked = modelAgent !== null && models.has(modelAgent)
  useEffect(() => {
    if (!open || !source || modelAgent === null || asked) {
      return
    }
    setModels((held) => new Map(held).set(modelAgent, undefined))
    void source.models(modelAgent).then((listed) => {
      setModels((held) => new Map(held).set(modelAgent, listed))
    })
  }, [asked, modelAgent, open, source])
  const modelsOf = useCallback((agent: string) => models.get(agent), [models])
  return { roster, modelsOf }
}
/** Opening the menu from the + sheet narrows it to what that row named. */
type MenuKind = 'skill' | 'command'

/**
 * The composer's draft and the `/`/`@` menu over it.
 *
 * A picked skill leads the draft as `<token> `, which is exactly what a send carries; the field
 * draws that token highlighted and treats it as one unit.
 */
export function useMobileNativeChatComposerMenu(input: {
  value: string
  onChangeText: (text: string) => void
  agent: string | null
  /** Undefined on a terminal-backed chat. */
  structuredCatalog: MobileComposerStructuredCatalog | undefined
  filePaths: readonly string[]
  onNeedFiles?: (query: string) => void
  /** The `/` menu opened; the session's list may have changed since it was read. */
  onSlashMenuOpen?: () => void
  /** Absent where the host serves no consults, which leaves `@@` without a menu. */
  peers?: MobileComposerPeerSource
  focusField: () => void
}) {
  const { value, onChangeText, agent, structuredCatalog, filePaths } = input
  const agentHostId = useMobileScreenAgentHostId()
  const [cursor, setCursor] = useState(0)
  // Drives the caret only right after an insert; a permanently controlled `selection` breaks
  // manual caret placement in React Native.
  const [pendingSelection, setPendingSelection] = useState<Selection | null>(null)
  const [menuKind, setMenuKind] = useState<MenuKind | null>(null)

  const skillTokens = useMemo(
    () => mobileComposerSkillTokens({ agent, structured: structuredCatalog }),
    [agent, structuredCatalog]
  )
  const skillToken = leadingSkillToken(value, skillTokens)
  const setDraft = (next: string): void => {
    // The narrowed menu lasts while its `/` does.
    if (!next.startsWith('/')) {
      setMenuKind(null)
    }
    onChangeText(next)
  }
  const onFieldChange = (next: string): void => {
    const draft = skillToken ? draftAfterSkillEdit(value, next, skillToken) : next
    setDraft(draft)
    if (draft !== next) {
      placeCaret(0)
    }
  }

  const trigger = useMemo(() => detectAutocompleteTrigger(value, cursor), [value, cursor])
  // Keyed on what the menu shows, so a caret move inside the same query rebuilds nothing.
  const menuMode = trigger?.kind ?? null
  const menuQuery = trigger?.query ?? ''
  const peerSource = usePeerMenuSource(input.peers, menuMode === 'peer' ? menuQuery : null)
  const { roster: peerRoster, modelsOf } = peerSource
  const rows = useMemo<ComposerMenuRow[]>(() => {
    if (menuMode === 'peer') {
      return input.peers
        ? mobileComposerPeerItems({ query: menuQuery, roster: peerRoster, modelsOf })
        : []
    }
    if (menuMode === 'file') {
      return rankSuggestions(filePaths, menuQuery).map((path) => ({
        kind: 'file' as const,
        id: `file:${path}`,
        path
      }))
    }
    if (menuMode !== 'slash') {
      return []
    }
    const items = mobileComposerSlashItems({
      agent,
      structured: structuredCatalog,
      query: menuQuery
    })
    return narrowedMenuItems(items, menuKind)
  }, [
    agent,
    filePaths,
    input.peers,
    menuKind,
    menuMode,
    menuQuery,
    modelsOf,
    peerRoster,
    structuredCatalog
  ])

  const hostAgentsVersion = useMobileHostAgentsVersion()
  const notes = useMemo(
    () =>
      menuMode === 'slash'
        ? mobileComposerMenuNotes({ agent, agentHostId, structured: structuredCatalog, rows })
        : undefined,
    [agent, agentHostId, hostAgentsVersion, menuMode, rows, structuredCatalog]
  )

  const { onNeedFiles, onSlashMenuOpen } = input
  useEffect(() => {
    if (trigger?.kind === 'file') {
      onNeedFiles?.(trigger.query)
    }
  }, [onNeedFiles, trigger?.kind, trigger?.query])
  const slashOpen = trigger?.kind === 'slash'
  useEffect(() => {
    if (slashOpen) {
      onSlashMenuOpen?.()
    }
  }, [onSlashMenuOpen, slashOpen])

  const placeCaret = (at: number): void => {
    setCursor(at)
    setPendingSelection({ start: at, end: at })
  }

  const pick = (row: ComposerMenuRow): void => {
    if (
      !trigger ||
      row.kind === 'peer-note' ||
      (row.kind === 'peer' && row.disabledReason !== null)
    ) {
      return
    }
    setMenuKind(null)
    // On the page a tapped row takes focus from the field; typing goes on where the pick left off.
    input.focusField()
    if (row.kind === 'skill') {
      const rest = value.slice(trigger.end).trimStart()
      onChangeText(`${row.token} ${rest}`)
      placeCaret(row.token.length + 1)
      return
    }
    // picking /debate fills in its peer mention, as desktop's row does, and opens the `@@` menu
    const debate = row.kind === 'command' && row.token === DEBATE_COMMAND_PREFIX.trimEnd()
    const next = applyAutocomplete(
      value,
      trigger,
      debate ? `${DEBATE_COMMAND_PREFIX}@@` : composerMenuInsertText(row),
      { open: debate || (row.kind === 'peer' && row.open) }
    )
    setDraft(next.text)
    placeCaret(next.cursor)
  }

  /** The + sheet's Skills and Commands rows: a leading `/` opens the menu, narrowed. */
  const openSlashMenu = (kind: MenuKind): void => {
    // A skill already picked is replaced by the next one.
    const rest = (skillToken ? value.slice(skillToken.length + 1) : value).trimStart()
    onChangeText(rest ? `/ ${rest}` : '/')
    setMenuKind(kind)
    placeCaret(1)
    input.focusField()
  }

  /** The + sheet's Workspace file row: an `@` at the caret opens the file search. */
  const openFileMenu = (): void => {
    const before = value.slice(0, cursor)
    const lead = before.length === 0 || /\s$/.test(before) ? '@' : ' @'
    setDraft(before + lead + value.slice(cursor))
    placeCaret(before.length + lead.length)
    input.focusField()
  }

  return {
    onFieldChange,
    skillToken,
    skillCount: skillTokens.size,
    rows,
    notes,
    pick,
    openSlashMenu,
    openFileMenu,
    pendingSelection,
    placeCaret,
    onSelectionChange: (selection: Selection): void => {
      setCursor(selection.end)
      setPendingSelection(null)
    },
    resetCursor: () => setCursor(0)
  }
}

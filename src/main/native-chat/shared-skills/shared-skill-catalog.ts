import { basename, join } from 'node:path'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session-wire'
import type {
  SharedSkillEngineView,
  SharedSkillLaunch,
  SharedSkillViewEntry
} from '../../../shared/native-chat-shared-skills'

type Commands = AgentSessionSlashCommand[] | null

/** The path a unified row and a `skill-use` item carry for an entry: the file the engine selects
 *  the skill by (Codex reports the realpath it loaded), else the canonical copy. */
export function sharedSkillRowPath(
  view: Pick<SharedSkillEngineView, 'engine'>,
  entry: SharedSkillViewEntry
): string {
  return view.engine === 'codex' && entry.enginePath ? entry.enginePath : entry.skill.skillFilePath
}

/** Every SKILL.md path that names this entry: each copy, the engine's own file, and the native
 *  copy. */
export function sharedSkillEntryPaths(entry: SharedSkillViewEntry): string[] {
  return [
    ...new Set([
      ...entry.skill.copies,
      ...(entry.enginePath ? [entry.enginePath] : []),
      ...(entry.nativePath ? [entry.nativePath] : [])
    ])
  ]
}

/** The SKILL.md paths a delivered entry has inside the chat's bundle, which an engine reads
 *  through when it loads the skill from a link. */
export function sharedSkillBundleLinkPaths(
  launch: Pick<SharedSkillLaunch, 'bundle'>,
  entry: SharedSkillViewEntry
): string[] {
  const { bundle } = launch
  if (!bundle) {
    return []
  }
  if (entry.skill.source.kind === 'quirky') {
    if (!bundle.quirky) {
      return []
    }
    const folder = basename(entry.skill.directoryPath)
    return [
      join(bundle.quirky.skillRoot, folder, 'SKILL.md'),
      join(bundle.quirky.pluginDir, 'skills', folder, 'SKILL.md')
    ]
  }
  if (!entry.linkName) {
    return []
  }
  return [
    join(bundle.skillRoot, entry.linkName, 'SKILL.md'),
    join(bundle.pluginDir, 'skills', entry.linkName, 'SKILL.md')
  ]
}

/** The view entry a SKILL.md path names, whichever copy of it the path is. */
export function findSharedSkillEntryByPath(
  view: SharedSkillEngineView,
  path: string
): SharedSkillViewEntry | undefined {
  return view.entries.find((entry) => sharedSkillEntryPaths(entry).includes(path))
}

type EntryIndex = (row: AgentSessionSlashCommand) => SharedSkillViewEntry | undefined

/** Codex reports each skill by the file it loaded, so it matches by path; every other engine
 *  lists the name it accepts, whatever kind the row claims to be. */
function entryIndexFor(view: SharedSkillEngineView): EntryIndex {
  if (view.engine === 'codex') {
    const byPath = new Map<string, SharedSkillViewEntry>()
    for (const entry of view.entries) {
      for (const path of sharedSkillEntryPaths(entry)) {
        if (!byPath.has(path)) {
          byPath.set(path, entry)
        }
      }
    }
    return (row) => (row.path === undefined ? undefined : byPath.get(row.path))
  }
  const byName = new Map<string, SharedSkillViewEntry>()
  for (const entry of view.entries) {
    if (!byName.has(entry.engineName)) {
      byName.set(entry.engineName, entry)
    }
  }
  return (row) => byName.get(row.name)
}

function unifiedRow(
  view: Pick<SharedSkillEngineView, 'engine' | 'pickToUseReason'>,
  entry: SharedSkillViewEntry,
  engineRow: AgentSessionSlashCommand | undefined,
  pending: 'added' | 'removed' | undefined
): AgentSessionSlashCommand {
  const { skill } = entry
  const description = skill.description || engineRow?.description
  return {
    name: skill.displayName,
    kind: 'skill',
    ...(description ? { description } : {}),
    ...(engineRow?.argumentHint ? { argumentHint: engineRow.argumentHint } : {}),
    path: sharedSkillRowPath(view, entry),
    source: skill.source,
    ...(entry.clash ? { clash: entry.clash } : {}),
    ...(entry.state === 'pickToUse'
      ? { pickToUse: true as const, pickToUseReason: view.pickToUseReason ?? ('engine' as const) }
      : {}),
    ...(pending ? { pending } : {})
  }
}

function mergeCatalog(
  engineCommands: Commands,
  launch: SharedSkillLaunch,
  fresh: SharedSkillEngineView | undefined
): Commands {
  const { view } = launch
  const entryFor = entryIndexFor(view)
  const matched = new Map<SharedSkillViewEntry, AgentSessionSlashCommand>()
  const passedThrough: AgentSessionSlashCommand[] = []
  for (const row of engineCommands ?? []) {
    const entry = entryFor(row)
    if (!entry) {
      passedThrough.push(row)
    } else if (!matched.has(entry)) {
      matched.set(entry, row)
    }
  }

  const freshByKey = fresh ? new Map(fresh.entries.map((entry) => [entry.skill.key, entry])) : null
  const launchedHash = new Map(
    launch.snapshot.entries.map((entry) => [entry.key, entry.contentHash])
  )
  const skills: AgentSessionSlashCommand[] = view.entries.map((entry) => {
    const current = freshByKey?.get(entry.skill.key)
    const launchedWith = launchedHash.get(entry.skill.key) ?? entry.skill.contentHash
    const gone = freshByKey !== null && (!current || current.skill.contentHash !== launchedWith)
    return unifiedRow(view, entry, matched.get(entry), gone ? 'removed' : undefined)
  })
  if (fresh) {
    for (const entry of fresh.entries) {
      if (!launchedHash.has(entry.skill.key)) {
        skills.push(unifiedRow(fresh, entry, undefined, 'added'))
      }
    }
  }
  skills.sort((left, right) => left.name.localeCompare(right.name))

  if (engineCommands === null && skills.length === 0) {
    return null
  }
  return [...passedThrough, ...skills]
}

const NO_COMMANDS: object = {}
const NO_FRESH_VIEW: object = {}
const mergeMemo = new WeakMap<object, WeakMap<object, WeakMap<object, Commands>>>()

/**
 * The `/` list a client shows: the engine's own rows, with every skill row replaced by the
 * unified row of the skill it names and every skill the engine could not list added, pick-to-use
 * ones included. Engine rows come first in the engine's order, then skills by display name.
 * `fresh` is a view built now; skills it holds that the engine was not started with are marked
 * `pending: 'added'`, and ones it dropped or changed `pending: 'removed'`. With no launch the
 * engine's list is returned untouched. The same array comes back while the inputs are the same
 * objects, so a subscriber's change check stays quiet between real changes.
 */
export function mergeSharedSkillCatalog(
  engineCommands: Commands,
  launch: SharedSkillLaunch | undefined,
  fresh?: SharedSkillEngineView
): Commands {
  if (!launch) {
    return engineCommands
  }
  const byLaunch = mergeMemo.get(engineCommands ?? NO_COMMANDS) ?? new WeakMap()
  mergeMemo.set(engineCommands ?? NO_COMMANDS, byLaunch)
  const byFresh = byLaunch.get(launch) ?? new WeakMap()
  byLaunch.set(launch, byFresh)
  const freshKey = fresh ?? NO_FRESH_VIEW
  if (byFresh.has(freshKey)) {
    return byFresh.get(freshKey) ?? null
  }
  const merged = mergeCatalog(engineCommands, launch, fresh)
  byFresh.set(freshKey, merged)
  return merged
}

const projectionMemo = new WeakMap<AgentSessionSlashCommand[], AgentSessionSlashCommand[]>()

/**
 * What one client is sent. A client that does not declare the unified catalog gets no
 * `pending: 'added'` rows, which it would offer as runnable, and removed rows without the marker.
 * The same array comes back while the input is the same object.
 */
export function projectSharedSkillCatalog(
  commands: Commands,
  clientSupportsCatalog: boolean
): Commands {
  if (commands === null || clientSupportsCatalog || !commands.some((row) => row.pending)) {
    return commands
  }
  const cached = projectionMemo.get(commands)
  if (cached) {
    return cached
  }
  const projected = commands
    .filter((row) => row.pending !== 'added')
    .map((row) => {
      if (row.pending === undefined) {
        return row
      }
      const { pending: _pending, ...rest } = row
      return rest
    })
  projectionMemo.set(commands, projected)
  return projected
}

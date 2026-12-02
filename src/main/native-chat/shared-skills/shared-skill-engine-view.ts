import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type {
  NativeChatSkillEngine,
  SharedSkill,
  SharedSkillChannel,
  SharedSkillCopyOrigin,
  SharedSkillEngineHomes,
  SharedSkillEngineView,
  SharedSkillInventory,
  SharedSkillState,
  SharedSkillViewEntry
} from '../../../shared/native-chat-shared-skills'
import { engineNativeRoots, isPathWithin } from './engine-native-roots'

const QUIRKY_CLAUDE_PLUGIN_NAME = 'quirky-native-chat'

/**
 * The channel an engine takes extra skills through when its CLI supports it. A launch that finds
 * the CLI too old or its inline config unusable falls back to `none` itself.
 */
export function staticSharedSkillChannel(engine: NativeChatSkillEngine): SharedSkillChannel {
  switch (engine) {
    case 'claude':
      return 'claude'
    case 'codex':
      return 'codex-roots'
    case 'pi':
      return 'pi-skill'
    case 'opencode':
    case 'opencode2':
      return 'opencode-paths'
    case 'grok':
    case 'omp':
      return 'plugin-dir'
    case 'antigravity':
    case 'acp-other':
      return 'none'
  }
}

function envHome(env: NodeJS.ProcessEnv, name: string): string | null {
  const value = env[name]?.trim()
  return value && isAbsolute(value) ? value : null
}

/**
 * Where each engine keeps its config on this host. The chat's own engine passes its account home
 * in `accountHomes`; every other engine falls back to the host process environment, then to its
 * default folder.
 */
export function sharedSkillEngineHomes(input: {
  homeDir: string
  accountHomes?: Partial<SharedSkillEngineHomes>
  env?: NodeJS.ProcessEnv
}): SharedSkillEngineHomes {
  const env = input.env ?? process.env
  const accounts = input.accountHomes ?? {}
  return {
    claude: accounts.claude ?? envHome(env, 'CLAUDE_CONFIG_DIR') ?? join(input.homeDir, '.claude'),
    codex: accounts.codex ?? envHome(env, 'CODEX_HOME') ?? join(input.homeDir, '.codex'),
    pi: accounts.pi ?? envHome(env, 'PI_CODING_AGENT_DIR') ?? join(input.homeDir, '.pi', 'agent'),
    grok: accounts.grok ?? envHome(env, 'GROK_HOME') ?? join(input.homeDir, '.grok')
  }
}

type NativeCopy = {
  native: boolean
  nativePath: string | undefined
  /** The copy the engine loads, when the inventory recorded where each copy came from. */
  origin: SharedSkillCopyOrigin | undefined
}

type Contender = { skill: SharedSkill } & NativeCopy

function folderOf(skill: SharedSkill, nativePath?: string): string {
  return basename(dirname(nativePath ?? skill.skillFilePath))
}

function pluginOf(skill: SharedSkill): string {
  return skill.pluginName ?? skill.source.label
}

function originPluginOf(origin: SharedSkillCopyOrigin): string {
  return origin.pluginName ?? origin.source.label
}

function isQuirky(skill: SharedSkill): boolean {
  return skill.source.kind === 'quirky'
}

function loadsOrigin(
  origin: SharedSkillCopyOrigin,
  engine: NativeChatSkillEngine,
  roots: readonly string[]
): boolean {
  return (
    roots.some(
      (root) =>
        origin.rootPath === root ||
        isPathWithin(origin.loadPath, root) ||
        isPathWithin(origin.path, root)
    ) ||
    (engine === 'claude' && origin.pluginHost === 'claude') ||
    (engine === 'codex' && origin.pluginHost === 'codex')
  )
}

/** Whether `engine` loads some copy itself, and which copy: the first recorded origin it reads,
 *  else one under its own roots, else the canonical copy when the inventory saw it arrive through
 *  a symlinked folder or enabled plugin. */
function nativeCopyFor(
  skill: SharedSkill,
  engine: NativeChatSkillEngine,
  roots: readonly string[],
  codexPluginCache: string
): NativeCopy {
  const origin = skill.copyOrigins?.find((candidate) => loadsOrigin(candidate, engine, roots))
  if (origin) {
    return { native: true, nativePath: origin.path, origin }
  }
  const underRoots = skill.copies.find((copy) => roots.some((root) => isPathWithin(copy, root)))
  if (underRoots) {
    return { native: true, nativePath: underRoots, origin: undefined }
  }
  if (skill.nativeTo?.includes(engine)) {
    return { native: true, nativePath: skill.skillFilePath, origin: undefined }
  }
  if (skill.nativeTo === undefined && skill.source.kind === 'plugin') {
    const inCodexCache = skill.copies.some((copy) => isPathWithin(copy, codexPluginCache))
    const owner: NativeChatSkillEngine = inCodexCache ? 'codex' : 'claude'
    if (owner === engine) {
      return { native: true, nativePath: skill.skillFilePath, origin: undefined }
    }
  }
  return { native: false, nativePath: undefined, origin: undefined }
}

function linkNameBase(displayName: string): string {
  const flat = displayName.replaceAll(':', '--').replace(/[\\/\0]/g, '-')
  return flat === '' || flat === '.' || flat === '..' ? '_' : flat
}

/** One folder name per skill for the bundle; a name already taken gets `-2`, `-3`, and so on. */
function assignLinkNames(skills: readonly SharedSkill[]): Map<string, string> {
  const taken = new Set<string>()
  const names = new Map<string, string>()
  for (const skill of skills) {
    const base = linkNameBase(skill.displayName)
    let name = base
    for (let suffix = 2; taken.has(name); suffix += 1) {
      name = `${base}-${suffix}`
    }
    taken.add(name)
    names.set(skill.key, name)
  }
  return names
}

type EngineNameInput = {
  skill: SharedSkill
  state: SharedSkillState
  nativePath?: string
  origin?: SharedSkillCopyOrigin
}

function claudeEngineName(entry: EngineNameInput, linkName: string | undefined): string {
  const { skill, state, origin } = entry
  if (state === 'native' && origin) {
    const folder = basename(dirname(origin.loadPath))
    return origin.source.kind === 'plugin' ? `${originPluginOf(origin)}:${folder}` : folder
  }
  if (state === 'native') {
    const folder = folderOf(skill, entry.nativePath)
    return skill.source.kind === 'plugin' ? `${pluginOf(skill)}:${folder}` : folder
  }
  if (isQuirky(skill)) {
    return `${QUIRKY_CLAUDE_PLUGIN_NAME}:${folderOf(skill)}`
  }
  if (skill.source.kind === 'plugin') {
    return `${pluginOf(skill)}:${folderOf(skill)}`
  }
  return state === 'delivered' && linkName ? linkName : folderOf(skill)
}

function engineNameFor(
  engine: NativeChatSkillEngine,
  entry: EngineNameInput,
  linkName: string | undefined
): string {
  switch (engine) {
    case 'claude':
      return claudeEngineName(entry, linkName)
    case 'pi':
      return `skill:${entry.skill.frontmatterName}`
    case 'codex':
    case 'opencode':
    case 'opencode2':
    case 'grok':
    case 'omp':
    case 'antigravity':
    case 'acp-other':
      return entry.skill.frontmatterName
  }
}

/** Plugin names whose skills Claude already loads, so a delivered plugin of the same name would
 *  put two `<plugin>:<skill>` namespaces on one name. */
function claudePluginNames(contenders: readonly Contender[]): Set<string> {
  return new Set(
    contenders.flatMap(({ skill, native, origin }) => {
      if (!native) {
        return []
      }
      if (origin) {
        return origin.source.kind === 'plugin' ? [originPluginOf(origin)] : []
      }
      return skill.source.kind === 'plugin' ? [pluginOf(skill)] : []
    })
  )
}

function winnerOf(
  group: readonly Contender[]
): { winner: Contender; clash: string[] | null } | null {
  const candidates = group.filter(({ skill, native }) => native || skill.shared)
  if (candidates.length === 0) {
    return null
  }
  const winner = candidates.find(({ native }) => native) ?? candidates[0]
  return {
    winner,
    clash: candidates.length > 1 ? candidates.map(({ skill }) => skill.skillFilePath) : null
  }
}

/**
 * One engine's picture of the inventory. Each skill ends in one state: `native` (the engine loads
 * it itself, and its own copy wins any name clash), `delivered` (handed over at launch through
 * `channel`), or `pickToUse` (no channel, so it runs only when the owner picks it). A skill that
 * is switched off and not native is absent. `inventory.skills` must run in precedence order: the
 * first copy of a clashing name wins when the engine has no copy of its own. `homeDir` is the
 * host's home, for the engine roots that sit under it.
 */
export function sharedSkillEngineView(
  inventory: SharedSkillInventory,
  engine: NativeChatSkillEngine,
  channel: SharedSkillChannel,
  homes: SharedSkillEngineHomes,
  workspacePath: string | null,
  homeDir: string = homedir()
): SharedSkillEngineView {
  const roots = engineNativeRoots(engine, homeDir, homes, workspacePath)
  const codexPluginCache = join(homes.codex, 'plugins', 'cache')
  const contenders = inventory.skills.map((skill): Contender => ({
    skill,
    ...nativeCopyFor(skill, engine, roots, codexPluginCache)
  }))
  const groups = new Map<string, Contender[]>()
  for (const contender of contenders) {
    const name = contender.skill.displayName
    groups.set(name, [...(groups.get(name) ?? []), contender])
  }
  const claudeNamespaces = engine === 'claude' ? claudePluginNames(contenders) : new Set<string>()
  const delivers = channel !== 'none'

  const staged: {
    skill: SharedSkill
    state: SharedSkillState
    nativePath: string | undefined
    origin: SharedSkillCopyOrigin | undefined
    clash: string[] | null
  }[] = []
  for (const group of groups.values()) {
    const decided = winnerOf(group)
    if (!decided) {
      continue
    }
    const { skill, native, nativePath, origin } = decided.winner
    const namespaceTaken =
      !native &&
      !isQuirky(skill) &&
      skill.source.kind === 'plugin' &&
      claudeNamespaces.has(pluginOf(skill))
    const state: SharedSkillState = native
      ? 'native'
      : delivers && !namespaceTaken
        ? 'delivered'
        : 'pickToUse'
    staged.push({ skill, state, nativePath, origin, clash: decided.clash })
  }
  staged.sort(
    (left, right) =>
      left.skill.displayName.localeCompare(right.skill.displayName) ||
      left.skill.key.localeCompare(right.skill.key)
  )

  const bundled = staged.filter(({ skill, state }) => state === 'delivered' && !isQuirky(skill))
  const linkNames = assignLinkNames(bundled.map(({ skill }) => skill))
  const entries = staged.map(
    ({ skill, state, nativePath, origin, clash }): SharedSkillViewEntry => {
      const linkName =
        state === 'delivered' && !isQuirky(skill) ? linkNames.get(skill.key) : undefined
      return {
        skill,
        state,
        engineName: engineNameFor(engine, { skill, state, nativePath, origin }, linkName),
        ...(engine === 'codex'
          ? {
              enginePath:
                state === 'native' ? (nativePath ?? skill.skillFilePath) : skill.skillFilePath
            }
          : {}),
        ...(state === 'native' && nativePath ? { nativePath } : {}),
        ...(linkName ? { linkName } : {}),
        ...(clash ? { clash: { paths: clash } } : {})
      }
    }
  )
  return { engine, channel, entries }
}

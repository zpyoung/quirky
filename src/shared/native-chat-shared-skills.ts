// Shapes shared by the host's skill inventory, the engine views built from it, and the clients
// that draw the unified catalog. Pure types and constants: renderer and mobile import this too.

export type NativeChatSkillEngine =
  | 'claude'
  | 'codex'
  | 'pi'
  | 'opencode'
  | 'opencode2'
  | 'grok'
  | 'omp'
  | 'antigravity'
  | 'acp-other'

export type SharedSkillSourceKind = 'personal' | 'project' | 'plugin' | 'quirky'
export type SharedSkillSource = { kind: SharedSkillSourceKind; label: string }
export type SharedSkillEngineHomes = { claude: string; codex: string; pi: string; grok: string }

/** One way a SKILL.md reached the inventory. An identical-copy merge keeps one of these per copy
 *  and root, so an engine that loads a skill through a specific copy gets that copy's identity. */
export type SharedSkillCopyOrigin = {
  /** realpath of this copy's SKILL.md. */
  path: string
  /** SKILL.md as `rootPath` walked it, symlinks unresolved; its folder name is what an engine
   *  reading that root lists. */
  loadPath: string
  source: SharedSkillSource
  pluginName?: string
  /** The scan root that reached this copy. */
  rootPath: string
  /** Set when the copy sits under an enabled plugin of that engine. */
  pluginHost?: 'claude' | 'codex'
}

export type SharedSkill = {
  /** stablePathId of the canonical SKILL.md realpath. */
  key: string
  displayName: string
  frontmatterName: string
  description: string
  source: SharedSkillSource
  pluginName?: string
  /** Canonical copy, realpath. */
  directoryPath: string
  /** Canonical copy, realpath. */
  skillFilePath: string
  /** Every SKILL.md realpath with identical bytes, canonical first. */
  copies: string[]
  /** sha256 hex of SKILL.md. */
  contentHash: string
  shared: boolean
  /** Engines that already load some copy from their own folders or enabled plugins, as found when
   *  the inventory was built. It sees symlinked folders and plugin ownership, which a copy's
   *  realpath alone cannot show. */
  nativeTo?: NativeChatSkillEngine[]
  /** Every copy's origin, canonical copy's first. */
  copyOrigins?: SharedSkillCopyOrigin[]
}

export type SharedSkillInventory = { skills: SharedSkill[]; builtAt: number }

export type SharedSkillChannel =
  | 'claude'
  | 'codex-roots'
  | 'pi-skill'
  | 'opencode-paths'
  | 'plugin-dir'
  | 'none'

export type SharedSkillState = 'native' | 'delivered' | 'pickToUse'

/** Why an engine's view has no channel: the engine never takes extra skills (`engine`), or this
 *  install's version or config is too old or unusable to (`cli-version`). */
export type SharedSkillPickToUseReason = 'engine' | 'cli-version'

export type SharedSkillViewEntry = {
  skill: SharedSkill
  state: SharedSkillState
  /** What the engine lists and accepts for this skill. */
  engineName: string
  /** Codex only. */
  enginePath?: string
  /** The engine's own copy when native. */
  nativePath?: string
  /** Bundle link name when delivered by the bundle. */
  linkName?: string
  clash?: { paths: string[] }
}

export type SharedSkillEngineView = {
  engine: NativeChatSkillEngine
  channel: SharedSkillChannel
  /** Set when `channel` is `none`; absent reads as `engine`. */
  pickToUseReason?: SharedSkillPickToUseReason
  entries: SharedSkillViewEntry[]
}

export type SharedSkillLaunchSnapshot = {
  builtAt: number
  entries: { key: string; contentHash: string; state: SharedSkillState }[]
}

export type SharedSkillBundle = {
  root: string
  skillRoot: string
  claudeAddDir: string
  claudePluginDirs: string[]
  pluginDir: string
  /** Links to only the shared Quirky skills, for a launch where some Quirky skill is switched
   *  off: a skills folder for engines that scan one, and a Claude plugin named
   *  `quirky-native-chat`. */
  quirky?: { skillRoot: string; pluginDir: string }
}

export type SharedSkillLaunch = {
  view: SharedSkillEngineView
  bundle: SharedSkillBundle | null
  /** Some Quirky skill is switched off, so the engine gets Quirky's skills only through
   *  `bundle.quirky`, never through the folder they ship in. */
  quirkyFiltered?: boolean
  snapshot: SharedSkillLaunchSnapshot
  deliveryRefused: boolean
  /** Host-only: `dev:ino` of the file each SKILL.md path the view lists named when the launch was
   *  built, so a read can prove it opened that same file. */
  fileIds?: ReadonlyMap<string, string>
}

export type SharedSkillUse = {
  name: string
  path: string
  source: SharedSkillSource
  origin: 'picked' | 'agent'
}

/** Host-advertised: the host merges the unified catalog and translates skill sends. */
export const AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY = 'agent-session.shared-skills.v1'
/** Client-declared: the client draws the unified catalog's tags, markers and pending rows. */
export const AGENT_SESSION_SHARED_SKILL_CATALOG_CAPABILITY = 'agent-session.shared-skill-catalog.v1'
/** Client-declared: the client draws `skill-use` journal items. */
export const AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY = 'agent-session.skill-use-item.v1'

const SKILL_ENGINES: ReadonlySet<string> = new Set<NativeChatSkillEngine>([
  'claude',
  'codex',
  'pi',
  'opencode',
  'opencode2',
  'grok',
  'omp',
  'antigravity'
])

/** Agents that run Claude Code's skill rules under their own id, matching `skillSourceOwner:
 *  'claude'` in native-chat-agent-profiles. */
const CLAUDE_VARIANT_AGENTS: ReadonlySet<string> = new Set(['openclaude'])

function isNamedSkillEngine(agent: string): agent is Exclude<NativeChatSkillEngine, 'acp-other'> {
  return SKILL_ENGINES.has(agent)
}

/** The skill engine a native chat's agent id belongs to; a Claude Code variant such as
 *  `openclaude` shares `claude`, and an agent Quirky has no skill rules for is `acp-other`. */
export function nativeChatSkillEngineFor(agent: string): NativeChatSkillEngine {
  if (CLAUDE_VARIANT_AGENTS.has(agent)) {
    return 'claude'
  }
  return isNamedSkillEngine(agent) ? agent : 'acp-other'
}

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
}

export type SharedSkillLaunch = {
  view: SharedSkillEngineView
  bundle: SharedSkillBundle | null
  snapshot: SharedSkillLaunchSnapshot
  deliveryRefused: boolean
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

function isNamedSkillEngine(agent: string): agent is Exclude<NativeChatSkillEngine, 'acp-other'> {
  return SKILL_ENGINES.has(agent)
}

/** The skill engine a native chat's agent id belongs to; an agent Quirky has no skill rules for is
 *  `acp-other`. */
export function nativeChatSkillEngineFor(agent: string): NativeChatSkillEngine {
  return isNamedSkillEngine(agent) ? agent : 'acp-other'
}

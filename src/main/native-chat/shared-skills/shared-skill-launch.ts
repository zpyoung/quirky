import { homedir } from 'node:os'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session-account-home'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import {
  nativeChatSkillEngineFor,
  type NativeChatSkillEngine,
  type SharedSkillChannel,
  type SharedSkillEngineHomes,
  type SharedSkillEngineView,
  type SharedSkillLaunch
} from '../../../shared/native-chat-shared-skills'
import { buildSharedSkillInventory } from './shared-skill-inventory'
import { buildSharedSkillLaunchSnapshot, materializeSharedSkillBundle } from './shared-skill-bundle'
import { sharedSkillEngineHomes, sharedSkillEngineView } from './shared-skill-engine-view'
import type { SharedSkillSessionRegistry } from './shared-skill-session-registry'

export type PrepareSharedSkillsInput = {
  record: AgentSessionRecord
  /** The folder the engine runs in; null when the chat has no workspace folder to scan. */
  launchDirectory: string | null
  channel: SharedSkillChannel
  /** Quirky's own skills folder when the chat has inline visuals, else null. */
  quirkySkillsRoot: string | null
  /** Config folders the engine's resolver already knows better than the record, as Claude's
   *  account-routed home. */
  accountHomes?: Partial<SharedSkillEngineHomes>
}

/** Prepares one engine start's shared skills; null leaves the engine to start without them. Never
 *  throws. */
export type PrepareSharedSkills = (
  input: PrepareSharedSkillsInput
) => Promise<SharedSkillLaunch | null>

export type SharedSkillLaunchDeps = {
  stateDirectory: string
  /** Read at every start, so a settings change reaches the next launch. */
  unsharedSkillPaths: () => readonly string[]
  registry: SharedSkillSessionRegistry
  homeDir?: string
}

function ownAccountHomes(
  engine: NativeChatSkillEngine,
  recordHome: AgentSessionAccountHome,
  override: Partial<SharedSkillEngineHomes> | undefined
): Partial<SharedSkillEngineHomes> {
  const path = isLegacyAgentSessionAccountHome(recordHome) ? recordHome.path : undefined
  switch (engine) {
    case 'claude':
    case 'codex':
    case 'pi':
    case 'grok': {
      const home = override?.[engine] ?? path
      const homes: Partial<SharedSkillEngineHomes> = {}
      if (home) {
        homes[engine] = home
      }
      return homes
    }
    case 'opencode':
    case 'opencode2':
    case 'omp':
    case 'antigravity':
    case 'acp-other':
      return {}
  }
}

function deliversThroughBundle(view: SharedSkillEngineView): boolean {
  return view.entries.some(
    ({ state, skill }) => state === 'delivered' && skill.source.kind !== 'quirky'
  )
}

function stateCounts(view: SharedSkillEngineView): string {
  const counts = { native: 0, delivered: 0, pickToUse: 0 }
  for (const { state } of view.entries) {
    counts[state] += 1
  }
  return `native=${counts.native} delivered=${counts.delivered} pickToUse=${counts.pickToUse}`
}

/**
 * The launch-side half of shared skills: for one engine start it builds the chat's inventory and
 * the engine's view of it, materializes the symlink bundle, and records the result in the session
 * registry so catalog reads and sends can see what the engine received. A bundle that was due but
 * could not be built leaves the view as `none`, so those skills are offered as pick-to-use rather
 * than promised. Any failure yields null and the engine starts without shared skills.
 */
export function createSharedSkillPreparer(deps: SharedSkillLaunchDeps): PrepareSharedSkills {
  return async (input) => {
    try {
      const { record, launchDirectory, quirkySkillsRoot } = input
      const engine = nativeChatSkillEngineFor(record.provider)
      const homeDir = deps.homeDir ?? homedir()
      const homes = sharedSkillEngineHomes({
        homeDir,
        accountHomes: ownAccountHomes(engine, record.accountHome, input.accountHomes)
      })
      const inventory = await buildSharedSkillInventory({
        homeDir,
        workspacePath: launchDirectory,
        homes,
        unsharedSkillPaths: deps.unsharedSkillPaths(),
        quirkySkillsRoot
      })
      const viewFor = (channel: SharedSkillChannel): SharedSkillEngineView =>
        sharedSkillEngineView(inventory, engine, channel, homes, launchDirectory, homeDir)
      const materialize = (view: SharedSkillEngineView) =>
        materializeSharedSkillBundle({
          stateDirectory: deps.stateDirectory,
          sessionId: record.sessionId,
          view
        })
      let view = viewFor(input.channel)
      let bundle = await materialize(view)
      if (!bundle && deliversThroughBundle(view)) {
        view = viewFor('none')
        bundle = await materialize(view)
      }
      const launch: SharedSkillLaunch = {
        view,
        bundle,
        snapshot: buildSharedSkillLaunchSnapshot(view),
        deliveryRefused: false
      }
      deps.registry.set(record.sessionId, launch)
      console.info(
        `[shared-skills] ${engine} channel=${view.channel} ${stateCounts(view)} bundle=${bundle?.root ?? 'none'}`
      )
      return launch
    } catch (error) {
      console.warn(
        `[shared-skills] launch skipped: ${error instanceof Error ? error.message : String(error)}`
      )
      return null
    }
  }
}

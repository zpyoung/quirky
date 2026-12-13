// The host's Mercury tool bridge: built the first time a Mercury chat binds, from the Avatar and
// Bot authorities their registrations bind here. A chat gets Quirky's tools only from an owner that
// binds an authenticated MCP session to each policy; any other owner, or a role whose gate or holds
// aren't bound, keeps the empty, tool-free grant.

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AvatarGate } from '../avatar/avatar-gate'
import type { MercuryChatBinder } from '../mercury/mercury-chat-contract'
import type { MercuryToolGrant } from '../mercury/mercury-execution-policy'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import {
  MERCURY_MCP_ENDPOINT_FILE,
  mercuryProfileKey,
  mercuryProfilePaths
} from '../mercury/mercury-profile-store'
import { getMercuryProfiles } from '../mercury/mercury-profiles-host'
import { resolveMercurySupervisorSession } from '../mercury-supervisor/mercury-supervisor-sessions'
import {
  mercuryBotInstructions,
  mercuryBotRead,
  mercuryBotUpdate,
  type MercuryBotPort
} from './mercury-bot-resource'
import {
  MercuryMcpBridge,
  type MercuryLiveSession,
  type MercuryMcpEndpoint
} from './mercury-mcp-bridge'
import { MercuryProposalService, type MercuryProposalHold } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import {
  mercuryOwnerBindsToolSessions,
  planMercuryToolBind,
  type MercuryToolBindDeps
} from './mercury-tool-binder'
import { MercuryToolBindings } from './mercury-tool-bindings'
import { mercuryToolCatalog, type MercuryBridgeTool } from './mercury-tool-catalog'
import type { MercuryProposalActor, MercuryToolRole } from './mercury-tool-contract'
import { MercuryToolTurns } from './mercury-tool-turns'
import { bindMercuryToolsAvailability } from './mercury-tools-capability'

export type MercuryBotTools = MercuryBotPort & { name(botId: string): string }

type Bindings = {
  avatarGate: Pick<AvatarGate, 'invoke'> | null
  botGate: Pick<AvatarGate, 'invoke'> | null
  bots: MercuryBotTools | null
  hold: MercuryProposalHold | null
}

const bindings: Bindings = { avatarGate: null, botGate: null, bots: null, hold: null }

/** Called by the Avatar's registration with its gate. */
export function bindMercuryAvatarTools(gate: Pick<AvatarGate, 'invoke'>): void {
  bindings.avatarGate = gate
}

/** Called by the Bots registration with the bots' gate and the bot runtime's writes. */
export function bindMercuryBotTools(gate: Pick<AvatarGate, 'invoke'>, bots: MercuryBotTools): void {
  bindings.botGate = gate
  bindings.bots = bots
}

type GrantContributor = NonNullable<MercuryToolBindDeps['extraGrants']>

let boundContributor: GrantContributor | undefined
const addedContributors = new Set<GrantContributor>()

/** Sets the one replaceable contributor of non-MCP grants, such as memory an owner enabled. */
export function bindMercuryGrantContributor(contributor: GrantContributor | undefined): void {
  boundContributor = contributor
}

/** Adds a contributor of non-MCP grants to every later bind; the returned function removes it. */
export function addMercuryGrantContributor(contributor: GrantContributor): () => void {
  addedContributors.add(contributor)
  return () => addedContributors.delete(contributor)
}

/** Every contributor's grants for one bind, keeping the first grant of each source and name. */
const contributedGrants: GrantContributor = (ref, chatKey) => {
  const seen = new Set<string>()
  const grants: MercuryToolGrant[] = []
  for (const contributor of [boundContributor, ...addedContributors]) {
    for (const grant of contributor?.(ref, chatKey) ?? []) {
      const key = JSON.stringify([grant.source, grant.name])
      if (!seen.has(key)) {
        seen.add(key)
        grants.push(grant)
      }
    }
  }
  return grants
}

/** The floor's hold, on this runtime's ask registry. */
export function bindMercuryProposalHolds(hold: MercuryProposalHold): void {
  bindings.hold = hold
}

type Host = {
  bridge: MercuryMcpBridge
  sessions: MercuryToolBindings
  proposals: MercuryProposalService
  catalogs: Map<MercuryToolRole, MercuryBridgeTool[]>
}

const turns = new MercuryToolTurns()
const endpointFiles = new Set<string>()
let host: Promise<Host> | null = null
let revision = 1

/** Which turns Quirky dispatched on each chat; the supervisor adapter keeps it. */
export function mercuryToolTurns(): MercuryToolTurns {
  return turns
}

/** Plans each bind of a Mercury chat on this host; see `planMercuryToolBind`. */
export function mercuryChatBinder(userDataPath: string): MercuryChatBinder {
  return async (input) => {
    if (!available(input.ref.role) || !mercuryOwnerBindsToolSessions(input.live.lease.runtime)) {
      return null
    }
    const { bridge, sessions, catalogs } = await startHost(userDataPath)
    return planMercuryToolBind(
      {
        bridge,
        bindings: sessions,
        tools: (role) => catalogs.get(role) ?? [],
        session: liveSession,
        slotKey,
        writeEndpoint: (profileKey, endpoint) => writeEndpoint(userDataPath, profileKey, endpoint),
        nextRevision: () => (revision += 1),
        extraGrants: contributedGrants
      },
      input
    )
  }
}

/** Stops the bridge and removes every endpoint file it wrote, so no token outlives this run. */
export async function shutdownMercuryTools(): Promise<void> {
  const running = host
  host = null
  const built = await running?.catch(() => null)
  built?.proposals.close()
  await built?.bridge.close()
  await Promise.all([...endpointFiles].map((path) => rm(path, { force: true })))
  endpointFiles.clear()
}

function available(role: MercuryToolRole): boolean {
  if (bindings.hold === null || bindings.bots === null) {
    return false
  }
  return role === 'avatar' ? bindings.avatarGate !== null : bindings.botGate !== null
}

function startHost(userDataPath: string): Promise<Host> {
  host ??= buildHost(userDataPath).catch((error: unknown) => {
    host = null
    throw error
  })
  return host
}

async function buildHost(userDataPath: string): Promise<Host> {
  const bots = bindings.bots
  const hold = bindings.hold
  if (bots === null || hold === null) {
    throw new Error('Mercury tools need the bots runtime and the floor holds.')
  }
  const operations = [mercuryBotUpdate(bots), mercuryBotInstructions(bots)]
  const proposals = new MercuryProposalService({
    store: new MercuryProposalStore(join(userDataPath, 'mercury', 'quirky-proposals.db')),
    operations,
    hold,
    actorPermitted: (actor) => actorPermitted(actor, bots),
    botName: (botId) => bots.name(botId)
  })
  const sources = { reads: [mercuryBotRead(bots)], operations, proposals }
  const catalogs = new Map<MercuryToolRole, MercuryBridgeTool[]>([
    ['avatar', mercuryToolCatalog('avatar', { ...sources, gate: bindings.avatarGate })],
    ['bot', mercuryToolCatalog('bot', { ...sources, gate: bindings.botGate })]
  ])
  const sessions = new MercuryToolBindings()
  turns.onSessionEnded((chatKey) => sessions.revokeChat(chatKey))
  const bridge = new MercuryMcpBridge({
    tools: (role) => catalogs.get(role) ?? [],
    turns,
    bindings: sessions,
    resolveSession: liveSession,
    slotKey,
    log: (message, fields) => console.warn(`[mercury-tools] ${message}`, fields)
  })
  await bridge.start()
  proposals.resume()
  return { bridge, sessions, proposals, catalogs }
}

function liveSession(chatKey: string): MercuryLiveSession | null {
  const session = resolveMercurySupervisorSession(chatKey)
  return session === null ? null : { slot: session.slot, scope: session.tools }
}

function slotKey(slot: MercuryProfileSlot): string {
  const service = getMercuryProfiles()?.service
  return service ? mercuryProfileKey(service.ref(slot)) : ''
}

/** A proposer may still change things while its profile still runs on Mercury. */
function actorPermitted(actor: MercuryProposalActor, bots: MercuryBotPort): boolean {
  const profiles = getMercuryProfiles()
  if (!profiles) {
    return false
  }
  const slot: MercuryProfileSlot =
    actor.role === 'bot' && actor.botId !== null
      ? { quirkyProfileId: profiles.quirkyProfileId, role: 'bot', botId: actor.botId }
      : { quirkyProfileId: profiles.quirkyProfileId, role: 'avatar' }
  if (slot.role === 'bot') {
    const bot = bots.get(slot.botId)
    if (bot === null || bot.deletedAt !== null) {
      return false
    }
  }
  return profiles.service.engine(slot) === 'mercury' && slotKey(slot) === actor.profileKey
}

async function writeEndpoint(
  userDataPath: string,
  profileKey: string,
  endpoint: MercuryMcpEndpoint
): Promise<void> {
  const paths = mercuryProfilePaths(join(userDataPath, 'mercury'), profileKey)
  const path = join(paths.dataDir, MERCURY_MCP_ENDPOINT_FILE)
  endpointFiles.add(path)
  const text = JSON.stringify(endpoint)
  if ((await readFile(path, 'utf8').catch(() => null)) === text) {
    return
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${randomUUID()}`
  await writeFile(temporary, text, { mode: 0o600 })
  await rename(temporary, path)
}

bindMercuryToolsAvailability(() => available('avatar') || available('bot'))

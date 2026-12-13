// The host's Mercury tool bridge: built the first time a Mercury chat asks for its grant, from the
// Avatar and Bot authorities their registrations bind here. A role whose gate or holds aren't
// bound gets no grant, so its chats keep the empty, tool-free one.

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AvatarGate } from '../avatar/avatar-gate'
import type { MercuryPolicyGrant } from '../mercury/mercury-execution-policy'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import {
  MERCURY_MCP_ENDPOINT_FILE,
  mercuryProfileKey,
  mercuryProfilePaths,
  type MercuryProfileRef
} from '../mercury/mercury-profile-store'
import { getMercuryProfiles } from '../mercury/mercury-profiles-host'
import { getMercurySessionService } from '../mercury/mercury-session-service'
import { resolveMercurySupervisorSession } from '../mercury-supervisor/mercury-supervisor-sessions'
import { mercuryBotRead, mercuryBotUpdate, type MercuryBotPort } from './mercury-bot-resource'
import { MercuryMcpBridge } from './mercury-mcp-bridge'
import { MercuryProposalService, type MercuryProposalHold } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import {
  mercuryToolCatalog,
  mercuryToolGrant,
  type MercuryBridgeTool
} from './mercury-tool-catalog'
import type { MercuryProposalActor, MercuryToolRole } from './mercury-tool-contract'
import { MercuryToolTurns } from './mercury-tool-turns'

type Bindings = {
  avatarGate: Pick<AvatarGate, 'invoke'> | null
  botGate: Pick<AvatarGate, 'invoke'> | null
  bots: (MercuryBotPort & { name(botId: string): string }) | null
  hold: MercuryProposalHold | null
}

const bindings: Bindings = { avatarGate: null, botGate: null, bots: null, hold: null }

/** Called by the Avatar's registration with its gate. */
export function bindMercuryAvatarTools(gate: Pick<AvatarGate, 'invoke'>): void {
  bindings.avatarGate = gate
}

/** Called by the Bots registration with the bots' gate and the runtime's update. */
export function bindMercuryBotTools(
  gate: Pick<AvatarGate, 'invoke'>,
  bots: MercuryBotPort & { name(botId: string): string }
): void {
  bindings.botGate = gate
  bindings.bots = bots
}

/** The floor's hold, on this runtime's ask registry. */
export function bindMercuryProposalHolds(hold: MercuryProposalHold): void {
  bindings.hold = hold
}

type Host = {
  bridge: MercuryMcpBridge
  proposals: MercuryProposalService
  catalogs: Map<MercuryToolRole, MercuryBridgeTool[]>
}

const turns = new MercuryToolTurns()
let host: Promise<Host> | null = null

/** Which chats of each profile have a turn Quirky dispatched; the supervisor adapter keeps it. */
export function mercuryToolTurns(): MercuryToolTurns {
  return turns
}

/**
 * The grant for one profile's chats, with its endpoint written into the profile, or undefined
 * when this host can't serve that role's tools, so the profile keeps the grant it has.
 */
export async function mercuryToolGrantFor(
  userDataPath: string,
  ref: MercuryProfileRef
): Promise<MercuryPolicyGrant | undefined> {
  const role = ref.role
  if (!available(role)) {
    return undefined
  }
  const { bridge, catalogs } = await startHost(userDataPath)
  const tools = catalogs.get(role) ?? []
  if (tools.length === 0) {
    return undefined
  }
  const key = mercuryProfileKey(ref)
  const endpoint = bridge.endpoint(key, role)
  const paths = mercuryProfilePaths(join(userDataPath, 'mercury'), key)
  await writeEndpoint(join(paths.dataDir, MERCURY_MCP_ENDPOINT_FILE), JSON.stringify(endpoint))
  return mercuryToolGrant(role, tools)
}

export async function shutdownMercuryTools(): Promise<void> {
  const running = host
  host = null
  if (!running) {
    return
  }
  const { bridge, proposals } = await running.catch(() => ({ bridge: null, proposals: null }))
  proposals?.close()
  await bridge?.close()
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
  const operations = [mercuryBotUpdate(bots)]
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
  const bridge = new MercuryMcpBridge({
    tools: (role) => catalogs.get(role) ?? [],
    turns,
    resolveSession: (sessionId) => {
      const session = resolveMercurySupervisorSession(sessionId)
      return session === null ? null : { slot: session.slot, scope: session.tools }
    },
    slotKey,
    busyChats: (profileKey) => getMercurySessionService(userDataPath).busyChats(profileKey),
    log: (message, fields) => console.warn(`[mercury-tools] ${message}`, fields)
  })
  await bridge.start()
  proposals.resume()
  return { bridge, proposals, catalogs }
}

function slotKey(slot: MercuryProfileSlot): string {
  const service = getMercuryProfiles()?.service
  return service ? mercuryProfileKey(service.ref(slot)) : ''
}

/** A proposer may still change things while its profile still runs on Mercury. */
function actorPermitted(actor: MercuryProposalActor, bots: MercuryBotPort): boolean {
  const service = getMercuryProfiles()?.service
  const quirkyProfileId = getMercuryProfiles()?.quirkyProfileId
  if (!service || quirkyProfileId === undefined) {
    return false
  }
  const slot: MercuryProfileSlot =
    actor.role === 'bot' && actor.botId !== null
      ? { quirkyProfileId, role: 'bot', botId: actor.botId }
      : { quirkyProfileId, role: 'avatar' }
  if (slot.role === 'bot') {
    const bot = bots.get(slot.botId)
    if (bot === null || bot.deletedAt !== null) {
      return false
    }
  }
  return service.engine(slot) === 'mercury' && slotKey(slot) === actor.profileKey
}

async function writeEndpoint(path: string, text: string): Promise<void> {
  const current = await readFile(path, 'utf8').catch(() => null)
  if (current === text) {
    return
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${randomUUID()}`
  await writeFile(temporary, text, { mode: 0o600 })
  await rename(temporary, path)
}

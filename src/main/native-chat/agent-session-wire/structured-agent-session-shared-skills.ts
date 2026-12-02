// The host's side of the unified skill catalog for native chats: which skills each chat shows, what
// a send delivers for a picked skill, and where a skill's use is recorded. The launch side fills
// the registry when an engine starts; everything here reads it without waiting on disk.

import { homedir } from 'node:os'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalItemIdentity,
  AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import { isLegacyAgentSessionAccountHome } from '../../../shared/agent-session-account-home'
import {
  skillUseItemIdentity,
  type AgentJournalSkillUseItem
} from '../../../shared/agent-session-skill-use-item'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session-wire'
import { isNativeLocalLocation } from '../../../shared/execution-host'
import {
  nativeChatSkillEngineFor,
  type NativeChatSkillEngine,
  type SharedSkillEngineHomes,
  type SharedSkillEngineView,
  type SharedSkillInventory,
  type SharedSkillLaunch,
  type SharedSkillUse
} from '../../../shared/native-chat-shared-skills'
import { agentSessionPinnedLaunchDirectory } from '../../runtime/agent-session-record-launch-directory'
import { mergeSharedSkillCatalog } from '../shared-skills/shared-skill-catalog'
import { buildSharedSkillLaunchSnapshot } from '../shared-skills/shared-skill-bundle'
import {
  sharedSkillEngineHomes,
  sharedSkillEngineView,
  staticSharedSkillChannel
} from '../shared-skills/shared-skill-engine-view'
import { buildSharedSkillInventory } from '../shared-skills/shared-skill-inventory'
import {
  quirkyDeliveryFailed,
  withoutQuirkyDelivery
} from '../shared-skills/shared-skill-quirky-delivery'
import {
  defaultSharedSkillSessionRegistry,
  type SharedSkillSessionRegistry
} from '../shared-skills/shared-skill-session-registry'
import { detectSkillUse, isClaudeSkillToolCall } from '../shared-skills/shared-skill-use-detection'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'

const INVENTORY_TTL_MS = 5 * 60_000
const MAX_REMEMBERED_TURNS = 64
const MAX_REMEMBERED_TOOL_CALLS = 4_096

/** What the host runtime lends the shared-skill catalog: the registry its launches fill and the
 *  owner's switches, read when a view is built. Absent, only chats the launch side registered
 *  show shared skills. */
export type StructuredAgentSessionSharedSkillsDeps = {
  registry?: SharedSkillSessionRegistry
  unsharedSkillPaths?: () => readonly string[]
  /** Fires when the owner changes which skills are shared. */
  onUnsharedSkillPathsChange?: (listener: () => void) => () => void
  /** The Quirky skills folder when inline visuals are on, else null. */
  quirkySkillsRoot?: () => string | null
  homeDir?: string
}

/** The skills each turn already recorded, so a skill shows once per turn whoever started it. */
export class SkillUseLedger {
  private readonly bySession = new Map<
    string,
    { turns: Map<string, Set<string>>; unscoped: Set<string> }
  >()

  private session(sessionId: string) {
    const existing = this.bySession.get(sessionId)
    if (existing) {
      return existing
    }
    const created = { turns: new Map<string, Set<string>>(), unscoped: new Set<string>() }
    this.bySession.set(sessionId, created)
    return created
  }

  /** The owner's pick. Before its turn exists, the pick waits and joins the first turn that
   *  opens. */
  recordPicked(sessionId: string, scope: AgentJournalTurnScope, paths: readonly string[]): void {
    const session = this.session(sessionId)
    const target =
      scope.kind === 'turn' ? this.turnSet(session, scope.turnItemId) : session.unscoped
    for (const path of paths) {
      target.add(path)
    }
  }

  /** True once per (turn, skill): false when the owner picked it or the agent already used it. */
  claimAgent(sessionId: string, scope: AgentJournalTurnScope, path: string): boolean {
    const session = this.session(sessionId)
    const key = scope.kind === 'turn' ? scope.turnItemId : ''
    const isNewTurn = !session.turns.has(key)
    const turn = this.turnSet(session, key)
    if (isNewTurn && scope.kind === 'turn') {
      for (const picked of session.unscoped) {
        turn.add(picked)
      }
      session.unscoped.clear()
    }
    if (turn.has(path)) {
      return false
    }
    turn.add(path)
    return true
  }

  forget(sessionId: string): void {
    this.bySession.delete(sessionId)
  }

  private turnSet(session: { turns: Map<string, Set<string>> }, key: string): Set<string> {
    const existing = session.turns.get(key)
    if (existing) {
      return existing
    }
    const created = new Set<string>()
    session.turns.set(key, created)
    if (session.turns.size > MAX_REMEMBERED_TURNS) {
      const oldest = session.turns.keys().next()
      if (!oldest.done) {
        session.turns.delete(oldest.value)
      }
    }
    return created
  }
}

/** What an adapter's tool-call append becomes: keep the row or not, and the `skill-use` item
 *  that goes with it. */
export type ToolCallSkillUse = {
  keepOriginal: boolean
  add?: { identity: AgentJournalItemIdentity; body: AgentJournalSkillUseItem }
}

export type StructuredAgentSessionToolCallObserver = (
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  turnScope: AgentJournalTurnScope
) => ToolCallSkillUse

const KEEP_ORIGINAL: ToolCallSkillUse = { keepOriginal: true }

function rememberBounded(seen: Set<string>, key: string): void {
  seen.add(key)
  if (seen.size > MAX_REMEMBERED_TOOL_CALLS) {
    const oldest = seen.values().next()
    if (!oldest.done) {
      seen.delete(oldest.value)
    }
  }
}

function viewSignature(view: SharedSkillEngineView): string {
  return JSON.stringify([
    view.engine,
    view.channel,
    view.pickToUseReason,
    view.entries.map((entry) => [
      entry.skill.key,
      entry.skill.contentHash,
      entry.skill.displayName,
      entry.skill.description,
      entry.state,
      entry.engineName,
      entry.enginePath,
      entry.clash
    ])
  ])
}

type ViewInputs = {
  homeDir: string
  workspacePath: string | null
  homes: SharedSkillEngineHomes
  unsharedSkillPaths: readonly string[]
  quirkySkillsRoot: string | null
}

function inventoryKey(inputs: ViewInputs): string {
  return JSON.stringify([
    inputs.workspacePath,
    inputs.homes,
    inputs.unsharedSkillPaths,
    inputs.quirkySkillsRoot
  ])
}

/**
 * Keeps each chat's unified skill view current. `launchFor` is what the chat's engine was started
 * with; a chat that never started gets a view of its own, built from the same inventory, so its
 * at-rest menu lists shared skills too. For a running chat a fresh view is rebuilt in the
 * background (on a skill or setting change, or when a read finds it older than the inventory's
 * lifetime) and compared with the launch, which is what marks skills pending. Reads never wait: a
 * view still being built is simply absent, and the republish that follows its arrival brings it
 * to clients.
 */
export class StructuredAgentSessionSharedSkills {
  readonly ledger = new SkillUseLedger()
  private readonly fresh = new Map<string, SharedSkillEngineView>()
  private readonly local = new Map<string, SharedSkillLaunch>()
  private readonly signatures = new Map<string, string>()
  private readonly viewBuiltAt = new Map<string, number>()
  private readonly hostedElsewhere = new Set<string>()
  private readonly building = new Map<string, Promise<void>>()
  private readonly rebuildAgain = new Set<string>()
  private readonly inventories = new Map<
    string,
    { builtAt: number; inventory: Promise<SharedSkillInventory> }
  >()
  private stops: (() => void)[] = []

  constructor(
    private readonly host: {
      deps: () => StructuredAgentSessionHostDeps
      /** The `/` list changed for some chat; subscribers are told. */
      republish: () => void
      now?: () => number
    }
  ) {}

  get registry(): SharedSkillSessionRegistry {
    return this.host.deps().sharedSkills?.registry ?? defaultSharedSkillSessionRegistry
  }

  /** Starts following the registry and the owner's switches; `close` stops. */
  start(): void {
    this.stops.push(this.registry.onChange((sessionId) => this.onRegistryChange(sessionId)))
    const stopSettings = this.host
      .deps()
      .sharedSkills?.onUnsharedSkillPathsChange?.(() => this.refreshAll({ reread: true }))
    if (stopSettings) {
      this.stops.push(stopSettings)
    }
  }

  close(): void {
    for (const stop of this.stops.splice(0)) {
      stop()
    }
  }

  /** The skills the chat's engine runs with: the registered launch, else the view built for a
   *  chat that never started. */
  launchFor(sessionId: string): SharedSkillLaunch | undefined {
    return this.registry.get(sessionId) ?? this.local.get(sessionId)
  }

  freshFor(sessionId: string): SharedSkillEngineView | undefined {
    return this.fresh.get(sessionId)
  }

  engineFor(sessionId: string): NativeChatSkillEngine | undefined {
    const record = this.host.deps().store.getRecord(sessionId)
    return record ? nativeChatSkillEngineFor(record.provider) : undefined
  }

  /** The engine's own list merged with the chat's unified skills; undefined when neither exists. */
  mergeCommands(
    sessionId: string,
    engineCommands: AgentSessionSlashCommand[] | undefined
  ): AgentSessionSlashCommand[] | undefined {
    this.ensureView(sessionId)
    return (
      mergeSharedSkillCatalog(
        engineCommands ?? null,
        this.launchFor(sessionId),
        this.fresh.get(sessionId)
      ) ?? undefined
    )
  }

  /** Waits up to `budgetMs` for a chat's first view, for a client that asks once and never hears
   *  a later change. */
  async viewReady(sessionId: string, budgetMs: number): Promise<void> {
    this.ensureView(sessionId)
    const building = this.building.get(sessionId)
    if (!building) {
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      building,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, budgetMs)
      })
    ])
    clearTimeout(timer)
  }

  /** Rebuilds every known chat's view: skills on disk or the owner's switches may have changed. */
  refreshAll(options: { reread?: boolean } = {}): void {
    if (options.reread !== false) {
      this.inventories.clear()
    }
    const known = new Set([...this.fresh.keys(), ...this.local.keys(), ...this.signatures.keys()])
    for (const sessionId of known) {
      this.rebuild(sessionId)
    }
  }

  /** A view for one tool-call stream: the `skill-use` row for each call that runs a view skill. */
  toolCallObserver(sessionId: string): StructuredAgentSessionToolCallObserver {
    const seen = new Set<string>()
    const replaced = new Set<string>()
    return (identity, body, turnScope) => {
      if (body.kind !== 'tool-call') {
        return KEEP_ORIGINAL
      }
      const key = agentJournalItemKey(identity)
      if (replaced.has(key)) {
        return { keepOriginal: false }
      }
      if (seen.has(key)) {
        return KEEP_ORIGINAL
      }
      rememberBounded(seen, key)
      const engine = this.engineFor(sessionId)
      const use = engine
        ? detectSkillUse({ engine, item: body, launch: this.launchFor(sessionId) })
        : null
      if (!engine || !use || !this.ledger.claimAgent(sessionId, turnScope, use.path)) {
        return KEEP_ORIGINAL
      }
      const add = { identity: skillUseItemIdentity(key), body: skillUseBody(use) }
      if (isClaudeSkillToolCall(engine, body)) {
        replaced.add(key)
        return { keepOriginal: false, add }
      }
      return { keepOriginal: true, add }
    }
  }

  private onRegistryChange(sessionId: string): void {
    if (this.registry.get(sessionId)) {
      this.local.delete(sessionId)
    } else if (!this.host.deps().store.getRecord(sessionId)) {
      this.forget(sessionId)
    }
    this.host.republish()
    this.rebuild(sessionId)
  }

  private forget(sessionId: string): void {
    this.fresh.delete(sessionId)
    this.local.delete(sessionId)
    this.signatures.delete(sessionId)
    this.viewBuiltAt.delete(sessionId)
    this.hostedElsewhere.delete(sessionId)
    this.ledger.forget(sessionId)
  }

  private ensureView(sessionId: string): void {
    if (
      this.hostedElsewhere.has(sessionId) ||
      this.building.has(sessionId) ||
      !this.host.deps().store.getRecord(sessionId)
    ) {
      return
    }
    const hasView =
      this.fresh.has(sessionId) || this.local.has(sessionId) || this.signatures.has(sessionId)
    if (hasView && !this.viewExpired(sessionId)) {
      return
    }
    this.rebuild(sessionId)
  }

  private viewExpired(sessionId: string): boolean {
    const builtAt = this.viewBuiltAt.get(sessionId)
    return builtAt === undefined || this.clock() - builtAt >= INVENTORY_TTL_MS
  }

  private clock(): number {
    return this.host.now?.() ?? Date.now()
  }

  private rebuild(sessionId: string): void {
    if (this.building.has(sessionId)) {
      this.rebuildAgain.add(sessionId)
      return
    }
    const run = this.build(sessionId)
      .catch((error: unknown) => {
        console.warn(
          `[shared-skills] view for ${sessionId} failed: ${error instanceof Error ? error.message : String(error)}`
        )
      })
      .finally(() => {
        this.building.delete(sessionId)
        if (this.rebuildAgain.delete(sessionId)) {
          this.rebuild(sessionId)
        }
      })
    this.building.set(sessionId, run)
  }

  private async build(sessionId: string): Promise<void> {
    const record = this.host.deps().store.getRecord(sessionId)
    if (!record) {
      this.forget(sessionId)
      return
    }
    if (!isNativeLocalLocation(record.location)) {
      this.hostedElsewhere.add(sessionId)
      return
    }
    const engine = nativeChatSkillEngineFor(record.provider)
    const inputs = await this.viewInputs(record, engine)
    const inventory = await this.inventoryFor(inputs)
    const launch = this.registry.get(sessionId)
    const channel = launch?.view.channel ?? staticSharedSkillChannel(engine)
    const built = sharedSkillEngineView(
      inventory,
      engine,
      channel,
      inputs.homes,
      inputs.workspacePath,
      inputs.homeDir
    )
    const reason = launch?.view.pickToUseReason
    const reasoned = channel === 'none' && reason ? { ...built, pickToUseReason: reason } : built
    const view = launch && quirkyDeliveryFailed(launch) ? withoutQuirkyDelivery(reasoned) : reasoned
    this.viewBuiltAt.set(sessionId, this.clock())
    const signature = viewSignature(view)
    if (this.signatures.get(sessionId) === signature && this.hasViewFor(sessionId, launch)) {
      return
    }
    this.signatures.set(sessionId, signature)
    if (launch) {
      this.local.delete(sessionId)
      this.fresh.set(sessionId, view)
    } else {
      this.fresh.delete(sessionId)
      this.local.set(sessionId, {
        view,
        bundle: null,
        snapshot: buildSharedSkillLaunchSnapshot(view, this.clock()),
        deliveryRefused: false
      })
    }
    this.host.republish()
  }

  private hasViewFor(sessionId: string, launch: SharedSkillLaunch | undefined): boolean {
    return launch ? this.fresh.has(sessionId) : this.local.has(sessionId)
  }

  private async viewInputs(
    record: AgentSessionRecord,
    engine: NativeChatSkillEngine
  ): Promise<ViewInputs> {
    const deps = this.host.deps()
    const shared = deps.sharedSkills
    const homeDir = shared?.homeDir ?? homedir()
    const ownHome =
      isLegacyAgentSessionAccountHome(record.accountHome) &&
      (engine === 'claude' || engine === 'codex' || engine === 'pi' || engine === 'grok')
        ? { [engine]: record.accountHome.path }
        : {}
    const workspacePath =
      agentSessionPinnedLaunchDirectory(record) ??
      (await deps.resolveWorkspacePath?.(record.location.workspaceId).catch(() => null)) ??
      null
    return {
      homeDir,
      workspacePath,
      homes: sharedSkillEngineHomes({ homeDir, accountHomes: ownHome }),
      unsharedSkillPaths: shared?.unsharedSkillPaths?.() ?? [],
      quirkySkillsRoot: shared?.quirkySkillsRoot?.() ?? null
    }
  }

  private inventoryFor(inputs: ViewInputs): Promise<SharedSkillInventory> {
    const key = inventoryKey(inputs)
    const now = this.clock()
    const cached = this.inventories.get(key)
    if (cached && now - cached.builtAt < INVENTORY_TTL_MS) {
      return cached.inventory
    }
    const inventory = buildSharedSkillInventory(inputs)
    this.inventories.set(key, { builtAt: now, inventory })
    return inventory
  }
}

function skillUseBody(use: SharedSkillUse): AgentJournalSkillUseItem {
  return {
    kind: 'skill-use',
    name: use.name,
    path: use.path,
    source: use.source,
    origin: use.origin
  }
}

/** The `skill-use` rows for the skills a message picked, one identity per submission and skill so
 *  a re-dispatch lands on the same rows. */
export function pickedSkillUseItems(
  clientMessageId: string,
  used: readonly SharedSkillUse[]
): { identity: AgentJournalItemIdentity; body: AgentJournalSkillUseItem }[] {
  return used.map((use, index) => ({
    identity: skillUseItemIdentity(`${clientMessageId}:${index}`),
    body: skillUseBody(use)
  }))
}

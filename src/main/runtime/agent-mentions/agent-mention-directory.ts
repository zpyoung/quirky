// Every agent on this host a ping can reach, by handle: structured chats from the session records,
// terminal agents from the registered terminal source. Allocation, rename and resolution all go
// through here, so a handle is unique across both kinds.

import {
  agentMentionHandleProblem,
  normalizeAgentMentionHandle,
  readAgentMentionHandle,
  selectAgentMentionHandle
} from '../../../shared/agent-mention-handle'
import {
  AGENT_MENTION_ERROR_CODES as CODES,
  type AgentMentionErrorCode,
  type AgentMentionTarget
} from '../../../shared/agent-mention-types'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import {
  QUIRKY_SESSION_ADDRESS_PREFIX,
  isQuirkySessionId,
  parseQuirkySessionAddress
} from '../../../shared/quirky-session-address'
import { canonicalQuirkySessionId } from '../orchestration/canonical-quirky-session-id'
import type { StructuredSessionMailReach } from '../orchestration/structured-session-mail-address'
import {
  clearedInto,
  type AgentSessionRecordReader
} from '../orchestration/structured-session-lineage'
import type { AgentMentionHandleChoice } from '../agent-session-record-mention-handle'
import { takenAgentMentionHandles } from '../agent-session-record-mention-handle'
import type {
  AgentMentionTerminalAgent,
  AgentMentionTerminalSource
} from './agent-mention-terminal-source'
import type { TerminalMentionHandleStore } from './terminal-mention-handle-store'

export type AgentMentionRecordStore = AgentSessionRecordReader & {
  assignMentionHandle(
    sessionId: string,
    choose: AgentMentionHandleChoice
  ): Promise<AgentSessionRecord | null>
}

export type AgentMentionDirectoryDeps = {
  store: () => AgentMentionRecordStore | null
  reach: (store: AgentMentionRecordStore, record: AgentSessionRecord) => StructuredSessionMailReach
  terminals: () => AgentMentionTerminalSource | null
  terminalHandleStore?: () => TerminalMentionHandleStore | null
  /** Saved peer names from the host's settings: `@@name` means the peer, so no handle takes one. */
  savedPeerNames?: () => ReadonlySet<string>
  random?: () => number
}

export type AgentMentionResolution =
  | { ok: true; target: AgentMentionTarget }
  | { ok: false; code: AgentMentionErrorCode; message: string }

export class AgentMentionDirectory {
  private readonly terminalHandles = new Map<string, string>()

  constructor(private readonly deps: AgentMentionDirectoryDeps) {}

  /** Every reachable agent, sorted by handle. Assigns a handle to any that lacks one. */
  async list(filter: { workspaceId?: string } = {}): Promise<AgentMentionTarget[]> {
    const store = this.deps.store()
    const targets: AgentMentionTarget[] = []
    if (store) {
      await this.ensureStructuredHandles(store)
      for (const root of lineageRoots(store)) {
        if (isPeerSession(store, root.sessionId)) {
          continue
        }
        const target = this.reachableStructuredTarget(store, root.sessionId)
        if (target) {
          targets.push(target)
        }
      }
    }
    for (const terminal of this.listTerminals(store)) {
      targets.push(this.terminalTarget(terminal))
    }
    const peers = this.savedPeerNames()
    return targets
      .filter((target) => !filter.workspaceId || target.workspaceId === filter.workspaceId)
      .filter((target) => !peers.has(target.handle))
      .sort((left, right) => left.handle.localeCompare(right.handle))
  }

  /** `@handle`, a bare handle, or a session address, to an agent a ping can reach now. */
  async resolve(to: string): Promise<AgentMentionResolution> {
    const store = this.deps.store()
    const sessionId = sessionIdNamedBy(to)
    if (sessionId) {
      const root = store ? rootOf(store, sessionId) : null
      if (!store || !root) {
        return refused(CODES.handleUnknown, `No agent session ${sessionId} exists on this host.`)
      }
      await this.ensureHandle(store, root)
      return this.reachableOrRefusal(store, root, to)
    }
    const problem = agentMentionHandleProblem(to)
    if (problem === 'reserved') {
      return refused(
        CODES.handleReserved,
        `${to} is a group or reserved name, not an agent's handle.`
      )
    }
    const handle = normalizeAgentMentionHandle(to)
    if (!handle) {
      return refused(CODES.handleInvalid, `${to} is not a valid handle.`)
    }
    if (this.savedPeerNames().has(handle)) {
      return refused(
        CODES.handleReserved,
        `@@${handle} names a saved peer, not a chat. Consult it with \`quirky consult ${handle}\`.`
      )
    }
    if (store) {
      await this.ensureStructuredHandles(store)
      const root = lineageRoots(store).find(
        (record) => readAgentMentionHandle(record.mentionHandle) === handle
      )
      if (root) {
        return this.reachableOrRefusal(store, root.sessionId, `@${handle}`)
      }
    }
    const terminal = this.listTerminals(store).find(
      (agent) => this.terminalMentionHandle(agent) === handle
    )
    return terminal
      ? { ok: true, target: this.terminalTarget(terminal) }
      : refused(
          CODES.handleUnknown,
          `No agent has the handle @${handle}. List handles with \`quirky chat handles\`.`
        )
  }

  /** Mail can require an existing, unique and reachable chat rather than any handle holder. */
  async ownerOf(
    handle: string,
    mode?: 'exact-chat'
  ): Promise<
    { kind: 'structured'; sessionId: string } | { kind: 'terminal'; terminalHandle: string } | null
  > {
    if (this.savedPeerNames().has(handle)) {
      return null
    }
    const store = this.deps.store()
    if (mode === 'exact-chat') {
      if (!store) {
        return null
      }
      let root: AgentSessionRecord | undefined
      for (const record of lineageRoots(store)) {
        if (readAgentMentionHandle(record.mentionHandle) !== handle) {
          continue
        }
        if (root) {
          return null
        }
        root = record
      }
      if (!root || root.peerOf) {
        return null
      }
      // Retired terminal aliases still reserve their spelling; they cannot redirect an Ask.
      for (const [, reserved] of this.terminalHandleReservations()) {
        if (reserved === handle) {
          return null
        }
      }
      const reach = this.deps.reach(store, root)
      return reach.kind === 'reachable' && !reach.session.peerOf
        ? { kind: 'structured', sessionId: root.sessionId }
        : null
    }
    if (store) {
      await this.ensureStructuredHandles(store)
      const root = lineageRoots(store).find(
        (record) => readAgentMentionHandle(record.mentionHandle) === handle
      )
      if (root) {
        return { kind: 'structured', sessionId: root.sessionId }
      }
    }
    const terminal = this.listTerminals(store).find(
      (agent) => this.terminalMentionHandle(agent) === handle
    )
    return terminal ? { kind: 'terminal', terminalHandle: terminal.terminalHandle } : null
  }

  /** The chat a session belongs to, as a target, whether or not mail could reach it now. */
  async describeSession(sessionId: string): Promise<AgentMentionTarget | null> {
    const store = this.deps.store()
    const root = store ? rootOf(store, sessionId) : null
    if (!store || !root) {
      return null
    }
    if (!isPeerSession(store, root)) {
      await this.ensureHandle(store, root)
    }
    return (
      this.reachableStructuredTarget(store, root) ??
      structuredTarget(store, root, store.getRecord(sessionId))
    )
  }

  describeTerminal(terminalHandle: string): AgentMentionTarget | null {
    const terminal = this.listTerminals(this.deps.store()).find(
      (agent) => agent.terminalHandle === terminalHandle
    )
    return terminal ? this.terminalTarget(terminal) : null
  }

  async rename(
    input: { sessionId: string; handle: string } | { terminalHandle: string; handle: string }
  ): Promise<AgentMentionResolution> {
    const problem = agentMentionHandleProblem(input.handle)
    if (problem === 'reserved') {
      return refused(CODES.handleReserved, `${input.handle} is reserved; pick another handle.`)
    }
    const handle = normalizeAgentMentionHandle(input.handle)
    if (!handle) {
      return refused(
        CODES.handleInvalid,
        `${input.handle} is not a valid handle: use 2 to 24 lowercase letters, digits and inner hyphens, starting with a letter.`
      )
    }
    if (this.savedPeerNames().has(handle)) {
      return refused(
        CODES.handleReserved,
        `${handle} is a saved peer's name, which @@${handle} means; pick another handle.`
      )
    }
    const store = this.deps.store()
    if ('terminalHandle' in input) {
      const terminal = this.listTerminals(store).find(
        (agent) => agent.terminalHandle === input.terminalHandle
      )
      if (!terminal) {
        return refused(CODES.handleUnknown, `No terminal agent ${input.terminalHandle} is listed.`)
      }
      if (handle !== this.terminalMentionHandle(terminal) && this.isTaken(store, handle)) {
        return refused(CODES.handleTaken, `Another agent already has the handle @${handle}.`)
      }
      this.saveTerminalHandle(terminal, handle)
      return { ok: true, target: this.terminalTarget(terminal) }
    }
    const root = store ? rootOf(store, input.sessionId) : null
    if (!store || !root) {
      return refused(
        CODES.handleUnknown,
        `No agent session ${input.sessionId} exists on this host.`
      )
    }
    if (this.isTaken(null, handle)) {
      return refused(CODES.handleTaken, `Another agent already has the handle @${handle}.`)
    }
    let taken = false
    await store.assignMentionHandle(root, (others) => {
      taken = others.has(handle)
      return taken ? null : handle
    })
    if (taken) {
      return refused(CODES.handleTaken, `Another agent already has the handle @${handle}.`)
    }
    const target =
      this.reachableStructuredTarget(store, root) ??
      structuredTarget(store, root, store.getRecord(input.sessionId))
    return target
      ? { ok: true, target }
      : refused(CODES.handleUnknown, `No agent session ${input.sessionId} exists on this host.`)
  }

  private async reachableOrRefusal(
    store: AgentMentionRecordStore,
    root: string,
    spelled: string
  ): Promise<AgentMentionResolution> {
    const record = store.getRecord(root)
    if (!record) {
      return refused(CODES.handleUnknown, `No agent session ${root} exists on this host.`)
    }
    if (record.peerOf) {
      return refused(
        CODES.targetUnsupported,
        `${spelled} is a consult peer, which answers only the chat that consulted it.`
      )
    }
    const reach = this.deps.reach(store, record)
    switch (reach.kind) {
      case 'reachable': {
        const target = structuredTarget(store, root, reach.session)
        return target
          ? { ok: true, target }
          : refused(CODES.handleUnknown, `No agent session ${root} exists on this host.`)
      }
      case 'other-host':
        return refused(
          CODES.targetUnreachable,
          `${spelled} runs on another host; pings reach only agents on this host.`
        )
      case 'unverifiable':
        return refused(CODES.targetUnreachable, `${spelled} cannot be reached: ${reach.reason}`)
      case 'ended':
        return refused(
          CODES.targetUnreachable,
          reach.reason === 'closed'
            ? `${spelled}'s chat is closed.`
            : `${spelled} is a worker whose identity this host no longer has.`
        )
    }
  }

  private reachableStructuredTarget(
    store: AgentMentionRecordStore,
    root: string
  ): AgentMentionTarget | null {
    const record = store.getRecord(root)
    if (!record) {
      return null
    }
    const reach = this.deps.reach(store, record)
    return reach.kind === 'reachable' ? structuredTarget(store, root, reach.session) : null
  }

  private async ensureStructuredHandles(store: AgentMentionRecordStore): Promise<void> {
    const peers = this.savedPeerNames()
    for (const root of lineageRoots(store)) {
      if (!usableHandle(root.mentionHandle, peers) && !isPeerSession(store, root.sessionId)) {
        await this.ensureHandle(store, root.sessionId)
      }
    }
  }

  /** Gives `root` a handle, replacing one a saved peer has since taken the name of. */
  private async ensureHandle(store: AgentMentionRecordStore, root: string): Promise<void> {
    const peers = this.savedPeerNames()
    if (usableHandle(store.getRecord(root)?.mentionHandle, peers)) {
      return
    }
    const unavailable = new Set(peers)
    for (const [, handle] of this.terminalHandleReservations()) {
      unavailable.add(handle)
    }
    // a store a newer Quirky wrote refuses writes; its chats just go unlisted until they have one
    await store
      .assignMentionHandle(root, (taken, current) =>
        current !== null && !peers.has(current)
          ? current
          : selectAgentMentionHandle(new Set([...taken, ...unavailable]), this.deps.random)
      )
      .catch((error: unknown) => {
        console.warn('[agent-mention] handle not assigned', root, error)
      })
  }

  private listTerminals(
    store: AgentMentionRecordStore | null
  ): readonly AgentMentionTerminalAgent[] {
    const terminals = this.deps.terminals()?.list() ?? []
    const peers = this.savedPeerNames()
    let taken: Set<string> | undefined
    for (const terminal of terminals) {
      const held = this.terminalMentionHandle(terminal)
      if (held === undefined || peers.has(held)) {
        if (!taken) {
          taken = new Set(peers)
          for (const handle of store ? takenAgentMentionHandles(store.listRecords()) : []) {
            taken.add(handle)
          }
          for (const [, handle] of this.terminalHandleReservations()) {
            taken.add(handle)
          }
        }
        const handle = selectAgentMentionHandle(taken, this.deps.random)
        this.saveTerminalHandle(terminal, handle)
        taken.add(handle)
      } else if (
        terminal.owner?.persisted &&
        this.terminalHandles.has(terminal.owner.key) &&
        !this.deps.terminalHandleStore?.()?.reservations.has(terminal.owner.key)
      ) {
        this.saveTerminalHandle(terminal, held)
      }
    }
    return terminals
  }

  private terminalMentionHandle(terminal: AgentMentionTerminalAgent): string | undefined {
    const { owner, terminalHandle } = terminal
    return (
      (owner?.persisted
        ? this.deps.terminalHandleStore?.()?.reservations.get(owner.key)
        : undefined) ?? this.terminalHandles.get(owner?.key ?? terminalHandle)
    )
  }

  // Pane-only rows from the earlier writer stay reserved but can never prove an owner.
  private saveTerminalHandle(terminal: AgentMentionTerminalAgent, handle: string): void {
    const { owner, terminalHandle } = terminal
    const store = owner?.persisted ? this.deps.terminalHandleStore?.() : null
    if (owner && store) {
      store.save(owner.key, handle)
      this.terminalHandles.delete(owner.key)
    } else {
      this.terminalHandles.set(owner?.key ?? terminalHandle, handle)
    }
  }

  private *terminalHandleReservations(): Iterable<[string, string]> {
    const store = this.deps.terminalHandleStore?.()
    if (store) {
      yield* store.reservations
    }
    yield* this.terminalHandles
  }

  private savedPeerNames(): ReadonlySet<string> {
    return this.deps.savedPeerNames?.() ?? NO_PEERS
  }

  private isTaken(store: AgentMentionRecordStore | null, handle: string): boolean {
    if (store && takenAgentMentionHandles(store.listRecords()).has(handle)) {
      return true
    }
    for (const [, held] of this.terminalHandleReservations()) {
      if (held === handle) {
        return true
      }
    }
    return false
  }

  private terminalTarget(terminal: AgentMentionTerminalAgent): AgentMentionTarget {
    return {
      handle: this.terminalMentionHandle(terminal) ?? '',
      kind: 'terminal',
      sessionId: null,
      liveSessionId: null,
      terminalHandle: terminal.terminalHandle,
      agent: terminal.agent,
      name: terminal.name,
      workspaceId: terminal.workspaceId
    }
  }
}

const NO_PEERS: ReadonlySet<string> = new Set()

function usableHandle(value: unknown, peers: ReadonlySet<string>): string | null {
  const handle = readAgentMentionHandle(value)
  return handle !== null && !peers.has(handle) ? handle : null
}

/** A consult peer's own session: read-only to everyone but the chat that consulted it. */
function isPeerSession(store: AgentSessionRecordReader, sessionId: string): boolean {
  return store.getRecord(sessionId)?.peerOf !== undefined
}

function refused(code: AgentMentionErrorCode, message: string): AgentMentionResolution {
  return { ok: false, code, message }
}

function sessionIdNamedBy(to: string): string | null {
  const trimmed = to.trim()
  if (trimmed.startsWith(QUIRKY_SESSION_ADDRESS_PREFIX)) {
    return parseQuirkySessionAddress(trimmed)
  }
  return isQuirkySessionId(trimmed) && normalizeAgentMentionHandle(trimmed) === null
    ? trimmed
    : null
}

/** The conversation `sessionId` belongs to: its `/clear` lineage root, when the record exists. */
function rootOf(store: AgentSessionRecordReader, sessionId: string): string | null {
  if (!isQuirkySessionId(sessionId) || !store.getRecord(sessionId)) {
    return null
  }
  const root = canonicalQuirkySessionId(sessionId, store)
  return store.getRecord(root) ? root : null
}

/** One record per conversation: those no `/clear` continued another conversation into. */
function lineageRoots(store: AgentSessionRecordReader): AgentSessionRecord[] {
  const records = store.listRecords()
  const continued = new Set(records.map(clearedInto).filter((id) => id !== null))
  return records.filter(
    (record) => !continued.has(record.sessionId) && isQuirkySessionId(record.sessionId)
  )
}

function structuredTarget(
  store: AgentSessionRecordReader,
  root: string,
  live: AgentSessionRecord | null
): AgentMentionTarget | null {
  const rootRecord = store.getRecord(root)
  const handle = readAgentMentionHandle(rootRecord?.mentionHandle)
  if (!rootRecord || !handle) {
    return null
  }
  const session = live ?? rootRecord
  return {
    handle,
    kind: 'structured',
    sessionId: root,
    liveSessionId: session.sessionId,
    terminalHandle: null,
    agent: session.provider,
    name: session.conversationName ?? rootRecord.conversationName ?? null,
    workspaceId: session.location.workspaceId
  }
}

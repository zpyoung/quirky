import { resolve } from 'node:path'
import type { TurnChangesFile } from '../../shared/agent-session-journal-v1-items'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type {
  AuthorRecord,
  ModelFamily,
  StageSessionRole
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type {
  TurnObserverListener,
  TurnObserverUnattributedReason
} from '../native-chat/agent-session-wire/structured-agent-session-turn-observer'
import {
  defaultTreeFingerprint,
  inferModelFamily,
  isPreTrackingSession,
  needsAuthorUpsert,
  pairInside,
  pairsOverlap,
  pathPair,
  stageBindings,
  upsertAuthorInDraft
} from './workstream-authorship-records'

export { authorFamilies, isAuthor } from './workstream-authorship-records'

export type AuthorshipSessionInfo = {
  agent: string
  model: string | null
  family?: ModelFamily | null
  startedAt?: number | string | null
  workspaceKey?: WorkspaceKey | null
  additionalDirectories?: readonly string[]
}

export type RecordTerminalWorkerInput = {
  workstreamId: string
  memberKey: string
  sessionId: string
  agent: string
  model?: string | null
  family?: ModelFamily | null
  recordedAt?: string
}

export type RosterTerminalWorker = {
  sessionId: string
  workspaceKey: WorkspaceKey
  agent: string
  model?: string | null
  family?: ModelFamily | null
  startedAt?: number | string | null
}

export type WorkstreamAuthorshipDeps = {
  workstreams: {
    get(id: string): { workstream: Workstream }
    mutate(id: string, change: (draft: Workstream) => void): Promise<Workstream>
    activeIds(): Promise<string[]>
  }
  resolveMemberPath(member: Member): Promise<string | null> | string | null
  workspaceKeyForDirectory?: (directory: string) => WorkspaceKey | null
  sessionInfo?: (sessionId: string) => AuthorshipSessionInfo | null
  resolveModelFamily?: (agent: string, model: string | null) => ModelFamily
  treeFingerprint?: (directory: string) => Promise<string | null>
  now?: () => number
}

/**
 * Tracks per-member authorship on workstreams from native-chat turn observation and fail-safe
 * rules (unattributed turns, `additionalDirectories` writes/diffs, terminal workers, and
 * pre-tracking sessions), plus turn-start counts for the gate runner.
 */
export class WorkstreamAuthorship {
  private readonly turnStarts = new Map<string, number>()
  private readonly dirToWorkspaceKeys = new Map<string, Set<WorkspaceKey>>()
  private readonly pendingTurnFingerprints = new Map<string, Promise<Map<string, string | null>>>()
  private readonly pending = new Set<Promise<void>>()
  private mutationQueue: Promise<void> = Promise.resolve()

  constructor(private readonly deps: WorkstreamAuthorshipDeps) {}

  readonly turnListener: TurnObserverListener = {
    turnStarted: (sessionId, turnId, directory) => {
      this.handleTurnStarted(sessionId, turnId, directory)
    },
    turnAttributed: (sessionId, turnId, directory, files, editedOutside) => {
      this.track(this.handleTurnAttributed(sessionId, turnId, directory, files, editedOutside))
    },
    turnUnattributed: (sessionId, turnId, directory, reason) => {
      this.track(this.handleTurnUnattributed(sessionId, turnId, directory, reason))
    }
  }

  turnsStartedIn(workspaceKey: string): number {
    return this.turnStarts.get(workspaceKey) ?? 0
  }

  async idle(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all(this.pending)
    }
  }

  async recordTerminalWorker(input: RecordTerminalWorkerInput): Promise<void> {
    const entry = this.buildAuthorRecord({
      sessionId: input.sessionId,
      agent: input.agent,
      model: input.model ?? null,
      family: input.family,
      attributed: false,
      recordedAt: input.recordedAt
    })
    await this.commitAuthors(input.workstreamId, [input.memberKey], entry)
  }

  async reconcileTerminalWorkers(
    workstreamId: string,
    workers: readonly RosterTerminalWorker[]
  ): Promise<void> {
    if (workers.length === 0) {
      return
    }
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const memberKeys = new Set(workstream.members.map((member) => member.workspaceKey))
    const localNativeChecks = new Set(
      stageBindings(workstream)
        .filter(
          (binding) =>
            binding.role === 'check' &&
            binding.surface === 'chat' &&
            binding.hostId === workstream.ownerHostId
        )
        .map((binding) => binding.sessionId)
    )
    for (const worker of workers) {
      if (!memberKeys.has(worker.workspaceKey) || localNativeChecks.has(worker.sessionId)) {
        continue
      }
      const entry = this.buildAuthorRecord({
        sessionId: worker.sessionId,
        agent: worker.agent,
        model: worker.model ?? null,
        family: worker.family,
        attributed: false
      })
      await this.commitAuthors(workstreamId, [worker.workspaceKey], entry)
    }
  }

  async recordSessionIfUntracked(
    workstreamId: string,
    input: {
      memberKey: string
      sessionId: string
      agent: string
      model?: string | null
      family?: ModelFamily | null
      startedAt: number | string
      surface?: 'chat' | 'terminal'
      role?: StageSessionRole
    }
  ): Promise<boolean> {
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const terminal = input.surface === 'terminal'
    const preTracking = isPreTrackingSession(workstream, input.startedAt)
    if (!terminal && !preTracking) {
      return false
    }
    const entry = this.buildAuthorRecord({
      sessionId: input.sessionId,
      agent: input.agent,
      model: input.model ?? null,
      family: input.family,
      attributed: false
    })
    await this.commitAuthors(workstreamId, [input.memberKey], entry)
    return true
  }

  private handleTurnStarted(sessionId: string, turnId: string, directory: string): void {
    const keys = new Set<string>()
    const resolvedDir = resolve(directory)
    const directKey = this.deps.workspaceKeyForDirectory?.(directory)
    if (directKey) {
      keys.add(directKey)
      this.rememberDirKey(resolvedDir, directKey)
    }
    const cachedKeys = this.dirToWorkspaceKeys.get(resolvedDir)
    if (cachedKeys) {
      for (const key of cachedKeys) {
        keys.add(key)
      }
    }
    const info = this.deps.sessionInfo?.(sessionId) ?? null
    if (info?.workspaceKey) {
      keys.add(info.workspaceKey)
      this.rememberDirKey(resolvedDir, info.workspaceKey)
    }
    for (const extraDir of info?.additionalDirectories ?? []) {
      const extraKey = this.deps.workspaceKeyForDirectory?.(extraDir)
      if (extraKey) {
        keys.add(extraKey)
        this.rememberDirKey(resolve(extraDir), extraKey)
      }
      const cachedExtra = this.dirToWorkspaceKeys.get(resolve(extraDir))
      if (cachedExtra) {
        for (const key of cachedExtra) {
          keys.add(key)
        }
      }
    }
    for (const key of keys) {
      this.turnStarts.set(key, (this.turnStarts.get(key) ?? 0) + 1)
    }

    const turnKey = `${sessionId}\0${turnId}`
    const snapshotPromise = this.prepareTurnStart(sessionId, directory, info, keys)
    this.pendingTurnFingerprints.set(turnKey, snapshotPromise)
    this.track(snapshotPromise)
  }

  private async prepareTurnStart(
    sessionId: string,
    directory: string,
    info: AuthorshipSessionInfo | null,
    countedKeys: Set<string>
  ): Promise<Map<string, string | null>> {
    const fingerprints = new Map<string, string | null>()
    const dirRoots = await pathPair(directory)
    const additionalRoots = await Promise.all(
      (info?.additionalDirectories ?? []).map((dir) => pathPair(dir))
    )
    for (const workstreamId of await this.deps.workstreams.activeIds()) {
      const { workstream } = this.deps.workstreams.get(workstreamId)
      const homeRoots = await pathPair(workstream.home.folderPath)
      const preTrackedMembers: string[] = []
      const preTracking = isPreTrackingSession(workstream, info?.startedAt)
      for (const member of workstream.members) {
        const memberPath = await this.deps.resolveMemberPath(member)
        if (!memberPath) {
          continue
        }
        const memberRoots = await pathPair(memberPath)
        this.rememberDirKey(memberRoots[0], member.workspaceKey)
        this.rememberDirKey(memberRoots[1], member.workspaceKey)
        if (pairsOverlap(dirRoots, memberRoots) && !countedKeys.has(member.workspaceKey)) {
          countedKeys.add(member.workspaceKey)
          this.turnStarts.set(
            member.workspaceKey,
            (this.turnStarts.get(member.workspaceKey) ?? 0) + 1
          )
        }
        const inAdditional = additionalRoots.some(
          (roots) => pairsOverlap(roots, memberRoots) && !pairsOverlap(roots, homeRoots)
        )
        if (inAdditional) {
          if (!countedKeys.has(member.workspaceKey)) {
            countedKeys.add(member.workspaceKey)
            this.turnStarts.set(
              member.workspaceKey,
              (this.turnStarts.get(member.workspaceKey) ?? 0) + 1
            )
          }
          const fingerprint = await (this.deps.treeFingerprint ?? defaultTreeFingerprint)(
            memberPath
          )
          fingerprints.set(member.workspaceKey, fingerprint)
        }
        if (
          preTracking &&
          (pairsOverlap(dirRoots, memberRoots) ||
            inAdditional ||
            info?.workspaceKey === member.workspaceKey)
        ) {
          preTrackedMembers.push(member.workspaceKey)
        }
      }
      if (preTrackedMembers.length > 0) {
        const entry = this.entryForSession(sessionId, info, false)
        await this.commitAuthors(workstreamId, preTrackedMembers, entry)
      }
    }
    return fingerprints
  }

  private async handleTurnAttributed(
    sessionId: string,
    turnId: string,
    directory: string,
    files: TurnChangesFile[],
    editedOutside: string[]
  ): Promise<void> {
    const turnKey = `${sessionId}\0${turnId}`
    const beforeFingerprints = await this.consumePendingFingerprints(turnKey)
    const info = this.deps.sessionInfo?.(sessionId) ?? null
    const dirRoots = await pathPair(directory)
    const filePaths = files.flatMap((file) => [
      resolve(directory, file.path),
      ...(file.oldPath !== undefined ? [resolve(directory, file.oldPath)] : [])
    ])
    const resolvedFileRoots = await Promise.all(filePaths.map((p) => pathPair(p)))
    const outsideRoots = await Promise.all(
      editedOutside.map((p) => pathPair(resolve(directory, p)))
    )
    const additionalRoots = await Promise.all(
      (info?.additionalDirectories ?? []).map((dir) => pathPair(dir))
    )

    for (const workstreamId of await this.deps.workstreams.activeIds()) {
      const { workstream } = this.deps.workstreams.get(workstreamId)
      const homeRoots = await pathPair(workstream.home.folderPath)
      const inHome = pairsOverlap(dirRoots, homeRoots)
      const preTracking = isPreTrackingSession(workstream, info?.startedAt)
      const attributedMembers: string[] = []
      const failSafeMembers: string[] = []

      for (const member of workstream.members) {
        const memberPath = await this.deps.resolveMemberPath(member)
        if (!memberPath) {
          continue
        }
        const memberRoots = await pathPair(memberPath)
        const dirInsideMember = !inHome && pairInside(memberRoots, dirRoots)
        const fileTouched =
          (dirInsideMember && files.length > 0) ||
          resolvedFileRoots.some((roots) => pairInside(memberRoots, roots))
        const outsideTouched = outsideRoots.some((roots) => pairInside(memberRoots, roots))
        if (fileTouched || outsideTouched) {
          attributedMembers.push(member.workspaceKey)
          continue
        }
        const inAdditional =
          beforeFingerprints.has(member.workspaceKey) ||
          additionalRoots.some((roots) => pairsOverlap(roots, memberRoots))
        if (inAdditional) {
          const before = beforeFingerprints.get(member.workspaceKey) ?? null
          const after = await (this.deps.treeFingerprint ?? defaultTreeFingerprint)(memberPath)
          if (before !== after && (before !== null || after !== null)) {
            failSafeMembers.push(member.workspaceKey)
            continue
          }
        }
        if (
          preTracking &&
          (dirInsideMember || inAdditional || info?.workspaceKey === member.workspaceKey)
        ) {
          failSafeMembers.push(member.workspaceKey)
        }
      }

      if (attributedMembers.length > 0) {
        await this.commitAuthors(
          workstreamId,
          attributedMembers,
          this.entryForSession(sessionId, info, true)
        )
      }
      if (failSafeMembers.length > 0) {
        await this.commitAuthors(
          workstreamId,
          failSafeMembers,
          this.entryForSession(sessionId, info, false)
        )
      }
    }
  }

  private async handleTurnUnattributed(
    sessionId: string,
    turnId: string,
    directory: string,
    _reason: TurnObserverUnattributedReason
  ): Promise<void> {
    const turnKey = `${sessionId}\0${turnId}`
    await this.consumePendingFingerprints(turnKey)
    const info = this.deps.sessionInfo?.(sessionId) ?? null
    const dirRoots = await pathPair(directory)
    const additionalRoots = await Promise.all(
      (info?.additionalDirectories ?? []).map((dir) => pathPair(dir))
    )

    for (const workstreamId of await this.deps.workstreams.activeIds()) {
      const { workstream } = this.deps.workstreams.get(workstreamId)
      const homeRoots = await pathPair(workstream.home.folderPath)
      const inHome = pairsOverlap(dirRoots, homeRoots)
      const boundMemberKeys = new Set(
        stageBindings(workstream)
          .filter((binding) => binding.sessionId === sessionId && binding.memberKey !== null)
          .map((binding) => binding.memberKey!)
      )
      const matchedMembers: string[] = []

      for (const member of workstream.members) {
        if (
          boundMemberKeys.has(member.workspaceKey) ||
          info?.workspaceKey === member.workspaceKey
        ) {
          matchedMembers.push(member.workspaceKey)
          continue
        }
        const memberPath = await this.deps.resolveMemberPath(member)
        if (!memberPath) {
          continue
        }
        const memberRoots = await pathPair(memberPath)
        const dirInMember = !inHome && pairInside(memberRoots, dirRoots)
        const inAdditional = additionalRoots.some((roots) => pairsOverlap(roots, memberRoots))
        if (dirInMember || inAdditional) {
          matchedMembers.push(member.workspaceKey)
        }
      }

      if (matchedMembers.length > 0) {
        await this.commitAuthors(
          workstreamId,
          matchedMembers,
          this.entryForSession(sessionId, info, false)
        )
      }
    }
  }

  private async commitAuthors(
    workstreamId: string,
    memberKeys: readonly string[],
    entry: AuthorRecord
  ): Promise<void> {
    if (memberKeys.length === 0) {
      return
    }
    const run = this.mutationQueue.then(async () => {
      const { workstream } = this.deps.workstreams.get(workstreamId)
      if (!needsAuthorUpsert(workstream, memberKeys, entry.sessionId, entry.attributed)) {
        return
      }
      await this.deps.workstreams.mutate(workstreamId, (draft) => {
        for (const memberKey of memberKeys) {
          upsertAuthorInDraft(draft, memberKey, entry)
        }
      })
    })
    this.mutationQueue = run.catch(() => undefined)
    await run
  }

  private entryForSession(
    sessionId: string,
    info: AuthorshipSessionInfo | null,
    attributed: boolean
  ): AuthorRecord {
    return this.buildAuthorRecord({
      sessionId,
      agent: info?.agent ?? 'unknown',
      model: info?.model ?? null,
      family: info?.family,
      attributed
    })
  }

  private buildAuthorRecord(input: {
    sessionId: string
    agent: string
    model: string | null
    family?: ModelFamily | null
    attributed: boolean
    recordedAt?: string
  }): AuthorRecord {
    const family =
      input.family ??
      this.deps.resolveModelFamily?.(input.agent, input.model) ??
      inferModelFamily(input.agent, input.model)
    return {
      sessionId: input.sessionId,
      agent: input.agent,
      model: input.model,
      family,
      attributed: input.attributed,
      recordedAt: input.recordedAt ?? new Date((this.deps.now ?? Date.now)()).toISOString()
    }
  }

  private async consumePendingFingerprints(turnKey: string): Promise<Map<string, string | null>> {
    const pending = this.pendingTurnFingerprints.get(turnKey)
    this.pendingTurnFingerprints.delete(turnKey)
    if (!pending) {
      return new Map()
    }
    return await pending.catch(() => new Map<string, string | null>())
  }

  private rememberDirKey(dir: string, key: WorkspaceKey): void {
    const resolved = resolve(dir)
    const set = this.dirToWorkspaceKeys.get(resolved) ?? new Set<WorkspaceKey>()
    set.add(key)
    this.dirToWorkspaceKeys.set(resolved, set)
  }

  private track(work: Promise<unknown>): void {
    const settled: Promise<void> = work.then(
      () => undefined,
      () => undefined
    )
    this.pending.add(settled)
    void settled.finally(() => this.pending.delete(settled))
  }
}

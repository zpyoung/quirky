// Reads a file before and after each call of Pi's edit tools, and saves the versions of the calls that
// alone explain what became of it. Nothing here can stop an edit: what fails is only not captured.

import { realpath } from 'node:fs/promises'
import { z } from 'zod'
import type { EditTool } from '../../../shared/harness-bridge/edit-versions-contract'
import { namesRepositoryMetadata } from '../../../shared/plugins/source-snapshots'
import { decodeRevertText } from '../../native-chat/turn-review/revert/revert-text-form'
import {
  isSameContainedSource,
  readFileSignature,
  sourceDirectoryCheck,
  type ContainedSourceRead
} from '../../plugins/contained-source-file'
import { sourceRootIdentity } from '../../plugins/plugin-source-capture'
import { sourcePathExclusion } from '../../plugins/source-path-exclusion'
import { explainEdits, type FileContents } from './edit-explanation'
import { readEditOperation, type EditOperation } from './edit-operation'
import type { EditRow, EditVersionReason, EditVersions, StartedEdit } from './edit-versions'
import { EditedFileReads, locateEditedFile, mayHaveChangedSince } from './edited-file-read'
import { EditedPathWatch } from './edited-path-watch'
import { HarnessToolStarts } from './harness-tool-starts'
import type { PiToolReport } from './host-module'

/** Pi's own output says a call ended before the extension's message about it can arrive. */
const AFTER_GRACE_MS = 500
const REMEMBERED_CALLS = 256
const REPORTS_HELD = 64
const READ_ATTEMPTS = 3
/** How late Pi's word that a call started can be, when it didn't wait for Quirky. */
const LATE_REPORT_MS = 1_000

type Observation = { contents: FileContents; file: string | null }

type Call = {
  id: string
  turnId: string
  tool: EditTool
  given: string
  startedAt: number
  /** Null until it is stored, and when it can't be. */
  row: EditRow | null
  /** Settles once Pi may go on. */
  opened: Promise<boolean>
  group: Group | null
  before: FileContents
  after: FileContents
  finished: Promise<void> | null
}

/** Calls on one file that overlapped, which only make sense together. */
type Group = {
  root: string
  real: string | null
  path: string
  calls: Call[]
  open: number
  watch: EditedPathWatch | null
  first: Observation | null
  last: Observation | null
  problem: EditVersionReason | null
}

type Reported = {
  tool: EditTool
  turnId: string | null
  given: string | null
  operation: EditOperation | null
  startedAt: number
}

const namesPath = z.object({ path: z.string() })

export type EditCaptureChat = {
  session: string
  workspace: string
  /** The folder Pi runs in. */
  folder: string
}

function readProblem(read: ContainedSourceRead): EditVersionReason | null {
  switch (read.kind) {
    case 'absent':
      return null
    case 'file':
      return decodeRevertText(read.bytes) === null ? 'not-text' : null
    case 'oversized':
      return 'too-large'
    case 'changed':
      return 'other-writer'
    case 'link':
    case 'unsupported':
    case 'unreadable':
      return 'unreadable'
  }
}

const isEditTool = (name: string): name is EditTool => name === 'edit' || name === 'write'

export class EditVersionCapture {
  private readonly calls = new Map<string, Call>()
  private readonly groups = new Map<string, Group>()
  /** Calls already dealt with, so a message that arrives again starts nothing. */
  private readonly over = new Set<string>()
  private readonly reports = new Map<string, Reported>()
  private readonly failed = new Set<string>()
  private readonly starts = new HarnessToolStarts()
  private readonly ends = new HarnessToolStarts()
  /** One after another, so the edits of a file are saved in the order they ran. */
  private settling = Promise.resolve()
  /** Each file as it was last read, to tell a call that left it alone. */
  private readonly left = new Map<string, string>()
  private isStopped = false

  constructor(
    private readonly chat: EditCaptureChat,
    private readonly versions: EditVersions,
    private readonly reads: EditedFileReads,
    /** Told of each file in a turn whose change Quirky can't vouch for. */
    private readonly tell: (turnId: string, path: string, reason: EditVersionReason) => void
  ) {}

  /** What Pi itself says of a call, which is where the requested operation comes from. */
  reported(
    { toolCallId: id, toolName, args, phase, isError }: PiToolReport,
    turnId: string | null
  ) {
    if (!isEditTool(toolName)) {
      return
    }
    if (phase === 'start') {
      const report = {
        tool: toolName,
        turnId,
        given: namesPath.safeParse(args).data?.path ?? null,
        operation: readEditOperation(toolName, args),
        startedAt: Date.now()
      }
      const earlier = this.reports.get(id)
      if (earlier || this.over.has(id)) {
        // Which message is about which of these calls can't be told anymore.
        for (const each of earlier ? [earlier, report] : [report]) {
          void this.lost(id, each).catch(() => undefined)
        }
        return
      }
      this.reports.set(id, report)
      this.dropOldest(this.reports, REPORTS_HELD)
      this.starts.start(id)
      return
    }
    if (isError && this.reports.has(id)) {
      this.failed.add(id)
      this.dropOldest(this.failed, REMEMBERED_CALLS)
    }
    this.ends.start(id)
    // A refused or stopped call has no `after`, and neither has one the extension lost.
    setTimeout(() => void this.ended(id), AFTER_GRACE_MS).unref()
  }

  /** Reads the file while Pi waits. False when this call won't have a version. */
  before(
    { callId: id, tool, path: given }: { callId: string; tool: EditTool; path: string },
    turnId: string | null,
    signal: AbortSignal
  ): Promise<boolean> {
    const known = this.calls.get(id)
    if (known || this.over.has(id) || turnId === null) {
      return known?.opened ?? Promise.resolve(false)
    }
    const call: Call = {
      id,
      turnId,
      tool,
      given,
      startedAt: Date.now(),
      row: null,
      opened: Promise.resolve(false),
      group: null,
      before: null,
      after: null,
      finished: null
    }
    this.calls.set(id, call)
    call.opened = this.open(call, signal).catch(() => {
      this.miss(call, signal.aborted ? 'no-version' : 'unreadable')
      return false
    })
    return call.opened
  }

  /** Reads the file again before Pi starts another call. */
  async after(id: string, held: boolean): Promise<boolean> {
    const call = this.calls.get(id)
    if (!call) {
      return false
    }
    if (!held) {
      this.miss(call, 'no-version')
    }
    await this.finish(call)
    return call.group?.problem === null
  }

  /** The module is off or its process is over, for good. Calls still open stay without a version, and
   *  the chat may be deleted next, so nothing new is written for it. */
  stop(): void {
    this.isStopped = true
    for (const { watch } of this.groups.values()) {
      void watch?.end()
    }
    for (const id of this.calls.keys()) {
      this.over.add(id)
    }
    this.groups.clear()
    this.calls.clear()
    this.reads.clear()
  }

  private async open(call: Call, signal: AbortSignal): Promise<boolean> {
    const root = await realpath(this.chat.folder)
    const workspace = { id: this.chat.workspace, root: await sourceRootIdentity(root) }
    const group = await this.join(call, root)
    if (!group) {
      return false
    }
    call.row = this.store({ ...call, callId: call.id, path: group.path, workspace })
    if (call.row === null) {
      group.problem ??= 'not-stored'
    }
    const read = group.problem === null ? await this.look(group, signal) : null
    if (signal.aborted) {
      // Pi went ahead, so this may be the edited file.
      group.problem ??= 'no-version'
    }
    call.before = read?.contents ?? null
    return group.problem === null
  }

  private store(edit: StartedEdit): EditRow | null {
    try {
      return this.isStopped ? null : this.versions.started(this.chat.session, edit)
    } catch {
      return null
    }
  }

  /** Puts the call with those still open on the same file. Null for a file outside the workspace. */
  private async join(call: Call, root: string): Promise<Group | null> {
    const found = await locateEditedFile(root, call.given)
    const { path } = found
    if (path === null || !this.calls.has(call.id)) {
      return null
    }
    const real = 'real' in found ? found.real : null
    const key = real ?? `${root}/${path}`
    const problem = 'real' in found ? null : found.problem
    let group = this.groups.get(key)
    if (!group) {
      // A remote's address in `.git/config` can hold its token.
      const isWithheld = namesRepositoryMetadata(path) || sourcePathExclusion(path) === 'secret'
      group = {
        root,
        real,
        path,
        calls: [],
        open: 0,
        watch: null,
        first: null,
        last: null,
        problem: problem ?? (isWithheld ? 'withheld' : null)
      }
      this.groups.set(key, group)
      if (real !== null && group.problem === null) {
        const signal = new AbortController().signal
        // Watched before it is read, so nothing falls between the two.
        group.watch = new EditedPathWatch(real, () =>
          new EditedFileReads().read(root, path, signal)
        )
      }
    }
    group.calls.push(call)
    group.open += 1
    call.group = group
    return group
  }

  private async look(group: Group, signal: AbortSignal): Promise<Observation | null> {
    let read = await this.reads.read(group.root, group.path, signal)
    for (let again = 1; read.kind === 'changed' && again < READ_ATTEMPTS; again += 1) {
      read = await this.reads.read(group.root, group.path, signal)
    }
    group.problem ??= readProblem(read)
    if (group.problem !== null) {
      return null
    }
    const seen =
      read.kind === 'file'
        ? { contents: read.bytes, file: readFileSignature(read.signature).file }
        : { contents: null, file: null }
    // Pi writes into the file that is there. Another one in its place came from elsewhere.
    if (group.last && group.last.file !== null && group.last.file !== seen.file) {
      group.problem = 'other-writer'
    }
    if (read.kind === 'file' && group.real !== null) {
      this.left.set(group.real, read.signature)
      this.dropOldest(this.left, REMEMBERED_CALLS)
    }
    group.first ??= seen
    group.last = seen
    return seen
  }

  private finish(call: Call): Promise<void> {
    call.finished ??= this.readAfter(call)
    return call.finished
  }

  private async readAfter(call: Call): Promise<void> {
    await call.opened
    const { group } = call
    if (!group) {
      this.forget([call])
      return
    }
    try {
      if (group.problem === null) {
        const found = await locateEditedFile(group.root, call.given)
        if (!('real' in found) || found.real !== group.real) {
          group.problem = 'unexplained'
        }
        this.reads.clear()
        call.after = (await this.look(group, new AbortController().signal))?.contents ?? null
      }
    } catch {
      group.problem ??= 'no-version'
    }
    group.open -= 1
    if (group.open === 0) {
      for (const [key, open] of this.groups) {
        if (open === group) {
          this.groups.delete(key)
        }
      }
      // Pi's next edit isn't for this watch to see.
      await group.watch?.end()
      this.settling = this.settling
        .then(() => this.settle(group))
        .catch(() => this.missed(group, 'not-stored'))
    }
  }

  private async settle(group: Group): Promise<void> {
    await Promise.all(
      group.calls.flatMap(({ id }) => [this.starts.whenStarted(id), this.ends.whenStarted(id)])
    )
    const { session } = this.chat
    const problem = group.problem ?? (group.watch?.hasGaps ? 'unwatched' : null)
    if (problem !== null || !group.first || !group.last) {
      if (await this.leftAlone(group)) {
        this.versions.unchanged(
          session,
          group.calls.map(({ row }) => row)
        )
      } else {
        this.missed(group, problem ?? 'no-version')
      }
    } else {
      const found = explainEdits({
        edits: group.calls.map(({ id, before, after }) => ({
          id,
          operation: this.reports.get(id)?.operation ?? null,
          mayHaveFailed: this.failed.has(id),
          before,
          after
        })),
        first: group.first.contents,
        last: group.last.contents,
        seen: group.watch?.seen ?? []
      })
      if ('reason' in found) {
        this.missed(group, found.reason)
      } else {
        const rows = new Map(group.calls.map(({ id, row }) => [id, row]))
        const steps = found.steps.map(({ id, before, after }) => {
          const row = rows.get(id) ?? null
          rows.delete(id)
          return { row, before, after }
        })
        this.versions.unchanged(session, [...rows.values()])
        if (steps.length > 0 && !this.versions.proven(session, steps)) {
          this.missed(group, 'not-stored')
        }
      }
    }
    this.forget(group.calls)
  }

  /** Whether calls that all failed, as when Pi refused them, didn't touch the file either. */
  private async leftAlone({ root, calls }: Group): Promise<boolean> {
    const since = Math.min(...calls.map(({ startedAt }) => startedAt))
    const given = calls[0]?.given
    return (
      given !== undefined &&
      calls.every(({ id }) => this.failed.has(id)) &&
      !(await mayHaveChangedSince(root, given, since))
    )
  }

  private missed(group: Group, reason: EditVersionReason): void {
    this.forget(group.calls)
    try {
      this.versions.reviewOnly(
        this.chat.session,
        group.calls.map(({ row }) => row),
        reason
      )
    } catch {
      // The rows still say that a version is missing.
    }
    for (const { turnId } of group.calls) {
      this.notCaptured(turnId, group.path, reason)
    }
  }

  private notCaptured(turnId: string, path: string, reason: EditVersionReason): void {
    if (!this.isStopped) {
      this.tell(turnId, path, reason)
    }
  }

  private miss({ group }: Call, reason: EditVersionReason): void {
    if (group) {
      group.problem ??= reason
    }
  }

  private async ended(id: string): Promise<void> {
    const call = this.calls.get(id)
    if (call) {
      await this.finish(call)
      return
    }
    // Pi ran an edit the extension didn't hold for Quirky.
    const report = this.reports.get(id)
    if (!report || this.over.has(id)) {
      return
    }
    const hasFailed = this.failed.has(id)
    this.forget([{ id }])
    await this.lost(id, report, hasFailed).catch(() => undefined)
  }

  /** Stores that a call has no version, and then says so. */
  private async lost(
    callId: string,
    { tool, turnId, given, startedAt }: Reported,
    hasFailed = false
  ): Promise<void> {
    if (turnId === null || given === null) {
      return
    }
    const root = await realpath(this.chat.folder)
    const found = await locateEditedFile(root, given)
    const { path } = found
    if (path === null) {
      return
    }
    if (hasFailed) {
      const read = 'real' in found && this.left.get(found.real)
      if (
        !(await mayHaveChangedSince(root, given, startedAt - LATE_REPORT_MS)) ||
        (read && (await isSameContainedSource(root, path, read, sourceDirectoryCheck(root))))
      ) {
        return
      }
    }
    const workspace = { id: this.chat.workspace, root: await sourceRootIdentity(root) }
    const row = this.store({ callId, turnId, tool, workspace, path })
    this.notCaptured(turnId, path, row === null ? 'not-stored' : 'no-version')
  }

  private forget(calls: readonly Pick<Call, 'id'>[]): void {
    for (const { id } of calls) {
      this.calls.delete(id)
      this.reports.delete(id)
      this.failed.delete(id)
      this.over.add(id)
    }
    this.dropOldest(this.over, REMEMBERED_CALLS)
  }

  private dropOldest(from: Map<string, unknown> | Set<string>, most: number): void {
    for (const oldest of from.keys()) {
      if (from.size <= most) {
        return
      }
      from.delete(oldest)
    }
  }
}

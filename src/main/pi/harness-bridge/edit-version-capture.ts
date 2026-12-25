// Reads a file before and after each call of Pi's edit tools, and saves the versions of the calls that
// alone explain what became of it. Nothing here can stop an edit: what fails is only not captured.

import { realpath } from 'node:fs/promises'
import type { EditTool } from '../../../shared/harness-bridge/edit-versions-contract'
import { decodeRevertText } from '../../native-chat/turn-review/revert/revert-text-form'
import { readFileSignature, type ContainedSourceRead } from '../../plugins/contained-source-file'
import { sourceRootIdentity } from '../../plugins/plugin-source-capture'
import { sourcePathExclusion } from '../../plugins/source-path-exclusion'
import { explainEdits, type FileContents } from './edit-explanation'
import { readEditOperation, type EditOperation } from './edit-operation'
import type { EditedWorkspace, EditVersionReason, EditVersions } from './edit-versions'
import { EditedFileReads, locateEditedFile } from './edited-file-read'
import { EditedPathWatch } from './edited-path-watch'
import { HarnessToolStarts } from './harness-tool-starts'
import type { PiToolReport } from './host-module'

/** Pi's own output says a call ended before the extension's message about it can arrive. */
const AFTER_GRACE_MS = 500
const REMEMBERED_CALLS = 256
const REPORTS_HELD = 64
const READ_ATTEMPTS = 3

type Observation = { contents: FileContents; file: string | null }

type Call = {
  id: string
  turnId: string
  tool: EditTool
  given: string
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

type Reported = { tool: EditTool; turnId: string | null; operation: EditOperation | null }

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

  constructor(
    private readonly chat: EditCaptureChat,
    private readonly versions: EditVersions,
    private readonly reads: EditedFileReads,
    /** Told of each file in a turn whose change Quirky can't vouch for. */
    private readonly notCaptured: (turnId: string, path: string, reason: EditVersionReason) => void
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
      this.reports.set(id, { tool: toolName, turnId, operation: readEditOperation(toolName, args) })
      this.dropOldest(this.reports, REPORTS_HELD)
      this.starts.start(id)
      return
    }
    if (isError) {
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

  /** The module is off or its process is over. Calls still open stay without a version. */
  stop(): void {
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
    if (!this.store(call, group, workspace)) {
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

  private store(call: Call, { path }: Group, workspace: EditedWorkspace): boolean {
    const { id: callId, turnId, tool } = call
    try {
      return this.versions.started(this.chat.session, { callId, turnId, tool, workspace, path })
    } catch {
      return false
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
      const withheld = sourcePathExclusion(path) === 'secret' ? 'withheld' : null
      group = {
        root,
        real,
        path,
        calls: [],
        open: 0,
        watch: null,
        first: null,
        last: null,
        problem: problem ?? withheld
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
    const ids = group.calls.map(({ id }) => id)
    const hasFailed = ids.every((id) => this.failed.has(id))
    const { session } = this.chat
    const problem = group.problem ?? (group.watch?.hasGaps ? 'unwatched' : null)
    if (hasFailed && (problem !== null || !group.first)) {
      // Nothing says that a call Pi refused touched the file.
      this.versions.unchanged(session, ids)
    } else if (problem !== null || !group.first || !group.last) {
      this.missed(group, problem ?? 'no-version')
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
        const changed = new Set(found.steps.map(({ id }) => id))
        this.versions.unchanged(
          session,
          ids.filter((id) => !changed.has(id))
        )
        if (changed.size > 0 && !this.versions.proven(session, found.steps)) {
          this.missed(group, 'not-stored')
        }
      }
    }
    this.forget(group.calls)
  }

  private missed(group: Group, reason: EditVersionReason): void {
    for (const { turnId } of group.calls) {
      this.notCaptured(turnId, group.path, reason)
    }
    this.forget(group.calls)
    try {
      this.versions.reviewOnly(
        this.chat.session,
        group.calls.map(({ id }) => id),
        reason
      )
    } catch {
      // The rows still say that a version is missing.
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
    const report = this.reports.get(id)
    if (report && !this.over.has(id) && !this.failed.has(id)) {
      await this.neverHeld(id, report).catch(() => undefined)
    }
    this.reports.delete(id)
  }

  /** Pi ran an edit the extension didn't hold for Quirky. */
  private async neverHeld(id: string, { tool, turnId, operation }: Reported): Promise<void> {
    if (turnId === null || operation === null) {
      return
    }
    const root = await realpath(this.chat.folder)
    const { path } = await locateEditedFile(root, operation.path)
    if (path === null) {
      return
    }
    this.over.add(id)
    this.notCaptured(turnId, path, 'no-version')
    const workspace = { id: this.chat.workspace, root: await sourceRootIdentity(root) }
    this.versions.started(this.chat.session, { callId: id, turnId, tool, workspace, path })
  }

  private forget(calls: readonly Call[]): void {
    for (const { id } of calls) {
      this.calls.delete(id)
      this.reports.delete(id)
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

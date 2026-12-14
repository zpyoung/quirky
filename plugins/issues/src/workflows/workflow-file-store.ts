import { watch, type FSWatcher } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { IssuesError } from '../issues-error'
import { readText } from '../issues-row-mapping'
import {
  readWorkflow,
  readWorkflowBySlug,
  workflowFromRow,
  type WorkflowRow
} from './workflow-definitions'
import { newestRevision, proposedRevision } from './workflow-detail-views'
import {
  SYSTEM_ORIGIN,
  WORKFLOW_ACTOR,
  errorText,
  sha256,
  writeTx,
  type EngineContext
} from './workflow-engine-context'
import {
  directoryIdOf,
  isMissingFile,
  projectDirectoryName,
  projectKeysOnDisk
} from './workflow-project-directories'
import type { WorkflowChange, WorkflowRevisions } from './workflow-revisions'

export { projectDirectoryName }

const YAML_SUFFIX = '.yaml'

type ArmedWatcher = { watcher: FSWatcher; directoryId: string }

type FileColumns = {
  materialized_hash?: string | null
  file_state?: 'ok' | 'invalid' | 'missing'
  file_problems_json?: string | null
}

function problemsOf(error: unknown): string | null {
  if (!(error instanceof IssuesError) || error.code !== 'invalid_argument') {
    return null
  }
  const problems = error.details?.problems
  return Array.isArray(problems) ? JSON.stringify(problems) : null
}

/**
 * The working copy of every workflow as `<root>/<project-dir>/<slug>.yaml`. The database holds
 * the revisions; the file is what a person or an agent edits. Every write the store makes first
 * records the hash of what it is about to write as `materialized_hash`, so its own writes are
 * recognised by content and never mistaken for an outside edit. An outside edit to an enabled
 * workflow becomes a proposal, and one that does not validate leaves the last valid revision
 * running with the problems on the workflow.
 *
 * `root` is the directory that holds the project directories.
 */
export class WorkflowFileStore {
  private readonly watchers = new Map<string, ArmedWatcher>()
  private chain: Promise<void> = Promise.resolve()
  private watching = false
  private tempCounter = 0
  private readonly stopListening: () => void

  constructor(
    private readonly root: () => string,
    private readonly revisions: WorkflowRevisions,
    private readonly ctx: EngineContext
  ) {
    this.stopListening = revisions.onChange((change) => this.onRevisionChange(change))
  }

  /**
   * Starts following every project directory that has workflows or exists under the root.
   * Calling it again re-arms dead watchers and picks up new directories. Resolves once its
   * catch-up scans have finished, and never rejects, so callers may ignore the promise.
   */
  async watch(): Promise<void> {
    this.watching = true
    const withWorkflows = new Set(this.projectKeys())
    const projectKeys = await this.knownProjectKeys()
    await Promise.all(
      projectKeys.map(async (projectKey) => {
        if (!this.watching) {
          return
        }
        await this.arm(projectKey)
        // a project with no workflows has had no catch-up, so its files are read now
        if (!withWorkflows.has(projectKey)) {
          await this.scan(projectKey)
        }
      })
    )
  }

  /** `materialize` for every project that has workflows or a directory under the root. */
  async materializeAll(): Promise<void> {
    const projectKeys = await this.knownProjectKeys()
    await Promise.all(projectKeys.map((projectKey) => this.materialize(projectKey)))
  }

  /** Re-arms the watchers that died or lost their directory, when the store is watching at all. */
  async rearm(): Promise<void> {
    if (this.watching) {
      await this.watch()
    }
  }

  stop(): void {
    this.watching = false
    this.stopListening()
    for (const { watcher } of this.watchers.values()) {
      watcher.close()
    }
    this.watchers.clear()
  }

  /** Resolves once every file operation queued so far has finished. */
  async whenIdle(): Promise<void> {
    let seen: Promise<void>
    do {
      seen = this.chain
      await seen
    } while (seen !== this.chain)
  }

  /**
   * Writes the live text of every listed workflow in the project that has no file, or whose file
   * still holds text an earlier revision had. A file with other text is an outside edit and is
   * handled as one. Files with no workflow become new disabled workflows.
   */
  materialize(projectKey: string): Promise<void> {
    return this.enqueue(async () => {
      for (const workflow of this.listed(projectKey)) {
        await this.materializeOne(workflow)
      }
      await this.pickUpNewFiles(projectKey)
      if (this.watching) {
        void this.arm(projectKey)
      }
    })
  }

  /**
   * Rewrites the workflow's file from its live revision and clears any file problem. Resolves
   * only once the file is written; rejects when it cannot be, leaving the file problem in place.
   */
  restore(workflowUid: string): Promise<void> {
    return this.enqueueReporting(async () => {
      if (!(await this.writeLive(workflowUid))) {
        throw new IssuesError('not_found', 'Workflow has no live revision to restore')
      }
    })
  }

  /** The text of a workflow's file as it is on disk now, or null when the file is not there. */
  readText(projectKey: string, slug: string): Promise<string | null> {
    return this.readFileText(this.fileOf(projectKey, slug))
  }

  /**
   * Checks every file in the project as the watcher would on a change, and marks listed
   * workflows that have no file as missing. Nothing is written back to disk.
   */
  scan(projectKey: string): Promise<void> {
    return this.enqueue(async () => {
      for (const workflow of this.listed(projectKey)) {
        await this.reconcileFile(projectKey, workflow.slug)
      }
      await this.pickUpNewFiles(projectKey)
    })
  }

  /** Moves a project's files after its key changed. The rows have already moved; this is best effort. */
  moveProject(fromKey: string, toKey: string): Promise<void> {
    return this.enqueue(async () => {
      this.watchers.get(fromKey)?.watcher.close()
      this.watchers.delete(fromKey)
      const from = this.directory(fromKey)
      const to = this.directory(toKey)
      if (from !== to) {
        await this.relocate(from, to)
      }
      if (this.watching) {
        void this.arm(toKey)
      }
    })
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    return this.enqueueReporting(task).catch(() => undefined)
  }

  /** Queues the task like `enqueue`, but hands its failure to the caller. The queue itself keeps going. */
  private enqueueReporting(task: () => Promise<void>): Promise<void> {
    const run = this.chain.then(task)
    this.chain = run.catch((error: unknown) => {
      this.ctx.log(`workflow file work failed: ${errorText(error)}`, error)
    })
    return run
  }

  private directory(projectKey: string): string {
    return join(this.root(), projectDirectoryName(projectKey))
  }

  private fileOf(projectKey: string, slug: string): string {
    return join(this.directory(projectKey), `${slug}${YAML_SUFFIX}`)
  }

  private async knownProjectKeys(): Promise<string[]> {
    const onDisk = await projectKeysOnDisk(this.root(), (m, e) => this.ctx.log(m, e))
    return [...new Set([...this.projectKeys(), ...onDisk])].filter((key) =>
      this.ctx.service.approvedKeys().includes(key)
    )
  }

  private projectKeys(): string[] {
    return this.ctx.store
      .connection()
      .prepare('SELECT DISTINCT project_key FROM workflows WHERE project_permitted(project_key)')
      .all()
      .map((row) => readText(row, 'project_key'))
  }

  private listed(projectKey: string): WorkflowRow[] {
    return this.ctx.store
      .connection()
      .prepare(
        'SELECT * FROM workflows WHERE project_key = ? AND archived_at IS NULL ORDER BY position'
      )
      .all(projectKey)
      .map(workflowFromRow)
  }

  private onRevisionChange(change: WorkflowChange): void {
    void this.enqueue(async () => {
      if (change.kind === 'archived') {
        await this.removeFile(change.workflowUid)
        return
      }
      await this.writeLive(change.workflowUid)
      if (this.watching) {
        void this.arm(change.projectKey)
      }
    })
  }

  /** Resolves once the catch-up scan queued for a replaced watcher has finished; immediately otherwise. */
  private arm(projectKey: string): Promise<void> {
    const directoryId = directoryIdOf(this.directory(projectKey))
    const armed = this.watchers.get(projectKey)
    if (armed && armed.directoryId === directoryId) {
      return Promise.resolve()
    }
    if (armed) {
      armed.watcher.close()
      this.watchers.delete(projectKey)
    }
    if (directoryId === null) {
      return Promise.resolve()
    }
    try {
      const watcher = watch(this.directory(projectKey), { persistent: false }, (_event, name) => {
        const file = name === null ? null : basename(name)
        if (file !== null && (file.startsWith('.') || !file.endsWith(YAML_SUFFIX))) {
          return
        }
        void (file === null
          ? this.scan(projectKey)
          : this.enqueue(() => this.reconcileFile(projectKey, file.slice(0, -YAML_SUFFIX.length))))
      })
      watcher.on('error', () => {
        watcher.close()
        if (this.watchers.get(projectKey)?.watcher === watcher) {
          this.watchers.delete(projectKey)
        }
      })
      this.watchers.set(projectKey, { watcher, directoryId })
      if (armed) {
        return this.scan(projectKey)
      }
    } catch {
      // the directory is not there yet; the next watch() or write arms it
    }
    return Promise.resolve()
  }

  private async readFileText(path: string): Promise<string | null> {
    try {
      return await readFile(path, 'utf8')
    } catch (error) {
      if (isMissingFile(error)) {
        return null
      }
      throw error
    }
  }

  private async writeAtomically(path: string, text: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true })
    this.tempCounter += 1
    const temp = join(dirname(path), `.${basename(path)}.${process.pid}-${this.tempCounter}.tmp`)
    await writeFile(temp, text, 'utf8')
    await rename(temp, path)
  }

  private setColumns(workflow: WorkflowRow, columns: FileColumns, touch: boolean): void {
    const entries = Object.entries(columns)
    if (entries.length === 0) {
      return
    }
    writeTx(this.ctx, SYSTEM_ORIGIN, (scope) => {
      scope.db
        .prepare(
          `UPDATE workflows SET ${entries.map(([name]) => `${name} = ?`).join(', ')} WHERE uid = ?`
        )
        .run(...entries.map(([, value]) => value ?? null), workflow.uid)
      if (touch) {
        scope.touch(workflow.projectKey)
      }
    })
  }

  /**
   * Records the hash first, then writes, so a crash between them leaves a file the next
   * materialize replaces. The file problem is cleared only once the file holds the live text.
   * Returns false when the workflow has no live text to write.
   */
  private async writeLive(workflowUid: string): Promise<boolean> {
    const workflow = readWorkflow(this.ctx.store.connection(), workflowUid)
    const text =
      workflow && workflow.archivedAt === null ? this.revisions.liveYaml(workflowUid) : null
    if (!workflow || text === null) {
      return false
    }
    this.setColumns(workflow, { materialized_hash: sha256(text) }, false)
    const path = this.fileOf(workflow.projectKey, workflow.slug)
    if ((await this.readFileText(path)) !== text) {
      await this.writeAtomically(path, text)
    }
    this.setColumns(
      workflow,
      { file_state: 'ok', file_problems_json: null },
      workflow.fileState !== 'ok'
    )
    return true
  }

  private async removeFile(workflowUid: string): Promise<void> {
    const workflow = readWorkflow(this.ctx.store.connection(), workflowUid)
    if (workflow) {
      await rm(this.fileOf(workflow.projectKey, workflow.slug), { force: true })
    }
  }

  private async materializeOne(workflow: WorkflowRow): Promise<void> {
    const live = this.revisions.liveYaml(workflow.uid)
    if (live === null) {
      return
    }
    const onDisk = await this.readFileText(this.fileOf(workflow.projectKey, workflow.slug))
    if (onDisk === null || this.isSupersededText(workflow.uid, onDisk)) {
      await this.writeLive(workflow.uid)
      return
    }
    await this.reconcileFile(workflow.projectKey, workflow.slug)
  }

  private isSupersededText(workflowUid: string, text: string): boolean {
    return (
      this.ctx.store
        .connection()
        .prepare(
          "SELECT 1 AS present FROM workflow_revisions WHERE workflow_uid = ? AND content_hash = ? AND status = 'superseded'"
        )
        .get(workflowUid, sha256(text)) !== undefined
    )
  }

  private async pickUpNewFiles(projectKey: string): Promise<void> {
    let names: string[]
    try {
      names = await readdir(this.directory(projectKey))
    } catch (error) {
      if (isMissingFile(error)) {
        return
      }
      throw error
    }
    for (const name of names) {
      if (name.startsWith('.') || !name.endsWith(YAML_SUFFIX)) {
        continue
      }
      const slug = name.slice(0, -YAML_SUFFIX.length)
      if (!readWorkflowBySlug(this.ctx.store.connection(), projectKey, slug)) {
        await this.reconcileFile(projectKey, slug)
      }
    }
  }

  /** What one change to a workflow file means. Text the store already knows is left alone. */
  private async reconcileFile(projectKey: string, slug: string): Promise<void> {
    const db = this.ctx.store.connection()
    const text = await this.readFileText(this.fileOf(projectKey, slug))
    const workflow = readWorkflowBySlug(db, projectKey, slug)
    if (text === null) {
      if (workflow && workflow.archivedAt === null && workflow.fileState !== 'missing') {
        this.setColumns(workflow, { file_state: 'missing' }, true)
      }
      return
    }
    if (!workflow) {
      await this.saveFromFile(projectKey, slug, text, null)
      return
    }
    if (workflow.archivedAt !== null) {
      return
    }
    const hash = sha256(text)
    const live = this.revisions.liveYaml(workflow.uid)
    if (hash === workflow.materializedHash || (live !== null && hash === sha256(live))) {
      const settled =
        workflow.materializedHash === hash &&
        workflow.fileState === 'ok' &&
        workflow.fileProblemsJson === null
      if (!settled) {
        this.setColumns(
          workflow,
          { materialized_hash: hash, file_state: 'ok', file_problems_json: null },
          workflow.fileState !== 'ok'
        )
      }
      return
    }
    const known =
      proposedRevision(db, workflow.uid)?.contentHash ??
      newestRevision(db, workflow.uid)?.contentHash
    if (hash === known) {
      if (workflow.fileState !== 'ok') {
        this.setColumns(workflow, { file_state: 'ok', file_problems_json: null }, true)
      }
      return
    }
    await this.saveFromFile(projectKey, slug, text, workflow)
  }

  private async saveFromFile(
    projectKey: string,
    slug: string,
    yaml: string,
    workflow: WorkflowRow | null
  ): Promise<void> {
    try {
      this.revisions.saveWorkflow(
        { projectKey, slug, yaml, source: 'file', byUser: false },
        WORKFLOW_ACTOR
      )
    } catch (error) {
      const problems = problemsOf(error)
      if (problems === null) {
        throw error
      }
      if (workflow) {
        this.setColumns(workflow, { file_state: 'invalid', file_problems_json: problems }, true)
      }
      return
    }
    const saved = readWorkflowBySlug(this.ctx.store.connection(), projectKey, slug)
    if (saved && (saved.fileState !== 'ok' || saved.fileProblemsJson !== null)) {
      this.setColumns(saved, { file_state: 'ok', file_problems_json: null }, true)
    }
  }

  private async relocate(from: string, to: string): Promise<void> {
    let names: string[]
    try {
      names = await readdir(from)
    } catch (error) {
      if (isMissingFile(error)) {
        return
      }
      throw error
    }
    try {
      await mkdir(dirname(to), { recursive: true })
      await rename(from, to)
      return
    } catch {
      // the target exists, so move only the files that do not collide
    }
    await mkdir(to, { recursive: true })
    for (const name of names) {
      const target = join(to, name)
      if ((await this.readFileText(target)) === null) {
        await rename(join(from, name), target)
      }
    }
  }
}

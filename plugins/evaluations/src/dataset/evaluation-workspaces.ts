import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { ATTEMPT_FOLDER } from '../experiments/attempt-folder-record'
import { MEASURED_TRIAL } from '../experiments/measured-approval'
import type { EvaluationsDb } from '../store/evaluations-db'
import { DatasetProblem } from './case-store'
import type { CaseChange, ParticipantInputs } from './evaluation-case'
import {
  buildParticipantRepository,
  isolatedGit,
  type RepositoryBases
} from './participant-repository'

const MAX_SUBMISSION = 256 * 1024
const CREATE_GRACE_MS = 60_000
/** How long a review keeps its workspace after its time, while nobody can tell that it ended. */
const RELEASE_GRACE_MS = 5 * 60_000
/** While the Mac slept, a chat's time ran out but its agent stood still. The host needs this to end it. */
const WAKE_GRACE_MS = 2 * 60_000
/** When a reviewer without time was first seen, on a clock that nobody can set. */
const overdueSince = new Map<string, number>()
const workspaceRow = z.object({
  project_key: z.string(),
  workspace_id: z.string(),
  audience: z.enum(['participant', 'evaluator']),
  path: z.string(),
  at: z.number()
})
type Audience = z.infer<typeof workspaceRow>['audience']

/** Makes an empty folder that the host lets an agent start in. */
export type HostFolders = {
  create(name: string): Promise<{ path: string; hostWorkspaceId: string }>
}

async function makeWritable(directory: string): Promise<void> {
  await chmod(directory, 0o700)
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      await makeWritable(join(directory, entry.name))
    }
  }
}

/** Some tools write folders that nobody may change, and one that stays would stop every hidden test. */
async function removeFolder(path: string): Promise<void> {
  // It may be gone already, or another call may be deleting it.
  await makeWritable(path).catch(() => {})
  await rm(path, { recursive: true, force: true })
}

export const newWorkspaceId = () => `workspace-${randomUUID()}`

/**
 * Hidden tests must be readable while they run, and agents run as the same user. So a participant's
 * workspace and an evaluator's never exist at the same time, in any project. Only the folder of a
 * reviewer that must have left may still be there.
 */
export class EvaluationWorkspaces {
  constructor(
    private readonly store: EvaluationsDb,
    private readonly projectKey: string,
    private readonly repositories: RepositoryBases,
    private readonly hostFolders: HostFolders | null = null
  ) {}

  /**
   * Holds only the repository. The caller stops the agent, then calls `submit` or `close`. Save the
   * ID first: an abandoned workspace keeps every hidden test from running.
   */
  async openForParticipant(
    inputs: ParticipantInputs,
    workspaceId = newWorkspaceId()
  ): Promise<{ id: string; path: string; hostWorkspaceId: string | null }> {
    const { id, path, hostWorkspaceId } = await this.create('participant', workspaceId)
    try {
      const root = join(path, 'repository')
      await mkdir(root)
      await buildParticipantRepository(root, inputs, this.repositories)
      // Its case may have been erased in the meantime.
      if (!this.directory(id)) {
        throw new DatasetProblem('workspace_closed')
      }
      return { id, path: root, hostWorkspaceId }
    } catch (error) {
      await this.close(id)
      await rm(path, { recursive: true, force: true })
      throw error
    }
  }

  /** Puts the change beside the repository, for a participant without Git. Null if it is empty. */
  async writeChange(id: string, name: string): Promise<string | null> {
    const directory = this.directory(id)
    if (!directory) {
      throw new DatasetProblem('workspace_closed')
    }
    const plain = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-prefix']
    const git = ['-c', 'core.quotePath=false', '--literal-pathspecs', 'diff', ...plain]
    const diff = (options: string[], paths: string[] = []) =>
      isolatedGit([...git, ...options, 'HEAD~1', 'HEAD', '--', ...paths], {
        cwd: join(directory, 'repository')
      })
    // The case's own attributes could hide a text file as binary.
    const withoutBinary = async (paths?: string[]) => {
      const text = await diff(['--text'], paths)
      return text.includes('\0') ? null : text
    }
    let change = await withoutBinary()
    if (change === null) {
      const paths = (await diff(['--name-only', '-z'])).split('\0').filter(Boolean)
      const parts: string[] = []
      for (const path of paths) {
        parts.push((await withoutBinary([path])) ?? (await diff([], [path])))
      }
      change = parts.join('')
    }
    if (!change) {
      return null
    }
    await writeFile(join(directory, name), change, { flag: 'wx' })
    return change
  }

  /** Reads what the participant changed and deletes its workspace. Null means no change. */
  async submit(id: string, inputs: ParticipantInputs): Promise<CaseChange | null> {
    try {
      return await this.collect(id, inputs)
    } finally {
      await this.close(id)
    }
  }

  /** Like `submit`, but keeps the workspace, so that a caller can save the change before closing it. */
  async collect(id: string, inputs: ParticipantInputs): Promise<CaseChange | null> {
    const row = this.open('participant').find((item) => item.workspace_id === id)
    if (!row) {
      throw new DatasetProblem('workspace_closed')
    }
    const patch = await this.withFresh(row.path, inputs, async (fresh) => {
      const files = [
        `--git-dir=${join(fresh, '.git')}`,
        `--work-tree=${join(row.path, 'repository')}`
      ]
      await isolatedGit([...files, 'add', '--all'], { cwd: row.path })
      return isolatedGit(
        [...files, 'diff', '--cached', '--binary', '--no-ext-diff', '--no-textconv', 'HEAD'],
        { cwd: row.path }
      )
    })
    if (patch.length > MAX_SUBMISSION) {
      throw new DatasetProblem('submission_too_large')
    }
    return patch ? { kind: 'patch', patch } : null
  }

  /**
   * How many lines each path had at the commit a reviewer got, or null without such a file. Reads
   * the reviewer's own folder, because the project's repository may be gone by now.
   */
  async givenLines(
    id: string,
    commit: string,
    paths: readonly string[]
  ): Promise<Map<string, number | null>> {
    const directory = this.directory(id)
    if (paths.length === 0 || !directory) {
      return new Map()
    }
    const cwd = join(directory, 'repository')
    const listed = await isolatedGit(['ls-tree', '-r', '-z', '--name-only', commit], { cwd })
    const given = new Set(listed.split('\0'))
    const lines = new Map<string, number | null>()
    for (const path of new Set(paths)) {
      const text = given.has(path)
        ? await isolatedGit(['cat-file', 'blob', `${commit}:${path}`], { cwd })
        : null
      lines.set(path, text === null ? null : text.replace(/\n$/, '').split('\n').length)
    }
    return lines
  }

  /** A file a participant left beside its repository, or null. Links and large files are refused. */
  async readLeftFile(id: string, name: string, maxBytes: number): Promise<string | null> {
    const directory = this.directory(id)
    const path = join(directory ?? '', name)
    const found = directory ? await lstat(path).catch(() => null) : null
    return found?.isFile() && found.size <= maxBytes ? readFile(path, 'utf8') : null
  }

  /** The host folder an open participant workspace lives in, for starting an agent there after a restart. */
  hostWorkspace(id: string): { path: string; hostWorkspaceId: string | null } | null {
    const row = this.store.db
      .prepare(
        `SELECT path, host_workspace_id FROM dataset_workspaces
         WHERE project_key = ? AND workspace_id = ? AND removed_at IS NULL`
      )
      .get(this.projectKey, id)
    if (row === undefined) {
      return null
    }
    const parsed = z
      .object({ path: z.string(), host_workspace_id: z.string().nullable() })
      .parse(row)
    return { path: parsed.path, hostWorkspaceId: parsed.host_workspace_id }
  }

  /** Where an open participant's workspace is, or null once it is closed or gone. */
  directory(id: string): string | null {
    const row = this.open('participant').find((item) => item.workspace_id === id)
    return row && existsSync(row.path) ? row.path : null
  }

  async close(id: string): Promise<void> {
    const row = this.open().find((item) => item.workspace_id === id)
    if (row) {
      await removeFolder(row.path)
      overdueSince.delete(id)
      this.store.db
        .prepare(
          'UPDATE dataset_workspaces SET removed_at = ? WHERE project_key = ? AND workspace_id = ?'
        )
        .run(Date.now(), row.project_key, id)
    }
  }

  /** The only place that hidden tests are written to disk. */
  async withEvaluatorDirectory<T>(work: (directory: string) => Promise<T>): Promise<T> {
    const { id, path } = await this.create('evaluator')
    try {
      return await work(path)
    } finally {
      await this.close(id)
    }
  }

  /**
   * Deletes what a crash left behind. Call it only when this process has nothing open. A review keeps
   * its workspace until it is settled, because its reply may be waiting, and a person's open attempt
   * keeps its folder for good, because it may hold work.
   */
  async removeAbandoned(): Promise<void> {
    for (const { workspace_id: id } of this.open()) {
      if (this.reviewerIn(id) === null && !this.isAttempt(id, true)) {
        await this.close(id)
      }
    }
  }

  /** Whether a reviewer in any project may still be at work. */
  mayHaveReviewer(): boolean {
    return this.open('participant').some(
      ({ workspace_id: id }) => this.reviewerIn(id) === 'at-work'
    )
  }

  /** Whether a running review is so long over its time that its agent can't be there any more. */
  reviewerHasLeft(id: string): boolean {
    return this.reviewerIn(id) === 'gone'
  }

  /** By its time alone, because nobody follows a review whose project was taken back. */
  private reviewerIn(id: string): 'at-work' | 'gone' | null {
    const row = this.store.db
      .prepare(
        `SELECT deadline_at > ? AS hasTime FROM reviewer_reviews
           WHERE workspace_id = ? AND state = 'running'`
      )
      .get(Date.now() - RELEASE_GRACE_MS, id)
    if (!row) {
      return null
    }
    if (row.hasTime === 1) {
      overdueSince.delete(id)
      return 'at-work'
    }
    const since = overdueSince.get(id) ?? performance.now()
    overdueSince.set(id, since)
    return performance.now() - since < WAKE_GRACE_MS ? 'at-work' : 'gone'
  }

  private isOccupied({ workspace_id: id, path, at }: z.infer<typeof workspaceRow>): boolean {
    const reviewer = this.reviewerIn(id)
    // The system may clear its temporary folder, but a new row's folder may not exist yet.
    return reviewer === null
      ? existsSync(path) || Date.now() - at < CREATE_GRACE_MS
      : reviewer === 'at-work'
  }

  /** Deletes the folders of attempts that were taken or whose case was erased. */
  async closeEndedAttempts(): Promise<void> {
    for (const { workspace_id: id } of this.open('participant')) {
      if (this.isAttempt(id, false)) {
        await this.close(id)
      }
    }
  }

  private isAttempt(id: string, isOpen: boolean): boolean {
    // A measured trial's folder is held the same way: an open one keeps hidden tests waiting, a
    // sealed one's folder is deleted like a taken attempt's.
    const held = (kind: string): boolean =>
      this.store.db
        .prepare('SELECT 1 FROM evaluation_states WHERE kind = ? AND state_id = ? AND is_open = ?')
        .get(kind, id, isOpen ? 1 : 0) !== undefined
    return held(ATTEMPT_FOLDER) || held(MEASURED_TRIAL)
  }

  /**
   * The participant can edit its own Git data, so this makes a repository that it never had. Each
   * call gets another one, because two at once would spoil a shared one.
   */
  private async withFresh<T>(
    directory: string,
    inputs: ParticipantInputs,
    work: (fresh: string) => Promise<T>
  ): Promise<T> {
    const fresh = await mkdtemp(join(directory, 'fresh-'))
    try {
      await buildParticipantRepository(fresh, inputs, this.repositories)
      return await work(fresh)
    } finally {
      await rm(fresh, { recursive: true, force: true })
    }
  }

  private open(audience?: Audience) {
    return this.store.db
      .prepare(
        `SELECT project_key, workspace_id, audience, path, at FROM dataset_workspaces
         WHERE removed_at IS NULL AND (? IS NULL OR audience = ?)`
      )
      .all(audience ?? null, audience ?? null)
      .map((row) => workspaceRow.parse(row))
  }

  private async create(
    audience: Audience,
    id = newWorkspaceId()
  ): Promise<{ id: string; path: string; hostWorkspaceId: string | null }> {
    const path = join(await realpath(tmpdir()), `quirky-${id}`)
    this.store.transaction(() => {
      const other = this.open(audience === 'evaluator' ? 'participant' : 'evaluator')
      if (other.some((row) => this.isOccupied(row))) {
        throw new DatasetProblem(audience === 'evaluator' ? 'participant_at_work' : 'tests_running')
      }
      this.store.db
        .prepare(
          `INSERT INTO dataset_workspaces(project_key, workspace_id, audience, path, at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(this.projectKey, id, audience, path, Date.now())
    })
    if (audience === 'participant' && this.hostFolders) {
      const made = await this.hostFolders.create(id)
      this.store.db
        .prepare(
          `UPDATE dataset_workspaces SET path = ?, host_workspace_id = ?
           WHERE project_key = ? AND workspace_id = ?`
        )
        .run(made.path, made.hostWorkspaceId, this.projectKey, id)
      return { id, ...made }
    }
    await mkdir(path, { mode: 0o700 })
    return { id, path, hostWorkspaceId: null }
  }
}

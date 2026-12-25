import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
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
export const RELEASE_GRACE_MS = 5 * 60_000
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
export const newWorkspaceId = () => `workspace-${randomUUID()}`

/**
 * Hidden tests must be readable while they run, and agents run as the same user. So a participant's
 * workspace and an evaluator's never exist at the same time, in any project.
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
      return { id, path: root, hostWorkspaceId }
    } catch (error) {
      await this.close(id)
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
    const row = this.open('participant').find((item) => item.workspace_id === id)
    if (!row) {
      throw new DatasetProblem('workspace_closed')
    }
    try {
      const fresh = await this.rebuild(row.path, inputs)
      const files = [
        `--git-dir=${join(fresh, '.git')}`,
        `--work-tree=${join(row.path, 'repository')}`
      ]
      await isolatedGit([...files, 'add', '--all'], { cwd: row.path })
      const patch = await isolatedGit(
        [...files, 'diff', '--cached', '--binary', '--no-ext-diff', '--no-textconv', 'HEAD'],
        { cwd: row.path }
      )
      if (patch.length > MAX_SUBMISSION) {
        throw new DatasetProblem('submission_too_large')
      }
      return patch ? { kind: 'patch', patch } : null
    } finally {
      await this.close(id)
    }
  }

  /** How many lines each path had when the participant got it, or null without such a file. */
  async givenLines(
    id: string,
    inputs: ParticipantInputs,
    paths: readonly string[]
  ): Promise<Map<string, number | null>> {
    const directory = this.directory(id)
    if (paths.length === 0 || !directory) {
      return new Map()
    }
    const fresh = await this.rebuild(directory, inputs)
    const listed = await isolatedGit(['ls-tree', '-r', '-z', '--name-only', 'HEAD'], { cwd: fresh })
    const given = new Set(listed.split('\0'))
    const lines = new Map<string, number | null>()
    for (const path of new Set(paths)) {
      const text = given.has(path)
        ? await isolatedGit(['cat-file', 'blob', `HEAD:${path}`], { cwd: fresh })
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

  /** Where an open participant's workspace is, or null once it is closed or gone. */
  directory(id: string): string | null {
    const row = this.open('participant').find((item) => item.workspace_id === id)
    return row && existsSync(row.path) ? row.path : null
  }

  async close(id: string): Promise<void> {
    const row = this.open().find((item) => item.workspace_id === id)
    if (row) {
      await rm(row.path, { recursive: true, force: true })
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
   * Deletes what a crash left behind. Call it only when this process has nothing open. A review that
   * may still be running keeps its workspace until its time and the grace are up.
   */
  async removeAbandoned(): Promise<void> {
    const inUse = this.store.db.prepare(
      `SELECT 1 FROM reviewer_reviews
         WHERE workspace_id = ? AND state = 'running' AND deadline_at > ?`
    )
    for (const { workspace_id: id } of this.open()) {
      if (!inUse.get(id, Date.now() - RELEASE_GRACE_MS)) {
        await this.close(id)
      }
    }
  }

  /** The participant can edit its own Git data, so this makes a repository that it never had. */
  private async rebuild(directory: string, inputs: ParticipantInputs): Promise<string> {
    const fresh = join(directory, 'fresh')
    await rm(fresh, { recursive: true, force: true })
    await mkdir(fresh)
    await buildParticipantRepository(fresh, inputs, this.repositories)
    return fresh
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
      // The system may clear its temporary folder, but a new row's folder may not exist yet.
      if (other.some(({ path, at }) => existsSync(path) || Date.now() - at < CREATE_GRACE_MS)) {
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
          'UPDATE dataset_workspaces SET path = ? WHERE project_key = ? AND workspace_id = ?'
        )
        .run(made.path, this.projectKey, id)
      return { id, ...made }
    }
    await mkdir(path, { mode: 0o700 })
    return { id, path, hostWorkspaceId: null }
  }
}

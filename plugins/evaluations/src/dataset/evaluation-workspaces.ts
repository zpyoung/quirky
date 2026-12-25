import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, realpath, rm } from 'node:fs/promises'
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
const workspaceRow = z.object({
  project_key: z.string(),
  workspace_id: z.string(),
  audience: z.enum(['participant', 'evaluator']),
  path: z.string(),
  at: z.number()
})
type Audience = z.infer<typeof workspaceRow>['audience']

/**
 * Hidden tests must be readable while they run, and agents run as the same user. So a participant's
 * workspace and an evaluator's never exist at the same time, in any project.
 */
export class EvaluationWorkspaces {
  constructor(
    private readonly store: EvaluationsDb,
    private readonly projectKey: string,
    private readonly repositories: RepositoryBases
  ) {}

  /** Holds only the repository. The caller stops the agent, then calls `submit` or `close`. */
  async openForParticipant(inputs: ParticipantInputs): Promise<{ id: string; path: string }> {
    const { id, path } = await this.create('participant')
    try {
      const root = join(path, 'repository')
      await mkdir(root)
      await buildParticipantRepository(root, inputs, this.repositories)
      return { id, path: root }
    } catch (error) {
      await this.close(id)
      throw error
    }
  }

  /** Reads what the participant changed and deletes its workspace. Null means no change. */
  async submit(id: string, inputs: ParticipantInputs): Promise<CaseChange | null> {
    const row = this.open('participant').find((item) => item.workspace_id === id)
    if (!row) {
      throw new DatasetProblem('workspace_closed')
    }
    try {
      // The participant can edit its own Git data, so a repository it never had reads the files.
      const fresh = join(row.path, 'fresh')
      await rm(fresh, { recursive: true, force: true })
      await mkdir(fresh)
      await buildParticipantRepository(fresh, inputs, this.repositories)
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

  /** Deletes what a crash left behind. Call it only when this process runs no tests. */
  async removeAbandonedTests(): Promise<void> {
    for (const { workspace_id: id } of this.open('evaluator')) {
      await this.close(id)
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

  private async create(audience: Audience): Promise<{ id: string; path: string }> {
    const id = `workspace-${randomUUID()}`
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
    await mkdir(path, { mode: 0o700 })
    return { id, path }
  }
}

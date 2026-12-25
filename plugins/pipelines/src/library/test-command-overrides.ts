import { z } from 'zod'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelinesDb } from '../store/pipelines-db'

const SETTING_KEY = 'test_commands'

export const testCommandOverrideSchema = z.strictObject({
  command: z.string().trim().min(1).max(4096),
  cwd: z
    .string()
    .trim()
    .max(512)
    .refine(
      (path) =>
        !path.startsWith('/') &&
        !/[\0\r\n\\]/.test(path) &&
        !path.split('/').some((part) => part === '..' || part === '.git'),
      'The folder must be inside the workspace.'
    )
    .transform(
      (path) =>
        path
          .split('/')
          .filter((part) => part && part !== '.')
          .join('/') || null
    )
    .nullable()
})

export type TestCommandOverride = z.infer<typeof testCommandOverrideSchema>

const storedOverrides = z.record(z.string(), testCommandOverrideSchema)

/** One override per repository, so every worktree and host of it runs the same command. */
export function testCommandRepoKey(member: Pick<ScopeMember, 'repoId' | 'workspaceId'>): string {
  const workspace = member.workspaceId.replace(/^(worktree|folder):/, '')
  return member.repoId ?? workspace.split('::')[0]!
}

export class TestCommandOverrides {
  constructor(private readonly store: PipelinesDb) {}

  list(projectKey: string): Record<string, TestCommandOverride> {
    const row = this.store.db
      .prepare('SELECT value_json FROM settings WHERE project_key = ? AND key = ?')
      .get(projectKey, SETTING_KEY)
    return typeof row?.value_json === 'string'
      ? storedOverrides.parse(JSON.parse(row.value_json))
      : {}
  }

  /** Sets one repository's override, or removes it when `override` is null. */
  save(
    projectKey: string,
    repoKey: string,
    override: TestCommandOverride | null,
    nowMs: number
  ): Record<string, TestCommandOverride> {
    return this.store.transaction(() => {
      const { [repoKey]: _previous, ...rest } = this.list(projectKey)
      const next = override ? { ...rest, [repoKey]: override } : rest
      this.store.db
        .prepare(
          `INSERT INTO settings(project_key, key, value_json, updated_at) VALUES(?, ?, ?, ?)
           ON CONFLICT(project_key, key) DO UPDATE SET
             value_json = excluded.value_json, updated_at = excluded.updated_at`
        )
        .run(projectKey, SETTING_KEY, JSON.stringify(next), nowMs)
      return next
    })
  }
}

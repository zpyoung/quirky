import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { onTestFinished } from 'vitest'

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.test',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.test'
}

/** A real repository on `main`, removed when the test ends. */
export function reviewRepository() {
  const root = mkdtempSync(join(tmpdir(), 'quirky-review-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, ...IDENTITY }
    }).trim()
  git('init', '--quiet', '--initial-branch=main')
  return {
    root,
    git,
    /** Writes files, or removes the ones without content, and commits everything. */
    commit(files: Record<string, string | Buffer | null>, ...options: string[]): string {
      for (const [path, content] of Object.entries(files)) {
        if (content === null) {
          rmSync(join(root, path))
        } else {
          mkdirSync(dirname(join(root, path)), { recursive: true })
          writeFileSync(join(root, path), content)
        }
      }
      git('add', '--all')
      git('commit', '--quiet', '--allow-empty', '--message=change', ...options)
      return git('rev-parse', 'HEAD')
    },
    tree: (revision: string) => git('rev-parse', `${revision}^{tree}`)
  }
}
export type ReviewRepository = ReturnType<typeof reviewRepository>

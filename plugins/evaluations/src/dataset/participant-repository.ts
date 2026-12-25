import { execFile } from 'node:child_process'
import { lstat, mkdir, readlink, rm, writeFile } from 'node:fs/promises'
import { devNull } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DatasetProblem } from './case-store'
import type { CaseBase, CaseChange, ParticipantInputs } from './evaluation-case'

const MAX_GIT_OUTPUT = 64 * 1024 * 1024
const AUTHOR = 'Evaluation'

/** Reads a base out of an approved repository. */
export type RepositoryBases = {
  /** Writes the files of `commit` to `directory`, without any Git data. */
  export(repoId: string, commit: string, directory: string): Promise<void>
}

/** Git with none of the user's settings, hooks or credentials. */
export function isolatedGit(
  args: readonly string[],
  { cwd, input, accept = [0] }: { cwd: string; input?: string; accept?: readonly number[] }
): Promise<string> {
  return new Promise((done, fail) => {
    const child = execFile(
      'git',
      ['-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false', ...args],
      {
        cwd,
        maxBuffer: MAX_GIT_OUTPUT,
        env: {
          PATH: process.env.PATH,
          HOME: devNull,
          LC_ALL: 'C',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: devNull,
          GIT_TERMINAL_PROMPT: '0',
          GIT_AUTHOR_NAME: AUTHOR,
          GIT_AUTHOR_EMAIL: 'evaluation@localhost',
          GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
          GIT_COMMITTER_NAME: AUTHOR,
          GIT_COMMITTER_EMAIL: 'evaluation@localhost',
          GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z'
        }
      },
      (error, stdout, stderr) => {
        const code = error ? error.code : 0
        if (typeof code === 'number' && accept.includes(code)) {
          done(stdout)
        } else {
          fail(new DatasetProblem('git_failed', (stderr || error?.message || '').slice(0, 2000)))
        }
      }
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(input ?? '')
  })
}

/** Never follows a link, so neither a base nor a submission can write outside `root`. */
export async function writeInside(root: string, path: string, text: string | null): Promise<void> {
  const target = resolve(root, path)
  let parent = root
  for (const part of dirname(relative(root, target)).split(sep)) {
    parent = join(parent, part)
    const found = await lstat(parent).catch(() => null)
    if (found && !found.isDirectory()) {
      throw new DatasetProblem('unsafe_path', path)
    }
  }
  await rm(target, { force: true, recursive: true })
  if (text !== null) {
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, text, { flag: 'wx' })
  }
}

export async function applyChange(root: string, change: CaseChange): Promise<void> {
  if (change.kind === 'files') {
    for (const { path, text } of change.files) {
      await writeInside(root, path, text)
    }
    return
  }
  await isolatedGit(['apply', '--whitespace=nowarn', '-'], {
    cwd: root,
    input: change.patch
  }).catch((error: unknown) => {
    throw new DatasetProblem(
      'change_does_not_apply',
      error instanceof DatasetProblem ? error.detail : null
    )
  })
}

async function writeBase(root: string, base: CaseBase, repositories: RepositoryBases) {
  if (base.kind === 'files') {
    for (const { path, text } of base.files) {
      await writeInside(root, path, text)
    }
    return
  }
  await repositories.export(base.repoId, base.commit, root)
}

/** A link out of the workspace could lead back to the checkout the case was taken from. */
async function refuseLinksOutside(root: string): Promise<void> {
  const listed = await isolatedGit(['ls-files', '-s', '-z'], { cwd: root })
  for (const entry of listed.split('\0')) {
    const [details = '', path = ''] = entry.split('\t')
    if (details.startsWith('120000')) {
      const target = await readlink(join(root, path))
      const inside = relative(root, resolve(root, dirname(path), target))
      if (isAbsolute(target) || inside.startsWith('..') || /^\.git(\/|$)/i.test(inside)) {
        throw new DatasetProblem('unsafe_path', path)
      }
    }
  }
}

/**
 * Fills the empty directory `root` with a new repository: one commit for the base and one for the
 * change. It has no other history, remotes or shared objects, so nothing upstream can be reached.
 */
export async function buildParticipantRepository(
  root: string,
  { base, change }: Pick<ParticipantInputs, 'base' | 'change'>,
  repositories: RepositoryBases
): Promise<void> {
  const format = base.kind === 'repository' && base.tree.length === 64 ? 'sha256' : 'sha1'
  await writeBase(root, base, repositories)
  if (await lstat(join(root, '.git')).catch(() => null)) {
    throw new DatasetProblem('unsafe_path', '.git')
  }
  await isolatedGit(
    ['init', '--quiet', '--template=', '--initial-branch=main', `--object-format=${format}`],
    { cwd: root }
  )
  const commit = async (message: string) => {
    await isolatedGit(['add', '--all', '--force'], { cwd: root })
    await refuseLinksOutside(root)
    await isolatedGit(['commit', '--quiet', '--allow-empty', '--message', message], { cwd: root })
  }
  await commit('Base')
  if (base.kind === 'repository') {
    const tree = await isolatedGit(['rev-parse', 'HEAD^{tree}'], { cwd: root })
    if (tree.trim() !== base.tree) {
      throw new DatasetProblem('base_differs', `${tree.trim()} is not ${base.tree}`)
    }
  }
  if (change) {
    await applyChange(root, change)
    await commit('Change')
  }
}

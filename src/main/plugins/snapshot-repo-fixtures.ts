import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

export async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

export async function removeTempDirs(): Promise<void> {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {})
  }
}

export async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  })
  return stdout.trim()
}

export async function createRepo(): Promise<{ repoDir: string; initialHead: string }> {
  const repoDir = await makeTempDir('quirky-snap-repo-')
  await git(repoDir, ['init'])
  await git(repoDir, ['checkout', '-b', 'main'])
  await writeFile(join(repoDir, 'app.txt'), 'v1\n', 'utf8')
  await git(repoDir, ['add', 'app.txt'])
  await git(repoDir, ['commit', '-m', 'init'])
  const initialHead = await git(repoDir, ['rev-parse', 'HEAD'])
  return { repoDir, initialHead }
}

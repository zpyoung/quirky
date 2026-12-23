import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createSourceCheckouts,
  git,
  type SourceCheckouts
} from '../../tests/e2e/helpers/local-modules-source-checkouts'

const temporary: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function temporaryDirectory(): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'quirky-checkouts-test-')))
  temporary.push(path)
  return path
}

function commit(repository: string, message: string): Promise<string> {
  return git(
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '--quiet',
      '-am',
      message
    ],
    repository
  )
}

async function createRepository(): Promise<string> {
  const repository = await temporaryDirectory()
  await git(['init', '--quiet'], repository)
  await writeFile(join(repository, '.gitignore'), 'ignored.log\n')
  await writeFile(join(repository, 'tracked.txt'), 'source\n')
  await git(['add', '.gitignore', 'tracked.txt'], repository)
  await commit(repository, 'seed')
  return repository
}

async function checkoutsOf(repository: string): Promise<SourceCheckouts> {
  const checkouts = await createSourceCheckouts('quirky-source-checkouts-test-', repository)
  temporary.push(checkouts.directory)
  await checkouts.add(['A', 'B'])
  return checkouts
}

/** A detached worktree nobody handed to the fixture, holding work that must survive. */
async function createBystander(repository: string): Promise<string> {
  const path = join(await temporaryDirectory(), 'bystander')
  await git(['worktree', 'add', '--quiet', '--detach', path], repository)
  await writeFile(join(path, 'tracked.txt'), 'uncommitted work\n')
  await writeFile(join(path, 'untracked.txt'), 'uncommitted work\n')
  return path
}

async function expectUncommittedWork(path: string): Promise<void> {
  expect(await readFile(join(path, 'tracked.txt'), 'utf8')).toBe('uncommitted work\n')
  expect(await readFile(join(path, 'untracked.txt'), 'utf8')).toBe('uncommitted work\n')
}

describe('local module source checkouts', () => {
  it('ignores inherited Git repository overrides', async () => {
    const repository = await createRepository()
    const sourceSha = await git(['rev-parse', 'HEAD'], repository)
    const decoy = await createRepository()
    const decoySha = await git(['rev-parse', 'HEAD'], decoy)
    await writeFile(join(decoy, 'tracked.txt'), 'uncommitted work\n')
    await writeFile(join(decoy, 'untracked.txt'), 'uncommitted work\n')
    vi.stubEnv('GIT_DIR', join(decoy, '.git'))
    vi.stubEnv('GIT_WORK_TREE', decoy)
    vi.stubEnv('GIT_INDEX_FILE', join(decoy, '.git', 'index'))
    vi.stubEnv('GIT_COMMON_DIR', join(decoy, '.git'))

    const checkouts = await checkoutsOf(repository)
    await checkouts.reset()
    expect(checkouts.sourceSha).toBe(sourceSha)
    expect(await checkouts.dispose()).toEqual([])

    await expect(lstat(checkouts.directory)).rejects.toThrow('ENOENT')
    expect(await git(['rev-parse', 'HEAD'], decoy)).toBe(decoySha)
    await expectUncommittedWork(decoy)
  })

  it('resets to the captured commit and removes untracked and ignored files', async () => {
    const checkouts = await checkoutsOf(await createRepository())
    const checkout = join(checkouts.directory, 'A')
    await writeFile(join(checkout, 'tracked.txt'), 'committed by a test\n')
    await commit(checkout, 'move HEAD')
    await writeFile(join(checkout, 'untracked.txt'), 'leftover\n')
    await writeFile(join(checkout, 'ignored.log'), 'leftover\n')

    await checkouts.reset()

    expect(await git(['rev-parse', 'HEAD'], checkout)).toBe(checkouts.sourceSha)
    expect(await readFile(join(checkout, 'tracked.txt'), 'utf8')).toBe('source\n')
    await expect(lstat(join(checkout, 'untracked.txt'))).rejects.toThrow('ENOENT')
    await expect(lstat(join(checkout, 'ignored.log'))).rejects.toThrow('ENOENT')
  })

  it('neither resets nor removes a checkout on a branch', async () => {
    const checkouts = await checkoutsOf(await createRepository())
    await git(['switch', '--quiet', '-c', 'probe'], join(checkouts.directory, 'A'))
    await writeFile(join(checkouts.directory, 'B', 'tracked.txt'), 'still dirty\n')

    await expect(checkouts.reset()).rejects.toThrow('is not detached')

    expect(await readFile(join(checkouts.directory, 'B', 'tracked.txt'), 'utf8')).toBe(
      'still dirty\n'
    )
    expect(String(await checkouts.dispose())).toContain('is not detached')
    expect((await lstat(join(checkouts.directory, 'A'))).isDirectory()).toBe(true)
  })

  it('neither resets nor removes through a symlink to another worktree', async () => {
    const repository = await createRepository()
    const checkouts = await checkoutsOf(repository)
    const bystander = await createBystander(repository)
    const checkout = join(checkouts.directory, 'A')
    await rename(checkout, `${checkout}-moved`)
    await symlink(bystander, checkout)

    await expect(checkouts.reset()).rejects.toThrow('is not a real directory')
    expect(String(await checkouts.dispose())).toContain('is not a real directory')

    await expectUncommittedWork(bystander)
    expect((await lstat(checkouts.directory)).isDirectory()).toBe(true)
  })

  it('refuses a .git file that points at another worktree', async () => {
    const repository = await createRepository()
    const checkouts = await checkoutsOf(repository)
    const bystander = await createBystander(repository)
    const redirected = await readFile(join(bystander, '.git'), 'utf8')
    await writeFile(join(checkouts.directory, 'A', '.git'), redirected)

    await expect(checkouts.reset()).rejects.toThrow("borrows another worktree's metadata")
    expect(String(await checkouts.dispose())).toContain("borrows another worktree's metadata")

    await expectUncommittedWork(bystander)
    expect((await lstat(join(checkouts.directory, 'A'))).isDirectory()).toBe(true)
  })

  it('neither resets nor removes another worktree moved to an owned path', async () => {
    const repository = await createRepository()
    const checkouts = await checkoutsOf(repository)
    const bystander = await createBystander(repository)
    const checkout = join(checkouts.directory, 'A')
    await git(['worktree', 'move', checkout, `${checkout}-moved`], repository)
    await git(['worktree', 'move', bystander, checkout], repository)

    await expect(checkouts.reset()).rejects.toThrow('was replaced')
    expect(String(await checkouts.dispose())).toContain('was replaced')

    await expectUncommittedWork(checkout)
  })

  it('adds later checkouts without resetting or cleaning earlier ones', async () => {
    const checkouts = await checkoutsOf(await createRepository())
    const earlier = join(checkouts.directory, 'A')
    await writeFile(join(earlier, 'tracked.txt'), 'committed by a test\n')
    await commit(earlier, 'move HEAD')
    const movedSha = await git(['rev-parse', 'HEAD'], earlier)
    await writeFile(join(earlier, 'untracked.txt'), 'leftover\n')
    await writeFile(join(earlier, 'ignored.log'), 'leftover\n')
    await writeFile(join(checkouts.directory, 'B', 'untracked.txt'), 'leftover\n')

    await checkouts.add(['C'])

    expect(await git(['rev-parse', 'HEAD'], earlier)).toBe(movedSha)
    expect(await readFile(join(earlier, 'tracked.txt'), 'utf8')).toBe('committed by a test\n')
    expect(await readFile(join(earlier, 'untracked.txt'), 'utf8')).toBe('leftover\n')
    expect(await readFile(join(earlier, 'ignored.log'), 'utf8')).toBe('leftover\n')
    expect(await readFile(join(checkouts.directory, 'B', 'untracked.txt'), 'utf8')).toBe(
      'leftover\n'
    )
    const later = join(checkouts.directory, 'C')
    expect(await git(['rev-parse', 'HEAD'], later)).toBe(checkouts.sourceSha)
    expect(await readFile(join(later, 'tracked.txt'), 'utf8')).toBe('source\n')
    expect(await git(['status', '--porcelain'], later)).toBe('')
    expect(await checkouts.dispose()).toEqual([])
  })

  it('refuses a duplicate add without touching the existing checkout', async () => {
    const checkouts = await checkoutsOf(await createRepository())
    const checkout = join(checkouts.directory, 'A')
    await writeFile(join(checkout, 'tracked.txt'), 'committed by a test\n')
    await commit(checkout, 'move HEAD')
    const movedSha = await git(['rev-parse', 'HEAD'], checkout)
    await writeFile(join(checkout, 'untracked.txt'), 'leftover\n')

    await expect(checkouts.add(['A'])).rejects.toThrow('already exists')

    expect(await git(['rev-parse', 'HEAD'], checkout)).toBe(movedSha)
    expect(await readFile(join(checkout, 'tracked.txt'), 'utf8')).toBe('committed by a test\n')
    expect(await readFile(join(checkout, 'untracked.txt'), 'utf8')).toBe('leftover\n')
    expect(await checkouts.dispose()).toEqual([])
  })

  it('populates nothing when a batch fails, and dispose still removes what registered', async () => {
    const repository = await createRepository()
    const checkouts = await createSourceCheckouts('quirky-source-checkouts-test-', repository)
    temporary.push(checkouts.directory)

    const failure = await checkouts.add(['..', 'A']).then(
      () => '',
      (error: unknown) => String(error)
    )

    expect(failure).toContain('.. is not a name')
    expect((await lstat(join(checkouts.directory, 'A'))).isDirectory()).toBe(true)
    await expect(lstat(join(checkouts.directory, 'A', 'tracked.txt'))).rejects.toThrow('ENOENT')

    expect(await checkouts.dispose()).toEqual([])
    await expect(lstat(checkouts.directory)).rejects.toThrow('ENOENT')
  })

  it('reports every failed command with its stderr', async () => {
    vi.stubEnv('LC_ALL', 'C')
    const repository = await createRepository()
    const checkouts = await createSourceCheckouts('quirky-source-checkouts-test-', repository)
    temporary.push(checkouts.directory)
    for (const name of ['A', 'B']) {
      await mkdir(join(checkouts.directory, name))
      await writeFile(join(checkouts.directory, name, 'occupied'), '')
    }

    const failure = await checkouts.add(['A', 'B']).then(
      () => '',
      (error: unknown) => String(error)
    )

    for (const name of ['A', 'B']) {
      expect(failure).toContain(`${join(checkouts.directory, name)} ${checkouts.sourceSha}`)
    }
    expect(failure.match(/already exists/g)).toHaveLength(2)
  })
})

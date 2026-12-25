import { spawn } from 'node:child_process'
import {
  access,
  chmod,
  mkdir,
  readdir,
  readFile,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { build } from 'esbuild'
import { waitForPosixProcessGroupQuiescence } from '@quirky/process-host/process-tree-termination'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createExecutionSnapshotsHost,
  reconcileOwnedExecutionSnapshots
} from './plugin-execution-snapshot-owner'
import { createRepo, git, makeTempDir, removeTempDirs } from './snapshot-repo-fixtures'

afterEach(removeTempDirs)

// A background child that ignores SIGTERM and keeps writing into the snapshot.
const STRAGGLER = `(trap '' TERM; while :; do mkdir -p late; echo x > late/file; sleep 0.05; done) >/dev/null 2>&1 &`

// Overwrites and stages inside the snapshot, then waits for the user to change the checkout.
const PAUSED_CHECK = [
  'echo check-edit > app.txt; git add -A',
  STRAGGLER,
  'echo $$ > "$MARKS/pid"; while [ ! -e "$MARKS/go" ]; do sleep 0.05; done; exit "$CODE"'
].join('\n')

async function setUp(repoDir: string) {
  const profileDir = await makeTempDir('quirky-snap-profile-')
  const marks = await makeTempDir('quirky-snap-marks-')
  const pluginKey = `lab.probe-${randomUUID()}`
  const host = createExecutionSnapshotsHost({
    profileDirectory: profileDir,
    async resolveWorkspace() {
      return { kind: 'git', path: repoDir, remote: false }
    },
    countActiveSessions: () => 0
  })
  const run = (
    command: string,
    options: { baseRef?: string; signal?: AbortSignal; timeoutSeconds?: number; code?: number } = {}
  ) =>
    host.run(
      pluginKey,
      {
        operationId: randomUUID(),
        projectKey: 'project:p1',
        workspaceId: 'worktree:wt-1',
        baseRef: options.baseRef,
        env: { MARKS: marks, CODE: String(options.code ?? 0) },
        command,
        timeoutSeconds: options.timeoutSeconds ?? 30
      },
      options.signal ?? new AbortController().signal
    )
  const leftovers = async () => ({
    snapshots: await readdir(join(tmpdir(), 'quirky-plugin-snapshots', pluginKey)),
    intents: await readdir(join(profileDir, 'plugin-execution-snapshots')),
    worktrees: (await git(repoDir, ['worktree', 'list'])).split('\n').length
  })
  return { host, run, leftovers, marks, profileDir, pluginKey }
}

const NOTHING_LEFT = { snapshots: [], intents: [], worktrees: 1 }

async function pausedPid(marks: string): Promise<number> {
  return vi.waitFor(
    async () => {
      const pid = Number(await readFile(join(marks, 'pid'), 'utf8'))
      expect(pid).toBeGreaterThan(0)
      return pid
    },
    { timeout: 15_000 }
  )
}

/** Edits and stages in the live checkout; returns a reader for everything that must not move. */
async function editAndStage(repoDir: string) {
  await writeFile(join(repoDir, 'app.txt'), 'user-staged\n')
  await writeFile(join(repoDir, 'added.txt'), 'user-added\n')
  await git(repoDir, ['add', 'app.txt', 'added.txt'])
  await writeFile(join(repoDir, 'app.txt'), 'user-unstaged\n')
  const read = async () => ({
    app: await readFile(join(repoDir, 'app.txt'), 'utf8'),
    added: await readFile(join(repoDir, 'added.txt'), 'utf8'),
    index: await git(repoDir, ['ls-files', '-s']),
    head: await git(repoDir, ['rev-parse', 'HEAD']),
    refs: await git(repoDir, ['for-each-ref'])
  })
  return { before: await read(), read }
}

describe('execution snapshots leave the checkout and the machine as they were', () => {
  it.each(['success', 'failure', 'cancellation', 'timeout'] as const)(
    'keeps edits staged during a paused check after %s',
    async (ending) => {
      const { repoDir } = await createRepo()
      const { run, leftovers, marks } = await setUp(repoDir)
      const abort = new AbortController()
      const running = run(PAUSED_CHECK, {
        signal: abort.signal,
        code: ending === 'failure' ? 3 : 0,
        timeoutSeconds: ending === 'timeout' ? 5 : 30
      })
      const pid = await pausedPid(marks)
      const user = await editAndStage(repoDir)

      if (ending === 'cancellation') {
        abort.abort()
      } else if (ending !== 'timeout') {
        await writeFile(join(marks, 'go'), '')
      }
      const result = await running

      expect(result).toMatchObject(
        ending === 'cancellation'
          ? { status: 'unavailable', reason: 'cancelled' }
          : {
              status: 'completed',
              timedOut: ending === 'timeout',
              sourceChanged: true,
              ...(ending === 'timeout' ? {} : { exitCode: ending === 'failure' ? 3 : 0 })
            }
      )
      expect(await user.read()).toEqual(user.before)
      expect(await leftovers()).toEqual(NOTHING_LEFT)
      expect(await waitForPosixProcessGroupQuiescence(pid)).toBe(true)
    },
    30_000
  )

  it('keeps edits and leaves nothing behind when the host is killed mid-check', async () => {
    const { repoDir } = await createRepo()
    const { leftovers, marks, profileDir, pluginKey } = await setUp(repoDir)
    const bundle = join(await makeTempDir('quirky-snap-host-'), 'host.cjs')
    await build({
      stdin: {
        contents: `
          import { createExecutionSnapshotsHost } from './plugin-execution-snapshot-owner'
          const input = JSON.parse(process.env.INPUT)
          createExecutionSnapshotsHost({
            profileDirectory: input.profileDir,
            resolveWorkspace: async () => ({ kind: 'git', path: input.repoDir, remote: false }),
            countActiveSessions: () => 0
          }).run(input.pluginKey, input.request, new AbortController().signal)
        `,
        resolveDir: resolve('src/main/plugins'),
        loader: 'ts'
      },
      outfile: bundle,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
      logLevel: 'silent'
    })
    const request = {
      operationId: 'op-killed',
      projectKey: 'project:p1',
      workspaceId: 'worktree:wt-1',
      env: { MARKS: marks, CODE: '0' },
      command: PAUSED_CHECK,
      timeoutSeconds: 60
    }
    const hostProcess = spawn(process.execPath, [bundle], {
      env: { ...process.env, INPUT: JSON.stringify({ profileDir, repoDir, pluginKey, request }) },
      stdio: 'ignore'
    })
    try {
      const pid = await pausedPid(marks)
      const user = await editAndStage(repoDir)

      const exited = new Promise((done) => hostProcess.once('exit', done))
      hostProcess.kill('SIGKILL')
      await exited
      expect(await waitForPosixProcessGroupQuiescence(pid)).toBe(true)
      await reconcileOwnedExecutionSnapshots(profileDir)

      expect(await user.read()).toEqual(user.before)
      expect(await leftovers()).toEqual(NOTHING_LEFT)
    } finally {
      hostProcess.kill('SIGKILL')
    }
  }, 60_000)

  it('kills a background child of a check that exits normally', async () => {
    const { repoDir } = await createRepo()
    const { run, leftovers, marks } = await setUp(repoDir)

    expect(await run(`${STRAGGLER}\necho $$ > "$MARKS/pid"`)).toMatchObject({
      status: 'completed',
      exitCode: 0
    })
    expect(await waitForPosixProcessGroupQuiescence(await pausedPid(marks))).toBe(true)
    expect(await leftovers()).toEqual(NOTHING_LEFT)
  })

  // Root ignores the permission that makes removal fail.
  it.skipIf(process.getuid?.() === 0)(
    'keeps the intent of a snapshot it could not remove and retries it later',
    async () => {
      const { repoDir } = await createRepo()
      const { run, leftovers, marks, profileDir } = await setUp(repoDir)

      await run('mkdir locked && echo x > locked/f && chmod 500 locked && pwd > "$MARKS/cwd"')
      const snapshot = (await readFile(join(marks, 'cwd'), 'utf8')).trim()
      expect((await leftovers()).intents).toHaveLength(1)

      await chmod(join(snapshot, 'locked'), 0o700)
      await reconcileOwnedExecutionSnapshots(profileDir)
      expect(await leftovers()).toEqual(NOTHING_LEFT)
    }
  )
})

describe('execution snapshot inputs', () => {
  it('copies exact bytes whatever the user has configured for diff output', async () => {
    const { repoDir } = await createRepo()
    await git(repoDir, ['config', 'diff.external', 'true'])
    await git(repoDir, ['config', 'color.ui', 'always'])
    await git(repoDir, ['config', 'diff.noprefix', 'true'])
    await git(repoDir, ['config', 'diff.context', '0'])
    await writeFile(join(repoDir, 'staged.txt'), Buffer.from('caf\xe9\n', 'latin1'))
    await git(repoDir, ['add', 'staged.txt'])
    await writeFile(join(repoDir, 'app.txt'), Buffer.from('na\xefve\n', 'latin1'))
    await writeFile(join(repoDir, 'intended.txt'), 'intent-to-add\n')
    await git(repoDir, ['add', '--intent-to-add', 'intended.txt'])
    const { run } = await setUp(repoDir)

    const result = await run(
      'od -An -tx1 staged.txt app.txt | tr -d " \\n"; echo; cat intended.txt'
    )

    expect(result).toMatchObject({
      status: 'completed',
      stdout: '636166e90a6e61ef76650a\nintent-to-add\n',
      sourceChanged: false
    })
  })

  it('sees untracked files that the status settings hide', async () => {
    const { repoDir } = await createRepo()
    await git(repoDir, ['config', 'status.showUntrackedFiles', 'no'])
    await writeFile(join(repoDir, 'notes.txt'), 'x\n')
    const { host } = await setUp(repoDir)

    expect(
      await host.readState({ projectKey: 'project:p1', workspaceId: 'worktree:wt-1' })
    ).toMatchObject({ dirty: true, dirtyPaths: ['notes.txt'] })
  })

  it('never rewrites the live index, so it cannot block a user git command', async () => {
    const { repoDir } = await createRepo()
    // A stale stat entry is what makes an ordinary status or diff rewrite the index.
    await utimes(join(repoDir, 'app.txt'), new Date(0), new Date(0))
    const index = async () => {
      const { ino, mtimeMs } = await stat(join(repoDir, '.git', 'index'))
      return { ino, mtimeMs }
    }
    const before = await index()
    const { host, run } = await setUp(repoDir)

    await host.readState({ projectKey: 'project:p1', workspaceId: 'worktree:wt-1' })
    await run('true')

    expect(await index()).toEqual(before)
  })

  it('links ignored dependencies without exposing live packages or taking new writes', async () => {
    const { repoDir } = await createRepo()
    const put = async (path: string, content: string) => {
      await mkdir(join(repoDir, path, '..'), { recursive: true })
      await writeFile(join(repoDir, path), content)
    }
    await put('.gitignore', 'node_modules/\n.venv/\n')
    await put('packages/b/index.js', 'module.exports = "committed"\n')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', 'workspace'])
    await put('node_modules/dep/index.js', 'module.exports = "dep"\n')
    await put('node_modules/@scope/pkg/index.js', 'module.exports = "scoped"\n')
    await put('node_modules/.cache/live', 'live\n')
    await put('packages/b/node_modules/nested/index.js', 'module.exports = "nested"\n')
    await put('.venv/marker', 'venv\n')
    // Python and uv venvs ignore themselves, often with nothing in the root .gitignore.
    await put('venv/.gitignore', '*\n')
    await put('venv/marker', 'self-ignored\n')
    await put('node_modules/.tmp/info', 'live\n')
    await mkdir(join(repoDir, 'node_modules', '.vite-temp'))
    await mkdir(join(repoDir, 'node_modules', '@w'))
    await symlink('../../packages/b', join(repoDir, 'node_modules', '@w', 'b'))
    await put('packages/b/index.js', 'module.exports = "edited"\n')
    const { run, leftovers } = await setUp(repoDir)
    const command = [
      `${JSON.stringify(process.execPath)} -p '["dep", "@scope/pkg", "@w/b", "./packages/b/node_modules/nested"].map(require).join()'`,
      'cat .venv/marker venv/marker',
      'mkdir -p node_modules/.cache node_modules/.tmp node_modules/.vite-temp',
      'echo x > node_modules/.cache/new && echo x > node_modules/added',
      'echo x > node_modules/.tmp/info && echo x > node_modules/.vite-temp/new'
    ].join(' && ')

    expect(await run(command)).toMatchObject({
      status: 'completed',
      stdout: 'dep,scoped,edited,nested\nvenv\nself-ignored\n'
    })
    expect(await run(command, { baseRef: 'HEAD' })).toMatchObject({
      status: 'completed',
      stdout: 'dep,scoped,committed,nested\nvenv\nself-ignored\n'
    })
    expect(await run('git status --porcelain', { baseRef: 'HEAD' })).toMatchObject({
      status: 'completed',
      stdout: ''
    })
    await expect(access(join(repoDir, 'node_modules', '.cache', 'new'))).rejects.toThrow()
    await expect(access(join(repoDir, 'node_modules', 'added'))).rejects.toThrow()
    await expect(access(join(repoDir, 'node_modules', '.vite-temp', 'new'))).rejects.toThrow()
    expect(await readFile(join(repoDir, 'node_modules', '.tmp', 'info'), 'utf8')).toBe('live\n')
    expect(await readFile(join(repoDir, 'node_modules', 'dep', 'index.js'), 'utf8')).toContain(
      'dep'
    )
    expect(await leftovers()).toEqual(NOTHING_LEFT)
  })

  it('never resolves a package the base commit lacks to the live source', async () => {
    const { repoDir } = await createRepo()
    await writeFile(join(repoDir, '.gitignore'), 'node_modules/\n')
    await mkdir(join(repoDir, 'packages', 'new'), { recursive: true })
    await writeFile(join(repoDir, 'packages', 'new', 'index.js'), 'module.exports = "live"\n')
    await mkdir(join(repoDir, 'node_modules', '@w'), { recursive: true })
    await symlink('../../packages/new', join(repoDir, 'node_modules', '@w', 'new'))
    const { run } = await setUp(repoDir)
    const command = `${JSON.stringify(process.execPath)} -p 'require("@w/new")'`

    expect(await run(command)).toMatchObject({ status: 'completed', stdout: 'live\n' })
    expect(await run(command, { baseRef: 'HEAD' })).toMatchObject({
      status: 'completed',
      exitCode: 1,
      stdout: ''
    })
  })
})

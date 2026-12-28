import { createServer } from 'node:net'
import { chmod, mkdir, readFile, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import {
  executionSnapshotRunParams,
  snapshotRelativePath
} from '../../shared/plugins/execution-snapshots'
import { authorizeSource } from './plugin-source-identity'
import {
  createExecutionSnapshotsHost,
  reconcileOwnedExecutionSnapshots
} from './plugin-execution-snapshot-owner'
import { createRepo, git, makeTempDir, removeTempDirs } from './snapshot-repo-fixtures'
import { PluginWorkflows } from './plugin-workflows'

type Overlay = { relativePath: string; content: string }

async function addUnpluggedWorktree(repoDir: string) {
  const worktree = join(await makeTempDir('quirky-snap-volume-'), 'wt')
  const unplugged = join(await makeTempDir('quirky-snap-unplugged-'), 'wt')
  await git(repoDir, ['worktree', 'add', '--detach', worktree])
  await writeFile(join(worktree, 'staged.txt'), 'staged\n', 'utf8')
  await git(worktree, ['add', 'staged.txt'])
  await rename(worktree, unplugged)
  return async (): Promise<string> => {
    await rename(unplugged, worktree)
    return git(worktree, ['status', '--porcelain'])
  }
}

function probePlugin(projectScopes: string[]) {
  const manifest = pluginManifestSchema.parse({
    manifestVersion: 1,
    pluginApi: 2,
    id: 'snapshot-probe',
    publisher: 'lab',
    version: '1.0.0',
    name: 'Snapshot Probe',
    main: 'worker.mjs',
    engines: { quirky: '>=1.0.0' },
    requires: {
      commands: 1,
      projects: 1,
      invocation: 1,
      executionSnapshots: 1,
      'ui.slots': 1
    },
    capabilities: [{ kind: 'projects:read' }, { kind: 'executionSnapshots:run' }],
    contributes: {
      commands: [{ id: 'probe', title: 'Probe', internal: true }],
      slots: [
        {
          id: 'badge',
          location: 'workspace-badge',
          icon: 'shield',
          when: 'worktree',
          title: 'Probe',
          command: 'probe'
        }
      ]
    }
  })
  const result = authorizeSource(
    {
      pluginKey: 'lab.snapshot-probe',
      manifest,
      rootDir: '/tmp/snapshot-probe',
      generation: 'gen-1',
      contentHash: 'a'.repeat(64),
      consentFingerprint: 'c'.repeat(64),
      isDev: false
    },
    'installed',
    {
      projectId: projectScopes[0],
      projectGrants: { 'lab.snapshot-probe': projectScopes }
    }
  )
  if ('error' in result) {
    throw new Error(result.error)
  }
  return result
}

afterEach(removeTempDirs)

describe('executionSnapshots@1', () => {
  it('runs a pipelines-style marked git diff in an isolated snapshot', async () => {
    const profileDir = await makeTempDir('quirky-snap-profile-')
    const { repoDir } = await createRepo()
    await git(repoDir, ['checkout', '-b', 'feat/test'])
    await writeFile(join(repoDir, 'app.txt'), 'v1\nv2\n', 'utf8')
    await writeFile(join(repoDir, 'notes.txt'), 'hello\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', 'change'])
    const host = createExecutionSnapshotsHost({
      profileDirectory: profileDir,
      async resolveWorkspace(id) {
        return id === 'worktree:wt-1' ? { kind: 'git', path: repoDir, remote: false } : null
      },
      countActiveSessions: () => 0
    })
    const diff = `git diff --no-color --no-ext-diff --no-textconv --numstat 'main...HEAD'`
    const request = {
      operationId: 'abc123_skip_numstat_repo-a',
      projectKey: 'project:p1',
      workspaceId: 'worktree:wt-1',
      command: `${diff} || exit 1; ${diff} | wc -l | tr -d ' ' | sed 's/^/__QUIRKY_SKIP_LINES__ /'`,
      timeoutSeconds: 30
    }
    expect(() => executionSnapshotRunParams.parse(request)).not.toThrow()
    const result = await host.run('lab.snapshot-probe', request, new AbortController().signal)
    expect(result.status).toBe('completed')
    if (result.status === 'completed') {
      expect(result.exitCode).toBe(0)
      expect(result.sourceChanged).toBe(false)
      expect(result.stdout).toContain('app.txt')
      expect(result.stdout).toContain('__QUIRKY_SKIP_LINES__ 2')
    }
  })

  it('runs write-capable checks in an isolated snapshot without mutating user edits or staged index', async () => {
    const profileDir = await makeTempDir('quirky-snap-profile-')
    const { repoDir, initialHead } = await createRepo()
    // User stages one edit and leaves another unstaged edit + untracked file.
    await writeFile(join(repoDir, 'app.txt'), 'staged-edit\n', 'utf8')
    await git(repoDir, ['add', 'app.txt'])
    await writeFile(join(repoDir, 'app.txt'), 'working-edit\n', 'utf8')
    await writeFile(join(repoDir, 'notes.txt'), 'untracked-user-note\n', 'utf8')

    const host = createExecutionSnapshotsHost({
      profileDirectory: profileDir,
      async resolveWorkspace(id) {
        return id === 'worktree:wt-1' ? { kind: 'git', path: repoDir, remote: false } : null
      },
      countActiveSessions: () => 0
    })

    const state = await host.readState({ projectKey: 'project:p1', workspaceId: 'worktree:wt-1' })
    expect(state).toMatchObject({
      state: 'git',
      headOid: initialHead,
      dirty: true,
      branch: 'main',
      activeSessions: 0
    })

    // Command overwrites tracked file and writes junk inside the snapshot only.
    const result = await host.run(
      'lab.snapshot-probe',
      {
        operationId: 'op-isolated-1',
        projectKey: 'project:p1',
        workspaceId: 'worktree:wt-1',
        overlays: [{ relativePath: 'injected.test.txt', content: 'locked-test\n' }],
        command:
          'cat app.txt && cat injected.test.txt && echo clobbered > app.txt && echo junk > junk.tmp',
        timeoutSeconds: 30
      },
      new AbortController().signal
    )

    expect(result.status).toBe('completed')
    if (result.status === 'completed') {
      expect(result.exitCode).toBe(0)
      expect(result.sourceChanged).toBe(false)
      expect(result.stdout).toContain('working-edit')
      expect(result.stdout).toContain('locked-test')
    }

    // Active checkout working tree, staged index, and untracked files remain completely intact.
    expect(await readFile(join(repoDir, 'app.txt'), 'utf8')).toBe('working-edit\n')
    expect(await git(repoDir, ['show', ':app.txt'])).toBe('staged-edit')
    expect(await readFile(join(repoDir, 'notes.txt'), 'utf8')).toBe('untracked-user-note\n')
    await expect(readFile(join(repoDir, 'junk.tmp'), 'utf8')).rejects.toThrow()
    await expect(readFile(join(repoDir, 'injected.test.txt'), 'utf8')).rejects.toThrow()

    // Temp worktree was pruned cleanly.
    const worktreeList = await git(repoDir, ['worktree', 'list'])
    expect(worktreeList.split('\n')).toHaveLength(1)
  })

  it('detects concurrent user edits via sourceChanged without reverting them', async () => {
    const profileDir = await makeTempDir('quirky-snap-profile-')
    const { repoDir } = await createRepo()
    const socketPath = join(profileDir, 'gate.sock')
    const serverReady = Promise.withResolvers<void>()
    const server = createServer((socket) => {
      void writeFile(join(repoDir, 'app.txt'), 'concurrent-user-save\n', 'utf8').then(() => {
        socket.end('go')
      })
    })
    server.listen(socketPath, () => serverReady.resolve())
    await serverReady.promise

    try {
      const host = createExecutionSnapshotsHost({
        profileDirectory: profileDir,
        async resolveWorkspace() {
          return { kind: 'git', path: repoDir, remote: false }
        },
        countActiveSessions: () => 0
      })

      const result = await host.run(
        'lab.snapshot-probe',
        {
          operationId: 'op-concurrent',
          projectKey: 'project:p1',
          workspaceId: 'worktree:wt-1',
          env: { GATE_SOCKET: socketPath },
          command: `${JSON.stringify(process.execPath)} -e "const n=require('node:net');const s=n.connect(process.env.GATE_SOCKET);s.on('end',()=>process.exit(0))"`,
          timeoutSeconds: 30
        },
        new AbortController().signal
      )

      expect(result.status).toBe('completed')
      if (result.status === 'completed') {
        expect(result.exitCode).toBe(0)
        expect(result.sourceChanged).toBe(true)
      }
      expect(await readFile(join(repoDir, 'app.txt'), 'utf8')).toBe('concurrent-user-save\n')
    } finally {
      server.close()
    }
  })

  async function runWhileChanging(
    repoDir: string,
    change: () => Promise<void>,
    operationId: string
  ) {
    const profileDir = await makeTempDir('quirky-snap-profile-')
    const socketPath = join(profileDir, 'gate.sock')
    const serverReady = Promise.withResolvers<void>()
    const server = createServer((socket) => {
      void change().then(() => socket.end('go'))
    })
    server.listen(socketPath, () => serverReady.resolve())
    await serverReady.promise
    const host = createExecutionSnapshotsHost({
      profileDirectory: profileDir,
      async resolveWorkspace() {
        return { kind: 'git', path: repoDir, remote: false }
      },
      countActiveSessions: () => 0
    })
    try {
      return await host.run(
        'lab.snapshot-probe',
        {
          operationId,
          projectKey: 'project:p1',
          workspaceId: 'worktree:wt-1',
          env: { GATE_SOCKET: socketPath },
          command: `${JSON.stringify(process.execPath)} -e "const n=require('node:net');const s=n.connect(process.env.GATE_SOCKET);s.on('end',()=>process.exit(0))"`,
          timeoutSeconds: 30
        },
        new AbortController().signal
      )
    } finally {
      server.close()
    }
  }

  it('detects an edit to the content of a file that was already untracked', async () => {
    const { repoDir } = await createRepo()
    await writeFile(join(repoDir, 'notes.txt'), 'first\n', 'utf8')

    const result = await runWhileChanging(
      repoDir,
      () => writeFile(join(repoDir, 'notes.txt'), 'other\n', 'utf8'),
      'op-untracked-edit'
    )

    expect(result).toMatchObject({ status: 'completed', sourceChanged: true })
  })

  it('does not count ignored files or what an untracked symlink points at', async () => {
    const { repoDir } = await createRepo()
    const outside = await makeTempDir('quirky-snap-outside-')
    await writeFile(join(outside, 'target.txt'), 'first\n', 'utf8')
    await writeFile(join(repoDir, '.gitignore'), 'build.log\n', 'utf8')
    await writeFile(join(repoDir, 'build.log'), 'first\n', 'utf8')
    await symlink(join(outside, 'target.txt'), join(repoDir, 'link.txt'))

    const result = await runWhileChanging(
      repoDir,
      async () => {
        await writeFile(join(repoDir, 'build.log'), 'other\n', 'utf8')
        await writeFile(join(outside, 'target.txt'), 'other\n', 'utf8')
      },
      'op-untracked-ignored'
    )

    expect(result).toMatchObject({ status: 'completed', sourceChanged: false })
  })

  async function runNow(
    repoDir: string,
    command: string,
    overlays: Overlay[] = [],
    cwdRelative?: string
  ) {
    const host = createExecutionSnapshotsHost({
      profileDirectory: await makeTempDir('quirky-snap-profile-'),
      async resolveWorkspace() {
        return { kind: 'git', path: repoDir, remote: false }
      },
      countActiveSessions: () => 0
    })
    return host.run(
      'lab.snapshot-probe',
      {
        operationId: 'op-now',
        projectKey: 'project:p1',
        workspaceId: 'worktree:wt-1',
        overlays,
        command,
        cwdRelative,
        timeoutSeconds: 30
      },
      new AbortController().signal
    )
  }

  it('copies an untracked nested folder, keeping the executable bit', async () => {
    const { repoDir } = await createRepo()
    await mkdir(join(repoDir, 'newdir', 'deep'), { recursive: true })
    const script = join(repoDir, 'newdir', 'deep', 'run.sh')
    await writeFile(script, '#!/bin/sh\necho ran\n', 'utf8')
    await chmod(script, 0o755)

    expect(await runNow(repoDir, './newdir/deep/run.sh')).toMatchObject({
      status: 'completed',
      exitCode: 0,
      stdout: 'ran\n',
      sourceChanged: false
    })
  })

  it('copies an untracked symlink as a link and never writes an overlay through it', async () => {
    const { repoDir } = await createRepo()
    const outside = await makeTempDir('quirky-snap-outside-')
    const target = join(outside, 'target.txt')
    await writeFile(target, 'outside\n', 'utf8')
    await symlink(target, join(repoDir, 'link.txt'))
    await symlink(target, join(repoDir, 'test.txt'))

    expect(
      await runNow(repoDir, 'readlink link.txt && cat test.txt', [
        { relativePath: 'test.txt', content: 'overlay\n' }
      ])
    ).toMatchObject({ status: 'completed', exitCode: 0, stdout: `${target}\noverlay\n` })
    expect(await readFile(target, 'utf8')).toBe('outside\n')
  })

  it('keeps the staged state of a user worktree whose drive is unplugged during a run', async () => {
    const { repoDir } = await createRepo()
    const replugAndReadStatus = await addUnpluggedWorktree(repoDir)

    expect(await runNow(repoDir, 'true')).toMatchObject({ status: 'completed', exitCode: 0 })

    expect(await replugAndReadStatus()).toBe('A  staged.txt')
    expect((await git(repoDir, ['worktree', 'list'])).split('\n')).toHaveLength(2)
  })

  it('refuses a working folder that links out of the snapshot', async () => {
    const { repoDir } = await createRepo()
    await mkdir(join(repoDir, 'pkg'))
    await writeFile(join(repoDir, 'pkg', 'f'), 'orig\n', 'utf8')
    await symlink(join(repoDir, 'pkg'), join(repoDir, 'alias'))

    expect(await runNow(repoDir, 'echo changed > f', [], 'alias')).toEqual({
      status: 'unavailable',
      reason: 'snapshot_failed'
    })
    expect(await readFile(join(repoDir, 'pkg', 'f'), 'utf8')).toBe('orig\n')
  })

  it('never reports untracked content too large to hash as unchanged', async () => {
    const { repoDir } = await createRepo()
    const large = join(repoDir, 'large.bin')
    const grow = async () => {
      await writeFile(large, '')
      await truncate(large, 256 * 1024 * 1024 + 1)
    }

    expect(await runWhileChanging(repoDir, grow, 'op-grew')).toMatchObject({
      status: 'completed',
      sourceChanged: true
    })
    expect(await runWhileChanging(repoDir, async () => {}, 'op-too-large')).toEqual({
      status: 'unavailable',
      reason: 'git_unreadable'
    })
  })

  it('reports folder workspaces and remote hosts explicitly as unavailable for snapshot runs', async () => {
    const profileDir = await makeTempDir('quirky-snap-profile-')
    const folderDir = await makeTempDir('quirky-snap-folder-')
    const host = createExecutionSnapshotsHost({
      profileDirectory: profileDir,
      async resolveWorkspace(id) {
        if (id === 'folder:f1') {
          return { kind: 'folder', path: folderDir, remote: false }
        }
        if (id === 'worktree:remote-wt') {
          return { kind: 'git', path: '/remote/repo', remote: true }
        }
        return null
      },
      countActiveSessions: () => 2
    })

    expect(await host.readState({ projectKey: 'folder:f1', workspaceId: 'folder:f1' })).toEqual({
      state: 'folder',
      activeSessions: 2
    })
    expect(
      await host.run(
        'lab.snapshot-probe',
        {
          operationId: 'op-folder',
          projectKey: 'folder:f1',
          workspaceId: 'folder:f1',
          command: 'echo hi',
          timeoutSeconds: 10
        },
        new AbortController().signal
      )
    ).toEqual({ status: 'unavailable', reason: 'folder_workspace' })

    expect(
      await host.readState({ projectKey: 'project:p1', workspaceId: 'worktree:remote-wt' })
    ).toEqual({ state: 'unavailable', reason: 'peer_unsupported' })
    expect(
      await host.run(
        'lab.snapshot-probe',
        {
          operationId: 'op-remote',
          projectKey: 'project:p1',
          workspaceId: 'worktree:remote-wt',
          command: 'echo hi',
          timeoutSeconds: 10
        },
        new AbortController().signal
      )
    ).toEqual({ status: 'unavailable', reason: 'peer_unsupported' })
  })

  it('rejects path escapes, forbidden env keys, and cross-project workspace access', async () => {
    expect(snapshotRelativePath.safeParse('../outside').success).toBe(false)
    expect(snapshotRelativePath.safeParse('.git/config').success).toBe(false)
    expect(snapshotRelativePath.safeParse('/etc/passwd').success).toBe(false)
    expect(
      executionSnapshotRunParams.safeParse({
        operationId: 'op-bad-env',
        projectKey: 'project:p1',
        workspaceId: 'worktree:wt-1',
        command: 'echo hi',
        env: { DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib' }
      }).success
    ).toBe(false)

    const profileDir = await makeTempDir('quirky-snap-wf-')
    const plugin = probePlugin(['project:p1'])
    const workflows = new PluginWorkflows(
      profileDir,
      undefined,
      async () => null,
      () => true,
      async () => {},
      async () => ({
        projects: [{ id: 'p1', displayName: 'P1', sourceRepoIds: ['r1'] }],
        repos: [{ id: 'r1', projectGroupId: null }],
        groups: [],
        folders: [],
        worktrees: [{ id: 'wt-1', repoId: 'r1', projectId: 'p1' }]
      }),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        readState: async () => ({
          state: 'git',
          headOid: 'a'.repeat(40),
          dirty: false,
          dirtyPaths: [],
          branch: 'main',
          activeSessions: 0
        }),
        run: async () => ({ status: 'unavailable', reason: 'cancelled' })
      }
    )
    workflows.reconcile([plugin])
    const call = workflows.bind(plugin)
    // Workspace outside approved project must be rejected.
    await expect(
      call('executionSnapshots.readState', {
        projectKey: 'project:p1',
        workspaceId: 'worktree:wt-other'
      })
    ).rejects.toThrow('scope_denied')
    await expect(
      call('executionSnapshots.readState', {
        projectKey: 'project:p2',
        workspaceId: 'worktree:wt-1'
      })
    ).rejects.toThrow('scope_denied')
    workflows.close()
  })

  it.each([
    { leftover: 'a leftover snapshot', cleared: false },
    { leftover: 'a snapshot whose temp folder was cleared', cleared: true }
  ])('reconciles $leftover without touching unrelated user worktrees', async ({ cleared }) => {
    const profileDir = await makeTempDir('quirky-snap-reconcile-')
    const { repoDir, initialHead } = await createRepo()
    const replugAndReadStatus = await addUnpluggedWorktree(repoDir)
    const orphanedParent = join(tmpdir(), 'quirky-plugin-snapshots', 'orphan-test')
    const orphanedPath = join(orphanedParent, 'wt')
    await mkdir(orphanedParent, { recursive: true })
    await git(repoDir, ['worktree', 'add', '--detach', orphanedPath, initialHead])
    if (cleared) {
      await rm(orphanedParent, { recursive: true })
    }
    const intentDir = join(profileDir, 'plugin-execution-snapshots')
    await mkdir(intentDir, { recursive: true })
    await writeFile(
      join(intentDir, 'orphan.json'),
      JSON.stringify({
        pluginKey: 'lab.snapshot-probe',
        operationId: 'op-crashed',
        sourcePath: repoDir,
        snapshotPath: orphanedPath,
        createdAt: Date.now()
      }),
      'utf8'
    )

    await reconcileOwnedExecutionSnapshots(profileDir)
    expect(await replugAndReadStatus()).toBe('A  staged.txt')
    const worktrees = await git(repoDir, ['worktree', 'list'])
    expect(worktrees.split('\n')).toHaveLength(2)
  })
})

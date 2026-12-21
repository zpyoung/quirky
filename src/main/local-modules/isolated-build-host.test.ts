import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDesktopIsolatedBuildDeps,
  readGitHead,
  spawnIsolatedBuildProcess
} from './isolated-build-host'

const SHA = 'a'.repeat(40)
const OTHER_SHA = 'b'.repeat(40)
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'qih-'))
  roots.push(dir)
  return dir
}

function write(root: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, '..'), { recursive: true })
    writeFileSync(join(root, file), text)
  }
}

describe('readGitHead', () => {
  it('reads a detached HEAD', async () => {
    const checkout = tempDir()
    write(checkout, { '.git/HEAD': `${SHA}\n` })
    await expect(readGitHead(checkout)).resolves.toBe(SHA)
  })

  it('follows a branch to its loose ref', async () => {
    const checkout = tempDir()
    write(checkout, {
      '.git/HEAD': 'ref: refs/heads/main\n',
      '.git/refs/heads/main': `${SHA}\n`
    })
    await expect(readGitHead(checkout)).resolves.toBe(SHA)
  })

  it('falls back to packed-refs when the branch has no loose ref', async () => {
    const checkout = tempDir()
    write(checkout, {
      '.git/HEAD': 'ref: refs/heads/main\n',
      '.git/packed-refs': `# pack-refs\n${OTHER_SHA} refs/heads/other\n${SHA} refs/heads/main\n`
    })
    await expect(readGitHead(checkout)).resolves.toBe(SHA)
  })

  it('resolves a linked worktree through its gitdir file and the common directory', async () => {
    const main = tempDir()
    const worktree = tempDir()
    write(main, {
      '.git/refs/heads/feature': `${SHA}\n`,
      '.git/worktrees/wt/HEAD': 'ref: refs/heads/feature\n',
      '.git/worktrees/wt/commondir': '../..\n'
    })
    write(worktree, { '.git': `gitdir: ${join(main, '.git/worktrees/wt')}\n` })
    await expect(readGitHead(worktree)).resolves.toBe(SHA)
  })

  it('returns undefined for a folder that is not a Git checkout or has an unresolved ref', async () => {
    const plain = tempDir()
    const unresolved = tempDir()
    write(unresolved, { '.git/HEAD': 'ref: refs/heads/gone\n' })
    await expect(readGitHead(plain)).resolves.toBeUndefined()
    await expect(readGitHead(unresolved)).resolves.toBeUndefined()
  })
})

describe('createDesktopIsolatedBuildDeps', () => {
  function build(buildsRoot = tempDir()) {
    return createDesktopIsolatedBuildDeps({
      coordinatorSourceRoot: (id) => (id === 'b1' ? '/checkout' : undefined),
      report: vi.fn(),
      buildsRoot,
      installedCommit: SHA
    })
  }

  it('runs the app binary as the node path and forwards the installed commit and source roots', () => {
    const deps = build()
    expect(deps.nodePath).toBe(process.execPath)
    expect(deps.installedCommit).toBe(SHA)
    expect(deps.sourceRoot('b1')).toBe('/checkout')
    expect(deps.sourceRoot('missing')).toBeUndefined()
  })

  it('creates an owner-only build directory per plan and empties a previous one', () => {
    const root = tempDir()
    const deps = build(root)
    const planId = 'c'.repeat(64)
    const first = deps.prepareOutputDir(planId)
    writeFileSync(join(first, 'stale.txt'), 'old')

    const second = deps.prepareOutputDir(planId)

    expect(second).toBe(first)
    expect(second.startsWith(root)).toBe(true)
    expect(readdirSync(second)).toEqual([])
    expect(statSync(second).mode & 0o777).toBe(0o700)
  })

  it('reports a plan build path without creating or emptying it', () => {
    const deps = build()
    const planId = 'e'.repeat(64)
    const prepared = deps.prepareOutputDir(planId)
    writeFileSync(join(prepared, 'isolated-build.json'), '{}')

    expect(deps.outputPath(planId)).toBe(prepared)
    expect(readdirSync(prepared)).toEqual(['isolated-build.json'])
  })

  it('writes the overlay manifest as JSON without leaving a temporary file', async () => {
    const deps = build()
    const dir = deps.prepareOutputDir('d'.repeat(64))
    const manifest = join(dir, 'overlay.json')
    const overlays = [{ id: 'src/a.ts', root: '/checkout', digest: 'e'.repeat(64) }]

    await deps.writeOverlayManifest(manifest, overlays)

    expect(JSON.parse(readFileSync(manifest, 'utf8'))).toEqual(overlays)
    expect(readdirSync(dir)).toEqual(['overlay.json'])
  })
})

describe('spawnIsolatedBuildProcess', () => {
  function request(script: string, overrides: Record<string, unknown> = {}) {
    const lines: string[] = []
    return {
      lines,
      value: {
        command: process.execPath,
        args: ['-e', script],
        signal: new AbortController().signal,
        timeoutMs: 10_000,
        onLine: (line: string) => lines.push(line),
        ...overrides
      }
    }
  }

  it('streams stdout and stderr lines and returns the exit code', async () => {
    const { lines, value } = request('console.log("one"); console.error("two"); process.exit(3)')

    await expect(spawnIsolatedBuildProcess(value)).resolves.toEqual({
      exitCode: 3,
      timedOut: false
    })
    expect([...lines].sort()).toEqual(['one', 'two'])
  })

  it('kills a build that outlives its timeout', async () => {
    const { value } = request('setInterval(() => {}, 1000)', { timeoutMs: 200 })

    await expect(spawnIsolatedBuildProcess(value)).resolves.toEqual({
      exitCode: null,
      timedOut: true
    })
  })

  it('kills a running build when the owner aborts', async () => {
    const controller = new AbortController()
    const { value } = request('console.log("ready"); setInterval(() => {}, 1000)', {
      signal: controller.signal,
      onLine: () => controller.abort()
    })

    await expect(spawnIsolatedBuildProcess(value)).resolves.toEqual({
      exitCode: null,
      timedOut: false
    })
  })

  it('does not start when already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const { lines, value } = request('console.log("ran")', { signal: controller.signal })

    await expect(spawnIsolatedBuildProcess(value)).resolves.toEqual({
      exitCode: null,
      timedOut: false
    })
    expect(lines).toEqual([])
  })

  it('reports a missing binary as a build error line', async () => {
    const { lines, value } = request('', { command: join(tempDir(), 'missing-node') })

    const result = await spawnIsolatedBuildProcess(value)

    expect(result.exitCode).toBeNull()
    expect(lines[0]).toMatch(/^ISOLATED_BUILD_ERROR /)
  })
})

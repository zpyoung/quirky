import { createHash } from 'node:crypto'
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { runProcess } from '@quirky/process-host'
import { expect } from './quirky-app'
import { launchHeadlessPairedRuntimeHost } from './headless-paired-runtime-host'
import type { Page } from '@stablyai/playwright-test'

const cli = resolve('out/cli/index.js')
const exe = process.env.QUIRKY_MAC_PACKAGED_EXECUTABLE!
const key = 'lab.review'
const binary = async (path: string) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
async function run(cwd: string, program: string, args: string[], profile?: string) {
  const result = await runProcess({
    program,
    args,
    cwd,
    env: {
      ...process.env,
      ...(profile ? { QUIRKY_USER_DATA_PATH: profile, QUIRKY_DEV_CLI_INVOCATION: '1' } : {})
    },
    timeoutMs: 90000
  })
  if (result.code !== 0) {
    throw new Error([program, ...args, result.stdout, result.stderr].join(' '))
  }
  return result.stdout.trim()
}
async function git(cwd: string, ...args: string[]) {
  return run(cwd, 'git', [
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    ...args
  ])
}
async function plugin(cwd: string, profile: string, ...args: string[]) {
  return JSON.parse(await run(cwd, process.execPath, [cli, 'plugin', ...args, '--json'], profile))
}

async function pinned(root: string, release: { path: string; hash: string }) {
  const url = 'https://fixture.invalid/review.git'
  await git(release.path, 'init', '-q', '-b', 'main')
  await git(release.path, 'add', '.')
  await git(release.path, 'commit', '-qm', release.hash)
  const commit = await git(release.path, 'rev-parse', 'HEAD')
  const config = join(root, 'gitconfig')
  await git(
    root,
    'config',
    '--file',
    config,
    `url.${pathToFileURL(release.path).href}.insteadOf`,
    url
  )
  const host = await launchHeadlessPairedRuntimeHost({
    executablePath: exe,
    pinnedServePort: true,
    extraEnv: { GIT_CONFIG_GLOBAL: config, QUIRKY_BACKGROUND_LAUNCH: '1' },
    initialSettings: { pluginSystemEnabled: true }
  })
  try {
    const path = await host.app.evaluate(() => process.execPath)
    expect(await binary(path)).toBe(await binary(exe))
    expect(await plugin(root, host.userDataDir, 'install', `${url}#${commit}`)).toMatchObject({
      commit,
      hash: release.hash
    })
    const row = (await plugin(root, host.userDataDir, 'status', key)).result
    await host.client.call('plugins.consent', {
      pluginKey: key,
      reviewedFingerprint: row.consentFingerprint,
      decision: 'approve'
    })
    expect((await plugin(root, host.userDataDir, 'status', key)).result.revision).toBe(release.hash)
    await host.restartServeProcess()
    expect((await plugin(root, host.userDataDir, 'status', key)).result.revision).toBe(release.hash)
    return commit
  } finally {
    await host.dispose()
  }
}

export async function linkWorkflow(name: string, profile: string, page: Page) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'workflow-kit-')))
  const original = join(base, 'original')
  const root = join(base, 'linked')
  const candidate = join(base, 'candidate')
  const host = await binary(exe)
  const source = join(process.env.RUNNER_TEMP!, 'frozen', 'original', name)
  async function project(path: string, src: string) {
    await cp(src, path, { recursive: true })
    await cp(resolve('out/packages/plugin-sdk'), join(path, 'sdk'), { recursive: true })
    const file = join(path, 'quirky-plugin.json')
    const manifest = JSON.parse(await readFile(file, 'utf8'))
    // Local links and arbitrary Git origins may never impersonate an official publisher.
    await writeFile(file, JSON.stringify({ ...manifest, publisher: 'lab', id: 'review' }))
  }
  await project(original, source)
  await project(candidate, resolve('plugins', name))
  await git(original, 'init', '-q', '-b', 'main')
  await git(original, 'add', '.')
  await git(original, 'commit', '-qm', 'Original source')
  await git(original, 'worktree', 'add', '-q', '-b', 'candidate', root)
  for (const path of [root, candidate]) {
    await run(path, 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'])
  }
  const first = await plugin(root, profile, 'pack')
  expect(await plugin(root, profile, 'link', '.')).toMatchObject({
    hash: first.hash,
    pluginKey: key
  })
  const release = await plugin(candidate, profile, 'pack')
  expect(release.hash).not.toEqual(first.hash)
  const controller = new AbortController()
  const watch = runProcess({
    program: process.execPath,
    args: [cli, 'plugin', 'dev'],
    cwd: root,
    signal: controller.signal,
    timeoutMs: 240000
  }).catch(() => null)
  const row = () =>
    page.evaluate(
      async (key) => (await window.api.plugins.list()).find((p) => p.pluginKey === key),
      key
    )
  const revision = async () => (await row())?.revision
  let reloadMs = 0
  return {
    key,
    async swap() {
      const start = Date.now()
      await cp(join(candidate, 'src'), join(root, 'src'), { recursive: true })
      await cp(join(candidate, 'quirky-plugin.json'), join(root, 'quirky-plugin.json'))
      await expect.poll(revision, { timeout: 30000, intervals: [50] }).toBe(release.hash)
      reloadMs = Date.now() - start
    },
    async recover(sessionId: string, dir: string) {
      const worker = join(root, 'src', 'worker.ts')
      const good = await readFile(worker, 'utf8')
      await writeFile(worker, 'export default {prepare(){throw Error("Rejected candidate")}}')
      await expect.poll(async () => (await row())?.failedRevision, { timeout: 25000 }).toBeTruthy()
      expect(await revision()).toBe(release.hash)
      await writeFile(worker, good)
      await expect.poll(async () => (await row())?.failedRevision, { timeout: 25000 }).toBeFalsy()
      expect((await plugin(root, profile, 'status', key)).result.revision).toBe(release.hash)
      await plugin(root, profile, 'rollback', key)
      await expect.poll(revision).toBe(first.hash)
      await plugin(root, profile, 'resume', key)
      await expect.poll(revision).toBe(release.hash)
      await plugin(root, profile, 'unlink', key)
      await expect.poll(row).toBeUndefined()
      const commit = await pinned(base, release)
      expect(await binary(exe)).toBe(host)
      const report = {
        sessionId,
        host,
        commit,
        pluginKey: key,
        revision: release.hash,
        rollback: first.hash,
        reloadMs,
        source: await git(process.cwd(), 'rev-parse', 'HEAD'),
        sdk: JSON.parse(await readFile('out/packages/plugin-sdk/package.json', 'utf8')).version,
        requires: JSON.parse(await readFile(join(root, 'quirky-plugin.json'), 'utf8')).requires
      }
      await writeFile(join(dir, `${name}-delivery.json`), JSON.stringify(report, null, 2))
      console.log(report)
    },
    async close() {
      controller.abort()
      await watch
      for (const path of [base, first.path, release.path]) {
        await rm(path, { recursive: true, force: true })
      }
    }
  }
}

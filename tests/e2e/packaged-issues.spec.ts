import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { runProcess, spawnProcess } from '@quirky/process-host'
import type { PluginManageResult } from '../../src/shared/rpc-contract/plugins-params'
import { test, expect } from './helpers/quirky-app'
import { exerciseIssuePanel, prepareIssueArchive } from './helpers/issues-pilot'
import { linkPilot } from './helpers/run-history-pilot'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { devBuildIncludes } from './helpers/plugin-dev-build'

const executablePath = process.env.QUIRKY_MAC_PACKAGED_EXECUTABLE
const pluginKey = 'quirky.issues'
const projectKey = 'folder:archive'
const env = { QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({ [pluginKey]: [projectKey] }) }
const cli = resolve('out/cli/index.js')
const source = resolve('plugins/issues')
const present = existsSync(join(source, 'quirky-plugin.json'))
test.skip(!present, 'Optional tracker package is absent')
async function run(cwd: string, program: string, ...args: string[]) {
  const result = await runProcess({ program, args, cwd, env: process.env, timeoutMs: 120000 })
  if (result.code !== 0) {
    throw new Error(result.stderr)
  }
  return result.stdout.trim()
}
const git = (cwd: string, ...args: string[]) =>
  run(cwd, 'git', '-c', 'user.name=Pilot', '-c', 'user.email=pilot@example.invalid', ...args)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const releaseSchema = z.object({ hash, path: z.string() })
let migration: unknown
test.use({
  quirkyAppExtraEnv: env,
  profileSetup: {
    prepare: async (directory) => {
      if (!present) {
        return
      }
      migration = await prepareIssueArchive(directory, 'history')
      const path = join(await realpath(directory), 'project')
      await mkdir(path)
      await git(path, 'init', '--quiet', '-b', 'main')
      await git(path, 'commit', '--quiet', '--allow-empty', '-m', 'Disposable workspace')
      const data = join(directory, 'quirky-data.json')
      const profile = JSON.parse(await readFile(data, 'utf8'))
      profile.repos = [
        { id: 'pilot', path, displayName: 'Pilot', badgeColor: 'blue', addedAt: Date.now() }
      ]
      profile.settings = { ...profile.settings, pluginSystemEnabled: true }
      await writeFile(data, JSON.stringify(profile))
    }
  }
})
async function checkout(base: string) {
  const root = join(base, 'checkout')
  await cp(source, root, {
    recursive: true,
    filter: (path) => !/(^|\/)(node_modules|sdk|\.quirky)$/.test(path)
  })
  const sdk = join(root, 'sdk')
  await mkdir(sdk)
  const tarball = await run(
    base,
    'npm',
    'pack',
    resolve('out/packages/plugin-sdk'),
    '--ignore-scripts',
    '--silent'
  )
  await run(sdk, 'tar', '-xzf', join(base, tarball), '--strip-components=1')
  await run(root, 'npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund')
  return root
}
async function installPinned(base: string, release: z.infer<typeof releaseSchema>, binary: string) {
  const url = 'https://fixture.invalid/issue-release.git'
  const config = join(base, 'isolated.gitconfig')
  await git(release.path, 'init', '--quiet', '-b', 'release')
  await git(release.path, 'add', '.')
  await git(release.path, 'commit', '--quiet', '-m', release.hash)
  const commit = await git(release.path, 'rev-parse', 'HEAD')
  await git(
    base,
    'config',
    '--file',
    config,
    `url.${pathToFileURL(release.path).href}.insteadOf`,
    url
  )
  const host = await launchHeadlessPairedRuntimeHost({
    executablePath,
    pinnedServePort: true,
    initialSettings: { pluginSystemEnabled: true },
    extraEnv: { ...env, GIT_CONFIG_GLOBAL: config, QUIRKY_BACKGROUND_LAUNCH: '1' },
    prepareProfile: async (dir) => {
      await prepareIssueArchive(dir, 'history')
    }
  })
  try {
    expect(await host.app.evaluate(() => process.execPath)).toBe(binary)
    const pin = { kind: 'git', url, ref: commit }
    const preview = (
      await host.client.call<PluginManageResult>('plugins.manage', {
        action: 'preview',
        source: pin
      })
    ).result
    expect(preview).toMatchObject({ hash: release.hash, commit })
    await host.client.call('plugins.manage', {
      action: 'apply',
      pluginKey,
      source: pin,
      expectedGeneration: null,
      hash: release.hash
    })
    const active = async () =>
      (
        await host.client.call<
          { pluginKey: string; generation?: string; consentFingerprint?: string }[]
        >('plugins.list')
      ).result.find((p) => p.pluginKey === pluginKey)
    const reviewedFingerprint = (await active())?.consentFingerprint
    expect(reviewedFingerprint).toBeTruthy()
    await host.client.call('plugins.consent', {
      pluginKey,
      reviewedFingerprint,
      decision: 'approve'
    })
    const call = async (name: string, input: Record<string, unknown> = {}, project = projectKey) =>
      (
        await host.client.call('plugins.tools', {
          pluginKey,
          generation: (await active())?.generation,
          request: { method: 'call', projectKey: project, name, input }
        })
      ).result
    await expect(call('list', {}, 'folder:other')).rejects.toThrow()
    const imported = () => call('show', { id: 'ARC-41' })
    const before = await imported()
    expect(before).toMatchObject({
      ok: true,
      value: {
        issue: { uid: 'archive-uid', id: 'ARC-41', revision: 7, title: 'Review the archive' },
        activity: [{ id: 'archive-comment', body: 'Recorded before import' }]
      }
    })
    expect(
      await call('create', { kind: 'task', title: 'Verify isolated installation' })
    ).toMatchObject({ ok: true, value: { issue: { id: 'ARC-42' } } })
    await host.restartServeProcess()
    expect(await imported()).toEqual(before)
    expect(await call('list')).toMatchObject({
      ok: true,
      value: {
        issues: [
          { id: 'ARC-41', uid: 'archive-uid' },
          { id: 'ARC-42', title: 'Verify isolated installation' }
        ]
      }
    })
    return commit
  } finally {
    await host.dispose()
  }
}

test('reloads a development folder and installs the packed commit on a second host', async ({
  electronApp,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(420000)
  const base = await realpath(await mkdtemp(join(tmpdir(), 'issue-release-')))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  const page = await electronApp.firstWindow({ timeout: 90000 })
  await page.waitForFunction(() => Boolean(window.api?.plugins))
  const host = await electronApp.evaluate(({ app }) => ({
    binary: process.execPath,
    archive: app.isPackaged ? app.getAppPath() : null,
    packaged: app.isPackaged,
    version: app.getVersion()
  }))
  expect(host.packaged).toBe(Boolean(executablePath))
  const digest = async (path: string) => {
    const sha = createHash('sha256')
    for await (const part of createReadStream(path)) {
      sha.update(part)
    }
    return sha.digest('hex')
  }
  const binaryHash = await digest(host.binary)
  const applicationHash = host.archive ? await digest(host.archive) : null
  const tree = page.locator('[role="option"][data-worktree-id^="pilot::"]').first()
  await tree.click({ timeout: 60000 })
  await page.mouse.move(0, 0)
  const root = await checkout(base)
  const dev = spawnProcess({
    program: process.execPath,
    args: [cli, 'plugin', 'dev'],
    cwd: root,
    env: process.env,
    timeoutMs: null
  })
  let stderr = ''
  dev.stderr.on('data', (data) => {
    stderr += String(data)
  })
  dev.stdout.resume()
  try {
    let last = ''
    const rebuild = async (edit?: string | RegExp) => {
      await expect
        .poll(
          async () => {
            if (dev.exitCode !== null) {
              throw new Error(stderr)
            }
            const file = join(root, '.quirky', 'ready.json')
            if (!existsSync(file)) {
              return false
            }
            const ready = z.object({ hash }).parse(JSON.parse(await readFile(file, 'utf8')))
            if (ready.hash === last) {
              return false
            }
            if (edit && !(await devBuildIncludes(root, ready.hash, edit))) {
              return false
            }
            last = ready.hash
            return true
          },
          { timeout: 30000 }
        )
        .toBe(true)
      return { hash: last }
    }
    const first = await rebuild()
    await linkPilot(page, root)
    await page.evaluate(async (pluginKey) => {
      const plugin = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
      if (!plugin?.consentFingerprint) {
        throw new Error(plugin?.error ?? 'Missing plugin')
      }
      await window.api.plugins.consent({
        pluginKey,
        reviewedFingerprint: plugin.consentFingerprint,
        decision: 'approve'
      })
    }, pluginKey)
    await expect
      .poll(
        async () => {
          await electronApp.evaluate(({ BrowserWindow }, pluginKey) => {
            BrowserWindow.getAllWindows()[0]?.webContents.send('plugins:openPanel', {
              pluginKey,
              panelId: 'tracker'
            })
          }, pluginKey)
          return page.locator('iframe[title="Issues"]').count()
        },
        { timeout: 30000 }
      )
      .toBe(1)
    const journey = await exerciseIssuePanel(page, root, first, rebuild, 'history')
    // Pack a pristine copy with no development markers or test edits.
    const clean = join(base, 'release-source')
    await mkdir(clean)
    const second = await checkout(clean)
    const release = releaseSchema.parse(
      JSON.parse(await run(second, process.execPath, cli, 'plugin', 'pack', '--json'))
    )
    registerPostElectronShutdownCleanup(() => rm(release.path, { recursive: true, force: true }))
    expect(release.hash).toEqual(first.hash)
    const commit = await installPinned(base, release, host.binary)
    expect(await digest(host.binary)).toBe(binaryHash)
    if (host.archive) {
      expect(await digest(host.archive)).toBe(applicationHash)
    }
    const report = JSON.stringify({
      binaryHash,
      applicationHash,
      version: host.version,
      packaged: host.packaged,
      commit,
      migration,
      ...journey
    })
    console.log(report)
    if (process.env.QUIRKY_TRACKER_REPORT) {
      await writeFile(process.env.QUIRKY_TRACKER_REPORT, report)
    }
  } finally {
    if (dev.exitCode === null && dev.signalCode === null) {
      const stopped = new Promise((resolve) => dev.once('exit', resolve))
      dev.kill('SIGINT')
      await stopped
    }
  }
})

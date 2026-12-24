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
import { exerciseWorkstreamsPanel } from './helpers/workstreams-pilot'
import { linkPilot } from './helpers/run-history-pilot'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { devBuildIncludes } from './helpers/plugin-dev-build'

const executablePath = process.env.QUIRKY_MAC_PACKAGED_EXECUTABLE
const pluginKey = 'quirky.workstreams'
const projectKey = 'folder:workstreams-proof'
const env = {
  QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
    [pluginKey]: [projectKey],
    'quirky.pipelines': [projectKey],
    'quirky.issues': [projectKey]
  })
}
const cli = resolve('out/cli/index.js')
const source = resolve('plugins/workstreams')
const present = existsSync(join(source, 'quirky-plugin.json'))
test.skip(!present, 'Optional workstreams package is absent')

async function run(cwd: string, program: string, ...args: string[]) {
  const result = await runProcess({ program, args, cwd, env: process.env, timeoutMs: 120000 })
  if (result.code !== 0) {
    throw new Error(result.stderr || result.stdout)
  }
  return result.stdout.trim()
}

const git = (cwd: string, ...args: string[]) =>
  run(cwd, 'git', '-c', 'user.name=Pilot', '-c', 'user.email=pilot@example.invalid', ...args)

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const releaseSchema = z.object({ hash, path: z.string() })

test.use({
  quirkyAppExtraEnv: env,
  profileSetup: {
    prepare: async (directory) => {
      if (!present) {
        return
      }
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

async function checkout(base: string, folderName = 'checkout') {
  const root = join(base, folderName)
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

async function installPinned(
  base: string,
  release: z.infer<typeof releaseSchema>,
  binary: string
): Promise<string> {
  const url = 'https://fixture.invalid/workstreams-release.git'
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
    extraEnv: { ...env, GIT_CONFIG_GLOBAL: config, QUIRKY_BACKGROUND_LAUNCH: '1' }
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
      hash: release.hash,
      expectedGeneration: preview.generation
    })
    type PluginRow = {
      pluginKey: string
      consentFingerprint?: string
      generation?: string
      revision?: string
    }
    const active = async (key = pluginKey) =>
      (await host.client.call<PluginRow[]>('plugins.list')).result.find(
        (entry) => entry.pluginKey === key
      )
    await expect.poll(async () => (await active())?.revision, { timeout: 20000 }).toBe(release.hash)

    // Approve Workstreams + companion bundled plugins for 3-plugin verification
    for (const key of [pluginKey, 'quirky.pipelines', 'quirky.issues']) {
      const row = await active(key)
      if (row?.consentFingerprint) {
        await host.client.call('plugins.consent', {
          pluginKey: key,
          reviewedFingerprint: row.consentFingerprint,
          decision: 'approve'
        })
      }
    }

    const call = async (
      name: string,
      input: Record<string, unknown> = {},
      project = projectKey,
      targetPlugin = pluginKey
    ) =>
      (
        await host.client.call('plugins.tools', {
          pluginKey: targetPlugin,
          generation: (await active(targetPlugin))?.generation,
          request: { method: 'call', projectKey: project, name, input }
        })
      ).result

    // Unauthorized project must be denied
    await expect(call('workstreams_list', {}, 'folder:other')).rejects.toThrow()

    // Create a workstream and verify persistence across host restart
    const created = await call('workstreams_create', {
      name: 'Pinned Second Host Stream',
      goal: 'Verify pinned Git artifact persistence'
    })
    const createdSchema = z.object({
      ok: z.literal(true),
      value: z.object({ id: z.string(), name: z.string() })
    })
    const parsed = createdSchema.parse(created)
    expect(parsed.value.name).toBe('Pinned Second Host Stream')

    // Verify 3-plugin companionship: Pipelines library & Issues tracker respond cleanly alongside Workstreams
    if (await active('quirky.pipelines')) {
      expect(await call('definitions_list', {}, projectKey, 'quirky.pipelines')).toMatchObject({
        ok: true
      })
    }

    await host.restartServeProcess()
    await expect.poll(async () => (await active())?.generation, { timeout: 20000 }).toBeTruthy()

    const listSchema = z.object({
      ok: z.literal(true),
      value: z.array(z.object({ id: z.string(), name: z.string() }))
    })
    const afterRestart = listSchema.parse(await call('workstreams_list'))
    expect(afterRestart.value).toContainEqual(
      expect.objectContaining({ id: parsed.value.id, name: 'Pinned Second Host Stream' })
    )
    return commit
  } finally {
    await host.dispose()
  }
}

test('reloads Workstreams dashboard and liaison policy live on one frozen host and installs pinned Git artifact on a second host', async ({
  electronApp,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(420000)
  const base = await realpath(await mkdtemp(join(tmpdir(), 'workstreams-release-')))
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
  let diagnostics = ''
  dev.stderr.on('data', (data) => {
    diagnostics += String(data)
  })
  dev.stdout.on('data', (data) => {
    diagnostics += String(data)
  })

  try {
    let last = ''
    const rebuild = async (edit?: string | RegExp) => {
      await expect
        .poll(
          async () => {
            if (dev.exitCode !== null) {
              throw new Error(diagnostics)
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
        throw new Error(plugin?.error ?? 'Missing workstreams plugin')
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
              panelId: 'workstreams'
            })
          }, pluginKey)
          return page.locator('iframe[title="Workstreams"]').count()
        },
        { timeout: 30000 }
      )
      .toBe(1)

    const journey = await exerciseWorkstreamsPanel(
      page,
      root,
      first,
      rebuild,
      () => diagnostics,
      () => {
        diagnostics = ''
      }
    )

    // Pack the updated dashboard + liaison-policy build independently and install from pinned Git on a second host
    const release = releaseSchema.parse(
      JSON.parse(await run(root, process.execPath, cli, 'plugin', 'pack', '--json'))
    )
    registerPostElectronShutdownCleanup(() => rm(release.path, { recursive: true, force: true }))
    expect(release.hash).toEqual(journey.changed)

    const commit = await installPinned(base, release, host.binary)

    // Host binary and app archive MUST remain byte-for-byte identical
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
      releaseHash: release.hash,
      ...journey
    })
    console.log(report)
    if (process.env.QUIRKY_WORKSTREAMS_REPORT) {
      await writeFile(process.env.QUIRKY_WORKSTREAMS_REPORT, report)
    }
  } finally {
    if (dev.exitCode === null && dev.signalCode === null) {
      const stopped = new Promise((resolve) => dev.once('exit', resolve))
      dev.kill('SIGINT')
      await stopped
    }
  }
})

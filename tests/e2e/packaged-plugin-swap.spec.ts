import { cpus } from 'node:os'
import { mkdir, mkdtemp, readFile, realpath, stat, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buildPlugin, createPlugin } from '../../src/cli/plugin-build'
import { test, expect } from './helpers/quirky-app'
import { pilotEnv } from './helpers/run-history-pilot'

const main = 'lab.sample'
const peer = 'lab.control'
const packaged = Boolean(process.env.QUIRKY_MAC_PACKAGED_EXECUTABLE)
const mib = 1024 * 1024
async function project(base: string, id: string) {
  const root = await createPlugin(base, id, 'lab')
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@quirky'), { recursive: true })
  await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
  await symlink(resolve('node_modules', 'esbuild'), join(modules, 'esbuild'), 'dir')
  return root
}
async function compile(root: string, version: number, fail = false) {
  const src = join(root, 'src')
  // The filler is part of the returned command, so the bundler cannot discard it.
  const worker = fail
    ? `export default {prepare(){throw Error("bad ${version}")}}`
    : `export default {prepare(r){r.command('hello',()=>({version:${version},pid:process.pid,bytes:"${'a'.repeat(2 * mib)}".length}))}}`
  const html = `<button id="test">Test</button><script>
 document.querySelector("button").onclick=()=>document.body.dataset.build="${version}"
 </script>`
  await writeFile(join(src, 'worker.ts'), worker)
  await writeFile(join(src, 'ui', 'home.html'), html.padEnd(mib))
  await writeFile(
    join(src, 'services', 'sample.cjs'),
    `
 const service=require('node:http').createServer((req,res)=>{
   if(req.headers['x-quirky-service-token']!==process.env.QUIRKY_SERVICE_TOKEN){res.writeHead(403).end();return}
   res.end(JSON.stringify({version:${version},pid:process.pid}))
 }).listen(Number(process.env.PORT),'127.0.0.1')
 process.stdin.resume().once('end',()=>service.close())`
  )
  return buildPlugin(root, '1.0.0')
}

let root: string
test.use({
  quirkyAppExtraEnv: pilotEnv,
  profileSetup: {
    prepare: async (directory) => {
      const base = await realpath(await mkdtemp(join(directory, 'projects-')))
      root = await project(base, 'sample')
      const control = await project(base, 'control')
      await writeFile(
        join(control, 'src', 'worker.ts'),
        "export default {prepare(r){r.command('hello',()=>process.pid)}}"
      )
      await buildPlugin(control, '1.0.0')
      await mkdir(join(root, 'src', 'services'))
      const path = join(root, 'quirky-plugin.json')
      const manifest = JSON.parse(await readFile(path, 'utf8'))
      manifest.requires.services = 1
      manifest.capabilities.push({ kind: 'service' })
      manifest.contributes.services = [
        {
          id: 'sample',
          command: process.execPath,
          args: ['services/sample.cjs'],
          port: 'auto',
          prepareSafe: true,
          health: { path: '/health' }
        }
      ]
      await writeFile(path, JSON.stringify(manifest))
      await compile(root, 0)
      const file = join(directory, 'quirky-data.json')
      const profile = JSON.parse(await readFile(file, 'utf8'))
      profile.settings = {
        ...profile.settings,
        pluginSystemEnabled: true,
        devPluginPaths: [root, control]
      }
      await writeFile(file, JSON.stringify(profile))
    }
  }
})
function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
function p95(values: number[]) {
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]!
}
test('replaces a command worker, interactive panel and healthy local service with an idle peer', async ({
  electronApp
}) => {
  const page = await electronApp.firstWindow({ timeout: 90000 })
  await page.waitForFunction(() => Boolean(window.api?.plugins))
  const host = await electronApp.evaluate(({ app }) => ({
    version: app.getVersion(),
    packaged: app.isPackaged
  }))
  expect(host.packaged).toBe(packaged)
  for (const pluginKey of [main, peer]) {
    await page.evaluate(async (pluginKey) => {
      const row = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
      if (!row?.consentFingerprint) {
        throw new Error(row?.error ?? 'Missing pilot')
      }
      await window.api.plugins.consent({
        pluginKey,
        reviewedFingerprint: row.consentFingerprint,
        decision: 'approve'
      })
    }, pluginKey)
  }
  const list = () =>
    page.evaluate(
      async (key) => (await window.api.plugins.list()).find((p) => p.pluginKey === key),
      main
    )
  const command = (pluginKey: string) =>
    page.evaluate(
      (key) => window.api.plugins.invokeCommand({ pluginKey: key, commandId: 'hello' }),
      pluginKey
    )
  const panel = () =>
    page.evaluate(async (pluginKey) => {
      const entry = await window.api.plugins.readPanelEntry({ pluginKey, panelId: 'home' })
      if (!entry) {
        throw new Error('Missing panel')
      }
      document.getElementById('swap-panel')?.remove()
      const frame = document.createElement('iframe')
      frame.id = 'swap-panel'
      frame.setAttribute('sandbox', 'allow-scripts')
      frame.srcdoc = entry.html
      document.body.appendChild(frame)
      return entry.sessionToken
    }, main)
  const fetchService = (token: string) =>
    page.evaluate(async (sessionToken) => {
      const result = await window.api.plugins.panelAction({
        sessionToken,
        action: 'service.fetch',
        params: { serviceId: 'sample', path: '/health' }
      })
      if (!result.ok) {
        return null
      }
      return JSON.parse((result.value as { body: string }).body) as { version: number; pid: number }
    }, token)
  const control = await command(peer)
  const pids = new Set<number>()
  const readWorker = async (version: number) => {
    const worker = (await command(main)) as { pid: number; version: number; bytes: number }
    expect(worker).toMatchObject({ version, bytes: 2 * mib })
    pids.add(worker.pid)
    return worker.pid
  }
  let current = await readWorker(0)
  let token = await panel()
  await expect.poll(() => fetchService(token), { timeout: 15000 }).toMatchObject({ version: 0 })
  pids.add((await fetchService(token))!.pid)
  test.setTimeout(1200000)
  const samples: {
    build: number
    worker: number
    service: number
    panel: number
    published: number
    hash: string
    generation?: string
  }[] = []
  const failures: string[] = []
  const total = 100
  for (let version = 1; version <= total; version++) {
    const begin = performance.now()
    const result = await compile(root, version)
    const marker = performance.now()
    const elapsed = () => Math.round(performance.now() - marker)
    await expect
      .poll(async () => (await list())?.revision, { intervals: [25], timeout: 15000 })
      .toBe(result.hash)
    const published = elapsed()
    const next = await readWorker(version)
    const worker = elapsed()
    expect(next).not.toBe(current)
    current = next
    const previous = token
    token = await panel()
    const serviceResponse = await fetchService(token)
    const service = elapsed()
    expect(serviceResponse?.version).toBe(version)
    pids.add(serviceResponse!.pid)
    const frame = page.frameLocator('#swap-panel')
    await frame.locator('#test').evaluate((button) => (button as HTMLButtonElement).click())
    await expect(frame.locator('body')).toHaveAttribute('data-build', String(version))
    const interactive = elapsed()
    expect(await fetchService(previous)).toBeNull()
    expect(await command(peer)).toBe(control)
    const row = await list()
    samples.push({
      build: Math.round(marker - begin),
      worker,
      service,
      panel: interactive,
      published,
      hash: result.hash,
      generation: row?.generation
    })
    if (version % 5 === 0 || version === total) {
      const rejected = await compile(root, version, true)
      await expect
        .poll(async () => (await list())?.failedRevision, { intervals: [40], timeout: 15000 })
        .toBe(rejected.hash)
      expect(await readWorker(version)).toBe(current)
      expect((await fetchService(token))?.pid).toBe(serviceResponse!.pid)
      expect(await command(peer)).toBe(control)
      failures.push(rejected.hash)
    }
    if (version === 1) {
      expect((await stat(join(result.path, 'worker.mjs'))).size).toBeGreaterThanOrEqual(2 * mib)
      expect((await stat(join(result.path, 'home.html'))).size).toBe(mib)
    }
  }
  expect(failures).toHaveLength(20)
  expect(new Set(samples.map((row) => row.generation)).size).toBe(total)
  const transitions = await page.evaluate(
    async (pluginKey) =>
      (await window.api.plugins.getLogs({ pluginKey }))
        .filter(({ line }) => line.startsWith('{"action":"reload"'))
        .map(({ line }) => JSON.parse(line)),
    main
  )
  expect(transitions).toContainEqual(expect.objectContaining({ outcome: 'rejected' }))
  for (const key of [main, peer]) {
    await page.evaluate(
      (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
      key
    )
  }
  await expect.poll(() => [...pids, Number(control)].filter(alive), { timeout: 15000 }).toEqual([])
  const timings = {
    build: p95(samples.map((v) => v.build)),
    panel: p95(samples.map((v) => v.panel)),
    worker: p95(samples.map((v) => v.worker)),
    service: p95(samples.map((v) => v.service))
  }
  const report = {
    sha: process.env.GITHUB_SHA,
    cpu: cpus()[0]?.model,
    arch: process.arch,
    host,
    timings,
    samples,
    failures
  }
  if (process.env.QUIRKY_SWAP_REPORT) {
    await writeFile(
      process.env.QUIRKY_SWAP_REPORT,
      JSON.stringify({ ...report, transitions }, null, 2)
    )
  }
  console.log(JSON.stringify({ lastTransition: transitions.at(-1) }))
  console.log(JSON.stringify({ ...report, samples: samples.length, failures: failures.length }))
})

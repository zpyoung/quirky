import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { expect, it } from 'vitest'
import {
  buildBrowserCookieFixture,
  runBrowserCookieFixture
} from './browser-cookie-electron-fixture'

const fixtureResult = z.object({
  before: z.array(
    z.object({
      name: z.string(),
      domain: z.string(),
      path: z.string(),
      partitionKey: z
        .object({ topLevelSite: z.string(), hasCrossSiteAncestor: z.boolean() })
        .optional()
    })
  ),
  first: z.string(),
  second: z.string(),
  after: z.array(z.object({ name: z.string(), domain: z.string() })),
  metadataPreserved: z.boolean(),
  restarted: z.array(z.string()),
  pendingPreserved: z.boolean(),
  opaque: z.literal('unverified: CDP cannot seed an opaque partition key')
})

// Two Electron startups, graceful shutdown and partition seeding need a process-level CI budget.
it('clears Google paths/partitions and preserves other sites across a graceful Electron restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'quirky-google-cookie-clear-'))
  try {
    const mainPath = join(root, 'main.cjs')
    const resultPath = join(root, 'result.json')
    const entry = `
      import { app, BrowserWindow, session } from 'electron'
      import { existsSync, readFileSync, writeFileSync } from 'node:fs'
      import { join } from 'node:path'
      import { DatabaseSync } from 'node:sqlite'
      let step = 'starting'
      // A real Electron subprocess must report where it stopped if a platform call never returns.
      const deadline = setTimeout(() => {
        writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({ step, error: 'timed out' }))
        app.exit(2)
      }, 30000)
      async function run() {
        app.setPath('userData', ${JSON.stringify(join(root, 'profile'))})
        await app.whenReady()
        step = 'loading cookie modules'
        // Evaluate app modules inside run so a load failure cannot open Electron's startup dialog.
        const { browserSessionRegistry: registry } = await import(${JSON.stringify(join(process.cwd(), 'src/main/browser/browser-session-registry.ts'))})
        const { loadBrowserSessionMeta, persistBrowserSessionMeta } = await import(${JSON.stringify(join(process.cwd(), 'src/main/browser/browser-session-meta-store.ts'))})
        const { resolveChromiumCookiesPath } = await import(${JSON.stringify(join(process.cwd(), 'src/main/browser/chromium-cookie-path.ts'))})
        const { clearGoogleCookiesFromPartition } = await import(${JSON.stringify(join(process.cwd(), 'src/main/browser/browser-google-cookie-clear.ts'))})
        registry.configureForQuirkyProfile({ quirkyProfileId: 'fixture', profileDirectory: ${JSON.stringify(root)} })
        const partition = registry.getDefaultProfile().partition
        const metadataPath = ${JSON.stringify(join(root, 'browser-session-meta.json'))}
        const meta = () => loadBrowserSessionMeta(() => metadataPath, partition)
        if (process.argv.includes('--restart')) {
          step = 'replaying staged cookies'
          registry.applyPendingCookieImport()
          registry.initializeBrowserSessionsFromPersistedState()
          const restarted = (await session.fromPartition(partition).cookies.get({})).map(cookie => cookie.name).sort()
          const previous = JSON.parse(readFileSync(${JSON.stringify(resultPath)}, 'utf8'))
          const pendingPreserved = registry.getDefaultProfile().source?.importedAt === 1 &&
            Object.values(meta().pendingCookieImports).some(entry => entry.format === 'future-fixture' && existsSync(entry.path))
          writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({ ...previous, restarted, pendingPreserved }))
          clearTimeout(deadline)
          app.quit()
          return
        }
        step = 'seeding cookies'
        registry.updateProfileSource('default', { browserFamily: 'manual', importedAt: 1 })
        const unrelated = await registry.createProfile('isolated', 'Pending')
        if (!unrelated) throw new Error('fixture profile unavailable')
        const pending = meta().pendingCookieImports
        pending[unrelated.partition] = { format: 'future-fixture', path: ${JSON.stringify(join(root, 'pending.sqlite'))} }
        writeFileSync(${JSON.stringify(join(root, 'pending.sqlite'))}, '')
        persistBrowserSessionMeta(() => metadataPath, partition, { pendingCookieImports: pending })
        const jar = session.fromPartition(partition)
        const window = new BrowserWindow({ show: false, webPreferences: { partition } })
        await window.loadURL('data:text/html,<title>Google cookie clear fixture</title>')
        const debug = window.webContents.debugger
        debug.attach('1.3')
        const set = async (cookie) => {
          const result = await debug.sendCommand('Network.setCookie', {
            secure: true, sameSite: 'None', value: 'fixture', expires: Date.now() / 1000 + 3600, ...cookie
          })
          if (!result.success) throw new Error('Cookie seeding failed: ' + cookie.name)
        }
        await set({ url: 'https://accounts.google.com/', name: 'twins' })
        for (const hasCrossSiteAncestor of [false, true]) {
          await set({ url: 'https://accounts.google.com/', name: 'twins',
            partitionKey: { topLevelSite: 'https://example.com', hasCrossSiteAncestor } })
        }
        await set({ url: 'https://google.com/', domain: '.google.com', name: 'domain' })
        await set({ url: 'https://google.com/', name: 'host-only' })
        for (const path of ['/one', '/two']) {
          await set({ url: 'https://google.com' + path, path, name: 'paths' })
        }
        await set({ url: 'https://example.com/', name: 'other' })
        await set({ url: 'https://youtube.com/', name: 'youtube' })
        await set({ url: 'https://google.com.evil.example/', name: 'suffix-trap' })
        await set({ url: 'https://example.com/', name: 'other-under-google',
          partitionKey: { topLevelSite: 'https://google.com', hasCrossSiteAncestor: true } })
        const before = (await debug.sendCommand('Network.getAllCookies')).cookies
        await jar.cookies.flushStore()
        const livePath = resolveChromiumCookiesPath(join(app.getPath('userData'), 'Partitions', partition.slice(8)))
        if (!livePath) throw new Error('fixture Cookies DB unavailable')
        const database = new DatabaseSync(livePath)
        database.prepare('VACUUM INTO ?').run(${JSON.stringify(join(root, 'legacy.sqlite'))})
        database.close()
        persistBrowserSessionMeta(() => metadataPath, partition, {
          pendingCookieImports: { ...pending, [partition]: ${JSON.stringify(join(root, 'legacy.sqlite'))} }
        })
        if (!meta().defaultSource) throw new Error('fixture source missing')
        step = 'clearing Google cookies'
        const metadataBefore = JSON.stringify(meta())
        const first = await clearGoogleCookiesFromPartition(partition)
        const metadataPreserved = JSON.stringify(meta()) === metadataBefore
        const after = (await debug.sendCommand('Network.getAllCookies')).cookies
        const second = await clearGoogleCookiesFromPartition(partition)
        writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({ before, first, second, after, metadataPreserved,
          opaque: 'unverified: CDP cannot seed an opaque partition key' }))
        debug.detach()
        await jar.cookies.flushStore()
        window.destroy()
        clearTimeout(deadline)
        app.quit()
      }
      run().catch((error) => {
        writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({ step, error: String(error?.stack || error) }))
        app.exit(1)
      })
    `
    await buildBrowserCookieFixture(mainPath, entry)
    await runBrowserCookieFixture(mainPath, resultPath, { timeoutMs: 45_000 })
    const raw = await runBrowserCookieFixture(mainPath, resultPath, {
      timeoutMs: 45_000,
      extraArgs: ['--restart']
    })
    const result = fixtureResult.parse(JSON.parse(raw))
    expect(result.before.filter((cookie) => cookie.name === 'twins')).toHaveLength(3)
    expect(
      result.before
        .filter((cookie) => cookie.name === 'twins' && cookie.partitionKey)
        .map((cookie) => cookie.partitionKey?.hasCrossSiteAncestor)
        .sort()
    ).toEqual([false, true])
    expect(
      result.before
        .filter((cookie) => cookie.name === 'paths')
        .map((cookie) => cookie.path)
        .sort()
    ).toEqual(['/one', '/two'])
    expect(result.before).toHaveLength(11)
    expect(result.metadataPreserved).toBe(true)
    expect(result.pendingPreserved).toBe(true)
    expect(result.restarted).toEqual(result.after.map((cookie) => cookie.name).sort())
    expect(result.first).toBe('cleared')
    expect(result.second).toBe('empty')
    expect(result.after.map((cookie) => cookie.name).sort()).toEqual([
      'other',
      'other-under-google',
      'suffix-trap',
      'youtube'
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 90000)

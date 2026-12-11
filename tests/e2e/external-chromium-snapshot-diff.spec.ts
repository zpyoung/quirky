import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from '@stablyai/playwright-test'
import { z } from 'zod'
import { resolveQuirkydBrowserProvider } from '../../src/main/quirkyd/quirkyd-browser-provider'

const Snapshot = z.object({ snapshot: z.string() })
const Diff = z.object({
  diff: z.string(),
  changed: z.boolean(),
  additions: z.number(),
  removals: z.number(),
  unchanged: z.number()
})

function chromePath(): string {
  if (process.env.QUIRKY_BROWSER_EXECUTABLE) {
    return process.env.QUIRKY_BROWSER_EXECUTABLE
  }
  return execFileSync(
    '/bin/sh',
    ['-c', 'command -v google-chrome || command -v google-chrome-stable'],
    {
      encoding: 'utf8'
    }
  ).trim()
}

function desktopOnly(): never {
  throw new Error('External Chromium requested a desktop-only service')
}

test('diffs ordinary bullets and masks password values from an exact full snapshot baseline', async () => {
  const info = test.info()
  const root = info.outputDir
  const fixture = info.outputPath('fields.html')
  await mkdir(root, { recursive: true })
  const initial =
    '<!doctype html><input aria-label="Notes" type="text" value="•••"><input aria-label="Password" type="password" value="fixture">'
  await writeFile(fixture, initial)
  const url = pathToFileURL(fixture).href
  const provider = await resolveQuirkydBrowserProvider({
    userDataPath: root,
    environment: { QUIRKY_BROWSER_EXECUTABLE: chromePath() },
    resolveInstalledElectronExecutable: async () => null
  })
  if (!provider || provider.kind !== 'chromium') {
    throw new Error('External Chromium did not start')
  }
  try {
    const commands = provider.factory({
      getRuntimeId: () => 'external-snapshot-diff',
      getAgentBrowserBridge: () => null,
      resolveWorktreeSelector: async (id) => ({ id }),
      resolveBrowserWorkspace: async (id) => ({ id }),
      resolveBrowserNetworkExecutionHost: desktopOnly,
      getBrowserHostLeaseRegistry: desktopOnly,
      getRuntimeBrowserPageRegistry: desktopOnly,
      getAuthoritativeWindow: desktopOnly,
      getAvailableAuthoritativeWindow: () => null,
      getOffscreenBrowserBackend: () => null
    })
    const page = 'fields'
    await commands.browserTabCreate({ page, url })
    const baseline = Snapshot.parse(
      await commands.browserExec({ page, command: 'snapshot' })
    ).snapshot
    const baselineFile = join(root, 'baseline.txt')
    await writeFile(baselineFile, `${baseline}\n`)
    expect(baseline).toMatch(/textbox "Notes"[^\n]*: •••\n/)
    expect(baseline).toMatch(/textbox "Password"[^\n]*: •{8}(?:\n|$)/)

    await commands.browserFill({ page, element: 'input[type=text]', value: '••••' })
    await commands.browserFill({ page, element: 'input[type=password]', value: 'fixture-longer' })
    const command = `diff snapshot --baseline "${baselineFile}"`
    const changed = Diff.parse(await commands.browserExec({ page, command }))
    expect(changed.changed).toBe(true)
    expect(changed.diff).toMatch(/^-\s*- textbox "Notes": •••$/m)
    expect(changed.diff).toMatch(/^\+\s*- textbox "Notes": ••••$/m)
    expect(changed.diff).not.toMatch(/^[+-].*textbox "Password"/m)
    expect(changed.diff).not.toContain('[ref=')
    expect(changed.additions).toBeGreaterThan(0)
    expect(changed.removals).toBe(changed.additions)

    await commands.browserFill({ page, element: 'input[type=text]', value: '•••' })
    const unchanged = Diff.parse(await commands.browserExec({ page, command }))
    expect(unchanged).toEqual({
      diff: '',
      changed: false,
      additions: 0,
      removals: 0,
      unchanged: expect.any(Number)
    })

    const sibling = 'same-url-other-tab'
    await commands.browserTabCreate({ page: sibling, url })
    await commands.browserFill({ page: sibling, element: 'input[type=text]', value: '••••' })
    const foreignBaseline = Diff.parse(await commands.browserExec({ page: sibling, command }))
    expect(foreignBaseline.diff).toMatch(/^\+\s*- textbox "Notes": •{8}$/m)

    await writeFile(fixture, initial.replace('•••', '••••'))
    await commands.browserReload({ page })
    const reloaded = Diff.parse(await commands.browserExec({ page, command }))
    expect(reloaded.diff).toMatch(/^\+\s*- textbox "Notes": •{8}$/m)
    expect(reloaded.diff).not.toMatch(/^\+\s*- textbox "Notes": •{4}$/m)
  } finally {
    await provider.stop()
  }
})

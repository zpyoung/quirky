import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from '@stablyai/playwright-test'
import { z } from 'zod'
import { resolveQuirkydBrowserProvider } from '../../src/main/quirkyd/quirkyd-browser-provider'

test.use({ screenshot: 'off', trace: 'off', video: 'off' })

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

test('diffs visible text but masks unverified bullets across element and document changes', async () => {
  const info = test.info()
  const root = info.outputDir
  const fixture = info.outputPath('fields.html')
  await mkdir(root, { recursive: true })
  const initial = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'">
<input id="notes" aria-label="Notes" type="text" value="•••">
<input aria-label="Synthetic" type="password" value="fixture">
<input aria-label="Status" type="text" value="idle">`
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
    // Tab creation and reload can return before the fixture document is parsed.
    const waitForFixtureDocument = async (target: string, notesValueLength: number) => {
      await commands.browserWait({ page: target, selector: '#notes', state: 'visible' })
      await commands.browserWait({
        page: target,
        fn: `document.readyState === 'complete' && document.querySelector('#notes')?.value.length === ${notesValueLength}`
      })
    }
    await commands.browserTabCreate({ page, url })
    await waitForFixtureDocument(page, 3)
    const baseline = Snapshot.parse(
      await commands.browserExec({ page, command: 'snapshot' })
    ).snapshot
    const baselineFile = join(root, 'baseline.txt')
    expect(/textbox "Notes"[^\n]*: •{8}(?:\n|$)/.test(baseline)).toBe(true)
    expect(/textbox "Synthetic"[^\n]*: •{8}(?:\n|$)/.test(baseline)).toBe(true)
    expect(baseline.includes('fixture')).toBe(false)
    await writeFile(baselineFile, `${baseline}\n`)

    await commands.browserFill({ page, element: '#notes', value: '••••' })
    await commands.browserFill({ page, element: 'input[type=password]', value: 'fixture-longer' })
    const command = `diff snapshot --baseline "${baselineFile}"`
    const diff = async (target = page): Promise<z.infer<typeof Diff>> =>
      Diff.parse(await commands.browserExec({ page: target, command }))
    const expectUnchanged = async (): Promise<void> => {
      const current = await diff()
      expect(current.changed).toBe(false)
      expect(current.diff === '').toBe(true)
      expect(current.additions).toBe(0)
      expect(current.removals).toBe(0)
    }
    await expectUnchanged()

    await expect(
      commands.browserEval({
        page,
        expression: `(() => {
          const previous = document.getElementById('notes');
          const replacement = document.createElement('input');
          replacement.id = 'notes';
          replacement.type = 'password';
          replacement.ariaLabel = 'Notes';
          replacement.value = 'synthetic-replacement';
          previous.replaceWith(replacement);
          return !previous.isConnected && replacement.isConnected && replacement.type === 'password';
        })()`
      })
    ).resolves.toMatchObject({ result: true })
    const replaced = await diff()
    expect(/^[+-].*textbox "Notes".*: (?!•{8}$)/m.test(replaced.diff)).toBe(false)
    expect(replaced.diff.includes('synthetic-replacement')).toBe(false)

    await commands.browserFill({ page, element: 'input[aria-label=Status]', value: 'ready' })
    const changed = await diff()
    expect(changed.changed).toBe(true)
    expect(/^-\s*- textbox "Status": idle$/m.test(changed.diff)).toBe(true)
    expect(/^\+\s*- textbox "Status": ready$/m.test(changed.diff)).toBe(true)
    expect(/^[+-].*textbox "(Notes|Synthetic)".*: (?!•{8}$)/m.test(changed.diff)).toBe(false)
    expect(changed.diff.includes('synthetic-replacement')).toBe(false)
    expect(changed.diff.includes('[ref=')).toBe(false)
    expect(changed.additions).toBeGreaterThan(0)
    expect(changed.removals).toBe(changed.additions)

    const sibling = 'same-url-other-tab'
    await commands.browserTabCreate({ page: sibling, url })
    await waitForFixtureDocument(sibling, 3)
    await commands.browserFill({ page: sibling, element: '#notes', value: '••••' })
    const foreignBaseline = await diff(sibling)
    expect(/^\+\s*- textbox "Notes": •{8}$/m.test(foreignBaseline.diff)).toBe(true)

    await writeFile(fixture, initial.replace('•••', '••••'))
    await commands.browserReload({ page })
    await waitForFixtureDocument(page, 4)
    const reloaded = await diff()
    expect(/^\+\s*- textbox "Notes": •{8}$/m.test(reloaded.diff)).toBe(true)
    expect(/^\+\s*- textbox "Notes": •{4}$/m.test(reloaded.diff)).toBe(false)
  } finally {
    await provider.stop()
  }
})

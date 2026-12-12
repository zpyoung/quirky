import { writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Locator } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'
import {
  cleanupGoldenWorktree,
  createGoldenWorktree,
  openGoldenSourceControl
} from './helpers/golden-source-control'
import { waitForSessionReady } from './helpers/store'

const source = [
  '-- proof note',
  'theorem identity (p : Prop) : p → p := by',
  '  intro h',
  '  exact h',
  '#check ∀ (α : Type), α → α',
  '#eval "hello"',
  '/- outer /- inner',
  '-/ still outer',
  'theorem hidden : True := by trivial',
  '-/',
  'def answer : Nat := 42',
  ''
].join('\n')

async function paintedTokens(editor: Locator) {
  return editor.locator('.view-lines:not(.line-delete)').evaluate((lines) =>
    [...lines.querySelectorAll('.view-line')].map((line) => ({
      text: (line.textContent ?? '').replaceAll('\u00a0', ' '),
      tokens: [...line.querySelectorAll('span[class*="mtk"]')].map((token) => ({
        text: (token.textContent ?? '').replaceAll('\u00a0', ' '),
        className: token.className,
        color: getComputedStyle(token).color
      }))
    }))
  )
}

const SAMPLES = {
  keyword: ['theorem identity (p : Prop) : p → p := by', 'theorem'],
  type: ['theorem identity (p : Prop) : p → p := by', 'Prop'],
  unicode: ['#check ∀ (α : Type), α → α', '∀'],
  comment: ['-- proof note', 'proof note'],
  string: ['#eval "hello"', 'hello'],
  hidden: ['theorem hidden : True := by trivial', 'theorem'],
  resumed: ['def answer : Nat := 42', 'def']
} as const

type PaintedToken = { text: string; className: string; color: string }
type PaintedLine = { text: string; tokens: PaintedToken[] }

function leanSyntaxState(lines: PaintedLine[]) {
  const color = (sample: readonly [string, string]) =>
    lines
      .find((line) => line.text === sample[0])
      ?.tokens.find((token) => token.text.includes(sample[1]))?.color
  const colors = {
    keyword: color(SAMPLES.keyword),
    type: color(SAMPLES.type),
    unicode: color(SAMPLES.unicode),
    comment: color(SAMPLES.comment),
    string: color(SAMPLES.string),
    hidden: color(SAMPLES.hidden),
    resumed: color(SAMPLES.resumed)
  }
  const distinctColors = new Set(
    [colors.keyword, colors.type, colors.comment, colors.string].filter(Boolean)
  ).size
  return {
    colors,
    checks: {
      allSampledTokensPainted: Object.values(colors).every(Boolean),
      distinctKeywordTypeCommentStringColors: distinctColors,
      atLeastFourDistinctColors: distinctColors >= 4,
      hiddenEqualsComment: colors.hidden === colors.comment,
      resumedEqualsKeyword: colors.resumed === colors.keyword
    },
    highlighted:
      Object.values(colors).every(Boolean) &&
      distinctColors >= 4 &&
      colors.hidden === colors.comment &&
      colors.resumed === colors.keyword
  }
}

async function expectHighlighted(editor: Locator): Promise<void> {
  try {
    await expect(editor).toBeVisible()
    await expect(editor.locator('.view-lines:not(.line-delete)')).toContainText('-- proof note')
    await expect
      .poll(async () => leanSyntaxState(await paintedTokens(editor)).highlighted, {
        timeout: 25_000
      })
      .toBe(true)
  } catch (error) {
    // Why: a timeout alone cannot tell a wrong editor mode from unpainted Lean tokens.
    try {
      const tokens = await paintedTokens(editor).catch(() => null)
      const activeEditor = await editor
        .page()
        .evaluate(() => {
          const state = window.__store?.getState()
          const activeWorktreeId = state?.activeWorktreeId ?? null
          const activeFileId =
            state?.activeFileId ??
            (activeWorktreeId ? (state?.activeFileIdByWorktree[activeWorktreeId] ?? null) : null)
          const activeFile = state?.openFiles.find((file) => file.id === activeFileId) ?? null
          const probe = window.__monacoEditorE2E
          const probeSnapshot = (() => {
            try {
              return probe?.snapshot() ?? null
            } catch {
              return null
            }
          })()
          return {
            activeWorktreeId,
            activeTabType: state?.activeTabType ?? null,
            activeFileId,
            activeFile: activeFile
              ? {
                  id: activeFile.id,
                  filePath: activeFile.filePath,
                  language: activeFile.language,
                  mode: activeFile.mode
                }
              : null,
            openFiles: (state?.openFiles ?? []).map((file) => ({
              id: file.id,
              filePath: file.filePath,
              language: file.language,
              mode: file.mode
            })),
            probeFilePath: probe?.filePath ?? null,
            probeSnapshot
          }
        })
        .catch(() => null)
      const editorDom = await editor
        .evaluate((element) => ({
          className: element.className,
          attributes: Object.fromEntries(
            [...element.attributes].map((attribute) => [attribute.name, attribute.value])
          )
        }))
        .catch(() => null)
      await test.info().attach('lean-highlight-failure', {
        body: JSON.stringify(
          {
            expectedSyntaxState: {
              sampledTokens: SAMPLES,
              rules: [
                'every sampled token is painted',
                'at least 4 distinct colors across keyword, type, comment and string',
                'hidden token uses the comment color',
                'resumed def token uses the keyword color'
              ]
            },
            actualSyntaxState: tokens ? leanSyntaxState(tokens) : null,
            actualEditorModeAndActiveEditor: activeEditor,
            actualEditorDom: editorDom,
            paintedTokens: tokens
          },
          null,
          2
        ),
        contentType: 'application/json'
      })
    } catch {
      // Best-effort diagnostics must never mask the original failure.
    }
    throw error
  }
}

test('renders lean source and source-control diffs in both themes', async ({
  quirkyPage,
  electronApp,
  testRepoPath,
  registerPostElectronShutdownCleanup
}, testInfo) => {
  const fixture = createGoldenWorktree(testRepoPath, 'lean-highlighting')
  registerPostElectronShutdownCleanup(async () => cleanupGoldenWorktree(testRepoPath, fixture))
  writeFileSync(path.join(fixture.worktreePath, 'Main.lean'), source)
  await waitForSessionReady(quirkyPage)
  await openGoldenSourceControl(quirkyPage, testRepoPath, fixture)
  const identity = await electronApp.evaluate(({ BrowserWindow }) => ({
    cwd: process.cwd(),
    windows: BrowserWindow.getAllWindows().map((window) => ({
      visible: window.isVisible(),
      focused: window.isFocused()
    }))
  }))
  expect(identity.cwd).toBe(process.cwd())
  expect(identity.windows.length).toBeGreaterThan(0)
  expect(identity.windows.every((window) => !window.visible && !window.focused)).toBe(true)
  await testInfo.attach('hidden-instance-identity', {
    body: JSON.stringify(identity, null, 2),
    contentType: 'application/json'
  })

  for (const filename of ['Main.lean']) {
    await quirkyPage.evaluate(() => window.__store?.getState().showRightSidebarFiles())
    await quirkyPage
      .locator('button[data-explorer-draggable="true"]')
      .filter({ has: quirkyPage.getByText(filename, { exact: true }) })
      .click()
    await expect
      .poll(() => quirkyPage.evaluate(() => window.__monacoEditorE2E?.filePath))
      .toBe(path.join(fixture.worktreePath, filename))
    await expect
      .poll(() => quirkyPage.evaluate(() => window.__monacoEditorE2E?.snapshot().valueLength))
      .toBe(source.length)

    for (const theme of ['light', 'dark'] as const) {
      await quirkyPage.evaluate(
        (theme) => window.__store?.getState().updateSettings({ theme }),
        theme
      )
      const editor = quirkyPage
        .locator(theme === 'light' ? '.monaco-editor.vs' : '.monaco-editor.vs-dark')
        .first()
      await expectHighlighted(editor)
      await testInfo.attach(`${filename}-source-${theme}-tokens`, {
        body: JSON.stringify(await paintedTokens(editor), null, 2),
        contentType: 'application/json'
      })
      await quirkyPage.screenshot({ path: testInfo.outputPath(`${filename}-source-${theme}.png`) })
    }

    await quirkyPage.evaluate(() => window.__store?.getState().setRightSidebarTab('source-control'))
    await quirkyPage
      .locator('[data-testid="source-control-entry"]')
      .filter({ hasText: filename })
      .click()
    for (const theme of ['light', 'dark'] as const) {
      await quirkyPage.evaluate(
        (theme) => window.__store?.getState().updateSettings({ theme }),
        theme
      )
      const editor = quirkyPage.locator(
        theme === 'light'
          ? '.modified-in-monaco-diff-editor.vs'
          : '.modified-in-monaco-diff-editor.vs-dark'
      )
      await expectHighlighted(editor)
      await testInfo.attach(`${filename}-diff-${theme}-tokens`, {
        body: JSON.stringify(await paintedTokens(editor), null, 2),
        contentType: 'application/json'
      })
      await quirkyPage.screenshot({ path: testInfo.outputPath(`${filename}-diff-${theme}.png`) })
    }
  }
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused())
    )
  ).toBe(true)
})

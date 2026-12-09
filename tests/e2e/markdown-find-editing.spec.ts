import type { Locator, Page } from '@stablyai/playwright-test'
import path from 'node:path'
import { test, expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { pressShortcut } from './helpers/shortcuts'
import {
  cleanupMarkdownFixture,
  createMarkdownFixture,
  getActiveWorktreeContext,
  openMarkdownFixture,
  waitForRichMarkdownEditor
} from './helpers/markdown-editor-fixture'

const TARGET_TEXT = 'Editing target paragraph keeps the pointer position and viewport.'
const MARKDOWN = [
  '# Find and pointer editing',
  'Needle remains at the beginning.',
  ...Array.from({ length: 100 }, (_, index) =>
    index === 70 ? TARGET_TEXT : `Paragraph ${index} provides room to scroll through the document.`
  ),
  'Needle remains at the end.'
].join('\n\n')
const TABLE_MARKDOWN = MARKDOWN.replace(
  TARGET_TEXT,
  `| Name | Value |\n| --- | --- |\n| Target | ${TARGET_TEXT} |`
)

async function textPoint(paragraph: Locator, offset: number) {
  return paragraph.evaluate((element, offset) => {
    const text = element.firstChild
    if (!(text instanceof Text)) {
      throw new Error('Expected a plain-text paragraph')
    }
    const range = document.createRange()
    range.setStart(text, offset)
    range.collapse(true)
    const bounds = range.getBoundingClientRect()
    return { x: bounds.left, y: bounds.top + bounds.height / 2 }
  }, offset)
}

async function readParagraphSelection(paragraph: Locator) {
  return paragraph.evaluate((element) => {
    const selection = window.getSelection()
    if (!selection?.anchorNode || !selection.focusNode) {
      return null
    }
    if (!element.contains(selection.anchorNode) || !element.contains(selection.focusNode)) {
      return null
    }
    const start = document.createRange()
    start.selectNodeContents(element)
    start.setEnd(selection.anchorNode, selection.anchorOffset)
    const end = document.createRange()
    end.selectNodeContents(element)
    end.setEnd(selection.focusNode, selection.focusOffset)
    return {
      from: Math.min(start.toString().length, end.toString().length),
      to: Math.max(start.toString().length, end.toString().length),
      text: selection.toString()
    }
  })
}

async function centerParagraph(paragraph: Locator): Promise<void> {
  await paragraph.evaluate((element) => element.scrollIntoView({ block: 'center' }))
}

async function pointAtParagraph(page: Page, paragraph: Locator, drag: boolean) {
  const start = await textPoint(paragraph, 8)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  if (drag) {
    const end = await textPoint(paragraph, 24)
    await page.mouse.move(end.x, end.y, { steps: 12 })
  }
  // Tiptap focus commands can schedule a stale-selection scroll for the next frame.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      })
  )
  await page.mouse.up()
  const selection = await readParagraphSelection(paragraph)
  expect(selection).not.toBeNull()
  if (!selection) {
    throw new Error('Pointer selection left the intended paragraph')
  }
  if (drag) {
    expect(selection.text).toBe('target paragraph')
  } else {
    expect(selection.from).toBe(selection.to)
  }
  return selection
}

test.beforeEach(async ({ quirkyPage }) => {
  await waitForSessionReady(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
})

for (const interaction of ['click', 'drag'] as const) {
  test(`keeps Find open while a document ${interaction} edits at the pointer position`, async ({
    quirkyPage,
    registerPostElectronShutdownCleanup
  }, testInfo) => {
    const context = await getActiveWorktreeContext(quirkyPage)
    const filePath = await createMarkdownFixture(
      context,
      '.quirky-e2e-markdown-find-editing',
      `find-${interaction}`,
      testInfo.workerIndex,
      MARKDOWN
    )
    registerPostElectronShutdownCleanup(() => cleanupMarkdownFixture(filePath))
    await openMarkdownFixture(quirkyPage, context, filePath)
    const editor = await waitForRichMarkdownEditor(quirkyPage)
    const paragraph = editor.locator('p').filter({ hasText: 'Editing' })
    const viewport = quirkyPage.locator('.rich-markdown-editor-shell .overflow-auto')
    await editor.locator('p').first().click()
    await pressShortcut(quirkyPage, 'f')
    const search = quirkyPage.getByRole('textbox', { name: 'Find in rich markdown editor' })
    await expect(search).toBeFocused()
    await search.fill('Needle')
    await quirkyPage.getByRole('button', { name: 'Match case', exact: true }).click()
    await quirkyPage.getByRole('button', { name: 'Match whole word', exact: true }).click()
    await expect(quirkyPage.locator('.rich-markdown-search-status')).toHaveText('1/2')
    await centerParagraph(paragraph)
    const originalScroll = await viewport.evaluate((element) => element.scrollTop)
    const selection = await pointAtParagraph(quirkyPage, paragraph, interaction === 'drag')

    // Separate key events allow document updates to expose a caret reset between characters.
    await quirkyPage.keyboard.type('xy', { delay: 100 })
    await quirkyPage.screenshot({ path: testInfo.outputPath('find-document-edit.png') })
    await expect(paragraph).toHaveText(
      `${TARGET_TEXT.slice(0, selection.from)}xy${TARGET_TEXT.slice(selection.to)}`
    )
    await expect(editor.locator('p').first()).toHaveText('Needle remains at the beginning.')
    await expect
      .poll(() => readParagraphSelection(paragraph))
      .toEqual({
        from: selection.from + 2,
        to: selection.from + 2,
        text: ''
      })
    await expect
      .poll(() => viewport.evaluate((element) => element.scrollTop))
      .toBeCloseTo(originalScroll, 0)
    await expect(search).toBeVisible()
    await expect(search).toHaveValue('Needle')
    await expect(
      quirkyPage.getByRole('button', { name: 'Match case', exact: true })
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(
      quirkyPage.getByRole('button', { name: 'Match whole word', exact: true })
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(quirkyPage.locator('.rich-markdown-search-status')).toHaveText('1/2')
  })

  test(`keeps the scrolled table and ${interaction} selection after switching Source to Rich`, async ({
    quirkyPage,
    registerPostElectronShutdownCleanup
  }, testInfo) => {
    const context = await getActiveWorktreeContext(quirkyPage)
    const filePath = await createMarkdownFixture(
      context,
      '.quirky-e2e-markdown-find-editing',
      `source-${interaction}`,
      testInfo.workerIndex,
      TABLE_MARKDOWN
    )
    registerPostElectronShutdownCleanup(() => cleanupMarkdownFixture(filePath))
    await openMarkdownFixture(quirkyPage, context, filePath)
    await waitForRichMarkdownEditor(quirkyPage)
    await quirkyPage.getByRole('radio', { name: 'Source', exact: true }).click()
    await expect(quirkyPage.locator('.monaco-editor')).toBeVisible()
    await quirkyPage.getByRole('radio', { name: 'Rich Editor', exact: true }).click()
    const editor = await waitForRichMarkdownEditor(quirkyPage)
    await expect(editor).not.toBeFocused()
    const paragraph = editor.locator('td p').filter({ hasText: 'Editing' })
    const viewport = quirkyPage.locator('.rich-markdown-editor-shell .overflow-auto')
    await centerParagraph(paragraph)
    const originalScroll = await viewport.evaluate((element) => element.scrollTop)
    const selection = await pointAtParagraph(quirkyPage, paragraph, interaction === 'drag')
    await expect(editor).toBeFocused()
    await expect(paragraph).toHaveText(TARGET_TEXT)
    await expect
      .poll(() => viewport.evaluate((element) => element.scrollTop))
      .toBeCloseTo(originalScroll, 0)
    const tab = quirkyPage
      .locator('[data-tab-id]')
      .filter({ hasText: path.basename(filePath) })
      .last()
    await expect(tab.locator('span.rounded-full')).toHaveCount(0)
    await expect(tab.getByRole('button', { name: 'Close tab' })).toBeVisible()
    await quirkyPage.screenshot({ path: testInfo.outputPath('source-rich-table-selection.png') })
    await quirkyPage.keyboard.type('xy', { delay: 100 })
    await quirkyPage.screenshot({ path: testInfo.outputPath('source-rich-pointer-edit.png') })
    await expect(paragraph).toHaveText(
      `${TARGET_TEXT.slice(0, selection.from)}xy${TARGET_TEXT.slice(selection.to)}`
    )
    await expect
      .poll(() => readParagraphSelection(paragraph))
      .toEqual({
        from: selection.from + 2,
        to: selection.from + 2,
        text: ''
      })
    await expect
      .poll(() => viewport.evaluate((element) => element.scrollTop))
      .toBeCloseTo(originalScroll, 0)
  })
}

for (const returnPath of ['bare', 'removed-replace', 'native', 'escape'] as const) {
  test(`preserves the live viewport on ${returnPath} return from Find`, async ({
    quirkyPage,
    registerPostElectronShutdownCleanup
  }, testInfo) => {
    const context = await getActiveWorktreeContext(quirkyPage)
    const filePath = await createMarkdownFixture(
      context,
      '.quirky-e2e-markdown-find-editing',
      `viewport-${returnPath}`,
      testInfo.workerIndex,
      MARKDOWN
    )
    registerPostElectronShutdownCleanup(() => cleanupMarkdownFixture(filePath))
    await openMarkdownFixture(quirkyPage, context, filePath)
    const editor = await waitForRichMarkdownEditor(quirkyPage)
    const originalText = await editor.textContent()
    await editor.locator('p').first().click()
    await pressShortcut(quirkyPage, 'f')
    const search = quirkyPage.getByRole('textbox', { name: 'Find in rich markdown editor' })
    await search.fill('Needle')
    await expect(quirkyPage.locator('.rich-markdown-search-status')).toHaveText('1/2')
    if (returnPath === 'removed-replace' || returnPath === 'native') {
      await quirkyPage.getByRole('button', { name: 'Toggle replace', exact: true }).click()
      await quirkyPage.getByRole('textbox', { name: 'Replace in rich markdown editor' }).focus()
    }
    await centerParagraph(editor.locator('p').filter({ hasText: 'Editing' }))
    const viewport = quirkyPage.locator('.rich-markdown-editor-shell .overflow-auto')
    const before = await viewport.evaluate((element) => element.scrollTop)
    expect(before).toBeGreaterThan(1000)
    if (returnPath === 'removed-replace' || returnPath === 'native') {
      await quirkyPage.getByRole('button', { name: 'Toggle replace', exact: true }).click()
      await expect(
        quirkyPage.getByRole('textbox', { name: 'Replace in rich markdown editor' })
      ).toHaveCount(0)
    }
    if (returnPath === 'native') {
      await quirkyPage.keyboard.press('Shift+Tab')
      await expect(
        quirkyPage.getByRole('button', { name: 'Toggle replace', exact: true })
      ).toBeFocused()
      await quirkyPage.keyboard.press('Shift+Tab')
    } else if (returnPath === 'escape') {
      await search.press('Escape')
    } else {
      await editor.evaluate((element) => {
        if (!(element instanceof HTMLElement)) {
          throw new Error('Missing rich editor')
        }
        element.focus()
      })
    }
    await expect(editor).toBeFocused()
    // Allow the engine's focus recovery to settle, rather than checking only the focus listener.
    await expect
      .poll(() =>
        viewport.evaluate(async (element) => {
          // ast-grep-ignore: test-no-real-time-wait -- proves the viewport stays put through the engine's 200 ms post-focus selection recovery window, which has no completion signal
          await new Promise((resolve) => setTimeout(resolve, 250))
          return element.scrollTop
        })
      )
      .toBeCloseTo(before, 0)
    await expect(editor).toHaveText(originalText ?? '')
    if (returnPath === 'bare') {
      await search.focus()
      await quirkyPage.getByRole('button', { name: 'Next match', exact: true }).click()
      await expect(quirkyPage.locator('.rich-markdown-search-status')).toHaveText('2/2')
      const zero = await editor.evaluate((element) => {
        if (
          !(element instanceof HTMLElement) ||
          !(element.parentElement?.parentElement instanceof HTMLElement)
        ) {
          throw new Error('Missing rich viewport')
        }
        const viewport = element.closest('.overflow-auto')
        if (!(viewport instanceof HTMLElement)) {
          throw new Error('Missing rich viewport')
        }
        viewport.scrollTo({ top: 0, behavior: 'instant' })
        element.focus()
        return viewport.scrollTop
      })
      expect(zero).toBe(0)
      await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBe(0)
    }
  })
}

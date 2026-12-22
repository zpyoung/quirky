import { randomUUID } from 'node:crypto'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { ensureTerminalVisible, waitForSessionReady } from './helpers/store'
import {
  getTerminalContent,
  sendToTerminal,
  waitForActivePanePtyId,
  waitForActiveTerminalManager,
  waitForTerminalOutput
} from './helpers/terminal'
import { waitForPtyShellEcho } from './terminal-pty-readiness'

type LinkProbe = {
  tabId: string
  col: number
  row: number
}

type TooltipState = {
  display: string
  text: string
  cursor: string
  paneBottom: number
  terminalBottom: number
  paddingY: number
  tooltipTop: number
  tooltipBottom: number
  tooltipHeight: number
}

async function locateUrl(page: Page, url: string): Promise<LinkProbe | null> {
  return page.evaluate((url) => {
    const state = window.__store?.getState()
    const worktreeId = state?.activeWorktreeId
    const tabId =
      state?.activeTabType === 'terminal'
        ? (state.activeTabId ?? null)
        : worktreeId
          ? (state.activeTabIdByWorktree?.[worktreeId] ?? null)
          : null
    const manager = tabId ? window.__paneManagers?.get(tabId) : null
    const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()[0] ?? null
    if (!tabId || !pane) {
      return null
    }

    const buffer = pane.terminal.buffer.active
    for (let row = 0; row < pane.terminal.rows; row += 1) {
      const line = buffer.getLine(buffer.viewportY + row)
      const col = line?.translateToString(true).indexOf(url) ?? -1
      if (col >= 0) {
        return {
          tabId,
          col: col + Math.floor(url.length / 2),
          row
        }
      }
    }
    return null
  }, url)
}

async function moveToLink(page: Page, probe: LinkProbe): Promise<void> {
  const point = await page.evaluate(({ col, row, tabId }) => {
    const manager = window.__paneManagers?.get(tabId)
    const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()[0] ?? null
    const screen = pane?.terminal.element?.querySelector<HTMLElement>('.xterm-screen')
    if (!pane || !screen) {
      throw new Error('xterm-screen element unavailable')
    }
    const cell = pane.terminal.dimensions?.css.cell
    if (!cell?.width || !cell.height) {
      throw new Error('terminal cell dimensions unavailable')
    }
    const rect = screen.getBoundingClientRect()
    return {
      x: rect.left + (col + 0.5) * cell.width,
      y: rect.top + (row + 0.5) * cell.height
    }
  }, probe)
  await page.mouse.move(point.x, point.y)
}

async function readTooltipState(page: Page, tabId: string): Promise<TooltipState> {
  return page.evaluate((tabId) => {
    const manager = window.__paneManagers?.get(tabId)
    const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()[0] ?? null
    const screen = pane?.terminal.element?.querySelector<HTMLElement>('.xterm-screen')
    if (!pane || !screen) {
      throw new Error('terminal pane unavailable')
    }

    const paneRect = pane.container.getBoundingClientRect()
    const terminalRect = pane.terminal.element?.parentElement?.getBoundingClientRect()
    const tooltipRect = pane.linkTooltip.getBoundingClientRect()

    return {
      display: pane.linkTooltip.style.display,
      text: pane.linkTooltip.textContent ?? '',
      cursor: getComputedStyle(screen).cursor,
      paneBottom: paneRect.bottom,
      terminalBottom: terminalRect?.bottom ?? 0,
      // the pane pads its terminal equally above and below; an untitled pane's top margin is it
      paddingY: Number.parseFloat(
        getComputedStyle(pane.terminal.element!.parentElement!).marginTop
      ),
      tooltipTop: tooltipRect.top,
      tooltipBottom: tooltipRect.bottom,
      tooltipHeight: tooltipRect.height
    }
  }, tabId)
}

async function captureProof(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.screenshot({ path: testInfo.outputPath(name), animations: 'disabled' })
}

test.describe('Issue #12656 terminal link tooltip', () => {
  test('clears hover state without permanently shrinking the terminal', async ({
    quirkyPage
  }, testInfo) => {
    await waitForSessionReady(quirkyPage)
    await ensureTerminalVisible(quirkyPage)
    await waitForActiveTerminalManager(quirkyPage)

    const ptyId = await waitForActivePanePtyId(quirkyPage)
    await waitForPtyShellEcho(quirkyPage, ptyId, 15_000)

    const url = `https://example.com/quirky-issue-12656-${randomUUID().slice(0, 8)}`
    await sendToTerminal(
      quirkyPage,
      ptyId,
      `printf 'issue-12656-output-%02d\\n' $(seq 1 64); printf '${url}\\n'\r`
    )
    await waitForTerminalOutput(quirkyPage, url)

    let probe: LinkProbe | null = null
    await expect
      .poll(
        async () => {
          probe = await locateUrl(quirkyPage, url)
          return probe
        },
        { timeout: 5_000, message: 'URL did not become visible in the terminal viewport' }
      )
      .not.toBeNull()
    if (!probe) {
      throw new Error('URL probe disappeared before hover')
    }
    const idle = await readTooltipState(quirkyPage, probe.tabId)
    expect(Math.abs(idle.paneBottom - idle.terminalBottom - idle.paddingY)).toBeLessThanOrEqual(1)
    await expect
      .poll(async () => {
        const currentProbe = await locateUrl(quirkyPage, url)
        if (!currentProbe) {
          return { display: 'none', text: '' }
        }
        probe = currentProbe
        await moveToLink(quirkyPage, currentProbe)
        return readTooltipState(quirkyPage, currentProbe.tabId)
      })
      .toMatchObject({ display: '', text: expect.stringContaining(url) })

    const hovered = await readTooltipState(quirkyPage, probe.tabId)
    expect(hovered.text).toContain(url)
    expect(hovered.tooltipHeight).toBeGreaterThan(0)
    expect(
      Math.abs(hovered.paneBottom - hovered.terminalBottom - hovered.paddingY)
    ).toBeLessThanOrEqual(1)
    expect(Math.abs(hovered.paneBottom - hovered.tooltipBottom)).toBeLessThanOrEqual(1)
    expect(hovered.tooltipTop).toBeLessThan(hovered.terminalBottom)
    await captureProof(quirkyPage, testInfo, 'issue-12656-fixed-hover.png')

    await quirkyPage.evaluate(() => window.dispatchEvent(new Event('blur')))
    await expect
      .poll(() => readTooltipState(quirkyPage, probe.tabId))
      .toMatchObject({ display: 'none', cursor: 'text' })
    const cleared = await readTooltipState(quirkyPage, probe.tabId)
    expect(
      Math.abs(cleared.paneBottom - cleared.terminalBottom - cleared.paddingY)
    ).toBeLessThanOrEqual(1)
    await captureProof(quirkyPage, testInfo, 'issue-12656-fixed-after-blur.png')

    await expect.poll(() => getTerminalContent(quirkyPage)).toContain(url)
  })
})

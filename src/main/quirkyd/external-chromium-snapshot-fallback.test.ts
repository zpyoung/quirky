import { expect, it, vi } from 'vitest'
import { captureExternalChromiumSnapshot } from './external-chromium-snapshot-fallback'

it('returns a full tree after discarding a delta captured during navigation', async () => {
  const before = {
    tabId: 'agent-page',
    url: 'https://example.test/before',
    title: 'Before',
    active: true
  }
  const after = { ...before, url: 'https://example.test/after', title: 'After' }
  let attempt = 0
  const runSteps = vi.fn(async (commands: readonly (readonly string[])[]) => {
    attempt += 1
    const snapshot = commands[1].includes('--full')
      ? { kind: 'full', revision: 3, tree: '- button "After"' }
      : { kind: 'unchanged', revision: 3, baseRevision: 2 }
    return [
      { success: true, result: { tabs: [attempt === 1 ? before : after] } },
      { success: true, result: { snapshot } },
      { success: true, result: { tabs: [after] } }
    ]
  })

  await expect(
    captureExternalChromiumSnapshot({
      session: { runSteps, run: vi.fn(), readTabs: vi.fn() },
      page: { agentPageId: 'agent-page', publicPageId: 'page' },
      params: { delta: true },
      describePageFromTabs: ([tab]) => ({ url: tab.url, title: tab.title }),
      skipDomFallback: false
    })
  ).resolves.toMatchObject({
    url: after.url,
    snapshot: { kind: 'full', revision: 3, tree: '- button "After"' }
  })
})

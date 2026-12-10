import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { runBrowserCookieFixture } from '../../browser-cookie-electron-fixture'

it('runs classic and module workers at their original URLs with real Chromium authority checks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-worker-api-'))
  try {
    const main = join(root, 'fixture.cjs')
    await build({
      entryPoints: [fileURLToPath(new URL('./worker-api-electron-fixture.ts', import.meta.url))],
      outfile: main,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron']
    })
    await build({
      entryPoints: [
        fileURLToPath(new URL('../../../../preload/browser-extension-action.ts', import.meta.url))
      ],
      outfile: join(root, 'action-preload.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron']
    })
    const result = JSON.parse(
      await runBrowserCookieFixture(main, join(root, 'result.json'), { timeoutMs: 20_000 })
    )
    expect(result.defaultHandler).toBe(false)
    for (const [type, tabId] of [
      ['classic', 17],
      ['module', 18]
    ] as const) {
      expect(result[type]).toMatchObject({
        workerInitiators: [`chrome-extension://${result.id}`],
        hidden: true,
        extensionCanReadShim: true,
        allowed: 200,
        documentEvents: 409,
        externalCanReadPublic: true,
        externalCanReadShim: false,
        opaque: { origin: 'null', result: 403, capability: 'undefined' },
        externalCapability: 'undefined',
        ungranted: true,
        openedPanels: [`chrome-extension://${result.id}/regular.html`],
        actionSurface: {
          wrongHost: false,
          wrongPartition: false,
          reuse: false,
          sameSession: true,
          action: {
            title: 'Worker title',
            updated: 'Document title',
            popup: `chrome-extension://${result.id}/regular.html`,
            shell: 'undefined',
            node: 'undefined'
          }
        },
        result: {
          workerUrl: `chrome-extension://${result.id}/scripts/background.js`,
          workerManifestPath: 'scripts/background.js',
          nativePermission: false,
          optionalNotifications: false,
          notifications:
            type === 'classic'
              ? {
                  syncReturn: 'undefined',
                  callback: { args: [], error: 'Desktop notifications are not authorized' },
                  lastErrorCleared: true,
                  nullIdError: 'Desktop notifications are not authorized',
                  level: 'denied',
                  clearMissing: false,
                  all: {}
                }
              : null,
          callback: { nested: [41] },
          promise: { nested: [41] },
          tabs: [{ id: tabId, url: `https://example.test/${type}`, title: type }],
          current: null,
          invalid: 'No tab with id: 999.',
          lastErrorCleared: true,
          actionTitle: 'Manifest title',
          shellPreload: 'undefined',
          commands: [{ name: 'toggle', description: 'Toggle page mode', shortcut: '⌥⇧Period' }],
          returnedId: 'selection',
          command: { name: 'toggle', tab: { id: tabId } },
          sidePanel: { openedWithoutClick: false, delayed: false, opens: 1 },
          click: {
            info: {
              menuItemId: 'selection',
              selectionText: 'selected words',
              wasChecked: false,
              checked: true
            },
            tab: { id: tabId }
          },
          node: 'undefined'
        }
      })
      expect([403, 'refused']).toContain(result[type].externalApi)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 25_000)

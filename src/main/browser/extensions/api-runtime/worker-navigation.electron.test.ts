import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { runBrowserCookieFixture } from '../../browser-cookie-electron-fixture'

it('projects exact-session tabs, frames and management into classic and module workers in hidden Electron', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-worker-api-'))
  try {
    const main = join(root, 'fixture.cjs')
    await build({
      entryPoints: [
        fileURLToPath(new URL('./worker-navigation-electron-fixture.ts', import.meta.url))
      ],
      outfile: main,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron']
    })
    const result = JSON.parse(
      await runBrowserCookieFixture(main, join(root, 'result.json'), { timeoutMs: 20_000 })
    )
    expect(result.defaultHandler).toBe(false)
    expect(result.linearDnrMatch).toBe('css')
    for (const type of ['classic', 'module'] as const) {
      const { tabId, targetId } = result[type]
      expect(result[type]).toMatchObject({
        hidden: true,
        foreignUnchanged: true,
        extensionCanReadShim: true,
        allowed: 200,
        externalCanReadPublic: true,
        externalCanReadShim: false,
        opaque: { origin: 'null', result: 403 },
        result: {
          workerUrl: `chrome-extension://${result.id}/scripts/background.js`,
          workerManifestPath: 'scripts/background.js',
          nativePermission: false,
          callback: { nested: [41] },
          promise: { nested: [41] },
          tabs: [{ id: tabId, url: `${result.webOrigin}/initial`, title: 'Initial' }],
          current: null,
          invalid: 'No tab with id: 999.',
          lastErrorCleared: true,
          shellPreload: 'undefined',
          node: 'undefined',
          operations: {
            muted: true,
            language: 'en',
            fileLanguage: 'Cannot open this URL in a browser tab',
            invalidUpdate: 'Cannot open this URL in a browser tab',
            foreignUpdate: expect.stringMatching(/^No tab with id:/),
            wrongHistory: 'Cannot find an accessible next page in history.'
          },
          management: {
            self: { id: result.id, enabled: true },
            managed: {
              id: targetId,
              name: 'Managed target',
              enabled: true,
              description: 'Managed target description'
            },
            all: [
              { id: targetId, name: 'Managed target', enabled: true, mayDisable: false },
              { id: result.id, enabled: true }
            ],
            disableRefused: 'Change other extensions in Settings → Browser → Extensions',
            alreadyEnabled: true,
            selfDisableRefused: 'An extension cannot enable or disable itself',
            uninstallRefused: 'Unsupported extension API method or invalid arguments'
          }
        }
      })
      const nav = result[type].result.navigation
      expect(nav).toMatchObject({
        main: {
          frameId: 0,
          parentFrameId: -1,
          url: `${result.webOrigin}/initial`,
          documentId: expect.any(String)
        },
        child: {
          frameId: expect.any(Number),
          parentFrameId: 0,
          url: `${result.webOrigin}/child`,
          parentDocumentId: nav.main.documentId
        },
        foreignFrames: null,
        fileFrames: null,
        wrongTab: null,
        staleDocument: null,
        wrongFilterEvents: 0,
        webRequest: {
          tabId,
          type: 'main_frame',
          statusCode: 200,
          url: `${result.webOrigin}/navigate`
        }
      })
      expect(nav.child.frameId).toBeGreaterThan(0)
      expect(nav.childById).toEqual(nav.child)
      expect(nav.childByDocument).toEqual(nav.child)
      expect(nav.started).not.toHaveProperty('documentId')
      for (const event of [nav.started, nav.navigated, nav.domReady, nav.complete]) {
        expect(event).toMatchObject({ tabId, frameId: 0, url: `${result.webOrigin}/navigate` })
      }
      expect(nav.navigated.documentId).not.toBe(nav.main.documentId)
      expect(nav.domReady.documentId).toBe(nav.navigated.documentId)
      expect(nav.complete.documentId).toBe(nav.navigated.documentId)
      expect(nav.reloaded.documentId).not.toBe(nav.navigated.documentId)
      expect(nav.sameUrl).toMatchObject({
        url: `${result.webOrigin}/navigate`,
        documentId: nav.reloaded.documentId
      })
      expect(nav.fragmentUrl).toMatchObject({
        url: `${result.webOrigin}/navigate#fragment`,
        documentId: nav.reloaded.documentId
      })
      expect([403, 'refused']).toContain(result[type].externalApi)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 25_000)

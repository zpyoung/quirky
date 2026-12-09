import { resolve } from 'node:path'
import { build, type Plugin } from 'vite'
import { BROWSER_PASSKEY_REQUEST_PRELOAD_FILE } from '../../src/shared/browser-passkey-request'

type BundledScript = { code: string; moduleIds: string[] }

const SANDBOXED_GUEST_PRELOADS = [
  { entry: 'src/preload/browser-window-close.ts', fileName: 'browser-window-close-preload.js' },
  {
    entry: 'src/preload/browser-passkey-request.ts',
    fileName: BROWSER_PASSKEY_REQUEST_PRELOAD_FILE
  },
  {
    entry: 'src/preload/browser-session-frame.ts',
    fileName: 'browser-session-frame-preload.js'
  },
  {
    entry: 'src/preload/browser-shared-worker-guard.ts',
    fileName: 'browser-shared-worker-guard-preload.js'
  },
  { entry: 'src/preload/browser-offscreen-page.ts', fileName: 'browser-offscreen-page-preload.js' }
] as const

async function bundleGuestPreload(entry: string, fileName: string): Promise<BundledScript> {
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      target: 'es2022',
      lib: {
        entry: resolve(entry),
        formats: ['cjs'],
        fileName: () => fileName
      },
      rollupOptions: { external: ['electron'] }
    }
  })
  for (const output of Array.isArray(result) ? result : [result]) {
    if (!('output' in output)) {
      continue
    }
    for (const chunk of output.output) {
      if (chunk.type === 'chunk' && chunk.isEntry) {
        return { code: chunk.code, moduleIds: chunk.moduleIds }
      }
    }
  }
  throw new Error(`The ${fileName} build produced no script`)
}

/** Independent builds prevent sandboxed guest preloads from acquiring shared main-process chunks. */
export function createSandboxedScriptBundlesPlugin(): Plugin {
  return {
    name: 'quirky-sandboxed-script-bundles',
    async buildStart() {
      const results = await Promise.all(
        SANDBOXED_GUEST_PRELOADS.map((script) =>
          bundleGuestPreload(script.entry, script.fileName).then((bundled) => ({
            fileName: script.fileName,
            bundled
          }))
        )
      )
      for (const { fileName, bundled } of results) {
        for (const id of bundled.moduleIds) {
          this.addWatchFile(id)
        }
        this.emitFile({ type: 'asset', fileName, source: bundled.code })
      }
    }
  }
}

import { isBuiltin } from 'node:module'
import { resolve } from 'node:path'
import { build, type Plugin } from 'vite'
import { BROWSER_PASSKEY_REQUEST_PRELOAD_FILE } from '../../src/shared/browser-passkey-request'
import { SSH_BROWSER_NETWORK_RELAY_FILE } from '../../src/main/browser/ssh-browser-network-relay-protocol'

type BundledScript = { code: string; moduleIds: string[] }

const STANDALONE_SCRIPTS = [
  {
    entry: 'src/main/browser/ssh-browser-network-relay-entry.ts',
    fileName: SSH_BROWSER_NETWORK_RELAY_FILE,
    external: isBuiltin
  },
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
    entry: 'src/preload/browser-extension-action.ts',
    fileName: 'browser-extension-action-preload.js'
  },
  {
    entry: 'src/preload/browser-shared-worker-guard.ts',
    fileName: 'browser-shared-worker-guard-preload.js'
  },
  { entry: 'src/preload/browser-offscreen-page.ts', fileName: 'browser-offscreen-page-preload.js' }
] as const

async function bundleScript(
  entry: string,
  fileName: string,
  external: (specifier: string) => boolean = (specifier) => specifier === 'electron'
): Promise<BundledScript> {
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
      rollupOptions: { external }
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

/** Independent builds keep sandboxed preloads and the SSH relay out of shared main chunks. */
export function createSandboxedScriptBundlesPlugin(): Plugin {
  return {
    name: 'quirky-sandboxed-script-bundles',
    async buildStart() {
      const results = await Promise.all(
        STANDALONE_SCRIPTS.map((script) =>
          bundleScript(
            script.entry,
            script.fileName,
            'external' in script ? script.external : undefined
          ).then((bundled) => ({ fileName: script.fileName, bundled }))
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

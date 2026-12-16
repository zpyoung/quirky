import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { rendererAlias, rendererDefine } from '../../electron.vite.config'
import {
  chatReleaseExternalsPlugin,
  type ChatReleaseExternalsApi
} from '../build-plugins/chat-release-externals'
import { rendererReactOptions } from '../build-plugins/renderer-react-compiler'
import { CHAT_VIEW_CONTRACT_VERSION } from '../../src/renderer/src/components/chat-plugin/chat-view-contract'

// read by build-chat-release.mjs, which drops it before assembling the release
const CHAT_RELEASE_BUILD_INFO_FILE = 'chat-release-build.json'

// must run from the repo root, as the renderer config does: its paths are cwd-relative
const repoRoot = process.cwd()
const stylesheet = resolve(repoRoot, 'config/chat-release/chat-release.css')
const defaultEntry = resolve(repoRoot, 'src/renderer/src/components/chat/chat-view-entry.tsx')
const externals = chatReleaseExternalsPlugin({ repoRoot, stylesheet })

/** Gives the entry the stylesheet import that the chat sources' own CSS imports no longer provide. */
function chatReleaseStylesheetPlugin(): Plugin {
  let entry: string | null = null
  return {
    name: 'quirky-chat-release-stylesheet',
    enforce: 'pre',
    configResolved(config) {
      const libEntry = config.build.lib ? config.build.lib.entry : null
      entry = typeof libEntry === 'string' ? resolve(config.root, libEntry) : null
    },
    transform(code, id) {
      if (entry === null || id !== entry) {
        return null
      }
      return { code: `import ${JSON.stringify(stylesheet)}\n${code}`, map: null }
    }
  }
}

function chatReleaseBuildInfoPlugin(api: ChatReleaseExternalsApi): Plugin {
  return {
    name: 'quirky-chat-release-build-info',
    enforce: 'post',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: CHAT_RELEASE_BUILD_INFO_FILE,
        source: JSON.stringify({ contract: CHAT_VIEW_CONTRACT_VERSION, requires: api.requires() })
      })
    }
  }
}

export default defineConfig({
  root: repoRoot,
  cacheDir: resolve(repoRoot, '.cache/vite/chat-release'),
  publicDir: false,
  // lib mode leaves process.env alone, and the browser has no process
  define: { ...rendererDefine, 'process.env.NODE_ENV': JSON.stringify('production') },
  resolve: { alias: rendererAlias },
  plugins: [
    react(rendererReactOptions()),
    tailwindcss(),
    externals,
    chatReleaseStylesheetPlugin(),
    chatReleaseBuildInfoPlugin(externals.api)
  ],
  build: {
    lib: {
      entry: defaultEntry,
      formats: ['es'],
      fileName: () => 'chat.mjs',
      cssFileName: 'chat'
    },
    target: 'es2020',
    minify: 'oxc',
    sourcemap: false,
    cssCodeSplit: false,
    modulePreload: false,
    copyPublicDir: false,
    emptyOutDir: false,
    reportCompressedSize: false,
    rolldownOptions: { output: { codeSplitting: false } }
  }
})

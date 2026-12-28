import { resolve } from 'node:path'
import { defineMain } from '@storybook/react-vite/node'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { build } from 'esbuild'
import { mergeConfig, type Plugin } from 'vite'
import { markdownParserAliases } from '../build-plugins/markdown-parser-exports'
import { resolveBuildSourceCommit } from '../scripts/build-source-commit.mjs'
import { mobileBundle } from './Mobile/mobile-bundle'

const rendererRoot = resolve('src/renderer/src')
const panelSdkAliases = {
  '@quirky/plugin-sdk/panel': resolve('src/packages/plugin-sdk/panel.js'),
  '@quirky/plugin-sdk/copy-text': resolve('src/packages/plugin-sdk/copy-text.js'),
  '@quirky/plugin-sdk/live-resources': resolve('src/packages/plugin-sdk/live-resources.js'),
  '@quirky/plugin-sdk/resource-follower': resolve('src/packages/plugin-sdk/resource-follower.js'),
  '@quirky/plugin-sdk/resource-views': resolve('src/packages/plugin-sdk/resource-views.js'),
  '@quirky/plugin-sdk/resource-view-composition': resolve(
    'src/packages/plugin-sdk/resource-view-composition.js'
  )
}

// The sandbox accepts inline scripts only. Bundle the panel's imports, not the host or worker.
const pluginRoot = `${resolve('plugins')}/`
const panelScript: Plugin = {
  name: 'quirky-panel-script',
  enforce: 'pre',
  async load(id) {
    if (!id.startsWith(pluginRoot) || !/\.(?:js|ts)\?inline$/.test(id)) {
      return
    }
    const bundle = await build({
      entryPoints: [id.slice(0, -'?inline'.length)],
      alias: panelSdkAliases,
      bundle: true,
      format: 'iife',
      platform: 'browser',
      write: false,
      metafile: true
    })
    for (const input of Object.keys(bundle.metafile.inputs)) {
      this.addWatchFile(resolve(input))
    }
    return `export default ${JSON.stringify(bundle.outputFiles[0].text)}`
  }
}

export default defineMain({
  framework: '@storybook/react-vite',
  stories: ['./**/*.stories.tsx'],
  addons: [
    '@storybook/addon-docs',
    '@storybook/addon-a11y',
    '@storybook/addon-vitest',
    'storybook-addon-pseudo-states',
    ...(process.env.STORYBOOK_CHROMATIC === '1' ? ['@chromatic-com/storybook'] : []),
    {
      // Review threads stay on the local dev server, out of published Storybooks.
      name: 'storybook-addon-colab',
      options: { publishCollections: false, collectionDir: process.env.STORYBOOK_COLAB_DIR }
    }
  ],
  typescript: { reactDocgen: false, docgenSpecifier: 'typescript-api' },
  viteFinal(config) {
    return mergeConfig(config, {
      plugins: [react(), tailwindcss(), panelScript, mobileBundle()],
      define: { QUIRKY_BUILD_COMMIT: JSON.stringify(resolveBuildSourceCommit()) },
      optimizeDeps: {
        // These packages and subpaths were first discovered while rendering the
        // catalog, invalidating served chunks and reloading active previews.
        // Prebundle them at startup in both Storybook and addon-vitest.
        include: [
          '@codemirror/commands',
          '@codemirror/lang-markdown',
          '@codemirror/language',
          '@codemirror/state',
          '@codemirror/view',
          '@floating-ui/dom',
          '@lezer/highlight',
          '@monaco-editor/react',
          '@streamdown/code',
          '@streamdown/math',
          '@tanstack/react-virtual',
          '@xterm/addon-image',
          '@xterm/addon-ligatures',
          '@xterm/addon-search',
          '@xterm/addon-serialize',
          '@xterm/addon-unicode11',
          '@xterm/addon-web-links',
          '@xterm/addon-webgl',
          '@xterm/xterm',
          'class-variance-authority',
          'clsx',
          'cmdk',
          'dompurify',
          'html-to-image',
          'i18next',
          'katex',
          'lucide-react',
          'mermaid',
          'monaco-editor',
          'monaco-editor/esm/vs/base/common/async.js',
          'monaco-editor/esm/vs/basic-languages/cpp/cpp.js',
          'monaco-editor/esm/vs/basic-languages/markdown/markdown.js',
          'monaco-editor/esm/vs/basic-languages/swift/swift.js',
          'monaco-editor/esm/vs/editor/browser/controller/editContext/clipboardUtils.js',
          'monaco-editor/esm/vs/editor/contrib/clipboard/browser/clipboard.js',
          'monaco-editor/esm/vs/editor/contrib/gotoSymbol/browser/peek/referencesWidget.js',
          'pdfjs-dist/web/pdf_viewer.mjs',
          'pele/lazy',
          'radix-ui/collapsible',
          'radix-ui/context-menu',
          'radix-ui/dialog',
          'radix-ui/dropdown-menu',
          'radix-ui/hover-card',
          'radix-ui/label',
          'radix-ui/popover',
          'radix-ui/progress',
          'radix-ui/scroll-area',
          'radix-ui/select',
          'radix-ui/separator',
          'radix-ui/slider',
          'radix-ui/slot',
          'radix-ui/switch',
          'radix-ui/tabs',
          'radix-ui/toggle',
          'radix-ui/toggle-group',
          'radix-ui/tooltip',
          'react-colorful',
          'react-dom/server',
          'react-i18next',
          'react-markdown',
          'react-native',
          'rehype-raw',
          'rehype-sanitize',
          'remark-breaks',
          'remark-gemoji',
          'remark-gfm',
          'remark-parse',
          'remend',
          'shiki',
          'shiki/langs/cmake.mjs',
          'shiki/langs/groovy.mjs',
          'shiki/langs/lean.mjs',
          'shiki/langs/zig.mjs',
          'streamdown',
          'tailwind-merge',
          'tldts',
          'unified',
          'unist-util-visit',
          'zod'
        ]
      },
      resolve: {
        dedupe: ['react', 'react-dom'],
        alias: {
          'react-native': resolve('mobile/node_modules/react-native-web'),
          'lucide-react-native': resolve('node_modules/lucide-react'),
          ...markdownParserAliases,
          ...panelSdkAliases,
          '@renderer': rendererRoot,
          '@': rendererRoot,
          '@quirky/plugin-sdk/chat-view': resolve(
            rendererRoot,
            'components/chat-view-kit/chat-view-kit.ts'
          ),
          '@quirky/plugin-sdk/panel.css': resolve('src/packages/plugin-sdk/panel.css')
        }
      }
    })
  }
})

import { resolve } from 'node:path'
import { defineMain } from '@storybook/react-vite/node'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { build } from 'esbuild'
import { mergeConfig, type Plugin } from 'vite'

// The sandbox accepts inline scripts only. Bundle the panel's imports, not the host or worker.
const pluginRoot = `${resolve('plugins')}/`
const panelScript: Plugin = {
  name: 'quirky-panel-script',
  enforce: 'pre',
  async load(id) {
    if (!id.startsWith(pluginRoot) || !id.endsWith('.js?inline')) {
      return
    }
    const bundle = await build({
      entryPoints: [id.slice(0, -'?inline'.length)],
      alias: { '@quirky/plugin-sdk/panel': resolve('src/packages/plugin-sdk/panel.js') },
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
      plugins: [react(), tailwindcss(), panelScript],
      // Late discovery while Storybook preloads other stories reloads the active iframe.
      optimizeDeps: {
        include: [
          'class-variance-authority',
          'clsx',
          'i18next',
          'lucide-react',
          'radix-ui/dialog',
          'radix-ui/dropdown-menu',
          'radix-ui/label',
          'radix-ui/select',
          'radix-ui/slot',
          'radix-ui/tooltip',
          'react-i18next',
          'tailwind-merge',
          'zod'
        ]
      },
      resolve: {
        alias: {
          '@': resolve('src/renderer/src'),
          '@quirky/plugin-sdk/panel.css': resolve('src/packages/plugin-sdk/panel.css')
        }
      }
    })
  }
})

import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const galleryDir = import.meta.dirname
const repoRoot = resolve(galleryDir, '../..')
const rendererSrc = resolve(repoRoot, 'src/renderer/src')
const reactNativeWeb = resolve(repoRoot, 'mobile/node_modules/react-native-web')

export default defineConfig({
  root: galleryDir,
  cacheDir: resolve(repoRoot, '.cache/vite/ui-gallery'),
  base: '/',
  plugins: [react(), tailwindcss()],
  define: {
    QUIRKY_FEATURE_WALL_ENABLED: 'false',
    QUIRKY_BUILD_COMMIT: JSON.stringify('ui-gallery')
  },
  resolve: {
    alias: [
      { find: /^react-native$/, replacement: reactNativeWeb },
      { find: /^react-native-web$/, replacement: reactNativeWeb },
      {
        find: /^lucide-react-native$/,
        replacement: resolve(repoRoot, 'node_modules/lucide-react')
      },
      { find: '@renderer', replacement: rendererSrc },
      { find: '@', replacement: rendererSrc }
    ],
    dedupe: ['react', 'react-dom']
  },
  build: {
    outDir: resolve(repoRoot, 'out/ui-gallery'),
    emptyOutDir: true,
    reportCompressedSize: false
  },
  server: {
    fs: {
      allow: [repoRoot]
    }
  }
})

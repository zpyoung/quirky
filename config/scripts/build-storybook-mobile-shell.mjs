// Storybook's standalone RN Web frame never enters the packaged mobile route tree.
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import {
  MOBILE_WEB_APP_NATIVE_PARITY_STYLE,
  MOBILE_WEB_APP_ROOT_RESET,
  mobileWebAppBuildOptions
} from './build-mobile-web-app-bundle.mjs'

const outDir = process.argv[2]
if (!outDir) {
  throw new Error('Usage: node config/scripts/build-storybook-mobile-shell.mjs OUTPUT_DIR')
}

const mobileDir = fileURLToPath(new URL('../../mobile/', import.meta.url))
const options = mobileWebAppBuildOptions([])
const { outputFiles } = await build({
  ...options,
  entryPoints: [join(mobileDir, 'storybook/index.tsx')],
  publicPath: './',
  plugins: [
    ...options.plugins,
    {
      name: 'storybook-recovery-navigation',
      setup(build) {
        const protocolBlock = join(mobileDir, 'src/components/ProtocolBlockScreen.tsx')
        const unavailable = join(mobileDir, 'src/mobile-web-shell/PageRouteUnavailableScreen.tsx')
        const path = join(mobileDir, 'storybook/shell-route-handoff.ts')
        build.onResolve({ filter: /^\.\.\/navigation\/route-handoff$/ }, ({ importer }) => {
          if (importer === protocolBlock || importer === unavailable) {
            return { path }
          }
        })
      }
    }
  ]
})
const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Quirky mobile shell</title>
  ${MOBILE_WEB_APP_ROOT_RESET}
  ${MOBILE_WEB_APP_NATIVE_PARITY_STYLE}
  <style>body{margin:0}</style>
  ${outputFiles.some(({ path }) => basename(path) === 'entry.css') ? '<link rel="stylesheet" href="./entry.css">' : ''}
</head>
<body>
  <div id="root"></div>
  <script type="module" src="./entry.js"></script>
</body>
</html>`

await mkdir(outDir, { recursive: true })
await Promise.all([
  writeFile(join(outDir, 'index.html'), html),
  ...outputFiles.map(({ path, contents }) => writeFile(join(outDir, basename(path)), contents))
])

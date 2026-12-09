// Temporary (port-voice): prints the scripts esbuild emits for every prefix of the sorted route list,
// which is what MOBILE_WEB_APP_BUNDLE_SCRIPT_SWEEP records. Removed before merge.
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import * as esbuild from 'esbuild'
import { mobileWebAppBuildOptions } from './build-mobile-web-app-bundle.mjs'
import { collectMobileWebAppRoutes } from './mobile-web-app-route-manifest.mjs'

const appDir = join(fileURLToPath(new URL('../..', import.meta.url)), 'mobile', 'app')
const routes = await collectMobileWebAppRoutes(appDir)
const rows = []
for (let n = 1; n <= routes.length; n += 1) {
  const result = await esbuild.build(mobileWebAppBuildOptions(routes.slice(0, n)))
  const scripts = result.outputFiles.filter((file) => file.path.endsWith('.js')).length
  rows.push([routes[n - 1].key, scripts])
  console.log(`[chunk-sweep] ${String(n)} ${routes[n - 1].key} ${String(scripts)}`)
}
console.log(`[chunk-sweep] JSON ${JSON.stringify(rows)}`)

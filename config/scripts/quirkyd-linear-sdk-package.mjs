import { build } from 'esbuild'
import { join } from 'node:path'
import { QUIRKYD_SERVER_BUILD_TARGET } from './quirkyd-entry-build.mjs'
import { QUIRKYD_LINEAR_SDK_ENTRY } from '../../src/shared/quirkyd-artifacts.ts'

/**
 * @linear/sdk as one CommonJS file where quirkyd's lazy `require('@linear/sdk')` resolves it.
 * Why bundled rather than copied: the package ships hashed chunk names that change every release.
 */
export async function stageQuirkydLinearSdk(root, outputDir) {
  await build({
    stdin: {
      contents: "module.exports = require('@linear/sdk')",
      resolveDir: root,
      sourcefile: 'quirkyd-linear-sdk-entry.js'
    },
    bundle: true,
    platform: 'node',
    target: QUIRKYD_SERVER_BUILD_TARGET,
    format: 'cjs',
    outfile: join(outputDir, QUIRKYD_LINEAR_SDK_ENTRY),
    minify: true,
    sourcemap: false,
    logLevel: 'error'
  })
}

import { fileURLToPath } from 'node:url'
import { resolveTsrsLauncher } from '../../config/scripts/tsrs-typecheck-compiler.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))

export function resolveMobileTypecheckCompiler() {
  const { launcher, version } = resolveTsrsLauncher(root)
  return { program: process.execPath, args: [launcher, '--noEmit'], version }
}

import { runProcessSync } from '@quirky/process-host'
import { constants } from 'node:os'
import { withLocalCheckLock } from '../../config/scripts/local-check-lock.mjs'
import { resolveMobileTypecheckCompiler } from './mobile-typecheck-compiler.mjs'

function typecheck() {
  const compiler = resolveMobileTypecheckCompiler()
  console.log(`Typecheck compiler: tsrs ${compiler.version}`)
  const { code, signal } = runProcessSync({
    program: compiler.program,
    args: [...compiler.args, '--incremental', 'false', ...process.argv.slice(2)],
    stdio: 'inherit',
    timeoutMs: null
  })
  return code ?? (signal ? 128 + constants.signals[signal] : 1)
}

await withLocalCheckLock(typecheck, { entrypoint: true })

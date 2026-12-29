const localChecks = '.github/workflows/local-checks.yml'
const compilerBenchmark = 'config/scripts/benchmark-preflight-compilers.mjs'
const cliContracts = [
  'config/scripts/check-explicit-files.node-test.mjs',
  'config/scripts/check-explicit-files.mjs',
  'config/scripts/check-changed-code-quality.test.mjs',
  'config/scripts/check-e2e-typecheck-ratchet.test.mjs',
  'config/scripts/oxc-cli-invocation.test.mjs',
  'config/scripts/run-typecheck-projects-in-parallel.test.mjs',
  'config/scripts/run-e2e-typecheck.test.mjs',
  'config/scripts/run-typecheck-bun-queue.test.mjs',
  'config/scripts/typecheck-project-coverage.test.mjs',
  'tests/e2e/helpers/electron-home-isolation.unit.test.ts'
]
const lockContracts = [
  'config/scripts/local-check-lock.node-test.mjs',
  'config/scripts/local-check-lock.mjs'
]
const cliInputs =
  /^(?:config\/scripts\/(?:check-explicit-files|check-changed|run-typecheck-(?:projects-in-parallel|bun-queue)|typecheck-project-coverage|run-e2e-typecheck)|config\/scripts\/(?:oxlint-cli-invocation|run-oxlint|tsrs-typecheck-compiler)\.mjs$|tests\/e2e\/(?:electron-window-events\.d\.ts$|helpers\/electron-home-isolation))/
const mobileInputs =
  /^(?:mobile\/(?:app|src|modules|packages|scripts|local-modules|patches|fastlane|ios|android|\.bundle)\/|mobile\/[^/]+\.(?:json|ya?ml|[cm]?[jt]s)$|mobile\/(?:Gemfile(?:\.lock)?|\.ruby-version)$|\.github\/workflows\/mobile(?:-ios-release)?\.yml$|\.github\/actions\/(?:install-mobile-dependencies|build-mobile-web-bundle)\/|config\/mobile-ci\.vitest\.config\.mjs$|config\/scripts\/(?:mobile-.*|run-mobile-ci-tests|(?:build|verify)-mobile-web-app-bundle)\.mjs$)/
const recordings = /^(?:mobile|src\/shared|tests)\/.*(?:rpc-(?:foundation|record)|goldens?\/)/i
const mobileProtocol =
  /^(?:src\/shared\/(?:rpc-contract\/|(?:protocol-version|runtime-rpc)\.[cm]?[jt]s$)|src\/main\/(?:agent-launch\/|runtime\/(?:rpc\/|runtime-rpc[./]|device-registry\.ts$|quirky-runtime\.ts$|agent-session-)|native-chat\/agent-session-wire\/))/
const suite = /\.(?:test|spec)\.[cm]?[jt]sx?$/
const compilerImplementation =
  /^config\/scripts\/(?:tsrs-typecheck-compiler|run-typecheck-bun-queue|pinned-bun-executable)\.mjs$/
const compilerCommand =
  /\b(?:resolveProjectCompiler|resolveTsrsTypecheckCommand|BUN_TYPESCRIPT_VERSION|GOMAXPROCS|GOMEMLIMIT|QUIRKY_BENCHMARK_BUN|supportsTsrs|process\.execPath|bun check)\b|['"`]--(?:compiler|threads|noEmit|no-pretty|pretty|listFilesOnly|all)\b|['"](?:check|tsrs|bun)['"]|compiler:\s*['"]/

function readsChangedInput(roots, changed, imports) {
  const visited = new Set(roots)
  let paths = roots
  while (paths.length) {
    const next = []
    for (const file of imports(paths)) {
      if (changed.has(file)) {
        return true
      }
      if (!visited.has(file)) {
        visited.add(file)
        next.push(file)
      }
    }
    paths = next
  }
  return false
}

export function toolScope({ files, lines, runtime, native, tooling, imports }) {
  const changed = new Set(files)
  const compiler = files.some((file) => {
    const diff = lines.get(file) ?? ''
    if (compilerImplementation.test(file) || file === 'config/.bun-version') {
      return true
    }
    if (file === 'package.json' || file === 'pnpm-lock.yaml') {
      return (
        /^\s*['"]?(?:typescript(?:-api|-go)?|tsrs|@typescript\/(?:native-preview|typescript)(?:-[\w-]+)?)(?:['"]?:|@)/m.test(
          diff
        ) ||
        (file === 'package.json' && /"typecheck(?::ci)?"\s*:/.test(diff))
      )
    }
    return (
      (file === compilerBenchmark ||
        file === 'config/scripts/run-typecheck-projects-in-parallel.mjs') &&
      compilerCommand.test(diff)
    )
  })
  return {
    mobile:
      Boolean(runtime || native || tooling) ||
      files.some(
        (file) =>
          mobileInputs.test(file) ||
          recordings.test(file) ||
          (mobileProtocol.test(file) && !suite.test(file))
      ),
    cli:
      Boolean(tooling) ||
      changed.has(localChecks) ||
      files.some((file) => cliInputs.test(file)) ||
      cliContracts.some((file) => changed.has(file)) ||
      readsChangedInput(cliContracts, changed, imports),
    lock:
      changed.has(localChecks) ||
      files.some((file) => file.startsWith('config/scripts/local-check-lock')) ||
      readsChangedInput(lockContracts, changed, imports),
    compiler
  }
}

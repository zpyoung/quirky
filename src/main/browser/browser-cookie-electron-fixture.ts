import { runProcess } from '@quirky/process-host'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { build } from 'esbuild'
import { resolveElectronProbeLaunch } from './electron-probe-display-launch'

const registryPolicyEffects: Record<string, string> = {
  './browser-session-partition-policies': `
    export async function installBrowserSessionPartitionPolicies() {}
    export function forgetBrowserSessionPartitionConfiguration() {}
    export function retireBrowserSessionUserAgentPolicy() {}
  `,
  './browser-session-route-policies': `
    export async function installBrowserRoutePartitionPolicies() {}
    export function clearBrowserRoutePartitionPolicies() {}
  `,
  '../network/proxy-settings': 'export async function retireProxySessionApplication() {}',
  './browser-session-proxy': 'export function invalidateBrowserSessionProxyApplication() {}',
  './browser-session-profile-retirement':
    'export async function retireFailedBrowserSessionProfile() {}',
  './browser-webauthn-account-picker':
    'export function cancelBrowserWebAuthnAccountRequestsForSession() {}',
  './browser-identity-mode-store':
    'export async function markBrowserIdentityMigrationNoticePending() {}',
  './browser-site-permission-store': 'export function forgetBrowserSitePermissions() {}',
  './browser-site-display-store': 'export function forgetBrowserSiteDisplay() {}'
}

export async function buildBrowserCookieFixture(
  outfile: string,
  entrySource?: string
): Promise<void> {
  const root = process.cwd()
  await build({
    ...(entrySource === undefined
      ? { entryPoints: [join(root, 'src/main/browser/browser-cookie-import.ts')] }
      : { stdin: { contents: entrySource, resolveDir: root, loader: 'ts' as const } }),
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    // Isolate the import admission gate from the test machine's login keychain.
    banner: {
      js: `
      globalThis[Symbol.for('quirky.host.secretStore')] = {
        isEncryptionAvailable: () => true,
        describeProtectionGap: () => null,
        encryptString: (text) => Buffer.from(text),
        decryptString: (bytes) => bytes.toString()
      }
    `
    },
    plugins: [
      {
        name: 'isolate-registry-policy-effects',
        setup(builder) {
          // Exercise real cookie mutation, persistence and replay, without starting desktop policy services.
          builder.onResolve({ filter: /^\./ }, ({ path, importer }) =>
            importer.endsWith('/browser-session-registry.ts') &&
            Object.hasOwn(registryPolicyEffects, path)
              ? { path, namespace: 'registry-policy-effects' }
              : undefined
          )
          builder.onLoad({ filter: /.*/, namespace: 'registry-policy-effects' }, ({ path }) => ({
            contents: registryPolicyEffects[path]
          }))
        }
      }
    ]
  })
}

export async function runBrowserCookieFixture(
  mainPath: string,
  resultPath: string,
  {
    timeoutMs,
    extraArgs = [],
    retryBeforeReady = false
  }: { timeoutMs: number; extraArgs?: readonly string[]; retryBeforeReady?: boolean }
): Promise<string> {
  const electronBinary: unknown = createRequire(import.meta.url)('electron')
  if (typeof electronBinary !== 'string') {
    throw new Error('Electron binary path unavailable')
  }
  const root = dirname(mainPath)
  const home = join(root, 'home')
  mkdirSync(home, { recursive: true })
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...inherited } = process.env
  for (let attempt = 0; ; attempt += 1) {
    const userData = join(root, attempt === 0 ? 'profile' : 'profile-retry')
    mkdirSync(userData, { recursive: true })
    const { executable, args } = resolveElectronProbeLaunch({
      electronBinary,
      electronArgs: [
        mainPath,
        `--user-data-dir=${userData}`,
        '--password-store=basic',
        '--use-mock-keychain',
        '--disable-gpu',
        ...extraArgs
      ],
      platform: process.platform,
      display: inherited.DISPLAY
    })
    const run = await runProcess(
      {
        program: executable,
        args,
        env: {
          ...inherited,
          HOME: home,
          XDG_CONFIG_HOME: join(home, 'config'),
          XDG_DATA_HOME: join(home, 'data'),
          XDG_CACHE_HOME: join(home, 'cache'),
          XDG_STATE_HOME: join(home, 'state'),
          CLAUDE_CONFIG_DIR: join(home, 'claude'),
          CODEX_HOME: join(home, 'codex'),
          QUIRKY_BACKGROUND_LAUNCH: '1',
          QUIRKY_E2E_USER_DATA_DIR: userData,
          QUIRKY_E2E_HOME_DIR: home,
          QUIRKY_DISABLE_MACOS_LOGIN_SHELL: '1'
        },
        timeoutMs,
        // Killing only xvfb-run leaves its Electron and Xvfb children alive on the shard.
        terminationBarrier: true,
        maxOutputBytes: 64 * 1024
      },
      'tail'
    )
    const result = existsSync(resultPath) ? readFileSync(resultPath, 'utf8') : null
    // Only retry a recorded pre-ready watchdog timeout; never retry a cookie failure.
    if (
      retryBeforeReady &&
      attempt === 0 &&
      result === JSON.stringify({ step: 'timed out after starting' })
    ) {
      rmSync(resultPath)
      continue
    }
    if (run.timedOut || run.code !== 0 || result === null) {
      const status = run.timedOut ? 'timed out' : `exited with ${run.code ?? run.signal}`
      throw new Error(
        `Electron cookie fixture ${status}\n${result ?? 'no result'}\n${run.stdout}\n${run.stderr}`
      )
    }
    return result
  }
}

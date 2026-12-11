import { runProcess } from '@quirky/process-host'
import { build } from 'esbuild'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { createElectronHomeIsolation } from '../helpers/electron-home-isolation'
import { getElectronIsolatedKeychainArgs } from '../helpers/electron-launch-args'

async function run(): Promise<void> {
  const { GITHUB_ACTIONS, RUNNER_ENVIRONMENT, RUNNER_TEMP } = process.env
  if (
    process.platform !== 'darwin' ||
    GITHUB_ACTIONS !== 'true' ||
    RUNNER_ENVIRONMENT !== 'github-hosted' ||
    !RUNNER_TEMP
  ) {
    throw new Error('The native profile storage probe requires GitHub-hosted macOS')
  }
  const root = realpathSync(mkdtempSync(join(RUNNER_TEMP, 'quirky-native-profile-')))
  try {
    const requireFromRepo = createRequire(resolve('package.json'))
    const electron: unknown = requireFromRepo('electron')
    if (typeof electron !== 'string') {
      throw new Error('The pinned Electron executable is unavailable')
    }
    await build({
      entryPoints: {
        'profile-probe': 'tests/e2e/fixtures/profile-state-safe-storage-macos.ts',
        'profile-writer': 'src/main/persistence/profile-state/profile-state-writer-worker-entry.ts',
        'profile-backup': 'src/main/persistence/profile-state/profile-state-backup-worker-entry.ts'
      },
      outdir: root,
      outExtension: { '.js': '.cjs' },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron', 'node-pty', '@parcel/watcher', 'fsevents', 'cpu-features']
    })
    const { env, isolatedHome } = createElectronHomeIsolation({
      inheritedEnv: { PATH: process.env.PATH },
      launchEnv: {
        QUIRKY_BACKGROUND_LAUNCH: '1',
        NODE_PATH: resolve('node_modules'),
        TMPDIR: root
      },
      extraEnv: {},
      userDataDir: root
    })
    // Chromium resolves macOS home through Foundation, which does not use HOME.
    const childEnv = { ...env, CFFIXED_USER_HOME: isolatedHome }
    for (const phase of ['seed', 'refuse-write', 'refuse-restart', 'recover']) {
      const result = await runProcess({
        program: electron,
        args: [
          ...getElectronIsolatedKeychainArgs(),
          '--disable-background-networking',
          '--disable-component-update',
          '--host-resolver-rules=MAP * ~NOTFOUND',
          '--proxy-server=http://127.0.0.1:1',
          `--user-data-dir=${root}`,
          ...(phase.startsWith('refuse') ? ['--disable-features=UseKeychainKeyProvider'] : []),
          join(root, 'profile-probe.cjs'),
          phase
        ],
        env: childEnv,
        timeoutMs: 30_000
      })
      if (result.timedOut || result.code !== 0) {
        // Never forward raw Electron output or persistence failures from a storage probe.
        const diagnostic = result.stderr.match(/^PROFILE_PROBE_FAILURE ([a-z-]+)$/m)?.[1]
        throw new Error(
          `${phase}: ${diagnostic ?? (result.timedOut ? 'timed out' : 'launch failed')}`
        )
      }
      if (result.stdout.trim() !== `PROFILE_PROBE_OK ${phase}`) {
        throw new Error(`${phase}: completion receipt missing`)
      }
      console.log(`Isolated Electron profile probe passed: ${phase}`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

void run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Profile storage probe failed')
  process.exitCode = 1
})

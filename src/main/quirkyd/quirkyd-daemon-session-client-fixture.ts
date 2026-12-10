// Test fixture: a terminal client that talks to a profile's terminal daemon directly, the way a
// paired client's terminal does, so a test can prove a session outlives a serve-host switch.
import { build } from 'esbuild'
import { runProcess } from '@quirky/process-host'
import { join } from 'node:path'

export type DaemonSessionClientResult = { pid: number; isReattach: boolean; output: boolean }

export async function runDaemonSessionClient(options: {
  executable: string
  client: string
  op: 'create' | 'attach'
  userData: string
  ownerPid: number
  sessionId: string
  marker: string
  cwd: string
  env: NodeJS.ProcessEnv
}): Promise<DaemonSessionClientResult> {
  const result = await runProcess({
    program: options.executable,
    args: [
      options.client,
      options.op,
      join(options.userData, 'daemon'),
      options.sessionId,
      options.marker,
      options.cwd,
      String(options.ownerPid)
    ],
    env: options.env,
    timeoutMs: 30_000
  })
  if (result.code !== 0) {
    throw new Error(`Daemon session client exited with ${result.code}: ${result.stderr}`)
  }
  return JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '')
}

/** Bundles the client; run it as `create|attach <daemonDir> <sessionId> <marker> <cwd> <daemonPid>`. */
export async function buildDaemonSessionClient(outfile: string): Promise<void> {
  await build({
    stdin: {
      contents: `
        import { DaemonPtyAdapter } from './src/main/daemon/daemon-pty-adapter'
        import { daemonEndpointProtocol, listDaemonEndpoints } from './src/main/daemon/daemon-endpoint-generation'
        import { readDaemonPidRecord } from './src/main/daemon/daemon-endpoint-incarnation'
        import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './src/main/daemon/daemon-spawner'
        import { setAppEnvironment } from './src/shared/app-environment'
        const [op, runtimeDir, sessionId, marker, cwd, expectedPid] = process.argv.slice(2)
        setAppEnvironment({
          getPath: () => cwd, getAppPath: () => cwd, getVersion: () => 'test', isPackaged: () => true,
          onWillQuit() {}, exit: code => process.exit(code), getAppMetrics: () => []
        })
        ;(async () => {
          const endpoints = await listDaemonEndpoints(runtimeDir)
          const generation = endpoints.find(id =>
            readDaemonPidRecord(getDaemonPidPath(runtimeDir, id))?.pid === Number(expectedPid)
          )
          if (generation === undefined) throw new Error('No daemon endpoint for PID ' + expectedPid)
          const adapter = new DaemonPtyAdapter({
            socketPath: getDaemonSocketPath(runtimeDir, generation),
            tokenPath: getDaemonTokenPath(runtimeDir, generation),
            pidPath: getDaemonPidPath(runtimeDir, generation),
            protocolVersion: daemonEndpointProtocol(generation),
            profileScope: runtimeDir, runtimeDir
          })
          let output = ''
          adapter.onData(event => { if (event.id === sessionId) output += event.data })
          const deadline = setTimeout(() => { console.error('timed out; output: ' + output); process.exit(98) }, 20_000)
          const win32 = process.platform === 'win32'
          const spawned = await adapter.spawn(op === 'create'
            ? { sessionId, cols: 80, rows: 24, cwd, shellOverride: win32 ? 'cmd.exe' : '/bin/sh' }
            : { sessionId, cols: 80, rows: 24, attachOnly: true })
          // Both shells echo what is typed, so the typed form must not already read as the marker.
          const typed = win32 ? 'echo QUIRKY_^SERVE_' + marker : "printf 'QUIRKY_SERVE_%s\\\\n' " + marker
          adapter.write(spawned.id, typed + "\\r")
          while (!output.includes('QUIRKY_SERVE_' + marker)) await new Promise(r => setTimeout(r, 50))
          clearTimeout(deadline)
          await adapter.disconnectOnly()
          console.log(JSON.stringify({ pid: spawned.pid, isReattach: spawned.isReattach === true, output: true }))
          process.exit(0)
        })().catch(error => { console.error(error); process.exit(1) })
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    external: ['electron', 'node-pty', '@parcel/watcher', '*.node'],
    outfile,
    logLevel: 'silent'
  })
}

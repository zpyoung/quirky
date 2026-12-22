import { runProcess } from '@quirky/process-host'
import {
  BUN_STANDALONE_INTERPRETER_ARGS,
  isBunCompiledExecutable
} from '../../shared/bun-compiled-executable'
import { resolveContainedPluginArtifact } from './plugin-artifact-validation'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { buildPluginWorkerEnv } from './plugin-worker-env'
import type { PluginWorkerLogSink } from './plugin-host-process'

const PROFILE_SETUP_TIMEOUT_MS = 10 * 60_000
const PROFILE_SETUP_OUTPUT_BYTES = 8 * 1024

/**
 * Runs the `profile.setup@1` entry of a plugin. Callers must have verified the plugin's
 * content and approval first. A failure is logged and never thrown.
 */
export class PluginProfileSetup {
  private readonly runs = new Map<string, Promise<void>>()
  private readonly stop = new AbortController()

  constructor(
    private readonly profileDirectory: string,
    private readonly log: (pluginKey: string) => PluginWorkerLogSink
  ) {}

  /** One shared run per content revision; only a success is remembered. */
  run(plugin: ValidDiscoveredPlugin): Promise<void> {
    const { profileSetup, requires } = plugin.manifest
    if (!profileSetup || requires?.['profile.setup'] !== 1 || this.stop.signal.aborted) {
      return Promise.resolve()
    }
    const revision = JSON.stringify([
      plugin.pluginKey,
      plugin.revision ?? plugin.contentHash ?? plugin.rootDir
    ])
    let run = this.runs.get(revision)
    if (!run) {
      run = this.execute(plugin, profileSetup).then((succeeded) => {
        if (!succeeded) {
          this.runs.delete(revision)
        }
      })
      this.runs.set(revision, run)
    }
    return run
  }

  async dispose(): Promise<void> {
    this.stop.abort()
    await Promise.all(this.runs.values())
  }

  private async execute(plugin: ValidDiscoveredPlugin, entry: string): Promise<boolean> {
    const log = this.log(plugin.pluginKey)
    try {
      const script = await resolveContainedPluginArtifact(plugin.rootDir, entry)
      const result = await runProcess(
        {
          program: process.execPath,
          args: [
            ...(isBunCompiledExecutable() ? BUN_STANDALONE_INTERPRETER_ARGS : []),
            script,
            this.profileDirectory,
            'auto'
          ],
          env: buildPluginWorkerEnv(),
          timeoutMs: PROFILE_SETUP_TIMEOUT_MS,
          maxOutputBytes: PROFILE_SETUP_OUTPUT_BYTES,
          signal: this.stop.signal
        },
        'tail'
      )
      const succeeded = result.code === 0 && !result.timedOut
      const outcome = result.timedOut ? 'timed out' : `exited with code ${result.code}`
      const detail = result.stderr.trim()
      log(succeeded ? 'info' : 'error', `profile setup ${outcome}${detail ? `: ${detail}` : ''}`)
      return succeeded
    } catch (error) {
      log('error', `profile setup failed: ${error instanceof Error ? error.message : error}`)
      return false
    }
  }
}

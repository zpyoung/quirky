// The Pi-Bolt stand-in for plugin agent specs: `pi-bolt` on a private PATH directory, a private Pi
// folder, and a copy of plugins/pi-bolt to link and edit.
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'

const STUB_SCRIPT = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'pi-bolt-stub.cjs')
const PLUGIN_SOURCE = path.join(process.cwd(), 'plugins', 'pi-bolt')
const NOT_PLUGIN_CONTENT = new Set(['node_modules', 'sdk', '.quirky'])

const launchSchema = z.object({ args: z.array(z.string()) })
const manifestSchema = z.looseObject({
  contributes: z.looseObject({
    agentHarnesses: z.tuple([z.looseObject({ args: z.array(z.string()) })])
  })
})

/** What the stand-in can be told to wait on: its model listing, or its first state report. */
export type PiBoltStandInGate = 'models' | 'start'

export type PiBoltStandIn = {
  /** Put this on PATH; `command` is the `pi-bolt` in it. */
  binDir: string
  command: string
  /** The stand-in's PI_CODING_AGENT_DIR. */
  agentDir: string
  /** A linkable copy of the Pi-Bolt plugin. */
  pluginDir: string
  removeProgram(): void
  hold(gate: PiBoltStandInGate): void
  release(gate: PiBoltStandInGate): void
  /** The arguments of each start that opened a chat process, oldest first. */
  chatLaunches(): string[][]
  /** Changes the arguments the linked plugin declares. */
  setPluginArgs(args: string[]): void
  dispose(): void
}

const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`

export function createPiBoltStandIn({ version = '1.5.0' } = {}): PiBoltStandIn {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'quirky-e2e-pi-bolt-')))
  const binDir = path.join(root, 'bin')
  const agentDir = path.join(root, 'pi-agent')
  const pluginDir = path.join(root, 'plugin')
  const command = path.join(binDir, 'pi-bolt')
  const launchLog = path.join(agentDir, 'stand-in-launches.jsonl')
  const gateFile = (gate: PiBoltStandInGate): string => path.join(agentDir, `stand-in-hold-${gate}`)

  mkdirSync(binDir)
  mkdirSync(agentDir)
  cpSync(PLUGIN_SOURCE, pluginDir, {
    recursive: true,
    filter: (source) => !NOT_PLUGIN_CONTENT.has(path.basename(source))
  })
  // Absolute node and script paths, so the wrapper needs nothing from PATH to run.
  writeFileSync(
    command,
    `#!/bin/sh\nPI_BOLT_STAND_IN_VERSION=${quote(version)} exec ${quote(process.execPath)} ${quote(STUB_SCRIPT)} "$@"\n`
  )
  chmodSync(command, 0o755)

  return {
    binDir,
    command,
    agentDir,
    pluginDir,
    removeProgram: () => rmSync(command),
    hold: (gate) => writeFileSync(gateFile(gate), ''),
    release: (gate) => rmSync(gateFile(gate), { force: true }),
    chatLaunches: () =>
      existsSync(launchLog)
        ? readFileSync(launchLog, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => launchSchema.parse(JSON.parse(line)).args)
            .filter((args) => args.includes('--mode'))
        : [],
    setPluginArgs: (args) => {
      const file = path.join(pluginDir, 'quirky-plugin.json')
      const manifest = manifestSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
      manifest.contributes.agentHarnesses[0].args = args
      writeFileSync(file, JSON.stringify(manifest, null, 2))
    },
    dispose: () => rmSync(root, { recursive: true, force: true })
  }
}

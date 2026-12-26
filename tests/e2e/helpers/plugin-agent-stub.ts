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
const appVersionSchema = z.object({ version: z.string() })
const promptSchema = z.object({ message: z.string() })
const manifestSchema = z.looseObject({
  engines: z.object({ quirky: z.string() }),
  requires: z.record(z.string(), z.number()),
  capabilities: z.array(z.looseObject({ kind: z.string() })),
  contributes: z.looseObject({
    agentHarnesses: z.tuple([z.looseObject({ args: z.array(z.string()) })]),
    chatViews: z.array(z.unknown()).optional()
  })
})

function editManifest(
  pluginDir: string,
  edit: (manifest: z.infer<typeof manifestSchema>) => void
): void {
  const file = path.join(pluginDir, 'quirky-plugin.json')
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
  edit(manifest)
  writeFileSync(file, JSON.stringify(manifest, null, 2))
}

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
  /** Every prompt the stand-in was sent, as it was sent, oldest first. */
  prompts(): string[]
  /** Changes the arguments the linked plugin declares. */
  setPluginArgs(args: string[]): void
  dispose(): void
}

const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`

/** `chatView` keeps the plugin's view declared; it then draws nothing until the copy is packed.
 *  `platform` is what the program says it was built for, and `listedModel` what its first model is
 *  called at the provider whose list prices Quirky has. `replyCostUsd` is what Pi says a reply cost;
 *  without it Pi reports no price. */
export function createPiBoltStandIn({
  version = '1.5.0',
  platform = 'darwin-arm64',
  chatView = false,
  listedModel = '',
  replyCostUsd = 0
} = {}): PiBoltStandIn {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'quirky-e2e-pi-bolt-')))
  const binDir = path.join(root, 'bin')
  const agentDir = path.join(root, 'pi-agent')
  const pluginDir = path.join(root, 'plugin')
  const command = path.join(binDir, 'pi-bolt')
  const launchLog = path.join(agentDir, 'stand-in-launches.jsonl')
  const promptLog = path.join(agentDir, 'stand-in-prompts.jsonl')
  const logLines = (file: string): string[] =>
    existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []
  const gateFile = (gate: PiBoltStandInGate): string => path.join(agentDir, `stand-in-hold-${gate}`)

  mkdirSync(binDir)
  mkdirSync(agentDir)
  cpSync(PLUGIN_SOURCE, pluginDir, {
    recursive: true,
    filter: (source) => !NOT_PLUGIN_CONTENT.has(path.basename(source))
  })
  // Linked as it is, so it needs the version that packing would fill in.
  const app = appVersionSchema.parse(JSON.parse(readFileSync('package.json', 'utf8')))
  editManifest(pluginDir, (manifest) => {
    manifest.engines.quirky = `>=${app.version}`
  })
  if (!chatView) {
    editManifest(pluginDir, (manifest) => {
      delete manifest.contributes.chatViews
      delete manifest.requires.chatView
      manifest.capabilities = manifest.capabilities.filter(
        ({ kind }) => kind !== 'chatView:appCode'
      )
    })
  }
  // Absolute node and script paths, so the wrapper needs nothing from PATH to run.
  writeFileSync(
    command,
    `#!/bin/sh\nPI_BOLT_STAND_IN_VERSION=${quote(version)} PI_BOLT_STAND_IN_PLATFORM=${quote(platform)} PI_BOLT_STAND_IN_LISTED_MODEL=${quote(listedModel)} PI_BOLT_STAND_IN_REPLY_COST_USD=${quote(String(replyCostUsd))} exec ${quote(process.execPath)} ${quote(STUB_SCRIPT)} "$@"\n`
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
      logLines(launchLog)
        .map((line) => launchSchema.parse(JSON.parse(line)).args)
        .filter((args) => args.includes('--mode')),
    prompts: () => logLines(promptLog).map((line) => promptSchema.parse(JSON.parse(line)).message),
    setPluginArgs: (args) =>
      editManifest(pluginDir, (manifest) => {
        manifest.contributes.agentHarnesses[0].args = args
      }),
    dispose: () => rmSync(root, { recursive: true, force: true })
  }
}

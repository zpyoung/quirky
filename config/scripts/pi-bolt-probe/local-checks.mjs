import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { doesNotWork, works } from './check-outcomes.mjs'
import { localChatChecks } from './local-chat-checks.mjs'
import { localCompactionChecks } from './local-compaction-checks.mjs'
import { localEditChecks } from './local-edit-checks.mjs'
import { localHistoryChecks } from './local-history-checks.mjs'
import { localToolCallChecks } from './local-tool-call-checks.mjs'
import { localTurnChecks } from './local-turn-checks.mjs'
import { EXTENSION_PATH, readProbeLog, readVersions } from './probe-run.mjs'

const versions = {
  id: 'versions',
  title: 'Versions',
  model: 'none',
  async run({ command }) {
    return (await readVersions(command))
      ? works()
      : doesNotWork('a Pi-Bolt version and an embedded Pi version', 'the version line lacked one')
  }
}

function writeDecoy(file, where) {
  const entry = `${JSON.stringify({ type: 'decoy-loaded', where })}\n`
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(
    file,
    `import { appendFileSync } from 'node:fs'
export default function () {
  appendFileSync(process.env.PROBE_LOG, ${JSON.stringify(entry)})
}
`
  )
}

const extensionLoading = {
  id: 'extension-loading',
  title: 'Extension loading',
  model: 'stand-in',
  async run(context) {
    const { projectDir, logFile } = context.workspace
    const name = path.basename(EXTENSION_PATH)
    const discoveryDir = path.join(projectDir, '.pi', 'extensions')
    writeDecoy(path.join(projectDir, name), 'the project folder')
    writeDecoy(path.join(discoveryDir, name), '.pi/extensions')
    // pi only discovers .ts and .js files, so this is the copy it could actually pick up
    writeDecoy(path.join(discoveryDir, `${path.parse(name).name}.js`), '.pi/extensions')

    const standin = await context.startStandin(() => ({ text: 'ok' }))
    // the project is trusted, so trust cannot be what keeps its files out
    const piBolt = await context.startPiBolt({ standin, args: ['--approve'] })
    await piBolt.prompt('hello')

    const log = readProbeLog(logFile)
    if (!log.some((entry) => entry.type === 'loaded' && entry.source === EXTENSION_PATH)) {
      return doesNotWork('the test extension loads from its full path', 'it did not load')
    }
    const decoy = log.find((entry) => entry.type === 'decoy-loaded')
    if (decoy) {
      return doesNotWork(
        'only the test extension loads',
        `a file with its name in ${decoy.where} also ran`
      )
    }
    return standin.requests.length > 0
      ? works()
      : doesNotWork('a prompt reaches the stand-in', 'no request arrived')
  }
}

export const localChecks = [
  versions,
  extensionLoading,
  ...localChatChecks,
  ...localEditChecks,
  ...localHistoryChecks,
  ...localToolCallChecks,
  ...localTurnChecks,
  ...localCompactionChecks
]

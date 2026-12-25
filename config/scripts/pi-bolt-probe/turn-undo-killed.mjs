// One undo in a process of its own, killed at a chosen step: `node turn-undo-killed.mjs <JSON>`. The
// steps are every change it makes to the disk, then the two times it writes down how it went.

import promises from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'

const { bundle, state, workspace, sessionId, turnId, killAt } = JSON.parse(process.argv[2])
let step = 0
const mayDie = () => {
  if (step === killAt) {
    process.kill(process.pid, 'SIGKILL')
  }
  step += 1
}
let writing = false
for (const name of ['rename', 'link', 'symlink', 'rm', 'unlink', 'writeFile', 'chmod', 'open']) {
  const real = promises[name]
  promises[name] = (...args) => {
    // reading a file opens it too
    if (writing && (name !== 'open' || !['r', undefined, 0].includes(args[1]))) {
      mayDie()
    }
    return real(...args)
  }
}
syncBuiltinESMExports()

const host = createRequire(import.meta.url)(bundle)
const journalDatabase = host.openTestJournalHostDatabase(state)
const records = new host.TurnUndoRecords(() => journalDatabase)
const [begin, finish] = [records.begin.bind(records), records.finish.bind(records)]
records.begin = (...args) => {
  const id = begin(...args)
  writing = true
  return id
}
records.finish = (...args) => {
  writing = false
  mayDie()
  finish(...args)
  mayDie()
}
const undos = new host.TurnUndos({
  versions: new host.HarnessBridgeRecords(() => journalDatabase).editVersions,
  records,
  workspace: async () => workspace,
  gateway: () => ({
    collect: async () => ({
      texts: [],
      silentPaths: [],
      combinedDiffPaths: [],
      release: async () => {}
    })
  }),
  fence: (_sessionId, _folder, task) => task(),
  otherWriters: async () => [],
  owe: () => {},
  logger: { warn: (message, fields) => process.stderr.write(`${message} ${fields?.why ?? ''}\n`) }
})
const undone = new Set()
const { previewId } = await undos.preview(sessionId, { turnId, undone })
const result = await undos.undo(sessionId, {
  turnId,
  undone,
  previewId,
  operationId: 'interrupted-operation',
  working: () => false
})
process.stdout.write(JSON.stringify({ steps: step, result }))

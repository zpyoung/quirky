import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

function readLines(path) {
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : []
}

/**
 * Everything the worker touches outside its database: an edited file, a CI service and, in a
 * drill, a call log. Each write is synchronous, so a killed worker leaves exactly what it had done.
 */
export function openExternalWorld(directory, { recordsCalls = true } = {}) {
  const editedFile = join(directory, 'edited-file.txt')
  const builds = join(directory, 'ci-builds.jsonl')
  const calls = join(directory, 'calls.jsonl')
  const read = (path) => readLines(path).map((line) => JSON.parse(line))
  const log = (kind, detail = {}) => {
    if (!recordsCalls) {
      return
    }
    const call = { kind, pid: process.pid, at: Date.now(), ...detail }
    appendFileSync(calls, `${JSON.stringify(call)}\n`)
  }
  return {
    log,
    applyEdit(operation, receipt) {
      appendFileSync(editedFile, `${operation}\t${receipt}\n`)
      log('edit', { operation, receipt: String(receipt) })
    },
    /** The CI service keeps one build per idempotency key, whoever asks. */
    triggerBuild(ref, key) {
      log('ci.trigger', { ref })
      if (!read(builds).some((build) => build.key === key && build.event === 'started')) {
        appendFileSync(builds, `${JSON.stringify({ event: 'started', ref, key })}\n`)
      }
    },
    cancelBuild(key) {
      appendFileSync(builds, `${JSON.stringify({ event: 'cancelled', key })}\n`)
    },
    hasReceipt: (receipt) =>
      readLines(editedFile).some((line) => line.split('\t')[1] === String(receipt)),
    edits: () =>
      readLines(editedFile).map((line) => {
        const [operation, receipt] = line.split('\t')
        return { operation, receipt }
      }),
    builds: () => read(builds),
    calls: () => read(calls)
  }
}

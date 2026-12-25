import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { acceptsConnections, runTrialProcess } from './trial-process.mjs'

const worker = join(import.meta.dirname, 'trial-worker.mjs')

/** Runs the worker in folders of `root`, and counts what the runs leave behind. */
export function createWorkerRuns({ root, candidatesFolder, limits }) {
  const totals = { processes: 0, ports: 0, leftovers: 0 }

  async function runWorker(mode, candidate, { folder, keep = false, onOutput, ...input } = {}) {
    totals.processes += 1
    const home = folder ?? mkdtempSync(join(root, `${mode}-`))
    const inputFile = join(root, `input-${totals.processes}.json`)
    const resultFile = join(root, `result-${totals.processes}.json`)
    writeFileSync(
      inputFile,
      JSON.stringify({ ...input, candidate, candidatesFolder, folder: home, resultFile, limits })
    )
    const { leftProcesses, ...outcome } = await runTrialProcess({
      script: worker,
      args: [mode, inputFile],
      home,
      limits,
      onOutput
    })
    const result = existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, 'utf8')) : {}
    const { ports: opened = [], ...measured } = result
    totals.ports += opened.length
    const stillOpen = (await Promise.all(opened.map(acceptsConnections))).filter(Boolean).length
    if (!keep) {
      rmSync(home, { recursive: true, force: true })
    }
    const leftover = leftProcesses > 0 || stillOpen > 0 || (!keep && existsSync(home))
    totals.leftovers += leftover ? 1 : 0
    return { ...measured, ...outcome, leftover }
  }

  return { runWorker, totals }
}

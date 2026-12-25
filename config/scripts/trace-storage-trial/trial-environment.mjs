import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { resolve } from 'node:path'
import process from 'node:process'

export const REPOSITORY = resolve(import.meta.dirname, '../../..')

const git = (...args) =>
  execFileSync('git', ['-C', REPOSITORY, ...args], { encoding: 'utf8' }).trim()

/** What a result depends on besides the committed files. */
export const describeEnvironment = (rulesFile) => ({
  commit: git('rev-parse', 'HEAD'),
  uncommittedTrialFiles: git('status', '--porcelain', '--', import.meta.dirname) !== '',
  rulesSha256: createHash('sha256').update(readFileSync(rulesFile)).digest('hex'),
  node: process.version,
  processor: cpus()[0].model,
  processors: cpus().length,
  kernel: release(),
  runner: process.env.GITHUB_ACTIONS === 'true' ? 'github-actions' : 'local'
})

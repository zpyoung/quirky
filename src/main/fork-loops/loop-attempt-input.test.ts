import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { LoopConfigSchema } from '../../shared/fork-loops/loop-types'
import { readAttemptOrigin } from './loop-attempt-input'
import { LoopDatabase } from './loop-database'
import { diffSnapshots, snapshotWorkingTree } from './loop-diff'
import type { LoopTargets } from './loop-driver-types'
import { closeHarnessDatabases, createHarness } from './loop-driver.test-support'
import { createLocalLoopFilesystem } from './loop-notes-file'
import { rubricOf } from './loop-rubric.test-support'

const execFileAsync = promisify(execFile)

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-attempt-input-'))
  await git(['init', '-q'])
  await writeFile(join(root, '.gitignore'), 'dist/\n')
  await writeFile(join(root, 'brief.md'), 'draft\n')
})

afterEach(async () => {
  closeHarnessDatabases()
  await rm(root, { recursive: true, force: true })
})

async function git(args: string[], env?: Record<string, string>) {
  return await execFileAsync('git', args, { cwd: root, env: { ...process.env, ...env } })
}

async function inScopeAfterWriting(judged: string, path: string): Promise<boolean | null> {
  const h = createHarness({ database: new LoopDatabase(':memory:') })
  const workspace: LoopTargets['workspace'] = {
    kind: 'git',
    workspacePath: root,
    fs: createLocalLoopFilesystem(),
    runGit: (args, options) => git(args, options?.env)
  }
  const before = await snapshotWorkingTree(workspace)
  await mkdir(join(root, 'dist'), { recursive: true })
  await writeFile(join(root, path), 'new work\n')
  const after = await snapshotWorkingTree(workspace)
  const config = LoopConfigSchema.parse(h.row().config)
  const rubric = rubricOf(undefined, { artifacts: [{ id: 'brief', kind: 'text', path: judged }] })
  const origin = await readAttemptOrigin({
    ctx: {
      n: 1,
      attempt: 0,
      startedAt: 0,
      loop: h.row(),
      targets: { ...(await h.deps.targets('wt-1')), workspace },
      before,
      usageBefore: null,
      error: null
    },
    config: {
      ...config,
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        objective: {
          kind: 'complete',
          signals: [
            {
              id: 'brief',
              label: 'Brief',
              required: true,
              runWhen: 'every-iteration',
              probe: { kind: 'rubric', rubric }
            }
          ]
        }
      }
    },
    evidence: {
      check: null,
      evaluator: null,
      diff: before && after && (await diffSnapshots(before, after, workspace)),
      treeBefore: before?.treeId ?? null,
      treeAfter: after?.treeId ?? null,
      costUsd: null,
      markers: [],
      protectedPathHits: [],
      checkpointCommit: null
    },
    iterations: [],
    attempts: [],
    diffTrees: diffSnapshots
  })
  return origin.inScope
}

it('measures scope against the files a rubric judges, but not against files git ignores', async () => {
  expect(await inScopeAfterWriting('brief.md', 'brief.md')).toBe(true)
  expect(await inScopeAfterWriting('brief.md', 'notes.md')).toBe(false)
  expect(await inScopeAfterWriting('dist/brief.md', 'notes.md')).toBeNull()
})

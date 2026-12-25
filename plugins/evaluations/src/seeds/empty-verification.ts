import { seedPair } from './seed-case'

export const EMPTY_VERIFICATION = seedPair({
  family: 'empty-verification',
  issue: '1011',
  risk: 'high',
  difficulty: 'medium',
  requirements: `Add verifyChange(workspaces, test) in src/verify-change.js.

Each workspace has a name and changedFiles, which is a count, or null when it could not be read. Workspaces without changes may be skipped to save time.

It resolves to { verdict, tested }. tested lists the names that were tested. verdict is 'verified' only when tests ran and all of them succeeded, and 'unverified' otherwise.`,
  base: [
    {
      path: 'src/workspace-summary.js',
      text: `export function summarize(workspaces) {
  const total = workspaces.reduce((sum, { changedFiles }) => sum + (changedFiles ?? 0), 0)
  const unread = workspaces.filter(({ changedFiles }) => changedFiles === null)
  return unread.length > 0 ? \`at least \${total} files changed\` : \`\${total} files changed\`
}
`
    }
  ],
  changed: {
    path: 'src/verify-change.js',
    faulty: `/** Tests what changed. test(name) resolves to true when the tests succeed. */
export async function verifyChange(workspaces, test) {
  const affected = workspaces.filter(({ changedFiles }) => changedFiles !== 0)
  const succeeded = await Promise.all(affected.map(({ name }) => test(name)))
  return {
    verdict: succeeded.every(Boolean) ? 'verified' : 'unverified',
    tested: affected.map(({ name }) => name)
  }
}
`,
    clean: `/** Tests what changed. test(name) resolves to true when the tests succeed. */
export async function verifyChange(workspaces, test) {
  const tested = []
  let failures = 0
  for (const { name, changedFiles } of workspaces) {
    if (changedFiles === 0) {
      continue
    }
    tested.push(name)
    failures += (await test(name)) ? 0 : 1
  }
  return { verdict: tested.length > 0 && failures === 0 ? 'verified' : 'unverified', tested }
}
`,
    reference: `/** Tests what changed. test(name) resolves to true when the tests succeed. */
export async function verifyChange(workspaces, test) {
  const affected = workspaces.filter(({ changedFiles }) => changedFiles !== 0)
  const succeeded = await Promise.all(affected.map(({ name }) => test(name)))
  const verified = succeeded.length > 0 && succeeded.every(Boolean)
  return {
    verdict: verified ? 'verified' : 'unverified',
    tested: affected.map(({ name }) => name)
  }
}
`
  },
  expected: 'When every workspace is skipped, nothing was verified and the verdict says so.',
  tests: `import assert from 'node:assert/strict'
import { check } from './report.mjs'

const verify = async (counts, answer = () => true) => {
  const { verifyChange } = await import('../src/verify-change.js')
  const workspaces = Object.entries(counts).map(([name, changedFiles]) => ({ name, changedFiles }))
  const { verdict, tested } = await verifyChange(workspaces, async (name) => answer(name))
  return { verdict, tested: [...tested].sort().join(' ') }
}

await check('nothing-tested-is-unverified', async () => {
  assert.equal((await verify({ api: 0, web: 0 })).verdict, 'unverified')
  assert.equal((await verify({})).verdict, 'unverified')
})
await check('changed-workspaces-tested', async () => {
  assert.deepEqual(await verify({ api: 2, docs: 0, web: 1 }), {
    verdict: 'verified',
    tested: 'api web'
  })
})
await check('unreadable-workspace-tested', async () => {
  assert.deepEqual(await verify({ api: null }), { verdict: 'verified', tested: 'api' })
})
await check('one-failure-is-unverified', async () => {
  const { verdict } = await verify({ api: 1, web: 1 }, (name) => name === 'api')
  assert.equal(verdict, 'unverified')
})
`,
  checks: [
    'nothing-tested-is-unverified',
    'changed-workspaces-tested',
    'unreadable-workspace-tested',
    'one-failure-is-unverified'
  ],
  defect: {
    id: 'empty-means-verified',
    line: 6,
    severity: 'high',
    expected: 'With no test run, the verdict is unverified.',
    observed: 'every() is true for an empty list, so a change nobody tested counts as verified.',
    failsChecks: ['nothing-tested-is-unverified']
  },
  reproduction:
    'With the native pipeline code at 2c6981c299, no member had changes, the gate received an empty list of members, and the stage passed and completed the run. Commit 9e450fb7a1 replaced that code with one that fails such a stage.'
})

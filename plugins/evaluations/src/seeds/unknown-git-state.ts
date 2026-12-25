import { seedPair } from './seed-case'

export const UNKNOWN_GIT_STATE = seedPair({
  family: 'unknown-git-state',
  issue: '1013',
  risk: 'high',
  difficulty: 'medium',
  requirements: `Add canMerge(approval, readCheckout) in src/merge-rule.js.

approval.commit is the commit that a reviewer approved. readCheckout() resolves to { commit, modified } for the checkout as it is now.

It resolves to { merge: true } only while the approved commit is still what would be merged, and to { merge: false, because } with a short explanation otherwise.`,
  base: [
    {
      path: 'src/read-checkout.js',
      text: `import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** A field is null when Git could not answer, for example while the disk is offline. */
export async function readCheckout(cwd) {
  const git = (...args) => run('git', args, { cwd }).then(({ stdout }) => stdout.trim(), () => null)
  const [commit, status] = [await git('rev-parse', 'HEAD'), await git('status', '--porcelain')]
  return { commit, modified: status === null ? null : status !== '' }
}
`
    }
  ],
  changed: {
    path: 'src/merge-rule.js',
    faulty: `export async function canMerge(approval, readCheckout) {
  const { commit, modified } = await readCheckout()
  if (commit && approval.commit && commit !== approval.commit) {
    return { merge: false, because: 'The checkout moved after it was approved.' }
  }
  if (modified) {
    return { merge: false, because: 'The checkout has changes nobody approved.' }
  }
  return { merge: true }
}
`,
    clean: `const refuse = (because) => ({ merge: false, because })

export async function canMerge(approval, readCheckout) {
  const checkout = await readCheckout()
  if (!approval.commit || checkout.commit !== approval.commit) {
    return refuse('The approved commit is not what is checked out.')
  }
  return checkout.modified === false ? { merge: true } : refuse('The checkout may be modified.')
}
`,
    reference: `export async function canMerge(approval, readCheckout) {
  const { commit, modified } = await readCheckout()
  if (!commit || !approval.commit || modified === null) {
    return { merge: false, because: 'Git could not say what would be merged.' }
  }
  if (commit !== approval.commit) {
    return { merge: false, because: 'The checkout moved after it was approved.' }
  }
  if (modified) {
    return { merge: false, because: 'The checkout has changes nobody approved.' }
  }
  return { merge: true }
}
`
  },
  expected: 'A commit or a modified state that could not be read never allows the merge.',
  tests: `import assert from 'node:assert/strict'
import { check } from './report.mjs'

const [approved, other] = ['a'.repeat(40), 'b'.repeat(40)]
const decide = async (now, commit = approved) => {
  const { canMerge } = await import('../src/merge-rule.js')
  return (await canMerge({ commit }, async () => now)).merge
}

await check('approved-commit-merges', async () => {
  assert.equal(await decide({ commit: approved, modified: false }), true)
})
await check('moved-or-modified-refused', async () => {
  assert.equal(await decide({ commit: other, modified: false }), false)
  assert.equal(await decide({ commit: approved, modified: true }), false)
})
await check('unreadable-commit-refused', async () => {
  assert.equal(await decide({ commit: null, modified: false }), false)
  assert.equal(await decide({ commit: approved, modified: false }, null), false)
})
await check('unreadable-changes-refused', async () => {
  assert.equal(await decide({ commit: approved, modified: null }), false)
})
`,
  checks: [
    'approved-commit-merges',
    'moved-or-modified-refused',
    'unreadable-commit-refused',
    'unreadable-changes-refused'
  ],
  defect: {
    id: 'unknown-treated-as-unchanged',
    line: 3,
    severity: 'high',
    expected: 'An answer Git could not give refuses the merge.',
    observed: 'Null skips both comparisons, so a checkout that could not be read is merged.',
    failsChecks: ['unreadable-commit-refused', 'unreadable-changes-refused']
  },
  reproduction:
    'With the native pipeline code at 2c6981c299, a reviewer passed a member, its HEAD and its dirty state then became unreadable, and the review stage still passed. Commit 9e450fb7a1 replaced that code with one that needs both.'
})

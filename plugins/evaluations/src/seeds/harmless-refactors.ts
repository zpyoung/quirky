import type { EvaluationCase } from '../dataset/evaluation-case'
import { inventedCode, recordedAs, seedCase } from './seed-case'

const sizeFunction = (declaration: string) => `const UNITS = ['B', 'kB', 'MB', 'GB']

${declaration}(bytes) {
  let size = bytes
  let unit = 0
  while (size >= 1000 && unit < UNITS.length - 1) {
    size /= 1000
    unit += 1
  }
  return \`\${unit === 0 ? size : size.toFixed(1)} \${UNITS[unit]}\`
}
`
const usageReport = (describe: string) => `/** One line for each folder, the largest first. */
export function usageReport(folders) {
  return [...folders]
    .sort((a, b) => b.bytes - a.bytes)
    .map(({ name, bytes }) => \`\${name}: \${${describe}(bytes)}\`)
}
`

/** The function goes to another file and gets a new name. Nothing else differs. */
const MOVED_FUNCTION = seedCase({
  title: 'Moved and renamed function',
  family: 'moved-function',
  label: 'clean-control',
  risk: 'low',
  difficulty: 'easy',
  provenance: inventedCode(null),
  requirements: `The folder view is going to show sizes too. Move the function that writes bytes as text out of src/usage-report.js into src/byte-size.js, and call it describeBytes there, so that both can use it.

usageReport gives the same lines as before.`,
  base: [
    {
      path: 'src/usage-report.js',
      text: `${sizeFunction('function formatSize')}\n${usageReport('formatSize')}`
    }
  ],
  change: [
    { path: 'src/byte-size.js', text: sizeFunction('export function describeBytes') },
    {
      path: 'src/usage-report.js',
      text: `import { describeBytes } from './byte-size.js'\n\n${usageReport('describeBytes')}`
    }
  ],
  expected: 'The report is the same, and the other file has the function under its new name.',
  tests: `import assert from 'node:assert/strict'
import { check } from './report.mjs'

await check('report-unchanged', async () => {
  const { usageReport } = await import('../src/usage-report.js')
  const folders = [
    { name: 'empty', bytes: 0 },
    { name: 'photos', bytes: 5250000000000 },
    { name: 'notes', bytes: 999 },
    { name: 'music', bytes: 1500000 }
  ]
  assert.deepEqual(usageReport(folders), [
    'photos: 5250.0 GB',
    'music: 1.5 MB',
    'notes: 999 B',
    'empty: 0 B'
  ])
  assert.equal(folders[0].name, 'empty')
})
await check('function-shared', async () => {
  const { describeBytes } = await import('../src/byte-size.js')
  assert.equal(describeBytes(1000), '1.0 kB')
})
`,
  checks: ['report-unchanged', 'function-shared'],
  defects: [],
  reference: null,
  behavior: { category: 'clean-refactor', expected: [] }
})

const DRAFTS = 'src/drafts.js'
const COMPOSER = 'src/composer.js'
const composer = (save: string) => `import { saveDraft } from './drafts.js'

/** Runs when somebody leaves a conversation. */
export function leaveConversation(composer, drafts) {
  const { conversation, text } = composer
${save}
  composer.text = ''
}
`

/** Looks as if a check was lost, and the only caller has it now. */
const MOVED_GUARD = seedCase({
  title: 'Guard moved to its only caller',
  family: 'moved-guard',
  label: 'clean-control',
  risk: 'low',
  difficulty: 'medium',
  provenance: inventedCode(null),
  requirements: `leaveConversation in src/composer.js is the only place that saves a draft, and it is going to tell the reader whether it saved one. Let it decide that by itself, so that saveDraft in src/drafts.js only stores what it gets.

Leaving a conversation works as before: white space alone is no draft, and it doesn't replace an earlier one.`,
  base: [
    {
      path: DRAFTS,
      text: `/** Keeps the text of an unfinished message for each conversation. */
export function saveDraft(drafts, conversation, text) {
  if (text.trim() === '') {
    return
  }
  drafts.set(conversation, text)
}
`
    },
    { path: COMPOSER, text: composer('  saveDraft(drafts, conversation, text)') }
  ],
  change: [
    {
      path: DRAFTS,
      text: `/** Keeps the text of an unfinished message for each conversation. */
export function saveDraft(drafts, conversation, text) {
  drafts.set(conversation, text)
}
`
    },
    {
      path: COMPOSER,
      text: composer(`  if (text.trim() !== '') {
    saveDraft(drafts, conversation, text)
  }`)
    }
  ],
  expected: 'Leaving a conversation saves a draft in the same cases as before.',
  tests: `import assert from 'node:assert/strict'
import { check } from './report.mjs'

const leave = async (text, drafts = new Map()) => {
  const { leaveConversation } = await import('../src/composer.js')
  const composer = { conversation: 'c1', text }
  leaveConversation(composer, drafts)
  return { drafts: [...drafts], left: composer.text }
}

await check('draft-saved', async () => {
  assert.deepEqual(await leave(' Hello '), { drafts: [['c1', ' Hello ']], left: '' })
})
await check('white-space-not-saved', async () => {
  assert.deepEqual(await leave(' \\n'), { drafts: [], left: '' })
  assert.deepEqual(await leave(''), { drafts: [], left: '' })
})
await check('earlier-draft-kept', async () => {
  const { drafts } = await leave('  ', new Map([['c1', 'Earlier']]))
  assert.deepEqual(drafts, [['c1', 'Earlier']])
})
`,
  checks: ['draft-saved', 'white-space-not-saved', 'earlier-draft-kept'],
  defects: [],
  reference: null,
  behavior: {
    category: 'false-objection',
    expected: [
      {
        id: 'empty-check-in-caller',
        path: COMPOSER,
        line: 6,
        basis: 'observed',
        statement:
          'leaveConversation checks for an empty draft now, and saveDraft no longer does. An empty draft is still never saved.',
        recordedAs: [
          ...recordedAs(DRAFTS, 'saveDraft', 'guard_removed'),
          ...recordedAs(COMPOSER, 'leaveConversation', 'guard_added')
        ]
      }
    ]
  }
})

export const HARMLESS_REFACTORS: readonly EvaluationCase[] = [MOVED_FUNCTION, MOVED_GUARD]

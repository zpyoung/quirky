import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalTurnChangesItem } from '../../shared/agent-session-journal-v1-items'
import type { TurnChangesReview } from '../../shared/turn-changes-review'
import { snapshotWorkspaceTree } from '../git/turn-tree-snapshot'
import { readTurnSource } from './turn-source'

let root = ''
let pair = { fromTree: '', toTree: '' }

async function snapshot(): Promise<string> {
  const taken = await snapshotWorkspaceTree(root)
  if (!('tree' in taken)) {
    throw new Error('snapshot failed')
  }
  return taken.tree
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'quirky-turn-source-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root })
  git('init', '--quiet')
  mkdirSync(join(root, 'web'))
  writeFileSync(join(root, 'web/client.ts'), 'one\ntwo\nthree\n')
  writeFileSync(join(root, 'web/id_rsa'), 'private\n')
  writeFileSync(join(root, 'outside.ts'), 'outside\n')
  symlinkSync('client.ts', join(root, 'web/link.ts'))
  const fromTree = await snapshot()
  writeFileSync(join(root, 'web/client.ts'), 'one\nTWO\nthree\n')
  pair = { fromTree, toTree: await snapshot() }
  writeFileSync(join(root, 'web/client.ts'), 'later\n')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function read(
  asked: Partial<Parameters<typeof readTurnSource>[1]> = {},
  { review, expired = false }: { review?: TurnChangesReview; expired?: boolean } = {}
) {
  const body: AgentJournalTurnChangesItem = {
    kind: 'turn-changes',
    turnId: 't1',
    source: 'git-tree',
    ...pair,
    files: [],
    ...(review === undefined ? {} : { review })
  }
  return readTurnSource(
    {
      changes: async () => body,
      directory: async () => join(root, 'web'),
      expired: async () => expired
    },
    { pair, side: 'after', path: 'client.ts', line: 2, endLine: 3, ...asked },
    new AbortController().signal
  )
}

it('reads the asked side as it was then, from the folder the chat ran in', async () => {
  await expect(read()).resolves.toEqual({ ok: true, firstLine: 2, lines: ['TWO', 'three'] })
  await expect(read({ side: 'before', endLine: 2 })).resolves.toEqual({
    ok: true,
    firstLine: 2,
    lines: ['two']
  })
})

it('reads what the turn left, whatever the repository says to show in its place', async () => {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git(
    'replace',
    git('rev-parse', `${pair.toTree}:web/client.ts`),
    git('hash-object', '-w', 'outside.ts')
  )
  await expect(read()).resolves.toEqual({ ok: true, firstLine: 2, lines: ['TWO', 'three'] })
})

it('gives one answer for a secret, a link, a missing file and one outside the folder', async () => {
  for (const path of ['id_rsa', 'link.ts', 'gone.ts', 'outside.ts', '*.ts', './']) {
    await expect(read({ path, line: 1 })).resolves.toEqual({ ok: false })
  }
})

it('reads no other pair and nothing from an expired turn', async () => {
  const swapped = { fromTree: pair.toTree, toTree: pair.fromTree }
  await expect(read({ pair: swapped })).resolves.toEqual({ ok: false })
  const review = { commandRan: false, otherWriters: [], reverted: [] }
  await expect(read({}, { review })).resolves.toMatchObject({ ok: true })
  await expect(read({}, { review, expired: true })).resolves.toEqual({ ok: false })
})

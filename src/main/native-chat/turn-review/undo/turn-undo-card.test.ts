import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalTurnChangesItem } from '../../../../shared/agent-session-journal-v1-items'
import type { TurnChangesReview } from '../../../../shared/turn-changes-review'
import { listTreeChanges, snapshotWorkspaceTree } from '../../../git/turn-tree-snapshot'
import type { FileEdits } from '../../../pi/harness-bridge/edit-versions'
import { createReviewWithUndo, turnChangesWithUndo } from './turn-undo-card'

const REVIEW: TurnChangesReview = { commandRan: false, otherWriters: [], reverted: [] }
const WORKSPACE = { id: 'workspace', root: '1:2' }
const temps: string[] = []

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function proven(path: string, before: string | null, after: string): FileEdits {
  return {
    path,
    workspace: WORKSPACE,
    state: 'proven',
    othersBetween: false,
    edits: [
      {
        callId: path,
        tool: 'edit',
        before: before === null ? null : Buffer.from(before),
        after: Buffer.from(after)
      }
    ]
  }
}

const reviewOf = (saved: FileEdits[]) =>
  createReviewWithUndo({ ofTurn: () => saved }, () => ({ warn: () => undefined }))

/** A repository whose first commit holds these files. */
async function repository(files: Record<string, string>) {
  const folder = await mkdtemp(join(tmpdir(), 'quirky-undo-card-'))
  temps.push(folder)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder })
  const write = async (written: Record<string, string>) => {
    for (const [name, text] of Object.entries(written)) {
      await writeFile(join(folder, name), text)
    }
  }
  const snapshot = async () => {
    const taken = await snapshotWorkspaceTree(folder)
    if (!('tree' in taken)) {
      throw new Error('snapshot failed')
    }
    return taken.tree
  }
  git('init', '--quiet')
  git('config', 'user.name', 'Quirky Test')
  git('config', 'user.email', 'quirky@example.test')
  await write(files)
  git('add', '-A')
  git('commit', '--quiet', '-m', 'base')
  return { folder, write, snapshot }
}

describe('what a card says about Pi’s edits', () => {
  it('marks a proven file the turn’s own trees show someone else changed too', async () => {
    const { folder, write, snapshot } = await repository({
      'only.txt': 'one\n',
      'both.txt': 'one\n'
    })
    const fromTree = await snapshot()
    await write({ 'only.txt': 'two\n', 'both.txt': 'two\nand more\n', 'made.txt': 'new\n' })
    const toTree = await snapshot()

    const review = await reviewOf([
      proven('only.txt', 'one\n', 'two\n'),
      proven('both.txt', 'one\n', 'two\n'),
      proven('made.txt', null, 'new\n')
    ])(REVIEW, {
      sessionId: 'chat',
      turnId: 'turn',
      folder,
      trees: { fromTree, toTree },
      files: await listTreeChanges(folder, fromTree, toTree),
      edited: []
    })

    expect(review.undo?.files).toEqual([
      { path: 'only.txt', state: 'proven' },
      { path: 'both.txt', state: 'proven', alsoChanged: true },
      { path: 'made.txt', state: 'proven' }
    ])
  })

  it('names a file git ignores, but none that ended as it was', async () => {
    const { folder, write, snapshot } = await repository({
      '.gitignore': '*.log\n',
      'restored.txt': 'one\n'
    })
    const fromTree = await snapshot()
    await write({ 'kept.log': 'by Pi\n' })
    const toTree = await snapshot()
    expect(toTree).toBe(fromTree)

    const review = await reviewOf([
      proven('kept.log', null, 'by Pi\n'),
      proven('removed.log', null, 'by Pi\n'),
      proven('removed.txt', null, 'by Pi\n'),
      proven('restored.txt', 'one\n', 'two\n')
    ])(REVIEW, {
      sessionId: 'chat',
      turnId: 'turn',
      folder,
      trees: { fromTree, toTree },
      files: [],
      edited: []
    })

    expect(review.undo?.files).toEqual([{ path: 'kept.log', state: 'proven' }])
  })

  it('gives a reason for every file Pi’s tools named that isn’t proven', async () => {
    const turn = {
      sessionId: 'chat',
      turnId: 'turn',
      folder: '/unused',
      trees: null,
      files: ['old.txt', 'mixed.txt', 'unseen.txt', '/else/where.txt'].map((path) => ({
        path,
        status: 'modified' as const
      }))
    }
    const review = await reviewOf([
      { path: 'old.txt', workspace: WORKSPACE, state: 'expired' },
      { path: 'mixed.txt', workspace: WORKSPACE, state: 'review-only', reason: 'other-writer' }
    ])(REVIEW, { ...turn, edited: turn.files })

    expect(review.undo?.files).toEqual([
      { path: 'old.txt', state: 'unproven', reason: 'expired' },
      { path: 'mixed.txt', state: 'unproven', reason: 'other-writer' },
      { path: 'unseen.txt', state: 'unproven', reason: 'not-saved' },
      { path: '/else/where.txt', state: 'unproven', reason: 'outside-workspace' }
    ])
  })

  it('says nothing of a turn whose edits came to nothing', async () => {
    const review = await reviewOf([proven('a.txt', 'same\n', 'same\n')])(REVIEW, {
      sessionId: 'chat',
      turnId: 'turn',
      folder: '/unused',
      trees: null,
      files: [],
      edited: []
    })
    expect(review).toEqual(REVIEW)
  })
})

describe('a card after an undo', () => {
  const card: AgentJournalTurnChangesItem = {
    kind: 'turn-changes',
    turnId: 'turn',
    source: 'edit-tools',
    files: ['pi.txt', 'both.txt', 'left.txt', 'unproven.txt'].map((path) => ({
      path,
      status: 'modified'
    })),
    review: {
      ...REVIEW,
      undo: {
        files: [
          { path: 'pi.txt', state: 'proven' },
          { path: 'both.txt', state: 'proven', alsoChanged: true },
          { path: 'left.txt', state: 'proven' },
          { path: 'unproven.txt', state: 'unproven', reason: 'expired' }
        ]
      }
    }
  }

  it('records each outcome, and counts a file as reverted only when nothing else changed it', () => {
    const next = turnChangesWithUndo(card, [
      { path: 'pi.txt', state: 'undone' },
      { path: 'both.txt', state: 'undone' },
      { path: 'left.txt', state: 'left-alone', reason: 'overlap' }
    ])

    expect(next?.review?.undo?.files).toEqual([
      { path: 'pi.txt', state: 'undone' },
      { path: 'both.txt', state: 'undone', alsoChanged: true },
      { path: 'left.txt', state: 'left-alone', reason: 'overlap' },
      { path: 'unproven.txt', state: 'unproven', reason: 'expired' }
    ])
    expect(next?.review?.reverted).toEqual(['pi.txt'])
  })

  it('keeps an earlier undo when a later one takes the file it left alone', () => {
    const first = turnChangesWithUndo(card, [
      { path: 'pi.txt', state: 'undone' },
      { path: 'left.txt', state: 'left-alone', reason: 'overlap' }
    ])
    const second = first && turnChangesWithUndo(first, [{ path: 'left.txt', state: 'undone' }])

    expect(second?.review?.undo?.files[0]).toEqual({ path: 'pi.txt', state: 'undone' })
    expect(second?.review?.undo?.files[2]).toEqual({ path: 'left.txt', state: 'undone' })
  })
})

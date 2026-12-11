import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { WorkspaceCleanupPassProgress } from './workspace-cleanup-pass-progress'

it('bounds Git checks, resumes after advancing the page, and keeps siblings together', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'quirky-cleanup-progress-'))
  try {
    const individual = Array.from({ length: 31 }, (_, i) => [
      `checkout-${String(i).padStart(2, '0')}`
    ])
    const siblings = ['group-a', 'group-b']
    const groups = [...individual, siblings]
    const pass = await WorkspaceCleanupPassProgress.open(directory, 'current-owner-and-rules')
    expect(pass.selectInitial(groups)).toEqual(individual.flat())
    expect(pass.takeRecheck(individual.flat())).toEqual(individual.flat())
    expect(pass.takeRecheck(siblings)).toEqual([])
    for (const _ of individual) {
      pass.noteGitCheck(false)
      pass.noteGitCheck(true)
    }
    await pass.save(10)

    const restarted = await WorkspaceCleanupPassProgress.open(directory, 'current-owner-and-rules')
    expect(restarted.lastCompleted).toMatchObject({
      initialChecks: 31,
      rechecks: 31,
      deferred: 2,
      cycleComplete: false
    })
    expect(restarted.selectInitial(groups)).toEqual(siblings)
    expect(restarted.takeRecheck(siblings)).toEqual(siblings)

    const interrupted = await WorkspaceCleanupPassProgress.open(
      directory,
      'current-owner-and-rules'
    )
    expect(interrupted.selectInitial(groups)).toEqual(siblings)
    const different = await WorkspaceCleanupPassProgress.open(directory, 'different-generation')
    expect(different.lastCompleted).toBeUndefined()
    expect(different.selectInitial(groups)).toEqual(individual.flat())

    await restarted.save(20)
    const nextCycle = await WorkspaceCleanupPassProgress.open(directory, 'current-owner-and-rules')
    expect(nextCycle.selectInitial(groups)).toEqual(individual.flat())
    const oversized = Array.from({ length: 33 }, (_, i) => `too-large-${i}`)
    const limited = await WorkspaceCleanupPassProgress.open(directory, 'oversized-group')
    expect(limited.selectInitial([oversized, siblings])).toEqual(siblings)
    limited.noteGitCheck(false)
    limited.noteGitCheck(false)
    await expect(limited.save(30)).resolves.toMatchObject({
      initialChecks: 2,
      deferred: 33,
      oversized: 33,
      cycleComplete: true
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

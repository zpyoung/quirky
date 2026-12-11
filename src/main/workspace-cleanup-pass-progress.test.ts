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
    const pass = await WorkspaceCleanupPassProgress.open(directory)
    expect(pass.selectInitial(groups)).toEqual(individual.flat())
    expect(pass.takeRecheck(individual.flat())).toEqual(individual.flat())
    expect(pass.takeRecheck(siblings)).toEqual([])
    await pass.save()

    const restarted = await WorkspaceCleanupPassProgress.open(directory)
    expect(restarted.selectInitial(groups)).toEqual(siblings)
    expect(restarted.takeRecheck(siblings)).toEqual(siblings)
    await restarted.save()

    const nextCycle = await WorkspaceCleanupPassProgress.open(directory)
    expect(nextCycle.selectInitial(groups)).toEqual(individual.flat())
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoopDraftWindowTarget } from '../../shared/plugins/loop-draft-window-target'
import { operationKey } from '../plugins/plugin-operation-file'
import {
  catalog,
  FOLDER,
  OTHER_WORKTREE,
  PLUGIN_KEY,
  PROJECT,
  reviewedStartPlugin,
  WORKTREE
} from '../plugins/plugin-reviewed-starts.test-support'
import type { LoopDraft } from '../plugins/plugin-reviewed-starts'
import { closeHarnessDatabases, createHarness, deferred, INPUT } from './loop-service.test-support'
import { loopStartDraftChecks } from './loop-start-draft-checks'
import { LoopStartDrafts } from './loop-start-drafts'

const HALF_HOUR = 30 * 60_000
const DRAFT: LoopDraft = {
  pluginKey: PLUGIN_KEY,
  projectKey: PROJECT,
  operationId: 'op-1',
  worktreeId: WORKTREE,
  name: 'Fix tests',
  prompt: 'Fix them'
}
const KEY = operationKey(PLUGIN_KEY, PROJECT, DRAFT.operationId)

let directory: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'loop-start-drafts-'))
})
afterEach(() => {
  closeHarnessDatabases()
  rmSync(directory, { recursive: true, force: true })
})

/** The real loop service and the real checks, on this test's profile. */
function setup() {
  const h = createHarness({ hold: true })
  const state = { grants: [PROJECT, FOLDER], now: 1000, ids: 0 }
  const plugin = reviewedStartPlugin()
  const verify = vi.fn(
    async (_request: unknown, _reader: unknown): Promise<Record<string, boolean | string>> => ({
      ready: true
    })
  )
  const checks = loopStartDraftChecks(() => ({
    findValidPlugin: (key) => (key === PLUGIN_KEY ? plugin : null),
    providers: {
      read: async (request, reader) => ({
        available: true,
        result: await verify(request, reader)
      })
    },
    options: {
      projectCatalog: catalog,
      projectGrants: () => ({ [PLUGIN_KEY]: state.grants })
    }
  }))
  const create = vi.fn<ConstructorParameters<typeof LoopStartDrafts>[0]['create']>((input, start) =>
    h.service.create(input, start)
  )
  const start = () =>
    new LoopStartDrafts({
      ...checks,
      profileDirectory: () => directory,
      create,
      findLoop: (loopId) => {
        const loop = h.service.get(loopId)
        return loop && { name: loop.name, hasIterated: h.store.listIterations(loopId).length > 0 }
      },
      now: () => state.now,
      newId: () => `id-${(state.ids += 1)}`
    })
  const drafts = start()
  const shown: LoopDraftWindowTarget[] = []
  const show = (target: LoopDraftWindowTarget) => shown.push(target) > 0
  const press = async (input: Partial<typeof INPUT> = {}, isPaired = false) => {
    const draftId = shown.at(-1)?.operationId ?? 'never shown'
    return drafts.create({ ...INPUT, worktreeId: WORKTREE, ...input }, draftId, isPaired)
  }
  return {
    ...h,
    drafts,
    restart: start,
    state,
    verify,
    create,
    shown,
    show,
    press,
    read: (withdraw = false) => drafts.read(DRAFT, withdraw),
    launches: h.runtime.launchAgentTerminal
  }
}

describe('LoopStartDrafts', () => {
  it.each([
    [PROJECT, WORKTREE],
    [FOLDER, FOLDER]
  ])('starts one loop from a draft of %s', async (projectKey, worktreeId) => {
    const s = setup()
    const draft = { ...DRAFT, projectKey, worktreeId }

    expect(await s.drafts.open(draft, s.show)).toBe('opened')
    expect(s.shown).toEqual([
      { operationId: 'id-1', worktreeId, name: DRAFT.name, prompt: DRAFT.prompt }
    ])
    expect(await s.drafts.read(draft, false)).toEqual({ state: 'draft' })
    expect(s.launches).not.toHaveBeenCalled()

    const loop = await s.press({ worktreeId, name: 'Renamed' })
    const started = { state: 'started', loopId: loop.id, name: 'Renamed' }
    expect(loop).toMatchObject({ worktreeId, state: 'running' })
    expect(await s.drafts.read(draft, false)).toEqual(started)
    expect(await s.restart().read(draft, false)).toEqual(started)
    expect(s.launches).toHaveBeenCalledTimes(1)
    expect(s.verify).toHaveBeenCalledExactlyOnceWith(
      {
        pluginKey: PLUGIN_KEY,
        projectKey,
        name: 'loops.verifyDraft',
        version: 1,
        input: { operationId: DRAFT.operationId }
      },
      { kind: 'desktop', subject: 'loops' }
    )
  })

  it('ends the draft when its source changed while New loop was open', async () => {
    const s = setup()
    await s.drafts.open(DRAFT, s.show)
    s.verify.mockResolvedValue({ ready: false })

    await expect(s.press()).rejects.toMatchObject({ code: 'loop_changed' })
    expect(await s.read()).toEqual({ state: 'missing' })

    s.verify.mockResolvedValue({ ready: true })
    await expect(s.press()).rejects.toMatchObject({ code: 'loop_changed' })
    expect(s.launches).not.toHaveBeenCalled()
  })

  it.each([
    ['fails', () => Promise.reject(new Error('worker ended'))],
    ['answers something else', async () => ({ ready: 'yes' })]
  ])('starts nothing when the check %s, and lets the person try again', async (_how, answer) => {
    const s = setup()
    await s.drafts.open(DRAFT, s.show)
    s.verify.mockImplementationOnce(answer)

    await expect(s.press()).rejects.toMatchObject({ code: 'loop_runtime_unavailable' })
    expect(s.launches).not.toHaveBeenCalled()
    expect(await s.read()).toEqual({ state: 'draft' })

    await s.press()
    expect(s.launches).toHaveBeenCalledTimes(1)
  })

  it('refuses another workspace and a paired caller without ending the draft', async () => {
    const s = setup()
    await s.drafts.open(DRAFT, s.show)

    await expect(s.press({ worktreeId: OTHER_WORKTREE })).rejects.toMatchObject({
      code: 'loop_changed'
    })
    await expect(s.press({}, true)).rejects.toMatchObject({ code: 'loop_changed' })

    expect(s.verify).not.toHaveBeenCalled()
    expect(s.launches).not.toHaveBeenCalled()
    expect(await s.read()).toEqual({ state: 'draft' })
  })

  it('ends the draft when Start loop is pressed while its project is withdrawn', async () => {
    const s = setup()
    await s.drafts.open(DRAFT, s.show)
    s.state.grants = [FOLDER]
    await expect(s.press()).rejects.toMatchObject({ code: 'loop_changed' })

    s.state.grants = [PROJECT, FOLDER]
    expect(await s.read()).toEqual({ state: 'missing' })
    await expect(s.press()).rejects.toMatchObject({ code: 'loop_changed' })
    expect(s.verify).not.toHaveBeenCalled()
    expect(s.launches).not.toHaveBeenCalled()
  })

  it('refuses a draft it never opened, and one left open for half an hour', async () => {
    const s = setup()
    await expect(s.press()).rejects.toMatchObject({ code: 'loop_changed' })

    await s.drafts.open(DRAFT, s.show)
    s.state.now += HALF_HOUR
    expect(await s.read()).toEqual({ state: 'missing' })
    await expect(s.press()).rejects.toMatchObject({ code: 'loop_changed' })
    expect(s.create).not.toHaveBeenCalled()
  })

  it('gives a second press the loop that is already starting', async () => {
    const s = setup()
    await s.drafts.open(DRAFT, s.show)

    const [one, two] = await Promise.all([s.press(), s.press()])

    expect(two.id).toBe(one.id)
    expect(s.launches).toHaveBeenCalledTimes(1)
    await expect(s.press()).rejects.toMatchObject({ code: 'loop_changed' })
  })

  it('withdraws a waiting draft, but not one that is starting', async () => {
    const s = setup()
    await s.drafts.open(DRAFT, s.show)
    expect(await s.read(true)).toEqual({ state: 'missing' })
    await expect(s.press()).rejects.toMatchObject({ code: 'loop_changed' })

    await s.drafts.open(DRAFT, s.show)
    const entered = deferred<void>()
    const finish = deferred<void>()
    s.verify.mockImplementationOnce(async () => {
      entered.resolve()
      await finish.promise
      return { ready: true }
    })
    const pressed = s.press()
    await entered.promise
    expect(await s.read(true)).toEqual({ state: 'pending' })
    expect(await s.drafts.open(DRAFT, s.show)).toBe('unavailable')
    finish.resolve()

    const loop = await pressed
    expect(await s.read(true)).toMatchObject({ state: 'started', loopId: loop.id })
  })

  it('never starts again after a launch that failed', async () => {
    const s = setup()
    await s.drafts.open(DRAFT, s.show)
    s.launches.mockRejectedValueOnce(new Error('pane is gone'))

    await expect(s.press()).rejects.toThrow('pane is gone')

    expect(await s.read()).toEqual({ state: 'unknown' })
    expect(await s.restart().read(DRAFT, true)).toEqual({ state: 'unknown' })
    await expect(s.press()).rejects.toMatchObject({ code: 'loop_changed' })
    expect(await s.drafts.open(DRAFT, s.show)).toBe('unavailable')
    expect(s.launches).toHaveBeenCalledTimes(1)
  })

  it('finds a loop that ran although starting it ended in an error', async () => {
    const s = setup()
    await s.drafts.open(DRAFT, s.show)
    s.create.mockImplementationOnce(async (input, start) => {
      await s.service.create(input, start)
      throw new Error('publish failed')
    })

    await expect(s.press()).rejects.toThrow('publish failed')

    const [loop] = s.store.listLoops()
    await vi.waitFor(async () =>
      expect(await s.read()).toEqual({ state: 'started', loopId: loop?.id, name: INPUT.name })
    )
    await expect(s.press()).rejects.toMatchObject({ code: 'loop_changed' })
    expect(s.launches).toHaveBeenCalledTimes(1)
  })

  it('does not call a loop started that was saved but never ran', async () => {
    const s = setup()
    s.seed({ id: 'loop-1', worktreeId: WORKTREE, pauseReason: 'interrupted-by-restart' })
    mkdirSync(join(directory, 'fork-loops'))
    const row = {
      pluginKey: PLUGIN_KEY,
      projectKey: PROJECT,
      workspaceId: WORKTREE,
      loopId: 'loop-1',
      name: DRAFT.name
    }
    writeFileSync(
      join(directory, 'fork-loops', 'start-drafts.json'),
      JSON.stringify({ [KEY]: row })
    )

    expect(await s.read()).toEqual({ state: 'unknown' })
    expect(await s.drafts.open(DRAFT, s.show)).toBe('unavailable')
    expect(s.shown).toEqual([])
  })

  it('launches nothing when the start cannot be saved', async () => {
    const s = setup()
    await s.drafts.open(DRAFT, s.show)
    writeFileSync(join(directory, 'fork-loops'), 'in the way')

    await expect(s.press()).rejects.toMatchObject({ code: 'loop_store_read_only' })
    expect(s.launches).not.toHaveBeenCalled()
    expect(await s.read()).toEqual({ state: 'draft' })

    rmSync(join(directory, 'fork-loops'))
    await s.press()
    expect(s.launches).toHaveBeenCalledTimes(1)
  })

  it('keeps an open New loop usable when its draft is sent again, and none without a window', async () => {
    const s = setup()
    expect(await s.drafts.open(DRAFT, () => false)).toBe('unavailable')
    expect(await s.read()).toEqual({ state: 'missing' })

    await s.drafts.open(DRAFT, s.show)
    await s.drafts.open(DRAFT, s.show)

    expect(s.shown[1]).toEqual(s.shown[0])
    expect(await s.press()).toMatchObject({ state: 'running' })
  })
})

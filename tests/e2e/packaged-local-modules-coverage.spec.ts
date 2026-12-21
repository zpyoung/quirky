import { createHash } from 'node:crypto'
import { allowedRoutes } from '../../src/shared/local-modules/activation-plan'
import {
  createLocalModulesProductDriver,
  stubLocalModuleApproval
} from './helpers/local-modules-product-driver'
import {
  TIMEOUT,
  bindingId,
  createLocalModulesFolder,
  expectHidden,
  expectPackagedEntry
} from './helpers/local-modules-project'
import {
  expectWindowsConverged,
  openLocalPopout,
  openLocalSpace,
  readInstalledGraph,
  readLoadedDigests,
  readProtectedTsxIds,
  routesByModule,
  stubLocalModuleActivationApproval,
  tallyRoutes,
  unexplainedUnevaluated,
  withCoverageChange,
  writeCoverageExercise,
  type CoverageExercise
} from './helpers/local-modules-coverage'
import { expect, test } from './helpers/quirky-app'

const RENDERER_ROOT = 'src/renderer/src'
const BASELINE_PROTECTED_TSX = 140
const RELOAD_TIMEOUT = 120_000
const executable = process.env.QUIRKY_E2E_PACKAGED_EXECUTABLE

if (process.env.QUIRKY_LAB_REPORT_DIR !== undefined && !executable) {
  throw new Error('Local modules qualification requires QUIRKY_E2E_PACKAGED_EXECUTABLE')
}
test.skip(!executable, 'requires a packaged Quirky executable')

test.describe('packaged local modules source coverage', () => {
  test.use({ quirkyAppExtraArgs: ['--local-modules'] })

  test('evaluates a changed local implementation of every protected TSX file', async ({
    electronApp,
    registerPostElectronShutdownCleanup
  }, info) => {
    test.setTimeout(900_000)
    const ids = await readProtectedTsxIds()
    expect(ids.length).toBeGreaterThanOrEqual(BASELINE_PROTECTED_TSX)

    const page = await electronApp.firstWindow({ timeout: TIMEOUT })
    await expectPackagedEntry(electronApp, page, 'local-index.html')
    await page.waitForLoadState('domcontentloaded')
    const driver = await createLocalModulesProductDriver(electronApp, page)
    await openLocalPopout(electronApp, page)
    await openLocalSpace(electronApp, page)
    await expectWindowsConverged(() => driver.status(), ['index', 'popout', 'space'], TIMEOUT)

    // the folder is a checkout of the packaged sources holding only the changed files
    const source = await createLocalModulesFolder(ids)
    registerPostElectronShutdownCleanup(source.dispose)
    const expectedDigests = new Map<string, string>()
    for (const id of ids) {
      const edited = withCoverageChange(id, source.source(id))
      expectedDigests.set(id, createHash('sha256').update(edited).digest('hex'))
      await source.write(id, edited)
    }

    const restoreSource = await stubLocalModuleApproval(electronApp)
    const restoreActivation = await stubLocalModuleActivationApproval(electronApp)
    try {
      const attached = await driver.cli(['attach', RENDERER_ROOT, '--root', source.root])
      const id = bindingId(attached)
      expect(new Set(attached.preview?.moduleIds), 'selected the entire coverage cohort').toEqual(
        new Set(ids)
      )

      const planned = await driver.cli(['plan', id])
      const plan = planned.plan
      if (!plan) {
        throw new Error(`No activation plan for binding ${id}`)
      }
      const routes = routesByModule(plan, ids)
      // Compatible groups publish immediately; only the remaining changes need approval.
      const live = await driver.snapshot()
      for (const module of live.modules) {
        if (
          module.bindingId === id &&
          module.digest === expectedDigests.get(module.id) &&
          !routes.get(module.id)
        ) {
          routes.set(module.id, 'refresh')
        }
      }
      await info.attach('coverage-plan', {
        body: JSON.stringify({
          plan,
          revision: live.revision,
          live: live.modules.map(({ id }) => id)
        }),
        contentType: 'application/json'
      })
      const unrouted = ids.filter((moduleId) => {
        const route = routes.get(moduleId)
        return route === undefined || route === 'blocked'
      })
      expect(unrouted, 'every changed module must be covered by an applicable route').toEqual([])
      const counts = tallyRoutes(routes)

      const route = plan.action
      if (route !== 'reload-windows' && !allowedRoutes(plan).includes('reload-windows')) {
        throw new Error(`The plan needs ${route}, which this test must not apply`)
      }
      const applied = await driver.cli([
        'apply',
        plan.id,
        ...(route === 'reload-windows' ? [] : ['--route', 'reload-windows'])
      ])
      expect(applied.status.error, 'the plan must apply').toBeUndefined()
      await expectWindowsConverged(
        () => driver.status(),
        ['index', 'popout', 'space'],
        RELOAD_TIMEOUT
      )

      const snapshot = await driver.snapshot()
      const overlay = new Map(snapshot.modules.map((module) => [module.id, module.digest]))
      const missing = ids.filter(
        (moduleId) => overlay.get(moduleId) !== expectedDigests.get(moduleId)
      )
      expect(missing, 'every changed source digest must be published in the snapshot').toEqual([])

      const graph = await readInstalledGraph(electronApp)
      const windows = await readLoadedDigests(electronApp, ids, graph)
      expect(windows.map(({ entry }) => entry).sort()).toEqual(['index', 'popout', 'space'])
      const mismatched: string[] = []
      const notEvaluated: CoverageExercise['notEvaluated'] = []
      for (const moduleId of ids) {
        const expected = overlay.get(moduleId)
        const loaded = windows.flatMap(({ entry, digests }) => {
          const digest = digests[moduleId]
          return digest ? [{ entry, digest }] : []
        })
        const stale = loaded.filter(({ digest }) => digest !== expected)
        if (stale.length) {
          mismatched.push(`${moduleId} in ${stale.map(({ entry }) => entry).join(', ')}`)
        } else if (!loaded.length) {
          const reasons = windows.map(
            ({ entry, errors }) => `${entry}: ${errors[moduleId] ?? 'not evaluated'}`
          )
          notEvaluated.push({ id: moduleId, reason: reasons.join('; ') })
        }
      }

      const exercise: CoverageExercise = {
        sha: process.env.GITHUB_SHA ?? null,
        modules: ids.length,
        routes: counts,
        appliedRoute: 'reload-windows',
        windows: windows.map(({ entry }) => entry),
        evaluated: ids.length - notEvaluated.length - mismatched.length,
        notEvaluated
      }
      const path = await writeCoverageExercise(exercise, info.outputDir)
      await info.attach('coverage-exercise', { path, contentType: 'application/json' })
      expect(
        unexplainedUnevaluated(graph, notEvaluated),
        'a module no window evaluated must sit behind a lazy import'
      ).toEqual([])
      expect(mismatched, 'a window evaluated an implementation other than the changed one').toEqual(
        []
      )
      expect(
        windows.find(({ entry }) => entry === 'index')?.digests['src/renderer/src/main.tsx'],
        'the index window must boot the changed entry module'
      ).toBe(overlay.get('src/renderer/src/main.tsx'))

      await driver.cli(['detach', id])
      await expectHidden(electronApp)
    } finally {
      await restoreActivation()
      await restoreSource()
    }
  })
})

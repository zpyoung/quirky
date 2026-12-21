import type { LocalModuleResult } from '../../src/shared/local-modules/control'
import { quirkyCliResult } from './helpers/compiled-quirky-cli'
import {
  stubLocalModuleActivationApproval,
  withCoverageChange
} from './helpers/local-modules-coverage'
import { stubLocalModuleApproval } from './helpers/local-modules-product-driver'
import { bindingId, createLocalModulesFolder, expectHidden } from './helpers/local-modules-project'
import { test, expect } from './helpers/quirky-app'

const entry = 'src/renderer/src/main.tsx'
const list = 'src/renderer/src/components/sidebar/WorktreeList.tsx'

test.use({ seedTestRepo: false, quirkyAppExtraArgs: ['--local-modules'] })

test('boots an approved entry alongside a component with a dynamically selected hook', async ({
  electronApp,
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const cli = (...args: string[]) => quirkyCliResult<LocalModuleResult>(profile, ['dev', ...args])
  const folder = await createLocalModulesFolder([entry, list])
  registerPostElectronShutdownCleanup(folder.dispose)
  await folder.write(
    entry,
    `${folder.source(entry)}\ndocument.documentElement.dataset.localEntry = 'approved'\n`
  )
  await folder.write(list, withCoverageChange(list, folder.source(list)))
  const restoreSource = await stubLocalModuleApproval(electronApp)
  const restoreActivation = await stubLocalModuleActivationApproval(electronApp)
  try {
    const id = bindingId(await cli('attach', '--root', folder.root, 'src/renderer/src/'))
    const { plan } = await cli('plan', id)
    if (!plan) {
      throw new Error('The entry change needs a guarded boot plan')
    }
    expect(plan.action).toBe('reload-windows')
    expect(plan.groups.find((group) => group.moduleIds.includes(list))?.action).toBe('remount')
    const root = page.locator('html')
    await expect(root).not.toHaveAttribute('data-local-entry', 'approved')
    page.on('console', (message) => {
      if (message.type() === 'error') {
        console.error(message.text().slice(0, 500))
      }
    })
    page.on('pageerror', (error) => console.error(error.message))
    await cli('apply', plan.id)
    await expect(root).toHaveAttribute('data-local-entry', 'approved')
    await expect(page.locator('[data-sidebar-header-actions]')).toBeVisible()
    await expectHidden(electronApp)
  } finally {
    await restoreActivation()
    await restoreSource()
  }
})

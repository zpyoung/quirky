import path from 'node:path'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'
import type { Repo } from '../../src/shared/repo-types'

const MATCHING_PROJECT_COUNT = 240

function buildProjectPaths(): string[] {
  return Array.from({ length: MATCHING_PROJECT_COUNT }, (_, index) =>
    path.join(process.cwd(), '.e2e-settings-search', `project-${String(index).padStart(3, '0')}`)
  )
}

test.describe('Settings search responsiveness', () => {
  test('limits project results and opens the first without mounting other panes', async ({
    quirkyPage
  }) => {
    await waitForSessionReady(quirkyPage)

    await quirkyPage.evaluate(
      ({ projectPaths, projectCount }) => {
        const store = window.__store
        if (!store) {
          throw new Error('window.__store is not available')
        }
        const state = store.getState()
        const seedRepo = state.repos[0]
        if (!seedRepo) {
          throw new Error('Expected seeded repo for settings search regression')
        }
        const now = Date.now()
        const repos: Repo[] = Array.from({ length: projectCount }, (_, index) => ({
          ...seedRepo,
          id: `settings-search-repo-${index}`,
          path: projectPaths[index],
          displayName: `Project Long Search ${String(index).padStart(3, '0')}`,
          addedAt: now + index,
          upstream: null,
          hookSettings: undefined
        }))
        store.setState({ repos })
        state.openSettingsPage()
      },
      { projectPaths: buildProjectPaths(), projectCount: MATCHING_PROJECT_COUNT }
    )

    const searchInput = quirkyPage.getByPlaceholder('Search settings')
    await expect(searchInput).toBeVisible()
    await searchInput.fill('Project Long Search')

    const results = quirkyPage.getByRole('option', { name: /^Project Long Search \d{3}\b/ })
    await expect(results).toHaveCount(50)
    await expect(results.first()).toHaveAccessibleName(/^Project Long Search 000\b/)
    const projectPanes = quirkyPage.locator('section.scroll-mt-8[data-settings-section^="repo-"]')
    await expect(projectPanes).toHaveCount(0)

    await searchInput.press('Enter')
    await expect(projectPanes).toHaveCount(1)
    await expect(projectPanes).toHaveAttribute(
      'data-settings-section',
      'repo-settings-search-repo-0'
    )
  })
})

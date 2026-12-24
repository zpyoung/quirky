import { openSidebarWorkspaceComposer } from './helpers/sidebar-project-dialog'
/**
 * E2E tests for the "Create Workspace" flow in Quirky.
 *
 * Why: the old 'create-worktree' modal was replaced by the composer modal
 * (`activeModal === 'new-workspace-composer'`) in #710. A prior version of
 * this spec bypassed the UI entirely — it called `state.createWorktree(...)`
 * directly on the store — which is why the #1186 regression (a React #31
 * crash when `StartFromField` rendered the new `getBaseRefDefault` envelope
 * as JSX) shipped despite a green suite.
 *
 * The spec now drives the real user flow: open the composer, type a
 * workspace name, click Create, and assert the worktree actually
 * materialized and became active. See `tests/e2e/AGENTS.md` for the rule
 * that E2E assertions must target the DOM, not the store.
 *
 * Note: the original StartFromField regression guard was removed with #1191
 * (Tabbed Create Workspace), which deleted StartFromField/StartFromPicker
 * entirely. The render-error sweep below still catches any React #31-class
 * crash in whatever replaces it.
 */

import type { ConsoleMessage } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'
import {
  waitForSessionReady,
  waitForActiveWorktree,
  getActiveWorktreeId,
  ensureTerminalVisible,
  worktreeExists
} from './helpers/store'
import { installRuntimeCallStubs, type RuntimeCallStubGlobal } from './helpers/runtime-call-stubs'

test.describe('Create Workspace', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
    await waitForActiveWorktree(quirkyPage)
  })

  test('creates a worktree through the composer UI and activates it', async ({ quirkyPage }) => {
    const worktreeIdBefore = await getActiveWorktreeId(quirkyPage)

    // Capture render errors for the #1186 guard. React logs "Objects are not
    // valid as a React child" via console.error before throwing the
    // minified-production error #31; capture both paths so the test fails
    // loudly whether the build is dev or prod.
    const pageErrors: Error[] = []
    quirkyPage.on('pageerror', (err) => {
      pageErrors.push(err)
    })
    const consoleErrors: string[] = []
    const onConsole = (msg: ConsoleMessage): void => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text())
      }
    }
    quirkyPage.on('console', onConsole)

    const workspaceName = `e2e-create-${Date.now()}`

    try {
      // 1. Open the composer through the visible affordance so the lazy modal
      // mount path stays covered along with the composer body.
      await openSidebarWorkspaceComposer(quirkyPage)

      const dialog = quirkyPage.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
      await expect(dialog).toBeVisible()

      // Wait for the composer to settle. The card fires several async effects
      // on mount (detected-agent probe, name-field autofocus + hydration,
      // setup-hooks fetch). Clicking before those settle can race Radix's
      // FocusScope reparenting.
      await expect(dialog.locator('[data-workspace-name-input="true"]')).toBeVisible()

      // Force the `getBaseRefDefault` IPC to round-trip so any consumer that
      // renders the envelope (e.g. SourceControl) has a chance to crash
      // inside the open modal's React tree — the console/pageerror sweep
      // below is what catches #1186-class regressions now that the
      // StartFromField trigger no longer exists (#1191).
      await quirkyPage.evaluate(async () => {
        const repoId = Object.values(window.__store!.getState().worktreesByRepo).flat()[0]?.repoId
        if (!repoId) {
          return
        }
        await window.api.runtime.call({ method: 'repo.baseRefDefault', params: { repo: repoId } })
      })
      await quirkyPage.waitForTimeout(100)

      // 3. Type the workspace name into the unified smart-name input.
      // The composer's default mode is 'smart'; its placeholder advertises
      // multiple input shapes ("Type a name, #1234, branch, GitHub or
      // Linear URL"). Plain free-form text is treated as a workspace name
      // by submitQuick, which is what we want here.
      const nameInput = dialog.getByPlaceholder(/Type a name/i)
      await expect(nameInput).toBeVisible()
      await nameInput.fill(workspaceName)

      // 4. Click Create. submitQuick starts the background creation
      // (createWorktree IPC, then activateAndRevealWorktree) and closes the
      // modal via onCreated.
      const createButton = dialog.getByRole('button', { name: /Create (Workspace|Worktree)/i })
      await expect(createButton).toBeEnabled()
      await createButton.click()

      // 5. The modal closes once submitQuick completes successfully. If
      // something inside the flow threw (IPC failure, hook error), the modal
      // would stay open with a createError banner — catch that as a fail.
      await expect(dialog).toBeHidden({ timeout: 15_000 })

      // 6. The new worktree must actually exist on disk and in the store.
      await expect
        .poll(async () => worktreeExists(quirkyPage, workspaceName), {
          timeout: 10_000,
          message: `Worktree "${workspaceName}" did not appear in the store`
        })
        .toBe(true)

      // 7. The new worktree must become active (different from whatever was
      // active before we opened the composer).
      await expect
        .poll(
          async () => {
            const id = await getActiveWorktreeId(quirkyPage)
            return id !== null && id !== worktreeIdBefore
          },
          { timeout: 10_000, message: 'New worktree did not become the active worktree' }
        )
        .toBe(true)

      // 8. A terminal tab must auto-create for the new worktree. This is
      // the downstream signal that `activateAndRevealWorktree` actually
      // fired, not just that the store row exists.
      await ensureTerminalVisible(quirkyPage)

      // Final render-error sweep. Any render crash during the flow (whether
      // it tore down the modal or bubbled past it) shows up here.
      expect(pageErrors, `pageerror fired: ${pageErrors.map((e) => e.message).join(', ')}`).toEqual(
        []
      )
      const reactChildErrors = consoleErrors.filter((text) =>
        /Objects are not valid as a React child|Minified React error #31/i.test(text)
      )
      expect(reactChildErrors, `React render error: ${reactChildErrors.join(', ')}`).toEqual([])
    } finally {
      quirkyPage.off('console', onConsole)
      // Best-effort close if the test failed mid-flow and left the modal open.
      await quirkyPage
        .evaluate(() => {
          window.__store?.getState().closeModal()
        })
        .catch(() => {
          /* page may already be torn down */
        })
    }
  })

  test('creates an emoji-named worktree with a safe git branch', async ({ quirkyPage }) => {
    const workspaceName = '🚀🧪✨'

    try {
      await openSidebarWorkspaceComposer(quirkyPage)

      const dialog = quirkyPage.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
      await expect(dialog).toBeVisible()
      await expect(dialog.locator('[data-workspace-name-input="true"]')).toBeVisible()

      const nameInput = dialog.getByPlaceholder(/Type a name/i)
      await nameInput.fill(workspaceName)

      const createButton = dialog.getByRole('button', { name: /Create (Workspace|Worktree)/i })
      await expect(createButton).toBeEnabled()
      await createButton.click()

      await expect(dialog).toBeHidden({ timeout: 15_000 })
      await expect(quirkyPage.getByRole('option', { name: new RegExp(workspaceName) })).toBeVisible(
        {
          timeout: 10_000
        }
      )

      const branch = await quirkyPage.evaluate((displayName) => {
        const worktrees = Object.values(window.__store!.getState().worktreesByRepo).flat()
        return worktrees.find((worktree) => worktree.displayName === displayName)?.branch ?? null
      }, workspaceName)
      expect(branch).toBe('refs/heads/rocket-test-tube-sparkles')
    } finally {
      await quirkyPage
        .evaluate(() => {
          window.__store?.getState().closeModal()
        })
        .catch(() => {
          /* page may already be torn down */
        })
    }
  })

  test('enters the Korean flag with the flag_kr shortcode suggestion', async ({ quirkyPage }) => {
    try {
      await openSidebarWorkspaceComposer(quirkyPage)

      const dialog = quirkyPage.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
      const nameInput = dialog.getByPlaceholder(/Type a name/i)
      await expect(nameInput).toBeVisible()

      await nameInput.pressSequentially('Launch :flag_kr', { delay: 100 })
      const emojiSuggestions = quirkyPage.locator('[data-workspace-emoji-suggestions="true"]')
      const sourceSuggestions = quirkyPage.locator('[data-workspace-source-suggestions="true"]')
      await expect(emojiSuggestions).toBeVisible()
      await expect(emojiSuggestions.getByRole('option', { name: ':flag_kr:' })).toBeVisible()
      await expect(emojiSuggestions).toHaveAttribute('data-side', 'top')
      await expect(sourceSuggestions).toBeVisible()
      await expect(sourceSuggestions).toHaveAttribute('data-side', 'bottom')
      // Keep both independently positioned suggestion surfaces visible in proof recordings.
      await quirkyPage.waitForTimeout(750)

      await nameInput.pressSequentially(':')
      await expect(nameInput).toHaveValue('Launch 🇰🇷')
      await expect(quirkyPage.getByRole('option', { name: /:flag_kr:/i })).toHaveCount(0)
      await nameInput.pressSequentially(' experiment')
      await expect(nameInput).toHaveValue('Launch 🇰🇷 experiment')
      // Keep the asserted result visible in retained proof recordings.
      await quirkyPage.waitForTimeout(750)
    } finally {
      await quirkyPage
        .evaluate(() => {
          window.__store?.getState().closeModal()
        })
        .catch(() => {
          /* page may already be torn down */
        })
    }
  })

  test('shows a failed workspace entry when worktree creation fails', async ({ quirkyPage }) => {
    await quirkyPage.evaluate(() => {
      const store = window.__store
      if (!store) {
        throw new Error('window.__store is not available')
      }
      const originalCreateWorktree = store.getState().createWorktree
      ;(
        window as unknown as {
          __restoreCreateWorktree?: () => void
        }
      ).__restoreCreateWorktree = () => {
        store.setState({ createWorktree: originalCreateWorktree })
      }
      store.setState({
        createWorktree: async () => {
          throw new Error('could not resolve a default base ref for the E2E fixture')
        }
      })
    })

    try {
      const workspaceName = `e2e-create-failure-${Date.now()}`

      await openSidebarWorkspaceComposer(quirkyPage)

      const dialog = quirkyPage.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
      await expect(dialog).toBeVisible()
      await expect(dialog.locator('[data-workspace-name-input="true"]')).toBeVisible()

      const nameInput = dialog.getByPlaceholder(/Type a name/i)
      await expect(nameInput).toBeVisible()
      await nameInput.fill(workspaceName)

      const createButton = dialog.getByRole('button', { name: /Create (Workspace|Worktree)/i })
      await expect(createButton).toBeEnabled()
      await createButton.click()

      await expect(dialog).toBeHidden()
      const failedWorkspace = quirkyPage.getByRole('button', {
        name: new RegExp(`${workspaceName} Quirky could not resolve a usable base ref`)
      })
      await expect(failedWorkspace).toBeVisible()
      await expect(quirkyPage.getByText('Couldn’t create worktree')).toBeVisible()
      await expect(failedWorkspace).toContainText(
        'Quirky could not resolve a usable base ref for this workspace.'
      )
      await expect(quirkyPage.getByText(/Create an initial commit/).first()).toBeVisible()
      await expect(quirkyPage.getByRole('button', { name: 'Retry' })).toBeVisible()
    } finally {
      await quirkyPage
        .evaluate(() => {
          ;(
            window as unknown as {
              __restoreCreateWorktree?: () => void
            }
          ).__restoreCreateWorktree?.()
          window.__store?.getState().closeModal()
        })
        .catch(() => {
          /* page may already be torn down */
        })
    }
  })

  test('reuses a resolved pasted GitHub URL when quick create submits', async ({
    electronApp,
    quirkyPage
  }) => {
    const title = `E2E smart URL resolution ${Date.now()}`
    const url = 'https://github.com/stablyai/orca/pull/2049'
    const linkedWorkspacePattern = new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))

    try {
      await openSidebarWorkspaceComposer(quirkyPage)

      const dialog = quirkyPage.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
      await expect(dialog).toBeVisible()
      await expect(dialog.locator('[data-workspace-name-input="true"]')).toBeVisible()

      await installRuntimeCallStubs(electronApp)
      await electronApp.evaluate(
        ({ ipcMain }, { title, url }) => {
          const counters = globalThis as unknown as {
            __smartGitHubLookupCount: number
            __smartResolvePrBaseCount: number
          }
          counters.__smartGitHubLookupCount = 0
          counters.__smartResolvePrBaseCount = 0
          const stubs = (globalThis as RuntimeCallStubGlobal).__quirkyE2eRuntimeStubs!
          stubs['github.workItemByOwnerRepo'] = ({ number }) => {
            counters.__smartGitHubLookupCount += 1
            return {
              id: `e2e-pr-${String(number)}`,
              type: 'pr',
              number,
              title,
              state: 'open',
              url,
              labels: [],
              updatedAt: '2026-05-26T00:00:00.000Z',
              author: 'e2e',
              repoId: 'e2e-repo'
            }
          }
          // Why: the fixture repo has no remote and its default branch name
          // depends on the host's git init.defaultBranch (main vs master), so
          // resolve the PR base to HEAD, which always exists regardless.
          type InvokeHandler = (event: unknown, args: { method: string }) => unknown
          const runtimeCall = (
            ipcMain as unknown as { _invokeHandlers?: Map<string, InvokeHandler> }
          )._invokeHandlers?.get('runtime:call')
          if (!runtimeCall) {
            throw new Error('Missing runtime:call IPC handler')
          }
          ipcMain.removeHandler('runtime:call')
          ipcMain.handle('runtime:call', (event, args) => {
            if (args.method !== 'worktree.resolvePrBase') {
              return runtimeCall(event, args)
            }
            counters.__smartResolvePrBaseCount += 1
            return {
              id: 'e2e',
              ok: true,
              result: { baseBranch: 'HEAD' },
              _meta: { runtimeId: 'e2e' }
            }
          })
        },
        { title, url }
      )

      const nameInput = dialog.getByPlaceholder(/Type a name/i)
      await expect(nameInput).toBeVisible()
      await nameInput.fill(url)

      await expect
        .poll(() =>
          electronApp.evaluate(() => {
            const counters = globalThis as unknown as {
              __smartGitHubLookupCount?: number
              __smartResolvePrBaseCount?: number
            }
            return {
              githubLookupCount: counters.__smartGitHubLookupCount ?? -1,
              resolvePrBaseCount: counters.__smartResolvePrBaseCount ?? -1
            }
          })
        )
        .toEqual({ githubLookupCount: 1, resolvePrBaseCount: 0 })
      const createButton = dialog.getByRole('button', { name: /Create (Workspace|Worktree)/i })
      await expect(createButton).toBeEnabled()
      await createButton.click()

      await expect(dialog).toBeHidden({ timeout: 15_000 })
      await expect(quirkyPage.getByRole('option', { name: linkedWorkspacePattern })).toBeVisible({
        timeout: 10_000
      })
      await expect(quirkyPage.getByRole('option', { name: url })).toHaveCount(0)
      await expect(quirkyPage.getByText('Linked PR #2049')).toBeVisible()
      // Why: quick create reuses the single GitHub lookup from typing (no
      // redundant re-fetch), and since #5733 ("Create PR worktrees from the PR
      // head") it resolves the PR start point exactly once at submit time — so
      // the base resolves once here rather than being skipped.
      await expect
        .poll(() =>
          electronApp.evaluate(() => {
            const counters = globalThis as unknown as {
              __smartGitHubLookupCount?: number
              __smartResolvePrBaseCount?: number
            }
            return {
              githubLookupCount: counters.__smartGitHubLookupCount ?? -1,
              resolvePrBaseCount: counters.__smartResolvePrBaseCount ?? -1
            }
          })
        )
        .toEqual({ githubLookupCount: 1, resolvePrBaseCount: 1 })
    } finally {
      await quirkyPage
        .evaluate(() => {
          window.__store?.getState().closeModal()
        })
        .catch(() => {
          /* page may already be torn down */
        })
    }
  })

  test('names the workspace after the PR title when the pasted URL suggestion is selected', async ({
    electronApp,
    quirkyPage
  }) => {
    const title = `E2E selected URL resolution ${Date.now()}`
    const url = 'https://github.com/stablyai/orca/pull/2050'
    const linkedWorkspacePattern = new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))

    try {
      await openSidebarWorkspaceComposer(quirkyPage)

      const dialog = quirkyPage.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
      await expect(dialog).toBeVisible()
      await expect(dialog.locator('[data-workspace-name-input="true"]')).toBeVisible()

      await installRuntimeCallStubs(electronApp)
      await electronApp.evaluate(
        ({ ipcMain }, { title, url }) => {
          const stubs = (globalThis as RuntimeCallStubGlobal).__quirkyE2eRuntimeStubs!
          stubs['github.workItemByOwnerRepo'] = ({ number }) => ({
            id: `e2e-pr-${String(number)}`,
            type: 'pr',
            number,
            title,
            state: 'open',
            url,
            labels: [],
            updatedAt: '2026-05-26T00:00:00.000Z',
            author: 'e2e',
            repoId: 'e2e-repo'
          })
          // Why: the fixture repo has no remote and its default branch name
          // depends on the host's git init.defaultBranch (main vs master), so
          // resolve the PR base to HEAD, which always exists regardless.
          type InvokeHandler = (event: unknown, args: { method: string }) => unknown
          const runtimeCall = (
            ipcMain as unknown as { _invokeHandlers?: Map<string, InvokeHandler> }
          )._invokeHandlers?.get('runtime:call')
          if (!runtimeCall) {
            throw new Error('Missing runtime:call IPC handler')
          }
          ipcMain.removeHandler('runtime:call')
          ipcMain.handle('runtime:call', (event, args) => {
            if (args.method !== 'worktree.resolvePrBase') {
              return runtimeCall(event, args)
            }
            return {
              id: 'e2e',
              ok: true,
              result: { baseBranch: 'HEAD' },
              _meta: { runtimeId: 'e2e' }
            }
          })
        },
        { title, url }
      )

      const nameInput = dialog.getByPlaceholder(/Type a name/i)
      await expect(nameInput).toBeVisible()
      await nameInput.fill(url)

      // Why: this is the regression PR #4900 missed — selecting the resolved
      // suggestion row (instead of submitting the raw URL) must not leave the
      // pasted URL behind as the workspace name. The suggestion popover is
      // portaled outside the dialog element, so locate it page-wide.
      const suggestion = quirkyPage.getByRole('option', { name: linkedWorkspacePattern })
      await expect(suggestion).toBeVisible()
      await quirkyPage.keyboard.press('Enter')

      const createButton = dialog.getByRole('button', { name: /Create (Workspace|Worktree)/i })
      await expect(createButton).toBeEnabled()
      await createButton.click()

      await expect(dialog).toBeHidden({ timeout: 15_000 })
      await expect(quirkyPage.getByRole('option', { name: linkedWorkspacePattern })).toBeVisible({
        timeout: 10_000
      })
      await expect(quirkyPage.getByRole('option', { name: /https-github/i })).toHaveCount(0)
      await expect(quirkyPage.getByText('Linked PR #2050')).toBeVisible()
    } finally {
      await quirkyPage
        .evaluate(() => {
          window.__store?.getState().closeModal()
        })
        .catch(() => {
          /* page may already be torn down */
        })
    }
  })
})

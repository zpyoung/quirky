import type { Page } from '@stablyai/playwright-test'
import type { GitStatusResult } from '../../../src/shared/git-status-types'

type AdmissionTier = 'interactive' | 'status' | 'background'

declare global {
  // oxlint-disable-next-line typescript-eslint/consistent-type-definitions -- declaration merging requires interface
  interface Window {
    __readGitStatus: (
      worktreePath: string,
      admissionTier?: AdmissionTier
    ) => Promise<GitStatusResult>
  }
}

/** Gives page callbacks the same `git.status` runtime call the window's own polls make. */
export async function installGitStatusReader(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__readGitStatus = async (worktreePath, admissionTier) => {
      const response = await window.api.runtime.call({
        method: 'git.status',
        params: { worktree: `path:${worktreePath}`, admissionTier }
      })
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: git.status answers with GitStatusResult.
      return response.result as GitStatusResult
    }
  })
}

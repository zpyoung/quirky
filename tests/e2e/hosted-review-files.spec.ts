import type { ElectronApplication } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'
import { RUNTIME_PROTOCOL_VERSION } from '../../src/shared/protocol-version'
import type { GitHubWorkItem, GitHubWorkItemDetails } from '../../src/shared/github/work-item-types'
import type { GitLabWorkItem, GitLabWorkItemDetails } from '../../src/shared/gitlab-types'
import { installRuntimeCallStubs, type RuntimeCallStubGlobal } from './helpers/runtime-call-stubs'

const OWNER = 'review-fixture-owner'
const GH_TITLE = 'Paired change to the workflow'
const GL_TITLE = 'GitLab removal for review'
const FILE = 'src/fixture/workflow.ts'
const BASE = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)
const ATTACHMENT_ID = 'ce11040a-fb66-4289-927f-547b16dfc488'
const ATTACHMENT_URL = `https://github.com/user-attachments/assets/${ATTACHMENT_ID}`
const SIGNED_IMAGE = `https://private-user-images.githubusercontent.com/12/34-${ATTACHMENT_ID}.png?jwt=fixture.payload.signature`
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

async function installHostedReviewFixture(app: ElectronApplication) {
  await installRuntimeCallStubs(app)
  await app.evaluate(
    ({ ipcMain }, { owner, base, head, path, protocol, asset, attachmentUrl, signedImage }) => {
      const routedReads: { selector: string; method: string; repo: string | undefined }[] = []
      const gate = new Promise<void>((release) => {
        Object.defineProperty(globalThis, 'hostedReviewControls', {
          configurable: true,
          value: { release, routedReads }
        })
      })
      ipcMain.removeHandler('runtimeEnvironments:call')
      ipcMain.handle(
        'runtimeEnvironments:call',
        async (
          _event,
          args: {
            selector: string
            method: string
            params?: { repo?: string }
          }
        ) => {
          const { selector, method, params } = args
          const ok = (result: unknown) => ({
            id: 'review-fixture',
            ok: true,
            result,
            _meta: { runtimeId: 'review-fixture' }
          })
          if (selector !== owner) {
            throw new Error(`Unexpected review owner ${selector}`)
          }
          if (method === 'status.get') {
            return ok({
              protocolVersion: protocol,
              minCompatibleMobileVersion: protocol,
              capabilities: []
            })
          }
          switch (method) {
            case 'github.workItemDetails': {
              routedReads.push({ selector, method, repo: params?.repo })
              await gate
              const item: Omit<GitHubWorkItem, 'repoId'> = {
                id: 'e2e-pr-73',
                type: 'pr',
                number: 73,
                title: 'Paired change to the workflow',
                url: 'https://github.com/e2e/review/pull/73',
                state: 'open',
                labels: [],
                updatedAt: '2026-10-02T01:00:00Z',
                author: 'e2e',
                branchName: 'topic',
                baseRefName: 'main',
                mergeable: 'MERGEABLE'
              }
              const details: GitHubWorkItemDetails = {
                item,
                body: `Review the pipeline fixture.\n\n![Private screenshot](${attachmentUrl})`,
                attachmentImageUrls: { [asset]: signedImage },
                comments: [],
                headSha: head,
                baseSha: base,
                files: [{ path, status: 'modified', additions: 1, deletions: 1, isBinary: false }]
              }
              return ok(details)
            }
            case 'github.prFileContents':
              routedReads.push({ selector, method, repo: params?.repo })
              return ok({
                original: 'export const pipeline = 1\n',
                modified: 'export const pipeline = 2\n'
              })
            case 'github.prChecks':
            case 'github.listAssignableUsers':
              return ok([])
            case 'github.viewer':
              return ok({ login: 'e2e', avatarUrl: '' })
            default:
              return ok(null)
          }
        }
      )
      const stubs = (globalThis as RuntimeCallStubGlobal).__quirkyE2eRuntimeStubs!
      stubs['github.workItemDetails'] = () => {
        throw new Error('Paired GitHub details reached the local runtime')
      }
      stubs['github.prFileContents'] = () => {
        throw new Error('Paired GitHub files reached the local runtime')
      }
      stubs['gitlab.workItemDetails'] = async () => {
        await gate
        const details: GitLabWorkItemDetails = {
          item: {
            id: 'e2e-mr-91',
            number: 91,
            type: 'mr',
            title: 'GitLab removal for review',
            state: 'opened',
            url: 'https://gitlab.example.test/e2e/review/-/merge_requests/91',
            labels: [],
            updatedAt: '2026-10-02T01:00:00Z',
            author: 'e2e',
            mergeable: 'MERGEABLE'
          },
          body: 'Remove the old workflow.',
          comments: [],
          headSha: head,
          baseSha: base,
          files: [
            {
              path,
              status: 'removed',
              additions: 0,
              deletions: 1,
              isBinary: false,
              diff: '@@ -1 +0,0 @@\n-export const pipeline = 1'
            }
          ]
        }
        return details
      }
    },
    {
      owner: OWNER,
      base: BASE,
      head: HEAD,
      path: FILE,
      protocol: RUNTIME_PROTOCOL_VERSION,
      asset: ATTACHMENT_ID,
      attachmentUrl: ATTACHMENT_URL,
      signedImage: SIGNED_IMAGE
    }
  )
}

async function releaseReviewFixture(app: ElectronApplication) {
  await app.evaluate(() => {
    const fixture = Reflect.get(globalThis, 'hostedReviewControls')
    fixture.release()
  })
}

test('paired GitHub Review loads Files and retains inline or split layout with the tree hidden', async ({
  electronApp,
  quirkyPage,
  testRepoPath
}) => {
  await waitForSessionReady(quirkyPage)
  await installHostedReviewFixture(electronApp)
  await quirkyPage.route('https://private-user-images.githubusercontent.com/**', (route) => {
    if (route.request().url() !== SIGNED_IMAGE) {
      return route.abort()
    }
    return route.fulfill({ contentType: 'image/png', body: Buffer.from(PNG, 'base64') })
  })
  const repoId = await quirkyPage.evaluate(
    ({ repoPath, owner, title }) => {
      const state = window.__store?.getState()
      const repo = state?.repos.find((entry) => entry.path === repoPath)
      if (!state || !repo) {
        throw new Error('Fixture repository is not ready')
      }
      const hostId = `runtime:${owner}` as const
      state.openTaskPage(
        {
          taskSource: 'github',
          preselectedRepoId: repo.id,
          openGitHubInitialTab: 'files',
          openGitHubSourceContext: {
            kind: 'task-source',
            provider: 'github',
            hostId,
            projectId: 'review-fixture',
            repoId: repo.id
          },
          openGitHubWorkItem: {
            id: 'e2e-pr-73',
            type: 'pr',
            number: 73,
            title,
            repoId: repo.id,
            url: 'https://github.com/e2e/review/pull/73',
            state: 'open',
            labels: [],
            updatedAt: '2026-10-02T01:00:00Z',
            author: 'e2e',
            branchName: 'topic',
            baseRefName: 'main'
          }
        },
        { recordTasksInteraction: false }
      )
      return repo.id
    },
    { owner: OWNER, repoPath: testRepoPath, title: GH_TITLE }
  )
  await expect(quirkyPage.getByRole('heading', { name: GH_TITLE })).toBeVisible()
  await expect(quirkyPage.getByRole('status', { name: 'Loading changed files' })).toBeVisible()
  await releaseReviewFixture(electronApp)
  const options = quirkyPage.getByRole('button', { name: 'Diff options' })
  await expect(options).toBeVisible()
  const tree = quirkyPage.getByRole('complementary')
  await tree.getByRole('button', { name: 'Collapse file tree' }).click()
  await expect(quirkyPage.getByRole('button', { name: 'Show file tree' })).toBeVisible()
  await options.click()
  await quirkyPage.getByRole('menuitemradio', { name: 'Side by Side' }).click()
  await expect(options).toHaveText('Side by Side')
  await options.click()
  await quirkyPage.getByRole('menuitemradio', { name: 'Inline' }).click()
  await expect(options).toHaveText('Inline')
  await quirkyPage.getByRole('button', { name: 'Show file tree' }).click()
  await expect(tree.getByRole('button', { name: 'Collapse file tree' })).toBeVisible()
  await expect(quirkyPage.getByRole('button', { name: 'Copy GitHub link' })).toBeVisible()
  await expect
    .poll(() =>
      electronApp.evaluate(() => Reflect.get(globalThis, 'hostedReviewControls').routedReads)
    )
    .toEqual(
      expect.arrayContaining([
        { selector: OWNER, method: 'github.workItemDetails', repo: repoId },
        { selector: OWNER, method: 'github.prFileContents', repo: repoId }
      ])
    )
  await quirkyPage.getByRole('tab', { name: 'Conversation' }).click()
  const screenshot = quirkyPage.getByRole('img', { name: 'Private screenshot' })
  await expect(screenshot).toBeVisible()
  await expect(screenshot).toHaveJSProperty('naturalWidth', 1)
  await expect(quirkyPage.getByRole('link', { name: 'Private screenshot' })).toHaveAttribute(
    'href',
    ATTACHMENT_URL
  )
})

test('GitLab Review shows the MR controls and the Files skeleton before the hosted patch arrives', async ({
  electronApp,
  quirkyPage,
  testRepoPath
}) => {
  await waitForSessionReady(quirkyPage)
  await installHostedReviewFixture(electronApp)
  await quirkyPage.evaluate(
    ({ repoPath, title }) => {
      const state = window.__store?.getState()
      const repo = state?.repos.find((entry) => entry.path === repoPath)
      if (!state || !repo) {
        throw new Error('Fixture repository is not ready')
      }
      const item: GitLabWorkItem = {
        id: 'e2e-mr-91',
        type: 'mr',
        number: 91,
        title,
        state: 'opened',
        repoId: repo.id,
        url: 'https://gitlab.example.test/e2e/review/-/merge_requests/91',
        labels: [],
        updatedAt: '2026-10-02T01:00:00Z',
        author: 'e2e',
        projectRef: { host: 'gitlab.example.test', path: 'e2e/review' }
      }
      state.openTaskPage(
        { taskSource: 'gitlab', preselectedRepoId: repo.id, openGitLabWorkItem: item },
        { recordTasksInteraction: false }
      )
    },
    { repoPath: testRepoPath, title: GL_TITLE }
  )
  const dialog = quirkyPage.getByRole('dialog')
  await expect(
    dialog.getByRole('banner').getByRole('heading', { name: GL_TITLE, exact: true })
  ).toBeVisible()
  await dialog.getByRole('tab', { name: 'Files' }).click()
  await expect(dialog.getByRole('status', { name: 'Loading changed files' })).toBeVisible()
  await releaseReviewFixture(electronApp)
  const reviewedFile = dialog.getByRole('group', { name: FILE, exact: true })
  await expect(reviewedFile.getByText(FILE, { exact: true })).toBeVisible()
  await expect(reviewedFile.getByText('-export const pipeline = 1', { exact: false })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Open in GitLab' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Merge', exact: true })).toBeVisible()
})

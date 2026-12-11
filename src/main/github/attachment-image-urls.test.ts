import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getGitHubAttachmentImageUrls } from './attachment-image-urls'

const mocks = vi.hoisted(() => ({ gh: vi.fn() }))
vi.mock('./gh-utils', () => ({ ghExecFileAsync: mocks.gh }))
vi.mock('./rate-limit', () => ({
  noteRepositoryRateLimitSpend: vi.fn(),
  repositoryRateLimitGuard: () => ({ blocked: false })
}))

const ASSET = 'ce11040a-fb66-4289-927f-547b16dfc488'
const OTHER_ASSET = '020ad927-4061-403f-aaed-2ef148de5ef6'
const body = `![Screenshot](https://github.com/user-attachments/assets/${ASSET})`
const signed = `https://private-user-images.githubusercontent.com/12/34-${ASSET}.png?jwt=fixture.payload.signature`
const other = `https://private-user-images.githubusercontent.com/12/34-${OTHER_ASSET}.png?jwt=fixture.payload.signature`
const repository = { host: 'github.com', owner: 'fixture', repo: 'review' }

beforeEach(() => {
  mocks.gh.mockReset()
})
describe('GitHub attachment image reads', () => {
  it('hydrates the exact asset only from the matching authenticated body, without a cache', async () => {
    mocks.gh.mockResolvedValue({
      stdout: JSON.stringify({
        data: {
          nodes: [
            { id: 'issue', bodyHTML: `<img src="${other}"><img src="${signed}">` },
            { id: 'elsewhere', bodyHTML: `<img src="${signed}">` }
          ]
        }
      })
    })
    const targets = [
      { nodeId: 'issue', body },
      { nodeId: 'comment', body: 'Ordinary comment' }
    ]
    expect(await getGitHubAttachmentImageUrls(targets, repository, { host: 'github.com' })).toEqual(
      new Map([['issue', { [ASSET]: signed }]])
    )
    expect(mocks.gh).toHaveBeenCalledExactlyOnceWith(
      ['api', 'graphql', '--input', '-'],
      expect.objectContaining({ host: 'github.com' })
    )
    expect(JSON.parse(mocks.gh.mock.calls[0][1].stdin)).toMatchObject({
      variables: { ids: ['issue'] }
    })
  })

  it('makes no additional read for ordinary Markdown', async () => {
    await expect(
      getGitHubAttachmentImageUrls(
        [{ nodeId: 'issue', body: '![Public](https://example.test/photo.png)' }],
        repository,
        {}
      )
    ).resolves.toBeUndefined()
    expect(mocks.gh).not.toHaveBeenCalled()
  })

  it('leaves the public link when the provider only renders unrelated sources', async () => {
    mocks.gh.mockResolvedValue({
      stdout: JSON.stringify({
        data: {
          nodes: [
            {
              id: 'issue',
              bodyHTML: `<img src="${other}"><img src="https://images.example.test/${ASSET}.png">`
            }
          ]
        }
      })
    })
    await expect(
      getGitHubAttachmentImageUrls([{ nodeId: 'issue', body }], repository, {})
    ).resolves.toBeUndefined()
  })
})

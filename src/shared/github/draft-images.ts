export const GITHUB_DRAFT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif'] as const
export type GitHubDraftImageMimeType = (typeof GITHUB_DRAFT_IMAGE_TYPES)[number]
export type GitHubDraftImage = { mimeType: GitHubDraftImageMimeType; base64: string }
export const GITHUB_DRAFT_IMAGE_LIMIT = 4
// Base64 of 512 KiB leaves room for Markdown and framing in a sealed 1 MiB paired request.
export const GITHUB_DRAFT_IMAGE_MAX_BYTES = 512 * 1024
export const GITHUB_DRAFT_IMAGE_MAX_BASE64_LENGTH = 4 * Math.ceil(GITHUB_DRAFT_IMAGE_MAX_BYTES / 3)
export const INVALID_GITHUB_DRAFT_IMAGE =
  'Attach up to four PNG, JPEG, or GIF images totaling 512 KiB.'
export const GITHUB_DRAFT_IMAGES_RUNTIME_CAPABILITY = 'github.draftImages.v1' as const
export const GITHUB_DRAFT_IMAGES_UPDATE_REQUIRED =
  'Uploading GitHub images requires a newer Quirky server. The draft was not published.'

export function isGitHubDraftImageMimeType(value: string): value is GitHubDraftImageMimeType {
  return value === 'image/png' || value === 'image/jpeg' || value === 'image/gif'
}

export function githubDraftImageBytes(base64: string, start = 0): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return ((base64.length - start) * 3) / 4 - padding
}

export function parseGitHubDraftImageDataUrl(url: string): GitHubDraftImage | null {
  if (url.length > GITHUB_DRAFT_IMAGE_MAX_BASE64_LENGTH + 32) {
    return null
  }
  const match = /^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url)
  return match && isGitHubDraftImageMimeType(match[1])
    ? { mimeType: match[1], base64: match[2] }
    : null
}

export function appendGitHubDraftImages(body: string, imageUrls: readonly string[]): string {
  if (imageUrls.length === 0) {
    return body
  }
  return [body, ...imageUrls.map((src, index) => `![Pasted image ${index + 1}](${src})`)].join(
    '\n\n'
  )
}

export function mightContainGitHubDraftImages(markdown: string | undefined): boolean {
  return Boolean(markdown?.includes('data:image/'))
}

export type GitHubAttachmentImageUrls = Record<string, string>

const GITHUB_BASE = 'https://github.com/'
const UUID = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
const ASSET_PATH = `(?:user-attachments/assets/|[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/assets/[0-9]+/)(${UUID})`
const ASSET_URL = new RegExp(`^${ASSET_PATH}$`, 'i')
const ASSET_IN_MARKDOWN = new RegExp(`https://github\\.com/${ASSET_PATH}(?![\\w./%-])`, 'gi')
const SIGNED_IMAGE_PATH = new RegExp(
  `^/[0-9]+/(?:[0-9]+-)?(${UUID})\\.(?:png|jpe?g|gif|webp|avif|bmp)$`,
  'i'
)
const SIGNATURE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

export function githubAttachmentAssetId(original: string): string | null {
  return original.startsWith(GITHUB_BASE)
    ? (ASSET_URL.exec(original.slice(GITHUB_BASE.length))?.[1]?.toLowerCase() ?? null)
    : null
}

export function* githubAttachmentIdsInMarkdown(body: string): Iterable<string> {
  for (const match of body.matchAll(ASSET_IN_MARKDOWN)) {
    yield match[1].toLowerCase()
  }
}

export function githubSignedAttachmentImageId(source: string): string | null {
  if (
    !source.startsWith('https://private-user-images.githubusercontent.com/') ||
    source.length > 4096
  ) {
    return null
  }
  try {
    const url = new URL(source)
    const id = SIGNED_IMAGE_PATH.exec(url.pathname)?.[1]
    const signature = url.searchParams.get('jwt')
    return id && !url.hash && signature && SIGNATURE.test(signature) ? id.toLowerCase() : null
  } catch {
    return null
  }
}

export function resolveGitHubAttachmentImageSource(
  original: string,
  imageUrls: GitHubAttachmentImageUrls | undefined
): string {
  if (!imageUrls) {
    return original
  }
  const id = githubAttachmentAssetId(original)
  const imageUrl = id ? imageUrls[id] : undefined
  return imageUrl && githubSignedAttachmentImageId(imageUrl) === id ? imageUrl : original
}

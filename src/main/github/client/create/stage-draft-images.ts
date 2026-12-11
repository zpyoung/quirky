import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import type { Nodes } from 'mdast'
import { detectImageFileSignature } from '../../../image-file-signature'
import {
  type GitHubDraftImage,
  GITHUB_DRAFT_IMAGE_LIMIT,
  GITHUB_DRAFT_IMAGE_MAX_BYTES,
  INVALID_GITHUB_DRAFT_IMAGE,
  githubDraftImageBytes,
  mightContainGitHubDraftImages,
  parseGitHubDraftImageDataUrl
} from '../../../../shared/github/draft-images'

export type GitHubInlineDraftImage = {
  image: GitHubDraftImage
  start: number
  end: number
  alt: string
  title?: string
}
export type GitHubStagedDraftBody = { body: string; args: string[] }

export class InvalidGitHubDraftImage extends Error {
  constructor() {
    super(INVALID_GITHUB_DRAFT_IMAGE)
  }
}

export const GITHUB_CLI_DRAFT_IMAGE_UPDATE_REQUIRED =
  'This GitHub CLI cannot upload attachments. Update gh and publish the draft again.'

export function githubCliLacksDraftImageSupport(stderr: string): boolean {
  return /\bunknown flag: --attach\b/i.test(stderr)
}

const markdownParser = unified().use(remarkParse)

export function readGitHubDraftImages(body: string): GitHubInlineDraftImage[] {
  if (!mightContainGitHubDraftImages(body)) {
    return []
  }
  const images: GitHubInlineDraftImage[] = []
  let total = 0
  const visit = (node: Nodes): void => {
    if (node.type === 'image' && node.url.startsWith('data:')) {
      const image = parseGitHubDraftImageDataUrl(node.url)
      const { start, end } = node.position ?? {}
      if (
        !image ||
        start?.offset === undefined ||
        end?.offset === undefined ||
        images.length >= GITHUB_DRAFT_IMAGE_LIMIT
      ) {
        throw new InvalidGitHubDraftImage()
      }
      total += githubDraftImageBytes(image.base64)
      if (total > GITHUB_DRAFT_IMAGE_MAX_BYTES) {
        throw new InvalidGitHubDraftImage()
      }
      images.push({
        image,
        start: start.offset,
        end: end.offset,
        alt: node.alt ?? '',
        title: node.title ?? undefined
      })
    } else if (
      node.type === 'html' &&
      /<img\b[^>]*\bsrc\s*=\s*['"]?data:image\//i.test(node.value)
    ) {
      throw new InvalidGitHubDraftImage()
    } else if ('children' in node) {
      node.children.forEach(visit)
    }
  }
  visit(markdownParser.parse(body))
  return images
}

export async function stageGitHubDraftBody(
  directory: string,
  body: string,
  images: readonly GitHubInlineDraftImage[] = readGitHubDraftImages(body)
): Promise<GitHubStagedDraftBody> {
  if (images.length === 0) {
    return { body, args: [] }
  }
  const args: string[] = []
  const parts: string[] = []
  let offset = 0
  for (const [index, { image, start, end, alt, title }] of images.entries()) {
    const bytes = Buffer.from(image.base64, 'base64')
    const format = detectImageFileSignature(bytes)
    if (
      !format ||
      format.mimeType !== image.mimeType ||
      bytes.toString('base64') !== image.base64
    ) {
      throw new InvalidGitHubDraftImage()
    }
    const path = join(directory, `image-${index + 1}.${format.extension}`)
    await writeFile(path, bytes, { mode: 0o600, flag: 'wx' })
    args.push('--attach', path)
    const safeAlt = alt.replace(/[\\[\]]/g, '\\$&').replace(/[\r\n]+/g, ' ')
    const safeTitle = title ? ` "${title.replace(/["\\]/g, '\\$&').replace(/[\r\n]+/g, ' ')}"` : ''
    parts.push(body.slice(offset, start), `![${safeAlt}](<${path}>${safeTitle})`)
    offset = end
  }
  parts.push(body.slice(offset))
  return { body: parts.join(''), args }
}

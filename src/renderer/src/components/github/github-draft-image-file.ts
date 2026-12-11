import {
  GITHUB_DRAFT_IMAGE_LIMIT,
  GITHUB_DRAFT_IMAGE_MAX_BASE64_LENGTH,
  GITHUB_DRAFT_IMAGE_MAX_BYTES,
  INVALID_GITHUB_DRAFT_IMAGE,
  isGitHubDraftImageMimeType
} from '../../../../shared/github/draft-images'

export function readGitHubDraftImageFile(file: File, markdown: string): Promise<string> {
  const count = markdown.match(/data:image\//g)?.length ?? 0
  if (
    !isGitHubDraftImageMimeType(file.type) ||
    file.size > GITHUB_DRAFT_IMAGE_MAX_BYTES ||
    markdown.length + 4 * Math.ceil(file.size / 3) > GITHUB_DRAFT_IMAGE_MAX_BASE64_LENGTH ||
    count >= GITHUB_DRAFT_IMAGE_LIMIT
  ) {
    return Promise.reject(new Error(INVALID_GITHUB_DRAFT_IMAGE))
  }
  const reader = new FileReader()
  return new Promise((resolve, reject) => {
    reader.addEventListener(
      'load',
      () => {
        if (typeof reader.result === 'string') {
          resolve(reader.result)
        } else {
          reject(new Error(INVALID_GITHUB_DRAFT_IMAGE))
        }
      },
      { once: true }
    )
    reader.addEventListener('error', () => reject(new Error('Could not read the pasted image.')), {
      once: true
    })
    reader.readAsDataURL(file)
  })
}

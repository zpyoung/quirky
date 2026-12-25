import { DatasetProblem } from './case-store'

const MAX_CHARACTERS = 4 * 1024 * 1024
const EXPIRES_MS = 5 * 60_000
const MAX_UPLOADS = 4

type Upload = { parts: string[]; size: number; at: number }

/** Files too large for one panel message. Kept in memory only, because they hold hidden answers. */
export class CaseUploads {
  private readonly uploads = new Map<string, Upload>()

  add(key: string, index: number, text: string, now = Date.now()): void {
    for (const [other, { at }] of this.uploads) {
      if (now - at > EXPIRES_MS) {
        this.uploads.delete(other)
      }
    }
    const upload = index === 0 ? { parts: [], size: 0, at: now } : this.uploads.get(key)
    if (!upload || upload.parts.length !== index) {
      throw new DatasetProblem('upload_interrupted')
    }
    upload.parts.push(text)
    upload.size += text.length
    upload.at = now
    if (
      upload.size > MAX_CHARACTERS ||
      (!this.uploads.has(key) && this.uploads.size >= MAX_UPLOADS)
    ) {
      this.uploads.delete(key)
      throw new DatasetProblem('file_too_large')
    }
    this.uploads.set(key, upload)
  }

  take(key: string, problem = 'invalid_case'): unknown {
    const upload = this.uploads.get(key)
    this.uploads.delete(key)
    if (!upload) {
      throw new DatasetProblem('upload_interrupted')
    }
    try {
      return JSON.parse(upload.parts.join(''))
    } catch {
      throw new DatasetProblem(problem, 'JSON')
    }
  }

  clear(): void {
    this.uploads.clear()
  }
}

import { NATIVE_CHAT_QUOTED_FILE_REFERENCE } from './agent-image-paste'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from './agent-session-attachments'

export const CHAT_LONG_PASTE_BYTES = 32 * 1024
export const CHAT_PASTED_TEXT_MAX_BYTES = 8 * 1024 * 1024
export const CHAT_MARKED_IMAGE_MAX_BYTES = 3_750 * 1024
export const CHAT_PASTED_TEXT_NAME = 'Pasted text.txt'

export const CHAT_PHOTO_CONVERSION_EXTENSION = /\.(?:heic|heif|tiff?)$/i

export type LocalGeneratedChatAttachment =
  | { kind: 'paste'; text: string }
  | { kind: 'marks'; name: string; pngBase64: string }
  | { kind: 'file'; path: string }

export type ChatFileReference = { from: number; to: number; path: string; name: string }

const storedPath = new RegExp(
  `^/(?:[^/]+/)*${AGENT_SESSION_ATTACHMENTS_DIR_NAME}/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/([^/]+)$`
)

export function chatStoredFileName(path: string): string | undefined {
  return storedPath.exec(path)?.[1]
}

export function isChatAttachmentPlainText(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code < 9 || (code > 13 && code < 32)) {
      return false
    }
  }
  return true
}

/** Only explicit file references into the existing attachment store become transcript cards. */
export function chatFileReferences(text: string): ChatFileReference[] {
  const tokens = new RegExp(`${NATIVE_CHAT_QUOTED_FILE_REFERENCE.source}|@/[^\\s]+`, 'g')
  const files: ChatFileReference[] = []
  let fence: string | undefined
  let offset = 0
  for (const line of text.split('\n')) {
    const edge = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    const marker = edge?.[1]
    if (
      marker &&
      (!fence || (marker[0] === fence[0] && marker.length >= fence.length && !edge[2]?.trim()))
    ) {
      fence = fence ? undefined : marker
    } else if (!fence) {
      for (const match of line.matchAll(tokens)) {
        const token = match[0]
        const from = match.index
        if (from > 0 && !/\s/.test(line[from - 1] ?? '')) {
          continue
        }
        const quote = token[1]
        const path =
          quote === '"' || quote === "'" ? token.slice(2, -1).replace(/\\"/g, '"') : token.slice(1)
        const name = chatStoredFileName(path)
        if (name && name !== '.upload.part') {
          files.push({ from: offset + from, to: offset + from + token.length, path, name })
        }
      }
    }
    offset += line.length + 1
  }
  return files
}

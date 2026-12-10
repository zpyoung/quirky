import { z } from 'zod'
import { extensionDocumentOrigin } from '../../../../shared/browser-extension-surfaces'

const MAX_REQUEST_BYTES = 64 * 1024
const envelope = z.strictObject({
  token: z.string().regex(/^[\da-f]{64}$/),
  method: z.string(),
  args: z.array(z.unknown()).max(2),
  gesture: z
    .string()
    .regex(/^[a-f\d]{64}$/)
    .optional()
})

export function extensionWorkerRequestOrigin(request: Request): string | null {
  const origin = 'initiatorOrigin' in request ? request.initiatorOrigin : null
  return typeof origin === 'string' && extensionDocumentOrigin(origin) === origin ? origin : null
}

export async function readExtensionWorkerCall(
  request: Request
): Promise<z.infer<typeof envelope> | null> {
  const reader = request.body?.getReader()
  if (!reader) {
    return null
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let body = ''
  let size = 0
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      size += chunk.value.byteLength
      if (size > MAX_REQUEST_BYTES) {
        void reader.cancel().catch(() => {})
        return null
      }
      body += decoder.decode(chunk.value, { stream: true })
    }
    body += decoder.decode()
    const parsed = envelope.safeParse(JSON.parse(body))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  } finally {
    reader.releaseLock()
  }
}

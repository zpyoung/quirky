import type {
  BrowserExtensionApproval,
  BrowserExtensionReply,
  BrowserExtensionRequest
} from '../../../../shared/browser-extensions'

export type BrowserExtensionImportReview = {
  approval: BrowserExtensionApproval
  index: number
  total: number
}

export async function reviewBrowserExtensionImport({
  token,
  ids,
  signal,
  request,
  review
}: {
  token: string
  ids: string[]
  signal: AbortSignal
  request: (input: BrowserExtensionRequest) => Promise<BrowserExtensionReply>
  review: (item: BrowserExtensionImportReview) => Promise<boolean>
}): Promise<{ installed: number; existing: number; skipped: number; failed: number }> {
  const result = { installed: 0, existing: 0, skipped: 0, failed: 0 }
  let stopping: Promise<unknown> | undefined
  const stop = (): void => {
    stopping ??= request({ kind: 'cancelImport', token }).catch(() => {})
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    for (const [index, id] of ids.entries()) {
      if (signal.aborted) {
        break
      }
      try {
        const prepared = await request({ kind: 'prepareImport', token, id })
        if (signal.aborted) {
          break
        }
        if (prepared.ok && 'alreadyInstalled' in prepared) {
          result.existing++
          continue
        }
        if (!prepared.ok || !('approval' in prepared)) {
          result.failed++
          continue
        }
        const { approval } = prepared
        const approved = await review({ approval, index: index + 1, total: ids.length })
        if (signal.aborted) {
          break
        }
        const completed = await request({
          kind: approved ? 'approveInstall' : 'cancelInstall',
          token: approval.token
        })
        if (!approved) {
          result.skipped++
        } else if (completed.ok) {
          if ('entries' in completed && completed.entries.some((item) => item.id === id)) {
            result.installed++
          } else {
            result.failed++
          }
        } else {
          result.failed++
        }
      } catch {
        if (!signal.aborted) {
          result.failed++
        }
      }
    }
    if (signal.aborted) {
      result.skipped = ids.length - result.installed - result.existing - result.failed
    }
    return result
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
    await stopping
  }
}

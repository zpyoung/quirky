import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { BROWSER_SITE_PERMISSIONS } from '../../../src/shared/browser-site-permission'
import type {
  BrowserPagePromptRequest,
  BrowserStreamedPagePromptKind
} from '../../../src/shared/browser-page-prompt'
import { canOpenBrowserPromptLink, tryOpenExternalLink } from '../platform/external-link'
import type { RpcClient } from '../transport/rpc-client'
import { browserPagePromptAnswer } from './mobile-browser-command-operations'

const requestId = z.string().min(1).max(256)
const origin = z.string().max(4096)
const Request: z.ZodType<BrowserPagePromptRequest<BrowserStreamedPagePromptKind>> =
  z.discriminatedUnion('kind', [
    z.object({
      requestId,
      kind: z.literal('site-permission'),
      details: z.object({
        origin,
        permissions: z
          .array(z.enum(BROWSER_SITE_PERMISSIONS))
          .min(1)
          .max(BROWSER_SITE_PERMISSIONS.length)
      })
    }),
    z.object({
      requestId,
      kind: z.literal('http-auth'),
      details: z.object({ origin, retry: z.boolean() })
    }),
    z.object({
      requestId,
      kind: z.literal('external-app'),
      details: z.object({
        appName: z.string().max(256).nullable(),
        scheme: z
          .string()
          .regex(/^[a-z][a-z0-9+.-]*$/i)
          .max(64),
        origin: origin.nullable(),
        url: z.string().max(8192).optional()
      })
    })
  ])

export type MobileBrowserPagePrompt = {
  request: BrowserPagePromptRequest<BrowserStreamedPagePromptKind>
  pending?: boolean
  error?: string
}

export function useMobileBrowserPagePrompts(
  client: RpcClient | null,
  onToast: (message: string, durationMs?: number) => void
) {
  const [prompts, setPrompts] = useState<MobileBrowserPagePrompt[]>([])
  const queue = useRef<MobileBrowserPagePrompt[]>([])
  const generation = useRef(0)
  const toast = useRef(onToast)
  useEffect(() => {
    toast.current = onToast
  }, [onToast])
  const publish = useCallback((next: MobileBrowserPagePrompt[]) => {
    queue.current = next
    setPrompts(next)
  }, [])
  const clearPrompts = useCallback(() => {
    generation.current += 1
    if (queue.current.length > 0) {
      publish([])
    }
  }, [publish])
  const handlePromptEvent = useCallback(
    (payload: unknown): boolean => {
      if (!payload || typeof payload !== 'object' || !('type' in payload)) {
        return false
      }
      if (payload.type === 'pagePrompt' && 'request' in payload) {
        const prompt = Request.safeParse(payload.request)
        if (
          prompt.success &&
          !queue.current.some((item) => item.request.requestId === prompt.data.requestId)
        ) {
          publish([...queue.current, { request: prompt.data }])
        }
        return true
      }
      if (payload.type === 'pagePromptClosed' && 'requestId' in payload) {
        const next = queue.current.filter((item) => item.request.requestId !== payload.requestId)
        if (next.length !== queue.current.length) {
          publish(next)
        }
        return true
      }
      if (
        (payload.type === 'downloadRequested' || payload.type === 'downloadFinished') &&
        'download' in payload &&
        payload.download &&
        typeof payload.download === 'object'
      ) {
        const path =
          'savePath' in payload.download && typeof payload.download.savePath === 'string'
            ? payload.download.savePath
            : null
        if (payload.type === 'downloadRequested' && path) {
          toast.current(`Downloading to ${path} on the host`)
        } else if ('status' in payload.download) {
          switch (payload.download.status) {
            case 'completed':
              toast.current(path ? `Saved to ${path} on the host` : 'Download saved on the host.')
              break
            case 'canceled':
              toast.current('Download canceled.')
              break
            case 'failed':
              toast.current("Couldn't finish the download.")
              break
          }
        }
        return true
      }
      return false
    },
    [publish]
  )

  const answerPrompt = async (choice: unknown): Promise<void> => {
    const current = queue.current[0]
    if (!client || !current || current.pending) {
      return
    }
    const { request } = current
    const epoch = generation.current
    const openApp = request.kind === 'external-app' && choice === true
    const url = openApp ? request.details.url : undefined
    const canOpen = url !== undefined && canOpenBrowserPromptLink(url)
    const answer = openApp && !canOpen ? null : choice
    publish([{ request, pending: true }, ...queue.current.slice(1)])
    let answered = false
    try {
      const reply = await browserPagePromptAnswer.request(client, {
        requestId: request.requestId,
        answer
      })
      answered = browserPagePromptAnswer.interpret(reply).result === 'answered'
    } catch {
      // The host still owns the prompt and will expire it if the connection is gone.
    }
    if (epoch !== generation.current) {
      return
    }
    const active = queue.current.some((item) => item.request.requestId === request.requestId)
    if (!answered && active && answer !== 'block' && answer !== null) {
      publish(
        queue.current.map((item) =>
          item.request.requestId === request.requestId
            ? { request, error: 'That answer did not reach the page.' }
            : item
        )
      )
      return
    }
    if (active) {
      publish(queue.current.filter((item) => item.request.requestId !== request.requestId))
    }
    if (openApp && (!canOpen || (answered && !(await tryOpenExternalLink(url))))) {
      toast.current(`Couldn't open an app for this ${request.details.scheme} link.`)
    }
  }

  return {
    prompt: prompts[0] ?? null,
    handlePromptEvent,
    clearPrompts,
    answerPrompt,
    promptQueueRef: queue
  }
}

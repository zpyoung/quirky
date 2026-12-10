import { z } from 'zod'
import type { RemoteBrowserClipboardCommandResult } from '../remote-browser-clipboard-command'
import { BrowserTarget } from './rpc-param-primitives'

const RequestId = z.string().min(1).max(128)

export const PageMenuPress = z.object({
  subscriptionId: z.string().min(1).max(256),
  requestId: RequestId,
  x: z.number(),
  y: z.number()
})

const PageMenuTarget = BrowserTarget.extend({
  page: z.string().min(1),
  requestId: RequestId
})

export const PageMenuAction = PageMenuTarget.extend({
  action: z.enum([
    'undo',
    'redo',
    'selectAll',
    'copy',
    'cut',
    'finishCut',
    'pasteText',
    'replaceMisspelling',
    'addWordToDictionary',
    'saveImage'
  ]),
  word: z.string().min(1).max(512).optional(),
  text: z.string().min(1).optional()
})
export type PageMenuAction = z.output<typeof PageMenuAction>
export type PageMenuActionResult = {
  applied: true
  clipboard?: RemoteBrowserClipboardCommandResult
}

export const PageMenuReadImage = PageMenuTarget.extend({
  offset: z.number().int().nonnegative().optional()
})
export type PageMenuReadImage = z.output<typeof PageMenuReadImage>

export type PageMenuImageChunk = { mimeType: string; size: number; data: string }

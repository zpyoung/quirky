import { z } from 'zod'
import type { AcpDialectNotification } from './acp-dialect'

const replyText = z.object({
  update: z.object({
    sessionUpdate: z.literal('agent_message_chunk'),
    content: z.object({ type: z.literal('text'), text: z.string() })
  })
})

export function acpReplyNoticeFailure(
  method: string,
  params: unknown,
  notice: RegExp,
  cause: { notSignedIn?: true } = {}
): AcpDialectNotification | undefined {
  const text =
    method === 'session/update' ? replyText.safeParse(params).data?.update.content.text : undefined
  return text && notice.test(text)
    ? { disposition: 'map', replyFailure: { detail: text.trim(), ...cause } }
    : undefined
}

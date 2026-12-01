import { z } from 'zod'
import {
  mockPinBlockId,
  parseBrainstormBlockId
} from '../../../../src/shared/agent-session-brainstorm/brainstorm-journal-items'
import { buildNativeChatVisualDocument } from '../../../../src/shared/native-chat-visual-shell'
import { inlineScriptLiteral } from '../../components/inline-script-json'
import { buildMobileNativeChatVisualHostDocument } from '../mobile-native-chat-visual-host-document'
import { MOBILE_NATIVE_CHAT_VISUAL_THEME } from '../mobile-native-chat-visual-theme'

/** The mock runs scripts but can reach nothing: no connection, frame or form leaves the document. */
export const BRAINSTORM_MOCK_FRAME_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'"
].join('; ')

const ID = /^[a-z0-9-]{1,40}$/

export type MockScreen = { id: string; title: string; states: string[] }

const ScreenInventory = z.looseObject({
  screens: z.array(
    z.looseObject({
      id: z.string(),
      title: z.string().optional(),
      states: z.array(z.string()).optional()
    })
  )
})

/** The screens the agent registered with the mock; ids that cannot name a pin are left out. */
export function parseMockScreens(raw: unknown): MockScreen[] {
  const parsed = ScreenInventory.safeParse(raw)
  if (!parsed.success) {
    return []
  }
  return parsed.data.screens.flatMap((screen) =>
    ID.test(screen.id)
      ? [
          {
            id: screen.id,
            title: screen.title ?? screen.id,
            states: (screen.states ?? []).filter((state) => ID.test(state))
          }
        ]
      : []
  )
}

export function clampPercent(value: number, extent: number): number {
  if (!(extent > 0) || !Number.isFinite(value)) {
    return 0
  }
  return Math.max(0, Math.min(100, Math.round((value / extent) * 100)))
}

/** The comment anchor of a pin held at a point of the frame, or null if it would not parse back. */
export function mockPinId(pin: {
  version: number
  screen: string
  state: string
  xPct: number
  yPct: number
}): string | null {
  const blockId = mockPinBlockId({ ...pin, pin: 'frame' })
  return parseBrainstormBlockId(blockId)?.kind === 'mock' ? blockId : null
}

/** The mock inside the sealed host page, opened on `screenId`. Mock screens switch on the URL hash. */
export function buildBrainstormMockHostDocument(input: {
  html: string
  screenId: string | null
  channel: string
  token: string
  title: string
}): string {
  const openScreen = input.screenId
    ? `<script>window.location.hash = ${inlineScriptLiteral(`#/${input.screenId}`)}</script>`
    : ''
  return buildMobileNativeChatVisualHostDocument({
    visualDocument: buildNativeChatVisualDocument({
      html: `${input.html}${openScreen}`,
      channel: input.channel,
      theme: MOBILE_NATIVE_CHAT_VISUAL_THEME
    }),
    channel: input.channel,
    token: input.token,
    title: input.title,
    mode: 'fullscreen',
    csp: BRAINSTORM_MOCK_FRAME_CSP
  })
}

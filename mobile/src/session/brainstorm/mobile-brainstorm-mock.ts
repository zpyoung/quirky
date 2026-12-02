import { z } from 'zod'
import {
  mockPinBlockId,
  parseBrainstormBlockId
} from '../../../../src/shared/agent-session-brainstorm/brainstorm-journal-items'
import { buildNativeChatVisualDocument } from '../../../../src/shared/native-chat-visual-shell'
import { MOBILE_NATIVE_CHAT_VISUAL_THEME } from '../mobile-native-chat-visual-theme'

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

/**
 * CSS that shows only the chosen screen, and inside it only the chosen state (the first when none
 * is chosen). The page's policy blocks the mock's own scripts, so selection cannot depend on them.
 * Ids that could not name a pin are ignored, which also keeps them out of the selectors.
 */
export function mockSelectionCss(screenId: string | null, stateId: string | null): string {
  if (screenId === null || !ID.test(screenId)) {
    return ''
  }
  const screen = `[data-screen="${screenId}"]`
  const hideOtherScreens = `[data-screen]:not(${screen}){display:none!important}`
  const showScreen = `${screen}{display:block!important}`
  if (stateId === null || !ID.test(stateId)) {
    return `${hideOtherScreens}${showScreen}${screen}>[data-state]~[data-state]{display:none!important}`
  }
  const state = `[data-state="${stateId}"]`
  return `${hideOtherScreens}${showScreen}${screen}>[data-state]:not(${state}){display:none!important}`
}

/**
 * The mock as a document for a frame on the phone's page, opened on `screenId` and `stateId`.
 * Selection is CSS only: the frame inherits the page's `script-src 'self'`, so no script in it runs.
 */
export function buildBrainstormMockDocument(input: {
  html: string
  screenId: string | null
  stateId: string | null
}): string {
  const selection = mockSelectionCss(input.screenId, input.stateId)
  return buildNativeChatVisualDocument({
    html: selection === '' ? input.html : `${input.html}<style>${selection}</style>`,
    channel: 'sealed',
    theme: MOBILE_NATIVE_CHAT_VISUAL_THEME
  })
}

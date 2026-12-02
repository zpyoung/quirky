import { z } from 'zod'

const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,79}$/

const ScreenInventory = z.object({
  screens: z.array(
    z.looseObject({
      id: z.string(),
      title: z.string().optional(),
      states: z.array(z.string()).optional(),
      skipped_states: z
        .array(z.looseObject({ state: z.string(), reason: z.string().optional() }))
        .optional()
    })
  )
})

export type MockScreen = {
  id: string
  title: string
  states: string[]
  skipped: { state: string; reason: string }[]
}

/** The agent's screen inventory as the review's list; unreadable input is an empty list. */
export function readMockScreens(raw: unknown): MockScreen[] {
  const parsed = ScreenInventory.safeParse(Array.isArray(raw) ? { screens: raw } : raw)
  if (!parsed.success) {
    return []
  }
  return parsed.data.screens
    .filter((screen) => SAFE_ID.test(screen.id))
    .map((screen) => ({
      id: screen.id,
      title: screen.title?.trim() || screen.id,
      states: (screen.states ?? []).filter((state) => SAFE_ID.test(state)),
      skipped: (screen.skipped_states ?? []).map((entry) => ({
        state: entry.state,
        reason: entry.reason ?? ''
      }))
    }))
}

function scriptLiteral(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}

/**
 * The agent's mock with a Quirky-written script appended that puts it on one screen and state and
 * outlines the blocks a version changed. Screens route by `#/<id>` and states are `[data-state]`
 * nodes, the convention the mock is built to. The script comes after the agent's markup and runs
 * in the same sandboxed frame, so it can reach nothing the agent's own scripts cannot.
 */
export function mockReviewDocument(
  html: string,
  view: { screen: string | null; state: string | null; changed: readonly string[] }
): string {
  const screen = view.screen !== null && SAFE_ID.test(view.screen) ? view.screen : null
  const state = view.state !== null && SAFE_ID.test(view.state) ? view.state : null
  const changed = view.changed.filter((block) => SAFE_ID.test(block))
  const outline =
    changed.length === 0
      ? ''
      : `${changed.map((block) => `[data-pin="${block}"]`).join(',')}{outline:2px solid var(--ui-needs-you,#e0a24a);outline-offset:2px}`
  const script = `(function(){var screen=${scriptLiteral(screen)};var state=${scriptLiteral(state)};function states(){var shown=location.hash.replace(/^#\\/?/,'')||screen;if(!state||shown!==screen){return}var scope=document.querySelector('[data-screen="'+screen+'"]')||document;scope.querySelectorAll('[data-state]').forEach(function(node){node.hidden=node.getAttribute('data-state')!==state})}function start(){if(screen&&location.hash!=='#/'+screen){location.hash='#/'+screen}states()}if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',start)}else{start()}window.addEventListener('hashchange',states)})();`
  return `${html}<style>[hidden]{display:none !important}${outline}</style><script>${script}</script>`
}

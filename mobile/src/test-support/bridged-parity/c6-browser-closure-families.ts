import type { PageClosurePins } from './page-closure'

/**
 * Goldens at `MobileBrowserPane`'s two call sites, pinned by id. C6 has no route, so C7 spreads
 * this beside C1's. `browser.screencast` has no golden: only input is certified, not the frame
 * path.
 */
export const C6_BROWSER_CLOSURE_FAMILIES: PageClosurePins = {
  'browser.dialog': {
    'browser-dialog-accepted': 'identical',
    'browser-dialog-dismissed': 'identical',
    'matrix-browser.dialog-browser.dialogaccept-1': 'result-absent-settlement'
  },
  'browser.keyboard': {
    'browser-keyboard-input': 'identical',
    'matrix-browser.keyboard-browser.keyboardinserttext-1': 'result-absent-settlement',
    'matrix-browser.keyboard-browser.keypress-1': 'result-absent-settlement'
  },
  'browser.pointer-click': {
    'browser-pointer-click-accepted': 'identical',
    'browser-pointer-click-fallback': 'identical',
    'matrix-browser.pointer-click-browser.mouseclick-1': 'result-absent-settlement',
    'matrix-browser.pointer-click-browser.mousedown-1': 'result-absent-settlement',
    'matrix-browser.pointer-click-browser.mousemove-1': 'result-absent-settlement',
    'matrix-browser.pointer-click-browser.mouseup-1': 'result-absent-settlement'
  },
  'browser.wheel': {
    'browser-wheel-scrolled': 'identical',
    'matrix-browser.wheel-browser.mousemove-1': 'result-absent-settlement',
    'matrix-browser.wheel-browser.mousewheel-1': 'result-absent-settlement'
  }
}

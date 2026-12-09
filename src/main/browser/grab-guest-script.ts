import { BROWSER_PICKER_FRAME_DOM_SCRIPT } from '../../shared/browser-picker-frame-dom'
import type { BrowserDomNavDirection } from '../../shared/browser-dom-navigation'
import type { BrowserGrabLabelAvoidArea } from '../../shared/browser-grab-types'
import { GRAB_GUEST_CONTENT_SCRIPT } from './grab-guest-content-script'
import { GRAB_GUEST_ELEMENT_CONTEXT_SCRIPT } from './grab-guest-element-context-script'
import { GRAB_GUEST_FOUNDATION_SCRIPT } from './grab-guest-foundation-script'
import { GRAB_GUEST_OVERLAY_SCRIPT } from './grab-guest-overlay-script'
import { GRAB_GUEST_REACT_SCRIPT } from './grab-guest-react-script'
import { AWAIT_CLICK_SCRIPT, TEARDOWN_SCRIPT } from './grab-guest-selection-scripts'

type GuestScriptAction =
  | 'arm'
  | 'awaitClick'
  | 'extractHover'
  | 'teardown'
  | 'navigate'
  | 'confirm'
  | 'snapshot'
  | 'present'
  | 'setLabelAvoidArea'

type GrabGuestScriptOptions = {
  pickerId?: string
  selectionId?: string
  direction?: BrowserDomNavDirection
  area?: BrowserGrabLabelAvoidArea | null
  additive?: boolean
  scoped?: boolean
  paletteKeys?: boolean
}

export function buildGuestOverlayScript(
  action: GuestScriptAction,
  {
    pickerId,
    selectionId,
    direction,
    area,
    additive,
    scoped,
    paletteKeys
  }: GrabGuestScriptOptions = {}
): string {
  const owner = JSON.stringify(pickerId ?? null)
  switch (action) {
    case 'arm':
      return `${ARM_SCRIPT}(${owner},${JSON.stringify(area ?? null)},${scoped === true},${paletteKeys === true})`
    case 'awaitClick':
      return `${AWAIT_CLICK_SCRIPT}(${owner})`
    case 'teardown':
      return `${TEARDOWN_SCRIPT}(${owner})`
    default: {
      const argument =
        action === 'navigate'
          ? direction
          : action === 'confirm'
            ? additive
            : action === 'setLabelAvoidArea'
              ? area
              : selectionId
      return `(function() {
        var grab = window.__quirkyGrab;
        if (!grab || (${owner} !== null && grab.id !== ${owner})) return null;
        return grab[${JSON.stringify(action)}](${JSON.stringify(argument ?? null)});
      })()`
    }
  }
}

const ARM_SCRIPT = [
  GRAB_GUEST_FOUNDATION_SCRIPT,
  BROWSER_PICKER_FRAME_DOM_SCRIPT,
  GRAB_GUEST_CONTENT_SCRIPT,
  GRAB_GUEST_ELEMENT_CONTEXT_SCRIPT,
  GRAB_GUEST_REACT_SCRIPT,
  GRAB_GUEST_OVERLAY_SCRIPT
].join('')

import { describe, expect, it } from 'vitest'
import {
  browserWheelDeltaFromScreen,
  clampBrowserZoomState,
  computeBrowserFrameGeometry,
  computeBrowserTouchClickRadiusCss,
  mapScreenToBrowserPoint,
  readLocalTouchPoint
} from './browser-touch-geometry'

const NO_ZOOM = { scale: 1, offsetX: 0, offsetY: 0 }

// Measured on Chromium for a page with no viewport meta under 402x593 mobile emulation: input
// takes page CSS coordinates, so divide by pageScaleFactor and never add the scroll offset.
const NO_VIEWPORT_META = {
  deviceWidth: 402,
  deviceHeight: 593,
  pageScaleFactor: 0.41020408272743225,
  scrollOffsetX: 0,
  scrollOffsetY: 300
}

const BUTTON = { left: 32, top: 112, right: 115, bottom: 162 }

const PHONE_PANE = { width: 402, height: 593 }
const TALL_PANE = { width: 390, height: 700 }
const DESKTOP_FRAME = { deviceWidth: 1280, deviceHeight: 720 }

describe('browser touch geometry', () => {
  it('maps the visual center of a letterboxed desktop frame to the browser center', () => {
    const geometry = computeBrowserFrameGeometry(TALL_PANE, DESKTOP_FRAME)

    expect(geometry).toMatchObject({
      renderedWidth: 390,
      offsetX: 0,
      sourceWidth: 1280,
      sourceHeight: 720
    })
    expect(
      mapScreenToBrowserPoint(
        195,
        geometry!.offsetY + geometry!.renderedHeight / 2,
        TALL_PANE,
        DESKTOP_FRAME,
        NO_ZOOM
      )
    ).toEqual({ x: 640, y: 360 })
  })

  it('inverts pan and zoom around the rendered frame center', () => {
    const geometry = computeBrowserFrameGeometry(TALL_PANE, DESKTOP_FRAME)!
    const zoom = { scale: 2, offsetX: -48, offsetY: 32 }
    const browserPoint = { x: 960, y: 540 }
    const localX = (browserPoint.x / DESKTOP_FRAME.deviceWidth) * geometry.renderedWidth
    const localY = (browserPoint.y / DESKTOP_FRAME.deviceHeight) * geometry.renderedHeight
    const screenX =
      geometry.offsetX +
      geometry.renderedWidth / 2 +
      zoom.offsetX +
      (localX - geometry.renderedWidth / 2) * zoom.scale
    const screenY =
      geometry.offsetY +
      geometry.renderedHeight / 2 +
      zoom.offsetY +
      (localY - geometry.renderedHeight / 2) * zoom.scale

    expect(mapScreenToBrowserPoint(screenX, screenY, TALL_PANE, DESKTOP_FRAME, zoom)).toEqual(
      browserPoint
    )
  })

  it('maps a tap on a page with no viewport meta into the page CSS pixels', () => {
    const scale = NO_VIEWPORT_META.pageScaleFactor
    // where the button's centre is painted, which is where the finger goes
    const paintedX = ((BUTTON.left + BUTTON.right) / 2) * scale
    const paintedY = ((BUTTON.top + BUTTON.bottom) / 2) * scale

    const point = mapScreenToBrowserPoint(
      paintedX,
      paintedY,
      PHONE_PANE,
      NO_VIEWPORT_META,
      NO_ZOOM
    )!

    expect(point.x).toBeGreaterThanOrEqual(BUTTON.left)
    expect(point.x).toBeLessThanOrEqual(BUTTON.right)
    expect(point.y).toBeGreaterThanOrEqual(BUTTON.top)
    expect(point.y).toBeLessThanOrEqual(BUTTON.bottom)
    // the unscaled device-space point a real device hit instead
    expect(point).not.toEqual({ x: 30, y: 56 })
  })

  it('divides the frame device space by the page scale and adds no scroll offset', () => {
    const layout = { width: 400, height: 600 }
    const metadata = {
      deviceWidth: 400,
      deviceHeight: 600,
      pageScaleFactor: 0.5,
      scrollOffsetX: 70,
      scrollOffsetY: 300
    }

    expect(mapScreenToBrowserPoint(100, 200, layout, metadata, NO_ZOOM)).toEqual({ x: 200, y: 400 })
  })

  it('leaves web view mode where it was, at a page scale of one', () => {
    const metadata = { deviceWidth: 402, deviceHeight: 593, pageScaleFactor: 1 }

    expect(mapScreenToBrowserPoint(120, 240, PHONE_PANE, metadata, NO_ZOOM)).toEqual({
      x: 120,
      y: 240
    })
  })

  it.each([undefined, 0, -1, Number.NaN])(
    'reads a page scale of %s as one rather than dividing by it',
    (pageScaleFactor) => {
      const metadata = { deviceWidth: 402, deviceHeight: 593, pageScaleFactor }

      expect(mapScreenToBrowserPoint(120, 240, PHONE_PANE, metadata, NO_ZOOM)).toEqual({
        x: 120,
        y: 240
      })
    }
  )

  it('grows the touch radius by the page scale, because a CSS pixel is smaller', () => {
    const layout = { width: 400, height: 600 }
    const metadata = { deviceWidth: 400, deviceHeight: 600, pageScaleFactor: 0.5 }

    expect(computeBrowserTouchClickRadiusCss(layout, metadata, NO_ZOOM, 14)).toBe(28)
    expect(
      computeBrowserTouchClickRadiusCss(layout, { ...metadata, pageScaleFactor: 1 }, NO_ZOOM, 14)
    ).toBe(14)
  })

  it('scrolls the page by the page scale, not by the frame fit alone', () => {
    const geometry = computeBrowserFrameGeometry(PHONE_PANE, NO_VIEWPORT_META)

    // the frame fits one to one, so 100 points span 100 / 0.41 CSS pixels
    const delta = browserWheelDeltaFromScreen(0, 100, geometry, 1)

    expect(delta.dy).toBe(-244)
    expect(delta.dx).toBe(0)
    expect(delta.dy).not.toBe(-100)
  })

  it('leaves a web view scroll and a pinched one where they were', () => {
    const unscaled = computeBrowserFrameGeometry(PHONE_PANE, {
      deviceWidth: 402,
      deviceHeight: 593,
      pageScaleFactor: 1
    })

    expect(browserWheelDeltaFromScreen(0, 100, unscaled, 1)).toEqual({ dx: 0, dy: -100 })
    expect(browserWheelDeltaFromScreen(0, 100, unscaled, 2)).toEqual({ dx: 0, dy: -50 })
    expect(browserWheelDeltaFromScreen(-40, 0, null, 1)).toEqual({ dx: 40, dy: 0 })
  })

  it('rejects page-level touch coordinates instead of mixing coordinate spaces', () => {
    expect(readLocalTouchPoint({ pageX: 120, pageY: 240 })).toBeNull()
  })

  it('clamps zoom offsets after the viewport geometry changes', () => {
    const nextGeometry = computeBrowserFrameGeometry(TALL_PANE, DESKTOP_FRAME)!

    const clamped = clampBrowserZoomState(
      { scale: 3.5, offsetX: 300, offsetY: 500 },
      nextGeometry,
      1,
      3.5
    )

    expect(clamped.scale).toBe(3.5)
    expect(clamped.offsetX).toBe(300)
    expect(clamped.offsetY).toBeCloseTo(33.90625)
  })
})

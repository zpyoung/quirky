import { defineMethod, defineStreamingMethod } from '../core'
import {
  GrabAwait,
  GrabCaptureSelection,
  GrabSetMode,
  GrabTarget,
  GrabViewportBridge
} from '../../../../shared/rpc-contract/browser-grab-params'

export const BROWSER_GRAB_METHODS = [
  defineMethod({
    name: 'browser.grab.setMode',
    permission: 'workspace',
    params: GrabSetMode,
    handler: async (params, { runtime }) => runtime.browserGrabSetMode(params)
  }),
  defineMethod({
    name: 'browser.grab.await',
    permission: 'workspace',
    params: GrabAwait,
    handler: async (params, { runtime, signal }) => runtime.browserGrabAwait(params, signal)
  }),
  defineMethod({
    name: 'browser.grab.cancel',
    permission: 'workspace',
    params: GrabTarget,
    handler: async (params, { runtime }) => runtime.browserGrabCancel(params)
  }),
  defineMethod({
    name: 'browser.grab.captureSelection',
    permission: 'workspace',
    params: GrabCaptureSelection,
    handler: async (params, { runtime }) => runtime.browserGrabCaptureSelection(params)
  }),
  defineMethod({
    name: 'browser.grab.extractHover',
    permission: 'workspace',
    params: GrabTarget,
    handler: async (params, { runtime }) => runtime.browserGrabExtractHover(params)
  }),
  defineMethod({
    name: 'browser.grab.viewportBridge',
    permission: 'workspace',
    params: GrabViewportBridge,
    handler: async (params, { runtime }) => runtime.browserGrabViewportBridge(params)
  }),
  defineStreamingMethod({
    name: 'browser.grab.watch',
    permission: 'workspace',
    params: GrabTarget,
    handler: async (params, { runtime, signal }, emit) =>
      runtime.browserGrabWatch(params, emit, signal)
  })
]

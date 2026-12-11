import { defineMethod, defineStreamingMethod } from '../core'
import { Screencast } from '../../../../shared/rpc-contract/browser-params'
import { BrowserError } from '../../../browser/browser-error'
import { respondToStreamedBrowserPagePrompt } from '../../../browser/browser-page-prompts'
import { answerScopedBrowserJavaScriptDialog } from '../../../browser/browser-javascript-dialogs'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../../shared/runtime-types'
import { runtimeBrowserCommandsFactoryIsAvailable } from '../../runtime-browser-commands-factory'
import { acknowledgeBrowserScreencastFrame } from '../../browser/browser-screencast-frame-credit'
import {
  PagePromptAnswer,
  ScreencastAck,
  ScreencastReclaimForDesktop,
  ScreencastUnsubscribe
} from '../../../../shared/rpc-contract/browser-screencast-params'

export const BROWSER_SCREENCAST_METHODS = [
  defineStreamingMethod({
    name: 'browser.screencast',
    permission: 'workspace',
    params: Screencast,
    handler: async (
      params,
      {
        runtime,
        connectionId,
        pairedDeviceId,
        clientKind,
        clientCapabilities,
        sendBinary,
        signal,
        registerBinaryMessageHandler
      },
      emit
    ) =>
      runtime.browserScreencast(params, {
        connectionId,
        pairedDeviceId,
        // Why: the pairing scope is what tells a phone driver apart from a desktop/web viewer of the same stream.
        clientKind,
        clientCapabilities,
        sendBinary,
        registerBinaryMessageHandler,
        signal,
        emit
      })
  }),
  defineMethod({
    name: 'browser.screencast.ack',
    permission: 'workspace',
    params: ScreencastAck,
    handler: (params, { pairedDeviceId }) => ({
      credited: acknowledgeBrowserScreencastFrame(params.subscriptionId, pairedDeviceId, params.seq)
    })
  }),
  defineMethod({
    name: 'browser.pagePromptAnswer',
    permission: 'workspace',
    params: PagePromptAnswer,
    handler: async (params, { pairedDeviceId, clientKind }) => {
      const deviceId =
        clientKind === 'runtime' || clientKind === 'mobile' ? pairedDeviceId : undefined
      const { subscriptionId, requestId, answer } = params
      if (subscriptionId !== undefined) {
        return {
          result: answerScopedBrowserJavaScriptDialog(
            deviceId,
            { subscriptionId, requestId },
            answer
          )
            ? ('answered' as const)
            : ('rejected' as const)
        }
      }
      return { result: await respondToStreamedBrowserPagePrompt(deviceId, params) }
    }
  }),
  defineMethod({
    name: 'browser.screencast.reclaimForDesktop',
    permission: 'workspace',
    params: ScreencastReclaimForDesktop,
    handler: (params, { runtime, clientKind, pairedDeviceId }) => ({
      reclaimed:
        clientKind === 'runtime' &&
        pairedDeviceId !== undefined &&
        runtime.browserReclaimScreencast(
          params.browserPageId,
          params.subscriptionId,
          pairedDeviceId
        )
    })
  }),
  defineMethod({
    name: 'browser.screencast.unsubscribe',
    permission: 'workspace',
    params: ScreencastUnsubscribe,
    handler: async (params, { runtime }) => {
      if (!runtimeBrowserCommandsFactoryIsAvailable()) {
        throw new BrowserError(
          BROWSER_UNAVAILABLE_ERROR_CODE,
          'Browser automation is unavailable on this host.'
        )
      }
      runtime.cleanupSubscription(params.subscriptionId)
      return { unsubscribed: true }
    }
  })
]

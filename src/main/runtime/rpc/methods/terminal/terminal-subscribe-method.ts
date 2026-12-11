import { defineStreamingMethod } from '../../core'
import { TerminalSubscribe } from '../../../../../shared/rpc-contract/terminal-stream-params'
import { canonicalMobileViewportClient } from './terminal-input-delivery'
import { isTerminalReadPayloadIncomplete } from './terminal-stream-replay'
import { runTerminalBinarySubscription } from './terminal-subscribe-binary'
import {
  runTerminalJsonSubscription,
  runTerminalLeaseSubscription
} from './terminal-subscribe-json-and-lease'
import type { TerminalSubscriptionArgs } from './terminal-subscribe-types'
import {
  trackAskSurfacePaneSubscription,
  untrackAskSurfacePaneSubscription
} from '../../../../fork-ask-question-tool/ask-attached-surface-roster'
import { registerTerminalSubscription } from './terminal-subscription-registration'
import { phoneTerminalResumeLeases } from './phone-terminal-resume-bindings'

export const TERMINAL_SUBSCRIBE_METHODS = [
  // Streams live terminal output over WebSocket; mobile clients pass client+viewport for server-side auto-fit.
  defineStreamingMethod({
    name: 'terminal.subscribe',
    permission: 'workspace',
    params: TerminalSubscribe,
    handler: async (
      params,
      {
        runtime,
        connectionId,
        pairedDeviceId,
        requestId,
        sendBinary,
        registerBinaryStreamHandler,
        signal
      },
      emit
    ) => {
      const isMobile = params.client?.type === 'mobile'
      const useBinaryStream = params.capabilities?.terminalBinaryStream === 1 && Boolean(sendBinary)
      // Why: validated before registering, so a request that can never stream can't evict the slot's live stream.
      if (isMobile && !useBinaryStream) {
        throw new Error('binary_terminal_stream_required')
      }
      if (signal?.aborted) {
        return
      }
      let leaf = runtime.resolveLeafForHandle(params.terminal)
      const serializerGenerationBeforeAnyMount = isMobile
        ? (runtime.getRendererTerminalSerializerGenerationForHandle?.(params.terminal) ?? 0)
        : 0
      let rendererMountRequestedBeforePty = false
      const rawClientId = params.client?.id
      const canonicalClient = canonicalMobileViewportClient(params.client, pairedDeviceId)
      const clientId = canonicalClient?.id
      const canonicalParams =
        canonicalClient === params.client ? params : { ...params, client: canonicalClient }
      const resumeDevice =
        isMobile &&
        useBinaryStream &&
        params.capabilities?.mobileOutputResume === 1 &&
        params.capabilities.mobileInputLeaseOnly !== 1
          ? pairedDeviceId
          : undefined
      const resumeGrant =
        resumeDevice && params.resume
          ? phoneTerminalResumeLeases(runtime).spend(resumeDevice, params.resume)
          : undefined
      // Register only after spending the request's token so replacing a live stream cannot make that token resumable.
      // Client-scoped keys also let a hidden watcher and a visible pane subscribe to one terminal.
      const registration = registerTerminalSubscription({
        runtime,
        subscriptionId: rawClientId ? `${params.terminal}:${rawClientId}` : params.terminal,
        connectionId,
        requestId,
        requestSignal: signal,
        emit
      })
      try {
        if (!leaf?.ptyId && params.client) {
          rendererMountRequestedBeforePty = runtime.requestRendererTerminalTabMount(params.terminal)
          const ptyId = await runtime
            .waitForLeafPtyId(params.terminal, 10_000, registration.signal)
            .catch(() => null)
          if (registration.released) {
            return
          }
          leaf = { ptyId }
        }
        if (isMobile && leaf?.ptyId) {
          // A phone opening a terminal is use of its workspace, for cleanup's "last active".
          runtime.sidebarFacts?.terminalUse.noteTerminalUse(leaf.ptyId, Date.now())
        }
        if (!leaf?.ptyId) {
          const read = await runtime.readTerminal(params.terminal)
          if (registration.released) {
            return
          }
          emit({
            type: 'subscribed',
            streamId: null,
            lines: read.tail,
            truncated: isTerminalReadPayloadIncomplete(read)
          })
          return
        }

        const ptyId = leaf.ptyId
        registration.releaseOnPtyExit(ptyId)
        if (registration.released) {
          return
        }
        trackAskSurfacePaneSubscription(runtime, connectionId, params.terminal)
        registration.signal.addEventListener(
          'abort',
          () => untrackAskSurfacePaneSubscription(runtime, connectionId, params.terminal),
          { once: true }
        )
        const missingHeadlessStateBeforeMobileFit =
          isMobile &&
          (rendererMountRequestedBeforePty || runtime.hasHeadlessTerminalState?.(ptyId) === false)
        const args: TerminalSubscriptionArgs = {
          params: canonicalParams,
          runtime,
          registration,
          sendBinary,
          registerBinaryStreamHandler,
          emit,
          ptyId,
          clientId,
          isMobile,
          resumeDevice,
          resumeGrant,
          supportsDesktopViewportClaims: params.capabilities?.desktopViewportClaims === 1,
          supportsWriteUnavailable: params.capabilities?.writeUnavailable === 1,
          rendererMountRequestedBeforePty,
          missingHeadlessStateBeforeMobileFit,
          serializerGenerationBeforeMobileFit: missingHeadlessStateBeforeMobileFit
            ? rendererMountRequestedBeforePty
              ? serializerGenerationBeforeAnyMount
              : runtime.getRendererTerminalSerializerGeneration(ptyId)
            : 0
        }
        if (isMobile && params.capabilities?.mobileInputLeaseOnly === 1 && Boolean(clientId)) {
          await runTerminalLeaseSubscription(args)
          return
        }
        if (!useBinaryStream) {
          await runTerminalJsonSubscription(args)
          return
        }
        await runTerminalBinarySubscription(args)
      } catch (error) {
        // Why: a released stream already sent `end`; an error frame after it would contradict it.
        if (registration.released) {
          return
        }
        registration.releaseSilently()
        throw error
      } finally {
        try {
          registration.release()
        } finally {
          resumeGrant?.release()
        }
      }
    }
  })
]

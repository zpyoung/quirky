import { BROWSER_GUEST_EDIT_REPORT_CHANNEL } from '../../../src/shared/browser-guest-discard-protection'
import type { ElectronTestDriver } from './electron-without-focus-emulation'
import { expect } from './quirky-app'

type DraftFrameIdentity = {
  url: string
  node: number
  token: string
  processId: number
  routingId: number
}

export async function reportFromDraftFrame(
  app: ElectronTestDriver,
  id: number,
  frameUrl: string,
  action: 'edit' | 'arm-guard'
): Promise<DraftFrameIdentity> {
  const result = await app.evaluate(
    async ({ webContents }, { id, frameUrl, reportChannel, action }) => {
      const guest = webContents.fromId(id)
      if (!guest || guest.debugger.isAttached()) {
        throw new Error('Expected the registered, debugger-free draft guest')
      }
      const identityOf = (frame: Electron.WebFrameMain): DraftFrameIdentity => ({
        url: frame.url,
        node: frame.frameTreeNodeId,
        token: frame.frameToken,
        processId: frame.processId,
        routingId: frame.routingId
      })
      const ready = Promise.withResolvers<{
        frame: Electron.WebFrameMain
        identity: DraftFrameIdentity
      } | null>()
      const report = Promise.withResolvers<{
        senderId: number
        frame: DraftFrameIdentity
        payloadCount: number
      } | null>()
      let expectedFrame: DraftFrameIdentity | undefined
      let earlyReport = false
      const observe = (event: Electron.IpcMainEvent, channel: string, ...args: unknown[]) => {
        const frame = event.senderFrame
        if (
          event.sender !== guest ||
          !frame ||
          frame.isDestroyed() ||
          frame.detached ||
          frame.parent !== guest.mainFrame ||
          frame.url !== frameUrl ||
          event.processId !== frame.processId ||
          event.frameId !== frame.routingId
        ) {
          return
        }
        if (
          channel === 'browser:guestPageVisibility' &&
          (args[0] === 'visible' || args[0] === 'hidden')
        ) {
          // This preload sends visibility after installing its trusted-input listeners.
          ready.resolve({ frame, identity: identityOf(frame) })
        } else if (channel === reportChannel) {
          if (!expectedFrame) {
            earlyReport = true
          } else if (frame.frameToken === expectedFrame.token) {
            report.resolve({
              senderId: event.sender.id,
              frame: identityOf(frame),
              payloadCount: args.length
            })
          }
        }
      }
      guest.on('ipc-message', observe)
      const readinessDeadline = setTimeout(() => ready.resolve(null), 5_000)
      try {
        // Start the real child navigation only after main is observing this exact guest.
        await guest.mainFrame.executeJavaScript(`
          (() => {
            const iframe = document.querySelector('#draft-frame')
            iframe.src = ${JSON.stringify(frameUrl)}
          })()
        `)
        const loaded = await ready.promise
        if (!loaded) {
          throw new Error('The exact child frame never reported preload readiness')
        }
        const { frame, identity } = loaded
        const timeOrigin: unknown = await frame.executeJavaScript(`
          (async () => {
            if (document.readyState !== 'complete') {
              const { promise, resolve } = Promise.withResolvers()
              window.addEventListener('load', resolve, { once: true })
              await promise
            }
            if (location.href !== ${JSON.stringify(frameUrl)} || document.querySelector('#draft')?.checked !== false) {
              throw new Error('Expected a fresh, unchecked draft in the exact loaded iframe')
            }
            return performance.timeOrigin
          })()
        `)
        if (
          typeof timeOrigin !== 'number' ||
          frame.detached ||
          frame.frameToken !== identity.token
        ) {
          throw new Error('The ready draft document changed before the action')
        }
        if (earlyReport) {
          throw new Error('The draft frame reported protection before the action')
        }
        expectedFrame = identity
        const reportDeadline = setTimeout(() => report.resolve(null), 3_000)
        try {
          const state: unknown = await frame.executeJavaScript(`
              (() => {
                if (performance.timeOrigin !== ${timeOrigin}) throw new Error('Draft document changed')
                if (${JSON.stringify(action)} === 'arm-guard') {
                  document.querySelector('#arm-guard').click()
                  return { armed: typeof window.onbeforeunload === 'function' }
                }
                const draft = document.querySelector('#draft')
                let trustedInput = false
                draft.addEventListener('input', event => { trustedInput = event.isTrusted }, { once: true })
                // Native checkbox activation changes the form and emits trusted input without focus.
                draft.click()
                return { changed: draft.checked, trustedInput }
              })()
            `)
          return { state, expectedFrame, report: await report.promise }
        } finally {
          clearTimeout(reportDeadline)
        }
      } finally {
        clearTimeout(readinessDeadline)
        guest.off('ipc-message', observe)
      }
    },
    { id, frameUrl, reportChannel: BROWSER_GUEST_EDIT_REPORT_CHANNEL, action }
  )
  if (action === 'edit') {
    expect(result.state, 'Chromium changed the iframe draft and emitted trusted input').toEqual({
      changed: true,
      trustedInput: true
    })
  } else {
    expect(result.state, 'the old document registered a real unload guard').toEqual({ armed: true })
  }
  expect(result.report, `the exact child frame reported ${action} without form data`).toEqual({
    senderId: id,
    frame: result.expectedFrame,
    payloadCount: 0
  })
  return result.expectedFrame
}

export async function replaceDisarmedFrame(
  app: ElectronTestDriver,
  id: number,
  previous: DraftFrameIdentity
): Promise<void> {
  const timeOrigin = await app.evaluate(
    async ({ webContents }, { id, previous }) => {
      const frame = webContents
        .fromId(id)
        ?.mainFrame.frames.find(
          (child) => child.url === previous.url && child.frameToken === previous.token
        )
      const disarmedAt: unknown = await frame?.executeJavaScript(`
        if (typeof window.onbeforeunload !== 'function' || document.querySelector('#draft').checked) {
          throw new Error('Expected a guarded frame with no draft')
        }
        window.onbeforeunload = null
        performance.timeOrigin
      `)
      if (typeof disarmedAt !== 'number' || !frame?.reload()) {
        throw new Error('Expected the disarmed child to reload')
      }
      return disarmedAt
    },
    { id, previous }
  )
  await expect
    .poll(() =>
      app.evaluate(
        async ({ webContents }, { id, previous, timeOrigin }) => {
          const guest = webContents.fromId(id)
          const frame = guest?.mainFrame.frames.find((child) => child.url === previous.url)
          return (
            guest?.isLoading() === false &&
            frame?.frameTreeNodeId === previous.node &&
            (await frame.executeJavaScript(`
              performance.timeOrigin !== ${timeOrigin} &&
                document.querySelector('#draft')?.checked === false && window.onbeforeunload === null
            `))
          )
        },
        { id, previous, timeOrigin }
      )
    )
    .toBe(true)
}

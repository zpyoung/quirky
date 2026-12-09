import { createServer, type Server } from 'node:http'
import { evalInPage, rpc } from './helpers/browser-agent-focus-scenarios'
import { test, expect } from './helpers/quirky-app'
import { ensureTerminalVisible, getActiveWorktreeId, waitForActiveWorktree } from './helpers/store'

const PAGE_HTML = `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Grab top layer probe</title></head>
  <body>
    <dialog id="dialog"><button id="in-dialog" style="width:200px;height:60px">In dialog</button></dialog>
    <div id="popover" popover="auto"><button id="in-popover" style="width:200px;height:60px">In popover</button></div>
    <script>
      window.__presses = 0
      addEventListener('mousedown', () => { window.__presses += 1 })
    </script>
  </body>
</html>`

const FRAME_HTML = `<!doctype html>
<body>
  <form id="frame-form" style="position:absolute;inset:0">
    <input type="hidden" name="parentElement">
    <input type="hidden" name="parentNode">
    <input type="hidden" name="ownerDocument">
    <input type="hidden" name="assignedSlot">
    <input type="hidden" name="shadowRoot">
    <span id="control-label" hidden>Inner label</span>
    <button id="framed-control" aria-labelledby="control-label" style="position:absolute;left:24px;top:30px;width:80px;height:24px;box-sizing:border-box">Inner control</button>
    <button id="next-control" style="position:absolute;left:24px;top:70px">Next control</button>
  </form>
  <script>addEventListener('mousedown', () => { top.__presses += 1 })</script>
</body>`

async function startProbeServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(PAGE_HTML)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('Probe server did not bind a TCP port')
  }
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections()
        server.close((error) => (error ? reject(error) : resolve()))
      })
  }
}

test.describe('browser grab guest picking', () => {
  let server: Awaited<ReturnType<typeof startProbeServer>>
  let pageId: string

  test.beforeEach(async ({ quirkyPage }) => {
    server = await startProbeServer()
    await waitForActiveWorktree(quirkyPage)
    await ensureTerminalVisible(quirkyPage)
    const worktreeId = await getActiveWorktreeId(quirkyPage)
    expect(worktreeId).toBeTruthy()
    const created = await quirkyPage.evaluate(
      ({ targetWorktreeId, targetUrl }) =>
        window.__store?.getState().createBrowserTab(targetWorktreeId, targetUrl, {
          title: 'Grab top layer probe',
          activate: true
        })?.activePageId ?? null,
      { targetWorktreeId: worktreeId!, targetUrl: server.url }
    )
    if (!created) {
      throw new Error('Failed to create the probe browser page')
    }
    pageId = created
    await expect
      .poll(() => evalInPage(quirkyPage, pageId, 'document.readyState + window.__presses'), {
        timeout: 20_000
      })
      .toBe('complete0')
  })

  test.afterEach(async () => {
    await server.close()
  })

  async function pickAt(
    page: Parameters<typeof evalInPage>[0],
    x: number,
    y: number,
    requestId?: string
  ) {
    const selection = page.evaluate(
      ({ id, requestId }) =>
        window.api.browser.awaitGrabSelection({ browserPageId: id, opId: 'e2e-grab', requestId }),
      { id: pageId, requestId }
    )
    await expect
      .poll(() => evalInPage(page, pageId, 'typeof window.__quirkyGrab?.cancelAwait'))
      .toBe('function')
    await rpc(page, 'browser.mouseMove', { page: pageId, x: x - 4, y })
    await rpc(page, 'browser.mouseMove', { page: pageId, x, y })
    await rpc(page, 'browser.mouseDown', { page: pageId, button: 'left' })
    await rpc(page, 'browser.mouseUp', { page: pageId, button: 'left' })
    return selection
  }

  test('picks and navigates a scaled same-origin frame without transferring selection on adoption', async ({
    quirkyPage
  }) => {
    const requestId = 'e2e-iframe-grab'
    await evalInPage(
      quirkyPage,
      pageId,
      `(() => {
        const label = document.body.appendChild(document.createElement('span'));
        label.id = 'control-label';
        label.textContent = 'Outer label';
        const host = document.body.appendChild(document.createElement('div'));
        host.id = 'frame-host';
        const frame = document.createElement('iframe');
        frame.id = 'editor-frame';
        frame.srcdoc = ${JSON.stringify(FRAME_HTML)};
        frame.style.cssText = 'position:absolute;left:50px;top:80px;width:240px;height:160px;padding:4px;border:6px solid;transform:scale(1.5);transform-origin:top left';
        const shadow = host.attachShadow({ mode: 'open' });
        shadow.appendChild(frame);
        const peer = shadow.appendChild(document.createElement('button'));
        peer.id = 'frame-peer';
        peer.textContent = 'Peer control';
      })()`
    )
    const childDocument =
      "document.getElementById('frame-host').shadowRoot.getElementById('editor-frame').contentDocument"
    await expect
      .poll(() =>
        evalInPage(
          quirkyPage,
          pageId,
          `String(!!${childDocument}?.getElementById('framed-control'))`
        )
      )
      .toBe('true')

    await expect(
      quirkyPage.evaluate(
        ({ id, requestId }) =>
          window.api.browser.setGrabMode({ browserPageId: id, enabled: true, requestId }),
        { id: pageId, requestId }
      )
    ).resolves.toMatchObject({ ok: true })
    const picked = await pickAt(quirkyPage, 161, 158, requestId)
    const targetRect = { x: 101, y: 140, width: 120, height: 36 }
    expect(picked).toMatchObject({
      kind: 'selected',
      payload: {
        page: { sanitizedUrl: server.url },
        target: {
          selector: 'button#framed-control',
          fullPath: expect.stringContaining('div#frame-host → iframe#editor-frame → '),
          accessibility: { accessibleName: 'Inner label' },
          rectViewport: targetRect,
          rectPage: targetRect
        }
      }
    })
    expect(await evalInPage(quirkyPage, pageId, 'window.__presses')).toBe('0')
    if (picked.kind !== 'selected' || !picked.payload.page.selectionId) {
      throw new Error('Expected a scoped pick')
    }
    const selectionId = picked.payload.page.selectionId
    const isPresent = () =>
      quirkyPage.evaluate(
        ({ id, selectionId }) =>
          window.api.browser.grabPickedElementPresent?.({ browserPageId: id, selectionId }),
        { id: pageId, selectionId }
      )
    const snapshot = () =>
      evalInPage(
        quirkyPage,
        pageId,
        `JSON.stringify(window.__quirkyGrab.snapshot(${JSON.stringify(selectionId)}))`
      )
    await expect(isPresent()).resolves.toBe(true)
    expect(JSON.parse(String(await snapshot()))).toMatchObject(targetRect)

    for (const [direction, selector] of [
      ['right', 'button#next-control'],
      ['left', 'button#framed-control'],
      ['up', 'form#frame-form'],
      ['up', 'iframe#editor-frame'],
      ['right', 'button#frame-peer'],
      ['left', 'iframe#editor-frame'],
      ['down', 'form#frame-form'],
      ['down', 'button#framed-control']
    ] as const) {
      await expect(
        quirkyPage.evaluate(
          ({ id, direction }) =>
            window.api.browser.navigateGrabSelection?.({ browserPageId: id, direction }),
          { id: pageId, direction }
        )
      ).resolves.toMatchObject({
        ok: true,
        payload: { target: { selector } }
      })
    }

    await evalInPage(
      quirkyPage,
      pageId,
      `document.body.appendChild(document.adoptNode(${childDocument}.getElementById('framed-control'))) && true`
    )
    await expect(isPresent()).resolves.toBe(false)
    expect(await snapshot()).toBe('null')
  })

  test('picks the frame shell and does not navigate into a sandboxed document', async ({
    quirkyPage
  }) => {
    await evalInPage(
      quirkyPage,
      pageId,
      `(() => {
        const frame = document.createElement('iframe');
        frame.id = 'opaque-frame';
        frame.setAttribute('sandbox', '');
        frame.srcdoc = '<button>Opaque control</button>';
        frame.style.cssText = 'position:absolute;left:50px;top:80px;width:240px;height:160px';
        frame.onload = () => { frame.dataset.loaded = 'yes'; };
        document.body.appendChild(frame);
      })()`
    )
    await expect
      .poll(() =>
        evalInPage(
          quirkyPage,
          pageId,
          "document.getElementById('opaque-frame').dataset.loaded + ':' + document.getElementById('opaque-frame').contentDocument"
        )
      )
      .toBe('yes:null')
    await expect(
      quirkyPage.evaluate(
        (id) => window.api.browser.setGrabMode({ browserPageId: id, enabled: true }),
        pageId
      )
    ).resolves.toMatchObject({ ok: true })
    expect(await pickAt(quirkyPage, 80, 100)).toMatchObject({
      kind: 'selected',
      payload: { target: { selector: 'iframe#opaque-frame' } }
    })
    await expect(
      quirkyPage.evaluate(
        (id) =>
          window.api.browser.navigateGrabSelection?.({ browserPageId: id, direction: 'down' }),
        pageId
      )
    ).resolves.toMatchObject({ ok: true, payload: { target: { selector: 'iframe#opaque-frame' } } })
  })

  // The dialog makes everything outside it inert; clicking outside an auto popover light-dismisses it.
  for (const { name, open, isOpen, targetId } of [
    {
      name: 'modal dialog',
      open: "document.getElementById('dialog').showModal()",
      isOpen: "String(document.getElementById('dialog').open)",
      targetId: 'in-dialog'
    },
    {
      name: 'popover',
      open: "document.getElementById('popover').showPopover()",
      isOpen: "String(document.getElementById('popover').matches(':popover-open'))",
      targetId: 'in-popover'
    }
  ]) {
    test(`picks an element inside a ${name} opened after grab arms`, async ({ quirkyPage }) => {
      await expect(
        quirkyPage.evaluate(
          (id) => window.api.browser.setGrabMode({ browserPageId: id, enabled: true }),
          pageId
        )
      ).resolves.toMatchObject({ ok: true })
      const [x, y] = String(
        await evalInPage(
          quirkyPage,
          pageId,
          `${open}; (() => { const r = document.getElementById('${targetId}').getBoundingClientRect(); return (r.x + r.width / 2) + ',' + (r.y + r.height / 2) })()`
        )
      )
        .split(',')
        .map(Number)

      expect(await pickAt(quirkyPage, x, y)).toMatchObject({
        kind: 'selected',
        payload: { target: { selector: expect.stringContaining(targetId) } }
      })
      // The pick must not reach the page as a press or close what it picked from.
      expect(await evalInPage(quirkyPage, pageId, 'window.__presses')).toBe('0')
      expect(await evalInPage(quirkyPage, pageId, isOpen)).toBe('true')
    })
  }
})

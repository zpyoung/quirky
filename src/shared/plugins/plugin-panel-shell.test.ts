// @vitest-environment happy-dom

import { onPanelSlot, openAgentSession } from '@quirky/plugin-sdk/panel'
import { Window } from 'happy-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { buildPluginPanelShellHtml, PLUGIN_PANEL_CSP } from './plugin-panel-shell'
import { panelRequestEnvelope } from './plugin-panel-session-wire'

describe('buildPluginPanelShellHtml', () => {
  it('places CSP and navigation guards before plugin content', () => {
    const html = buildPluginPanelShellHtml('<main id="plugin-content">Plugin</main>')
    const pluginOffset = html.indexOf('plugin-content')

    expect(PLUGIN_PANEL_CSP).toContain("form-action 'none'")
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(pluginOffset)
    expect(html.indexOf("window.navigation.addEventListener('navigate'")).toBeLessThan(pluginOffset)
    expect(html.indexOf("window.addEventListener('click'")).toBeLessThan(pluginOffset)
    expect(html.indexOf("window.addEventListener('submit'")).toBeLessThan(pluginOffset)
    expect(html.indexOf("Object.defineProperty(window, 'open'")).toBeLessThan(pluginOffset)
  })

  it('cancels anchor and form default navigation in the fallback path', () => {
    const html = buildPluginPanelShellHtml('<main>Plugin</main>')
    const script = html.match(/<script>\n([\s\S]*?)<\/script>/)?.[1]
    expect(script).toBeTruthy()
    // Keep happy-dom's global removable for Vitest teardown; production shell
    // keeps the override non-configurable inside the disposable iframe.
    window.eval(script!.replace('configurable: false', 'configurable: true'))

    const anchor = document.createElement('a')
    anchor.href = 'https://example.com/'
    document.body.appendChild(anchor)
    const clickAccepted = anchor.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true })
    )
    const form = document.createElement('form')
    document.body.appendChild(form)
    const submitAccepted = form.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true })
    )

    expect(clickAccepted).toBe(false)
    expect(submitAccepted).toBe(false)
    expect(window.open('https://example.com/')).toBeNull()
  })
})

it('gives workflow documents only the slot bridge and does not forward links', async () => {
  const frame = new Window()
  try {
    const post = vi.spyOn(frame, 'postMessage').mockImplementation(() => {})
    const html = buildPluginPanelShellHtml('<main>Controls</main>', 'workflow')
    const script = html.match(/<script>\n([\s\S]*?)<\/script>/)?.[1]
    new Function('window', 'document', script!)(frame, frame.document)
    const api = Reflect.get(frame, 'quirky')
    expect(Object.keys(api).sort()).toEqual(['call', 'on'])
    await expect(api.call('commands.invoke', { id: 'unsafe' })).rejects.toThrow()
    await expect(api.call('service.fetch', {})).rejects.toThrow()
    await expect(api.call('agentSessions.open', {})).rejects.toThrow()

    const link = frame.document.createElement('a')
    link.href = 'https://example.com/'
    frame.document.body.append(link)
    const click = new frame.MouseEvent('click', { bubbles: true, cancelable: true })
    expect(link.dispatchEvent(click)).toBe(false)
    expect(frame.open(link.href)).toBeNull()
    expect(post).not.toHaveBeenCalled()

    const slot = vi.fn()
    api.on('panel-slot', slot)
    const notify = (data: unknown) =>
      frame.dispatchEvent(new frame.MessageEvent('message', { source: frame.parent, data }))
    notify({ type: 'quirky-panel-push', pushes: [{ kind: 'panel-slot', value: { token: 'one' } }] })
    expect(slot).toHaveBeenCalledWith({ kind: 'panel-slot', value: { token: 'one' } })

    const ready = api.call('workflow.ready', {})
    const sent = panelRequestEnvelope.parse(post.mock.lastCall?.[0])
    expect(sent).toMatchObject({ action: 'workflow.ready', params: {} })
    notify({ type: 'quirky-panel-action-result', requestId: sent.requestId, ok: true, value: true })
    await expect(ready).resolves.toBe(true)

    notify({ type: 'quirky-panel-ping', pingId: 7 })
    expect(post).toHaveBeenLastCalledWith({ type: 'quirky-panel-pong', pingId: 7 }, '*')
  } finally {
    await frame.happyDOM.close()
  }
})

describe('panel shell prelude client', () => {
  function installPrelude(): void {
    const html = buildPluginPanelShellHtml('<main>Plugin</main>')
    const script = html.match(/<script>\n([\s\S]*?)<\/script>/)?.[1]
    window.eval(script!.replace('configurable: false', 'configurable: true'))
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.body.replaceChildren()
  })

  it('defines window.quirky with the pinned client surface', () => {
    installPrelude()

    expect(window.eval('typeof window.quirky.call')).toBe('function')
    expect(window.eval('typeof window.quirky.on')).toBe('function')
    expect(window.eval('typeof window.quirky.service.fetch')).toBe('function')
    expect(window.eval('typeof window.quirky.commands.invoke')).toBe('function')
  })

  it('gives a plugin random IDs on a phone, whose panels are no secure context', () => {
    const { crypto } = globalThis
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
    installPrelude()
    const ids = window.eval('[crypto.randomUUID(), crypto.randomUUID()]')
    expect(z.array(z.uuidv4()).safeParse(ids).success).toBe(true)
    expect(ids[0]).not.toBe(ids[1])
  })

  it('hands a plugin the workspace a slot was opened on apart from its own resource id', () => {
    installPrelude()
    const received = vi.fn()
    onPanelSlot(received)
    const slot = { slotId: 'workspace', projectKey: 'project:digest' }
    const opened = [
      { ...slot, workspaceKey: 'worktree:digest::/workspaces/week-page' },
      { ...slot, resourceId: 'dec_3f9a1c2b7e' }
    ]
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window.parent,
        data: {
          type: 'quirky-panel-push',
          pushes: opened.map((target) => ({ kind: 'panel-slot', ...target }))
        }
      })
    )
    expect(received.mock.calls).toEqual(opened.map((target) => [target]))
  })

  it('posts an open-link message for an http link click and still cancels navigation', () => {
    installPrelude()
    const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    const anchor = document.createElement('a')
    anchor.href = 'https://example.com/page'
    document.body.appendChild(anchor)

    const accepted = anchor.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true })
    )

    expect(accepted).toBe(false)
    expect(post).toHaveBeenCalledWith(
      { type: 'quirky-panel-open-link', href: 'https://example.com/page' },
      '*'
    )
  })

  it('does not post a link for a non-openable protocol but still cancels', () => {
    installPrelude()
    const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    const anchor = document.createElement('a')
    anchor.setAttribute('href', 'mailto:someone@example.com')
    document.body.appendChild(anchor)

    const accepted = anchor.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true })
    )

    expect(accepted).toBe(false)
    expect(post).not.toHaveBeenCalled()
  })

  it('attaches retryAfterMs to the error of a rate-limited result', async () => {
    installPrelude()
    const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    const pending = window.eval("window.quirky.call('commands.invoke')")
    const request = post.mock.calls[0][0]
    const requestId = 'requestId' in request ? request.requestId : undefined

    window.dispatchEvent(
      new MessageEvent('message', {
        source: window.parent,
        data: {
          type: 'quirky-panel-action-result',
          requestId,
          ok: false,
          errorCode: 'rate_limited',
          error: 'slow down',
          retryAfterMs: 5000
        }
      })
    )

    await expect(pending).rejects.toMatchObject({ code: 'rate_limited', retryAfterMs: 5000 })
  })

  it('posts an agent-session open from the SDK and answers only true', async () => {
    installPrelude()
    const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    const opened = openAgentSession({ projectKey: 'project:one', sessionId: 'chat-1' })
    const sent = panelRequestEnvelope.parse(post.mock.calls[0][0])
    expect(sent).toMatchObject({
      action: 'agentSessions.open',
      params: { projectKey: 'project:one', sessionId: 'chat-1' }
    })
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window.parent,
        data: {
          type: 'quirky-panel-action-result',
          requestId: sent.requestId,
          ok: true,
          value: true
        }
      })
    )
    await expect(opened).resolves.toBe(true)

    const refused = openAgentSession({ projectKey: 'project:one', sessionId: 'chat-2' })
    const refusedSent = panelRequestEnvelope.parse(post.mock.calls[1][0])
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window.parent,
        data: {
          type: 'quirky-panel-action-result',
          requestId: refusedSent.requestId,
          ok: false,
          errorCode: 'action_failed',
          error: 'no'
        }
      })
    )
    await expect(refused).resolves.toBe(false)
  })
})

describe('panel shell form submits', () => {
  // The real panel frame has no allow-forms, so Chromium itself never fires submit there.
  // markup from the Group chat plugin's src/ui/chat.html; its selects are filled at runtime.
  const groupChatPanel = `
      <form id="create">
        <label>New chat<input id="title" required maxlength="120" placeholder="Chat title" value="Two agents again"></label>
        <label>Workspace<select id="workspace" required><option value="w1">workday-group-chat</option></select></label>
        <button>Start chat</button>
      </form>
      <form id="add">
        <select id="agent" required aria-label="Agent"><option value="claude">Claude</option></select>
        <button>Add agent</button>
      </form>
      <form id="compose">
        <textarea id="text" rows="3" aria-label="Message" placeholder="Write a message" required maxlength="4000">In one sentence, what does this repo do?</textarea>
        <button>Send</button>
      </form>`

  async function openPanel() {
    const frame = new Window()
    const html = buildPluginPanelShellHtml(groupChatPanel)
    const script = html.match(/<script>\n([\s\S]*?)<\/script>/)?.[1]
    new Function('window', 'document', script!)(frame, frame.document)
    frame.document.body.innerHTML = groupChatPanel
    const submitted: string[] = []
    for (const form of frame.document.querySelectorAll('form')) {
      form.onsubmit = (event) => {
        event.preventDefault()
        const submitter = 'submitter' in event ? event.submitter : null
        const label = submitter instanceof frame.HTMLElement ? submitter.textContent : ''
        submitted.push(`${form.id}:${label}`)
      }
    }
    const click = async (label: string, prevent = false) => {
      const button = [...frame.document.querySelectorAll('button')].find(
        (node) => node.textContent === label
      )
      if (prevent) {
        button!.addEventListener('click', (event) => event.preventDefault(), { once: true })
      }
      button!.dispatchEvent(new frame.MouseEvent('click', { bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    return { frame, submitted, click }
  }

  it('runs the plugin submit handler for Send, Start chat and Add agent', async () => {
    const { frame, submitted, click } = await openPanel()
    try {
      await click('Send')
      await click('Start chat')
      await click('Add agent')
      expect(submitted).toEqual(['compose:Send', 'create:Start chat', 'add:Add agent'])
    } finally {
      await frame.happyDOM.close()
    }
  })

  it('leaves a click the plugin cancelled, or an invalid form, unsubmitted', async () => {
    const { frame, submitted, click } = await openPanel()
    try {
      await click('Send', true)
      frame.document.querySelector('textarea')!.value = ''
      await click('Send')
      expect(submitted).toEqual([])
    } finally {
      await frame.happyDOM.close()
    }
  })

  it('submits once through requestSubmit', async () => {
    const { frame, submitted } = await openPanel()
    try {
      const form = frame.document.getElementById('compose')
      expect(form).toBeInstanceOf(frame.HTMLFormElement)
      if (form instanceof frame.HTMLFormElement) {
        form.requestSubmit()
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(submitted).toEqual(['compose:'])
    } finally {
      await frame.happyDOM.close()
    }
  })
})

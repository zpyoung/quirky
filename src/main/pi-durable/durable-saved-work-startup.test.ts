import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { hasPiDurableSavedWork } from './durable-saved-schedule'
import { openChatsWithSavedWork } from './durable-saved-work-startup'
import { piDurableHome } from './durable-session-storage'

function stateWith(...states: string[]): string {
  const stateDirectory = mkdtempSync(join(tmpdir(), 'pi-durable-startup-'))
  onTestFinished(() => rmSync(stateDirectory, { recursive: true, force: true }))
  states.forEach((state, index) => {
    const folder = join(piDurableHome(stateDirectory), `chat-${index}`, 'conversation')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'schedule.json'), JSON.stringify({ state }))
  })
  return stateDirectory
}

it('opens the chat host for saved work once its agent is there, and not before', async () => {
  const listeners = new Set<() => void>()
  const agents: { presentation: { driver: string } }[] = []
  const opened = Promise.withResolvers<void>()
  const openChatHost = vi.fn(async () => opened.resolve())
  const stop = openChatsWithSavedWork({
    stateDirectory: stateWith('idle', 'waiting'),
    openChatHost,
    roster: {
      metadata: () => agents,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    }
  })
  onTestFinished(stop)
  agents.push({ presentation: { driver: 'acp' } })
  listeners.forEach((listener) => listener())
  expect(listeners.size).toBe(1)
  agents.push({ presentation: { driver: 'pi-durable' } })
  listeners.forEach((listener) => listener())
  await opened.promise
  expect(openChatHost).toHaveBeenCalledOnce()
  expect(listeners.size).toBe(0)
})

it('finds no work where every chat came to rest or none was ever saved', async () => {
  await expect(hasPiDurableSavedWork(piDurableHome(stateWith('idle', 'idle')))).resolves.toBe(false)
  await expect(hasPiDurableSavedWork(piDurableHome(stateWith()))).resolves.toBe(false)
  await expect(hasPiDurableSavedWork(piDurableHome(stateWith('idle', 'active')))).resolves.toBe(
    true
  )
})

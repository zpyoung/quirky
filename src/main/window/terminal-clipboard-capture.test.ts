import { beforeEach, describe, expect, it, vi } from 'vitest'
import { captureTerminalClipboard } from './terminal-clipboard-capture'

const { read } = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('electron', () => ({ clipboard: { read } }))

function clipboardItem(data: Record<string, string>) {
  return {
    types: Object.keys(data),
    getType: async (type: string) => new Blob([data[type]])
  }
}

beforeEach(() => {
  read.mockReset()
})

describe('captureTerminalClipboard', () => {
  it('uses file URLs and labels from the same clipboard read', async () => {
    read.mockResolvedValueOnce([
      clipboardItem({ 'text/plain': 'report.txt', 'text/uri-list': 'file:///tmp/report.txt\r\n' })
    ])
    read.mockResolvedValue([clipboardItem({ 'text/plain': 'new clipboard contents' })])

    await expect(captureTerminalClipboard()).resolves.toEqual({
      kind: 'files',
      paths: ['/tmp/report.txt']
    })
    expect(read).toHaveBeenCalledOnce()
  })

  it('prefers an unlabelled image to its sibling file URL', async () => {
    read.mockResolvedValueOnce([
      clipboardItem({
        'text/uri-list': 'file:///tmp/screenshot.png\r\n',
        'image/png': 'image bytes'
      })
    ])
    const captured = await captureTerminalClipboard()
    if (captured.kind !== 'image') {
      throw new Error('Expected clipboard image, not its file URL')
    }
    await expect(captured.reader.readBuffer('image/png')).resolves.toEqual(
      Buffer.from('image bytes')
    )
    expect(read).toHaveBeenCalledOnce()
  })
})

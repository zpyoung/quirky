import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from './headless-emulator'
import { projectTerminalVisibleLines } from './terminal-screen-projection'

const frame = '─'.repeat(33)
const top = `  ╭${frame}╮`
const bottom = `  ╰${frame}╯`

async function project(rows: string[], row: number, col: number) {
  const emulator = new HeadlessEmulator({ cols: 60, rows: 10 })
  try {
    const screen = rows.map((text, index) => `\x1b[${index + 1};1H${text}`).join('')
    await emulator.write(`${screen}\x1b[${row};${col}H`)
    return projectTerminalVisibleLines(emulator)
  } finally {
    emulator.dispose()
  }
}

describe('terminal read of a DSH composer', () => {
  it('reads the 0.17 launchpad draft but not its right-of-caret placeholder', async () => {
    const rows = [top, '  │ ❯ Finish the draft             │', bottom]
    expect((await project(rows, 2, 14)).draft).toBe('Finish the draft')
    expect((await project(rows, 2, 7)).draft).toBeUndefined()
  })

  it.each([3, 5])(
    'separates the 0.20 chat draft from transcript with the cursor on row %i',
    async (row) => {
      const draft = 'Review this\n⌸ ❯ inner prompt\n╰────────╯\n你好'
      const result = await project(
        [
          '  visible transcript',
          '  ╭──────────────── active session ──╮',
          '  ⌸ ❯ Review this                      ⛶',
          '      ⌸ ❯ inner prompt',
          '      ╰────────╯',
          '      你好',
          bottom
        ],
        row,
        8
      )
      expect(result.draft).toBe(draft)
      expect(result.lines).toEqual([
        '  visible transcript',
        '  ╭──────────────── active session ──╮',
        '❯',
        bottom
      ])
    }
  )

  it('leaves a blank composer or cursor below its closed frame out of draft metadata', async () => {
    const blank = await project([top, '  ⌸ ❯  M    A    X', bottom], 2, 7)
    const closed = await project([top, '  ⌸ ❯ historical draft', bottom, '  status'], 4, 4)
    expect(blank.draft).toBeUndefined()
    expect(closed.draft).toBeUndefined()
  })
})

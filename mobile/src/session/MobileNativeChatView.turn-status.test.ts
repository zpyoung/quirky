import { Children, Fragment, isValidElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import {
  installChatViewHooks,
  assistantTurn,
  hosts,
  labelled,
  list,
  listIds,
  render,
  renderedRow,
  update,
  type Overrides
} from './MobileNativeChatView.harness.test-fixture'
import { styles } from './mobile-native-chat-view-styles'

describe('MobileNativeChatView', () => {
  installChatViewHooks()

  describe('structured turn status wiring', () => {
    const userTurn = (id: string, text: string): NativeChatMessage => ({
      id,
      role: 'user',
      blocks: [{ type: 'text', text }],
      timestamp: 0,
      source: 'transcript'
    })

    const rowProps = (id: string): Record<string, unknown> => renderedRow(id).props

    /** A structured turn in flight over `rows`. */
    const working = (rows: NativeChatMessage[], extra: Overrides = {}): Overrides => ({
      messages: rows,
      folded: rows,
      structuredActivityUi: true,
      agentWorking: true,
      ...extra
    })
    const goThen = (text: string) => [userTurn('u1', 'go'), assistantTurn('a1', text)]

    type LiveLine = { thinking: boolean; activityText: string | null; stopping: boolean }

    function isLiveLine(value: unknown): value is LiveLine {
      return typeof value === 'object' && value !== null && 'thinking' in value
    }

    /** The props of each element the view hands the list's footer, the live line and footer. */
    function footerParts(): Record<string, unknown>[] {
      const collect = (node: ReactNode): Record<string, unknown>[] => {
        if (!isValidElement<{ children?: ReactNode }>(node)) {
          return []
        }
        return node.type === Fragment
          ? Children.toArray(node.props.children).flatMap(collect)
          : [node.props]
      }
      return collect(list().props.ListFooterComponent)
    }

    /** What the live footer line says: its label inputs, read off the line the view hands it. */
    function footerProps(): Record<string, unknown> | null {
      const line = footerParts()
        .map((part) => part.line)
        .find(isLiveLine)
      return line
        ? { thinking: line.thinking, activityText: line.activityText, stopping: line.stopping }
        : null
    }

    /** The turn footer drawn after the live line, or null when no turn is running. */
    function turnFooterProps(): Record<string, unknown> | null {
      return footerParts().find((part) => 'ending' in part) ?? null
    }

    it('closes the running turn with a footer after the live line, and drops the three dots', async () => {
      await render(working(goThen('still working')))
      const props = rowProps('u1')
      expect(props.structuredActivityUi).toBe(true)
      expect(props.turnStatus).toBeNull()
      expect(turnFooterProps()).toMatchObject({ ending: 'running' })
      // Nothing reports reasoning, so the tail line reads plain working instead of guessing.
      expect(footerProps()).toEqual({ thinking: false, activityText: null, stopping: false })
      expect(listIds().at(-1)).toBe('a1')
      expect(props.activeTurnIsWorking).toBe(true)
    })

    it.each([
      {
        label: 'structured question',
        cardType: 'ChatAsk',
        interaction: {
          ask: {
            questions: [
              {
                question: 'Pick destination',
                multiSelect: false,
                options: [{ label: 'Choice A' }, { label: 'Choice B' }]
              }
            ]
          }
        }
      },
      {
        label: 'question',
        cardType: 'ChatQuestion',
        interaction: {
          question: {
            question: 'Pick destination',
            options: ['Choice A', 'Choice B'],
            multiSelect: false,
            allowOther: true,
            optionTokens: ['choice-a', 'choice-b']
          }
        }
      },
      {
        label: 'approval',
        cardType: 'ChatPermission',
        interaction: {
          permission: {
            title: 'Allow command?',
            detail: 'pnpm test',
            options: [
              { label: 'Allow', send: 'allow' },
              { label: 'Deny', send: 'deny' }
            ]
          }
        }
      }
    ])('hides live turn activity for a pending $label without settling it', async (testCase) => {
      const running = working(goThen('waiting for input'), { canStop: true })
      await render({ ...running, ...testCase.interaction })

      expect(footerProps()).toBeNull()
      expect(rowProps('a1').activeTurnIsWorking).toBe(true)
      expect(labelled('Stop the agent')).toHaveLength(1)
      expect(hosts(testCase.cardType)).toHaveLength(1)

      await update(running)
      expect(footerProps()).toMatchObject({ thinking: false })
      expect(rowProps('a1').activeTurnIsWorking).toBe(true)
    })

    it('reports the live turn as thinking only when its journal says it is reasoning', async () => {
      const turnIndicator = { thinking: true, activityText: null }
      await render(working([userTurn('u1', 'go')], { turnIndicator }))
      expect(turnFooterProps()).toMatchObject({ ending: 'running' })
      expect(footerProps()).toMatchObject({ thinking: true })
    })

    it('hands the live row the provider activity copy that outranks its fallbacks', async () => {
      const turnIndicator = { thinking: true, activityText: 'Running pnpm test' }
      await render(working([userTurn('u1', 'go')], { turnIndicator }))
      expect(footerProps()).toMatchObject(turnIndicator)
    })

    it('keeps the activity copy on the live footer instead of a historical row', async () => {
      const turnIndicator = { thinking: false, activityText: 'Running pnpm test' }
      await render(working([userTurn('u1', 'go'), userTurn('u2', 'again')], { turnIndicator }))
      expect(rowProps('u1')).not.toHaveProperty('turnActivityText')
      expect(rowProps('u2')).not.toHaveProperty('turnActivityText')
      expect(footerProps()).toMatchObject({ activityText: 'Running pnpm test' })
    })

    it('gives the bridge lane the same live Working line, with no turn status', async () => {
      const folded = [userTurn('u1', 'go')]
      await render({ messages: folded, folded, agentWorking: true })
      const props = rowProps('u1')
      expect(props.structuredActivityUi).toBe(false)
      expect(props.turnStatus).toBeNull()
      expect(props.activeTurnIsWorking).toBe(false)
      expect(turnFooterProps()).toBeNull()
      expect(footerProps()).toEqual({ thinking: false, activityText: null, stopping: false })
      expect(list().props.contentContainerStyle).toBe(styles.listContent)
    })

    it("settles the finished turn to a footer with its duration on the turn's last row", async () => {
      const folded = goThen('done')
      await render(working(folded))
      expect(turnFooterProps()).toMatchObject({ ending: 'running' })
      expect(footerProps()).toMatchObject({ thinking: false })
      await update(working(folded, { agentWorking: false }))
      expect(rowProps('u1').turnEnding).toBeUndefined()
      const settled = rowProps('a1')
      expect(settled.turnStatus).toMatchObject({ thinking: false })
      expect((settled.turnStatus as { workedSeconds: number | null }).workedSeconds).toBeTypeOf(
        'number'
      )
      expect(settled.turnEnding).toBe('answer')
      expect(settled.activeTurnIsWorking).toBe(false)
      expect(turnFooterProps()).toBeNull()
      expect(footerProps()).toBeNull()
    })

    it('hangs no footer on the rows of a running turn', async () => {
      await render(working(goThen('done')))
      expect(rowProps('a1').turnStatus).toBeNull()
      expect(rowProps('a1').turnEnding).toBeUndefined()
      // The assistant row still belongs to the live turn, so its tool row stays visible.
      expect(rowProps('a1').activeTurnIsWorking).toBe(true)
      expect(footerProps()).toMatchObject({ thinking: false })
    })

    it('does not carry a running turn clock across chat surfaces', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(1_000)
      const tab = (id: string, name: string) =>
        working([userTurn(id, name)], { sendSurfaceId: `host\0worktree\0${name}` })
      await render(tab('u1', 'tab-a'))
      expect(turnFooterProps()).toMatchObject({ startedAt: 1_000 })

      vi.setSystemTime(12_000)
      await update(tab('u2', 'tab-b'))

      expect(turnFooterProps()).toMatchObject({ startedAt: 12_000 })
    })

    it('does not treat pre-user history as part of the live turn', async () => {
      const history = [
        assistantTurn('a0', 'before the first prompt'),
        userTurn('u1', 'go'),
        assistantTurn('a1', 'working')
      ]
      await render(working(history))

      expect(rowProps('a0').activeTurnIsWorking).toBe(false)
      expect(rowProps('a1').activeTurnIsWorking).toBe(true)
    })
  })
})

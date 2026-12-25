// `decision.v1`: one question, the ways to answer it, and the one the agent recommends.

import { z } from 'zod'
import { codingTemplate } from './coding-template'
import {
  calloutNodes,
  eachIdOnce,
  evidenceFields,
  itemId,
  joined,
  leftOut,
  line,
  lines,
  NOT_STATED
} from './template-fields'

const TRADE_OFFS = ['For', 'Against', 'Unknown']
const RECOMMENDED = ' (recommended)'
/** What the label of a matrix row can hold. */
const ROW_LABEL_LENGTH = 120

type Option = { id: string; label: string }

const optionName = ({ id, label }: Option): string => `${id} · ${label}`

/** Any option may be the recommended one, so each has to leave room for saying so. */
function checkNames(options: readonly Option[], context: z.core.$RefinementCtx): void {
  options.forEach((option, at) => {
    const over = optionName(option).length + RECOMMENDED.length - ROW_LABEL_LENGTH
    if (over > 0) {
      context.addIssue({
        code: 'custom',
        path: [at, 'label'],
        message: `must be at most ${option.label.length - over} characters with this id`
      })
    }
  })
}

const schema = z
  .strictObject({
    question: line,
    items: z
      .array(
        z.strictObject({
          id: itemId,
          label: line,
          gains: lines(4),
          costs: lines(4),
          unknown: line.optional()
        })
      )
      .min(2)
      .max(6)
      .superRefine(eachIdOnce)
      .superRefine(checkNames),
    recommended: itemId.optional(),
    reason: line.optional(),
    ...evidenceFields
  })
  .superRefine(({ items, recommended, reason }, context) => {
    if (
      recommended === undefined ? reason !== undefined : !items.some(({ id }) => id === recommended)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['recommended'],
        message: 'must be the id of one of the items'
      })
    }
  })

export const decisionV1 = codingTemplate(
  schema,
  ({ question, items, recommended, reason, omitted }, asks) => {
    const more = leftOut(items.length + omitted, items.length, 'option', 'by the agent')
    const options = items.map(({ id, label, gains, costs, unknown }) => ({
      id,
      name: optionName({ id, label }),
      cells: [joined(gains), joined(costs), unknown ?? NOT_STATED]
    }))
    const chosen = options.find(({ id }) => id === recommended)
    const advice = chosen
      ? `${chosen.name}${reason ? ` — ${reason}` : ''}`
      : 'none; the agent recommends no option'
    return {
      lead: [...(asks ? [] : [`Question: ${question}`]), `Recommended: ${advice}`],
      nodes: [
        {
          type: 'kv',
          id: 'question',
          props: {
            items: [
              ...(asks ? [] : [{ key: 'Question', value: question }]),
              { key: 'Recommended', value: advice }
            ]
          }
        },
        {
          type: 'matrix',
          id: 'options',
          props: {
            columns: TRADE_OFFS,
            rows: options.map(({ name, cells, id }) => ({
              label: id === recommended ? `${name}${RECOMMENDED}` : name,
              cells,
              ...(id === recommended ? { highlight: TRADE_OFFS } : {})
            }))
          }
        },
        ...calloutNodes('left-out', 'info', more)
      ],
      text: [
        ...options.map(({ name, cells }) =>
          [name, ...cells.map((cell, at) => `${TRADE_OFFS[at]}: ${cell}`)].join(' — ')
        ),
        ...more
      ],
      decision: {
        choose: 'one',
        question,
        options: items.map(({ id, label }) => ({ id, label, needs: [] })),
        recommended: recommended ?? null,
        omitted
      }
    }
  }
)

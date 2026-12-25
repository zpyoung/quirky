// `plan.v1`: the steps of a change, what each one waits for, and what is left out on purpose.

import { z } from 'zod'
import { codingTemplate } from './coding-template'
import {
  calloutNodes,
  counted,
  eachIdOnce,
  evidenceFields,
  itemId,
  leftOut,
  line,
  lines,
  listNode,
  TEMPLATE_ROWS
} from './template-fields'

const SHOWN = 30
const IN_TEXT = 10

type Step = { id: string; needs: string[] }

/** The steps that can never start, because they wait for each other. */
function stuckSteps(steps: readonly Step[]): Step[] {
  const done = new Set<string>()
  let waiting = [...steps]
  for (;;) {
    const blocked = waiting.filter(({ needs }) => !needs.every((id) => done.has(id)))
    if (blocked.length === waiting.length) {
      return blocked
    }
    waiting.filter((step) => !blocked.includes(step)).forEach(({ id }) => done.add(id))
    waiting = blocked
  }
}

function checkNeeds(steps: readonly Step[], context: z.core.$RefinementCtx): void {
  const ids = new Set(steps.map(({ id }) => id))
  const unknown = steps.flatMap(({ needs }, step) =>
    needs.flatMap((id, at) => (ids.has(id) ? [] : [{ path: [step, 'needs', at], id }]))
  )
  unknown.forEach(({ path, id }) =>
    context.addIssue({ code: 'custom', path, message: `no step has the id '${id}'` })
  )
  const stuck = unknown.length === 0 ? stuckSteps(steps) : []
  if (stuck.length > 0) {
    context.addIssue({
      code: 'custom',
      path: [steps.findIndex(({ id }) => id === stuck[0]?.id), 'needs'],
      message: `these steps wait for each other and can never start: ${stuck.map(({ id }) => id).join(', ')}`
    })
  }
}

const schema = z.strictObject({
  items: z
    .array(z.strictObject({ id: itemId, label: line, needs: z.array(itemId).max(20).default([]) }))
    .min(1)
    .max(TEMPLATE_ROWS)
    .superRefine(eachIdOnce)
    .superRefine(checkNeeds),
  excluded: lines(10),
  ...evidenceFields
})

export const planV1 = codingTemplate(schema, ({ items, excluded, omitted }) => {
  const steps = items.map(({ id, label, needs }) => ({
    name: `${id} · ${label}`,
    starts: needs.length === 0 ? 'can start now' : `after ${needs.join(', ')}`
  }))
  const total = steps.length + omitted
  const lead = `${counted(total, 'step')}: ${items.filter(({ needs }) => needs.length === 0).length} can start now`
  const shown = steps.slice(0, SHOWN)
  const inText = steps.slice(0, IN_TEXT)
  const outside = `Not included: ${excluded.join('; ') || 'nothing was named'}`
  return {
    lead: [lead, outside],
    nodes: [
      ...calloutNodes('total', 'info', [lead]),
      {
        type: 'table',
        id: 'steps',
        props: {
          columns: ['Step', 'Starts'],
          rows: shown.map(({ name, starts }) => [name, starts])
        }
      },
      ...calloutNodes('left-out', 'info', leftOut(total, shown.length, 'step', 'here')),
      ...listNode('excluded', 'Not included', excluded)
    ],
    text: [
      ...inText.map(({ name, starts }) => `${name} — ${starts}`),
      ...leftOut(total, inText.length, 'step', 'in this message')
    ],
    decision: {
      choose: 'many',
      question: 'Which steps should be done?',
      options: items.slice(0, SHOWN).map(({ id, label, needs }) => ({ id, label, needs })),
      recommended: null,
      omitted: total - shown.length
    }
  }
})

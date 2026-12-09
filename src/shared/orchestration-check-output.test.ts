import { describe, expect, it } from 'vitest'
import {
  formatOrchestrationCheckText,
  prepareOrchestrationCheckOutput
} from './orchestration-check-output'

describe('prepareOrchestrationCheckOutput', () => {
  it('keeps mixed read-only mail safe and current Run replies executable', () => {
    const prepared = prepareOrchestrationCheckOutput(
      {
        count: 2,
        messages: [
          {
            id: 'msg_current',
            run_id: 'run_adopted',
            delivery_contract: 'current_delivery',
            from_handle: 'term_worker',
            to_handle: 'run:run_adopted',
            subject: 'Question'
          },
          {
            id: 'msg_legacy',
            run_id: 'run_legacy_local',
            delivery_contract: 'audit_only',
            from_handle: 'term_legacy',
            to_handle: 'term_coord',
            subject: 'Old reply'
          }
        ],
        formatted: '[Reply: unsafe stale formatter output]'
      },
      'term_current_coord',
      true
    )

    expect(prepared.formatted).toContain(
      '[Reply: quirky orchestration reply --id msg_current --body "..."]'
    )
    expect(prepared.formatted).not.toContain('--from run:run_adopted')
    expect(prepared.formatted).toContain(
      '[Inspection only: reply and acknowledgment are unavailable.]'
    )
    expect(prepared.formatted).not.toContain('unsafe stale formatter output')
  })
})

describe('formatted delivery acknowledgment', () => {
  it('retains the delivery ID above formatted message bodies, with how to release it', () => {
    expect(
      formatOrchestrationCheckText(
        {
          messages: [{ id: 'msg_one', from_handle: 'worker' }],
          count: 1,
          deliveryId: 'delivery_one',
          formatted: 'Message body'
        },
        'term_coord'
      )
    ).toBe(
      'Delivery delivery_one (older runtime: after handling the whole batch, run check --ack delivery_one)\nMessage body'
    )
  })

  it('shows the body of consumed mail even without --format and never asks for another ack', () => {
    const output = formatOrchestrationCheckText(
      {
        messages: [{ id: 'msg_one', from_handle: 'worker', body: 'The result is in README.md.' }],
        count: 1,
        deliveryId: 'delivery_one',
        deliveryAcknowledged: true
      },
      'term_coord'
    )
    expect(output).toContain('The result is in README.md.')
    expect(output).not.toContain('--ack')
  })
})

import { describe, it, expect } from 'vitest'
import { summarizeTrace } from './runtime-trace.mjs'

// Layouts captured from `fs_usage -w hermes-gateway` in run 49033471945; only time and thread id differ.
const pad = (call, middle, elapsed) =>
  `22:31:07.512345  ${call.padEnd(17)}${middle.padEnd(207)}${elapsed}   hermes-gateway.2215873`
const FS_USAGE_LINES = [
  pad('stat64', '                      /bin/bash', '0.000045'),
  pad('fcntl', 'F=3   <DUPFD_CLOEXEC>', '0.000003')
].join('\n')

describe('fs_usage paths', () => {
  it('records a program lookup as a path, never as an executed program', () => {
    const s = summarizeTrace(FS_USAGE_LINES, '')
    expect(s.paths_outside_disposable_roots).toEqual(['/bin/bash'])
    expect(s.exec_events).toBe(0)
    expect(s.programs_executed).toEqual({})
  })
})

// Report bodies captured from the Sandbox log in run 49036036776; the syslog prefix is illustrative.
const prefix = '2026-12-12 22:58:14.123456+0000  localhost kernel[0]: (Sandbox) Sandbox:'
const GATEWAY_LAUNCH = `${prefix} sandbox-exec(4321) allow process-exec* /private/tmp/mq-Ab12Cd/bin/hermes-gateway`
const CF_DENIAL = `${prefix} hermes-gateway(4321) deny(1) file-read-data /Users/runner/.CFUserTextEncoding`

describe('sandbox exec reports', () => {
  it('lists the sandboxed gateway launch as an executed program', () => {
    const s = summarizeTrace('', [GATEWAY_LAUNCH, CF_DENIAL].join('\n'))
    expect(s.programs_executed).toEqual({ '<DISPOSABLE_ROOT>/bin/hermes-gateway': 1 })
    expect(s.exec_reports_sample).toEqual([
      'sandbox-exec(<PID>) allow process-exec* <DISPOSABLE_ROOT>/bin/hermes-gateway'
    ])
    expect(s.sandbox_denials).toEqual(['deny(1) file-read-data /Users/runner/.CFUserTextEncoding'])
  })

  it('ignores reports from runner processes outside the gateway tree', () => {
    const other = `${prefix} mdworker_shared(999) deny(1) process-exec* /usr/bin/mdimport`
    const s = summarizeTrace('', [GATEWAY_LAUNCH, other].join('\n'))
    expect(s.sandbox_denials).toEqual([])
    expect(s.sandbox_reports_outside_gateway_tree).toBe(1)
  })

  it('keeps a denied Python exec from an unattributed pid apart from gateway denials', () => {
    const python = `${prefix} bash(5555) deny(1) process-exec* /usr/bin/python3`
    const s = summarizeTrace('', [GATEWAY_LAUNCH, python].join('\n'))
    expect(s.sandbox_denials).toEqual([])
    expect(s.python_exec_denials_outside_gateway_tree).toEqual([
      'bash(<PID>) deny(1) process-exec* /usr/bin/python3'
    ])
  })

  it('counts a child exec from a gateway pid', () => {
    const child = `${prefix} hermes-gateway(4321) allow process-exec* /bin/bash`
    const s = summarizeTrace('', [GATEWAY_LAUNCH, child].join('\n'))
    expect(s.programs_executed['/bin/bash']).toBe(1)
    expect(s.exec_reporting_processes).toEqual(['hermes-gateway', 'sandbox-exec'])
  })
})

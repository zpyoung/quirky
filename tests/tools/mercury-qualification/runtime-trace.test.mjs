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

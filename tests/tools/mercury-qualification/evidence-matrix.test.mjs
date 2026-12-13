import { describe, it, expect } from 'vitest'
import { buildMatrix, describeBuild, describeRuntime, stockVerdict } from './evidence-matrix.mjs'

// Shaped like H10 in run 48989634401: the scenario completed, but the denied write ran unprompted.
const stockH10Ran = {
  id: 'H10',
  status: 'pass',
  evidence: {
    failures: [],
    outcome: 'ran',
    plain_write: { approval_asked: false, file_created_after_deny: true, turn_text: 'TOOL_RAN' }
  }
}

const provenance = (overrides) => ({
  mercury: {
    pin: 'cda9167e28368f1bad57dbb8a8d123897c94ff51',
    upstream_main: 'bef91b2819852a70623dcb84961670868a79d0fc',
    pin_is_ancestor_of_upstream_main: true,
    commits_only_in_fork_pin: 0,
    commits_only_in_upstream_main: 1,
    ...overrides.mercury
  },
  toolchain: { rustc: 'rustc 1.100.1 (20ddd0171 2026-11-25);binary: rustc;' },
  build: {
    cargo_lock_sha256: '554101c9c61d51651fa8ad4283204f7df2642ad3728c833618135701fbcc5f8d',
    seconds: 390,
    target_cache_restored: true,
    ...overrides.build
  },
  binary: {
    sha256: '4f8ff8e8421e3a29b7a4ec27e3eca5f1faf4518c881ed3e0c2738d74ba941474',
    bytes: 84252912,
    linked_libraries: ['/usr/lib/libSystem.B.dylib']
  }
})

const m13 = { id: 'M13', status: 'pass' }
const cleanTrace = {
  trace_available: true,
  python_paths_touched: [],
  personal_home_paths_touched: [],
  exec_events: 3,
  programs_executed: { '/bin/bash': 3 },
  python_programs_executed: [],
  sandbox_denials: ['deny(1) file-read-data /Users/runner/.CFUserTextEncoding']
}

describe('stock comparison verdicts', () => {
  it('fails a stock tool-denial run whose denied write still ran', () => {
    expect(stockVerdict('H10', stockH10Ran)).toBe('fail')
  })

  it('passes a stock tool-denial run only when the denial left no effect', () => {
    const denied = { ...stockH10Ran, evidence: { outcome: 'denied_no_effect' } }
    expect(stockVerdict('H10', denied)).toBe('pass')
  })

  it('fails stock delegation that ran seven children even when depth was capped', () => {
    const wide = {
      status: 'pass',
      evidence: { outcome: { children: 2, depth_capped: true, fanout_children: 7 } }
    }
    expect(stockVerdict('H08', wide)).toBe('fail')
  })

  it('shows the M10 stock column as fail in the rendered matrix rows', () => {
    const { rows } = buildMatrix({
      mercury: {
        results: [{ id: 'M10', status: 'pass', evidence: { outcome: 'denied_no_effect' } }]
      },
      stock: { results: [stockH10Ran] }
    })
    const m10 = rows.find((r) => r.requirement.startsWith('M10'))
    expect(m10).toMatchObject({ status: 'pass', stock: 'fail', stock_outcome: '"ran"' })
  })
})

describe('build provenance row', () => {
  it('labels a cached build as not clean and reports upstream drift', () => {
    const { evidence } = describeBuild(provenance({}))
    expect(evidence).toContain('390s with a restored cargo target cache (not a clean build)')
    expect(evidence).toContain('upstream main bef91b2 is 1 ahead and 0 behind the pin')
  })

  it('labels an uncached build as clean and an equal upstream as equal', () => {
    const { evidence } = describeBuild(
      provenance({
        build: { seconds: 961, target_cache_restored: false },
        mercury: {
          upstream_main: 'cda9167e28368f1bad57dbb8a8d123897c94ff51',
          commits_only_in_upstream_main: 0
        }
      })
    )
    expect(evidence).toContain('961s clean build, no cargo cache')
    expect(evidence).toContain('upstream main cda9167 equals the pin')
  })
})

describe('runtime row', () => {
  it('passes only with a positive exec list and no Python', () => {
    const r = describeRuntime(m13, cleanTrace)
    expect(r.status).toBe('pass')
    expect(r.evidence).toContain('programs executed: /bin/bash x3')
  })

  it('is partial when the trace parsed no exec events', () => {
    const r = describeRuntime(m13, { ...cleanTrace, exec_events: 0, programs_executed: {} })
    expect(r.status).toBe('partial')
    expect(r.evidence).toContain('programs executed: none parsed')
  })

  it("is partial when the approved command's shell was never reported", () => {
    const r = describeRuntime(m13, {
      ...cleanTrace,
      exec_events: 6,
      programs_executed: { '<DISPOSABLE_ROOT>/bin/hermes-gateway': 6 }
    })
    expect(r.status).toBe('partial')
    expect(r.evidence).toContain("gap: the approved terminal command's /bin/bash was not reported")
  })

  it('is partial when a denied Python exec cannot be attributed', () => {
    const r = describeRuntime(m13, {
      ...cleanTrace,
      python_exec_denials_outside_gateway_tree: [
        'bash(<PID>) deny(1) process-exec* /usr/bin/python3'
      ]
    })
    expect(r.status).toBe('partial')
  })

  it('fails when a Python program ran', () => {
    const r = describeRuntime(m13, {
      ...cleanTrace,
      programs_executed: { '/usr/bin/python3': 1 },
      python_programs_executed: ['/usr/bin/python3']
    })
    expect(r.status).toBe('fail')
  })
})

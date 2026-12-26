import { expectTypeOf, it } from 'vitest'
import type { z } from 'zod'
import type { HarnessModuleMessages } from '../../../packages/plugin-sdk/harness-bridge'
import type { DELEGATION_CONTRACT } from '../../../shared/harness-bridge/delegation-contract'

type Sdk = HarnessModuleMessages['delegation']['requests']
type Host = (typeof DELEGATION_CONTRACT)['requests']

it('has one set of message types in the SDK and the host', () => {
  expectTypeOf<keyof Sdk>().toEqualTypeOf<keyof Host>()
  expectTypeOf<Sdk['start']['params']>().branded.toEqualTypeOf<z.input<Host['start']['params']>>()
  expectTypeOf<Sdk['start']['result']>().branded.toEqualTypeOf<z.infer<Host['start']['result']>>()
  expectTypeOf<Sdk['results']['params']>().branded.toEqualTypeOf<
    z.infer<Host['results']['params']>
  >()
  expectTypeOf<Sdk['results']['result']>().branded.toEqualTypeOf<
    z.infer<Host['results']['result']>
  >()
  expectTypeOf<Sdk['stop']['params']>().branded.toEqualTypeOf<z.infer<Host['stop']['params']>>()
  expectTypeOf<Sdk['stop']['result']>().branded.toEqualTypeOf<z.infer<Host['stop']['result']>>()
})

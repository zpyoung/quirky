import { describe, expect, it } from 'vitest'
import { routeMarkdownHref } from './markdown-href-routing'
import { createNativeChatFileHref } from '../../../src/shared/native-chat-href-routing'

const web = (url: string) => ({ kind: 'web', url })
const file = (pathText: string) => ({ kind: 'file', pathText })

describe('routeMarkdownHref', () => {
  it.each([
    ['https://example.com/docs', web('https://example.com/docs')],
    ['http://localhost:3000/', web('http://localhost:3000/')],
    [' mailto:dev@example.com ', web('mailto:dev@example.com')],
    ['docs/plan.md#L42', file('docs/plan.md:42')],
    ['docs/plan.md?plain=1#line-7', file('docs/plan.md:7')],
    ['docs/plan.md#usage', file('docs/plan.md')],
    ['file:///Users/me/wt/src/app.tsx', file('/Users/me/wt/src/app.tsx')],
    ['file:///Users/me/wt/src/app.tsx#L12', file('/Users/me/wt/src/app.tsx:12')],
    ['file:///C:/repo/src/index.ts', file('C:/repo/src/index.ts')],
    ['#section', { kind: 'none' }],
    ['', { kind: 'none' }],
    ['editor://file/x.ts', { kind: 'none' }],
    ['javascript:alert(1)', { kind: 'none' }],
    ['data:text/plain,hi', { kind: 'none' }]
  ])('routes %j', (href, route) => {
    expect(routeMarkdownHref(href)).toEqual(route)
  })

  it('preserves the existing wrapped reply-location contract', () => {
    expect(routeMarkdownHref(createNativeChatFileHref(' docs/report.md:12:4 '))).toEqual(
      file('docs/report.md:12:4')
    )
  })
})

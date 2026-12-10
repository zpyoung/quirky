import type { Literal, Parent, PhrasingContent, RootContent } from 'mdast'

export interface MobileInlineMath extends Literal {
  type: 'inlineMath'
}

export interface MobileMath extends Literal {
  type: 'math'
}

export interface MobileInlineTag extends Parent {
  type: 'inlineTag'
  tag: 'kbd' | 'sup' | 'sub' | 'mark'
  children: PhrasingContent[]
}

export interface MobileMarkdownDetails extends Parent {
  type: 'details'
  open: boolean
  summary: PhrasingContent[]
  children: RootContent[]
  closesWithContainer?: boolean
}

declare module 'mdast' {
  interface BlockContentMap {
    math: MobileMath
    details: MobileMarkdownDetails
  }
  interface PhrasingContentMap {
    inlineMath: MobileInlineMath
    inlineTag: MobileInlineTag
  }
  interface RootContentMap {
    math: MobileMath
    inlineMath: MobileInlineMath
    inlineTag: MobileInlineTag
    details: MobileMarkdownDetails
  }
}

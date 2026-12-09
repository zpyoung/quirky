import { describe, expect, it } from 'vitest'
import { buildPdfJsDocumentOptions } from './pdf-js-document-options'

describe('pdf.js document resource options', () => {
  it('resolves CMaps, standard fonts, and WASM beside the document', () => {
    expect(
      buildPdfJsDocumentOptions({ data: new Uint8Array([1]) }, 'https://quirky.test/web-index.html')
    ).toEqual({
      data: new Uint8Array([1]),
      cMapUrl: 'https://quirky.test/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: 'https://quirky.test/standard_fonts/',
      wasmUrl: 'https://quirky.test/wasm/'
    })
  })
})

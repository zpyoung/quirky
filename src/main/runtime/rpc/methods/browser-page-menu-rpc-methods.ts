import { defineMethod } from '../core'
import {
  PageMenuAction,
  PageMenuReadImage
} from '../../../../shared/rpc-contract/browser-page-menu-params'

export const BROWSER_PAGE_MENU_METHODS = [
  defineMethod({
    name: 'browser.pageMenu.action',
    permission: 'workspace',
    params: PageMenuAction,
    handler: async (params, { runtime }) => runtime.browserPageMenuAction(params)
  }),
  defineMethod({
    name: 'browser.pageMenu.readImage',
    permission: 'workspace',
    params: PageMenuReadImage,
    handler: async (params, { runtime }) => runtime.browserPageMenuReadImage(params)
  })
]

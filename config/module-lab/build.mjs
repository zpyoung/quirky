import { build } from 'vite'
import { transform } from 'esbuild'
import { readFileSync, writeFileSync, cpSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.env.GITHUB_ACTIONS !== 'true' || !process.env.QUIRKY_LAB_REPORT_DIR) {
  throw new Error('Private CI experiment only')
}
await build({ configFile: 'config/module-lab/lab.config.mjs' })
const dir = import.meta.dirname
const component = (name) => readFileSync(join(dir, name), 'utf8')
const runtime = join(
  dirname(fileURLToPath(import.meta.resolve('@vitejs/plugin-react'))),
  'refresh-runtime.js'
)
const { code } = await transform(
  `${readFileSync(runtime, 'utf8')}\n${component('runtime.js')}\nstartLabRuntime({register, injectIntoGlobalHook, createSignatureFunctionForTransform, performReactRefresh, count:()=>allFamiliesByID.size})`,
  { format: 'iife', target: 'es2022' }
)
const html = readFileSync('out/module-lab/index.html', 'utf8')
if (!html.includes('<head>') || !html.includes('lab-assets/')) {
  throw new Error('Missing lab HTML or chunks')
}
rmSync('out/module-lab/index.html')
cpSync('out/module-lab', 'out/renderer', { recursive: true })
writeFileSync(
  'out/renderer/lab.html',
  html.replace('<head>', '<head><script src="./lab-runtime.js"></script>')
)
writeFileSync('out/renderer/lab-runtime.js', code)
rmSync('out/module-lab', { recursive: true })

// Instrument only the disposable package output. The stock package is built before this step.
const main = readFileSync('out/main/index.js', 'utf8')
const enabled =
  'process.env.GITHUB_ACTIONS === "true" && process.env.QUIRKY_E2E_HEADLESS === "1" && process.env.QUIRKY_LAB_DIR'
const candidate = main.replace(
  /(['"])\.\.\/renderer\/index\.html\1/g,
  `(${enabled} ? '../renderer/lab.html' : '../renderer/index.html')`
)
if (candidate === main) {
  throw new Error('No packaged renderer entry in main')
}
writeFileSync('out/main/lab-transport.cjs', component('transport.cjs'))
writeFileSync('out/main/index.js', `if (${enabled}) require('./lab-transport.cjs');\n${candidate}`)
const preload = 'out/preload/index.js'
writeFileSync(
  preload,
  `${readFileSync(preload, 'utf8')}\n;if(location.pathname.endsWith('/renderer/lab.html')) {
  const {contextBridge,ipcRenderer}=require('electron');
  contextBridge.exposeInMainWorld('moduleLabTransport',{
    listen: fn=>{ipcRenderer.on('module-lab:apply',(_,message)=>fn(message));ipcRenderer.send('module-lab:ready')},
    ack:(ticket,error)=>ipcRenderer.send('module-lab:ack',ticket,error)
  })
}`
)

import {mkdir,cp,copyFile,rm,access} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
const wasm=process.env.IFV_WASM?resolve(process.env.IFV_WASM):
    fileURLToPath(new URL('../Engine/target/wasm32-unknown-unknown/release/ifv_engine.wasm',import.meta.url))
try{await access(wasm)}catch{throw Error('Build the Rust engine first with npm run wasm --prefix Browser, or set IFV_WASM.')}
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const root='dist/'
// Remove stale generated assets before publishing a new static bundle.
await rm(root,{recursive:true,force:true})
await mkdir(root+'lib',{recursive:true})
await copyFile(wasm,root+'lib/ifv_engine.wasm')
await copyFile('../Engine/NOTICES.txt',root+'lib/ENGINE-NOTICES.txt')
const lib='node_modules/'
for(const [src,dest] of Object.entries({
  'pdf-lib/dist/pdf-lib.min.js':'pdf-lib.js',
  'fflate/umd/index.js':'fflate.js',
  'fzstd/umd/index.js':'fzstd.js',
  'pdfjs-dist/build/pdf.min.mjs':'pdf.mjs',
  'pdfjs-dist/image_decoders/pdf.image_decoders.min.mjs':'jpeg.mjs',
  'pdfjs-dist/build/pdf.worker.min.mjs':'pdf.worker.mjs',
  'pdfjs-dist/cmaps':'cmaps','pdfjs-dist/standard_fonts':'standard_fonts',
  'pdfjs-dist/wasm':'wasm','pdfjs-dist/iccs':'iccs',
  'pdfjs-dist/LICENSE':'PDFJS-LICENSE.txt','pdf-lib/LICENSE.md':'PDF-LIB-LICENSE.txt',
  'fzstd/LICENSE':'FZSTD-LICENSE.txt','fflate/LICENSE':'FFLATE-LICENSE.txt'
})) await cp(lib+src,root+'lib/'+dest,{recursive:true})
const assets=[
    'index.html','style.css','icon.svg','ui.js','browser.js','parse.js',
    'read-worker.js','image-worker.js','print-color.js','ink-table.js','overprint.js',
    'engine-worker.js','viewport.js'
]
for(const file of assets)await copyFile(file,root+file)
await import('./demo.mjs')

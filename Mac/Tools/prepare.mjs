// Package only the shared renderer, the native bridge and the built-in demo.
// No browser runtime, network server or user documents are bundled.
import {readFile,writeFile,copyFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
const src=resolve('Browser'),dest=resolve(process.argv[2])
const smoke=process.argv[3]==='test'
const text=f=>readFile(resolve(src,f),'utf8')
let html=await text('index.html')
html=html.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\' ifviewer:; style-src \'self\' ifviewer: \'unsafe-inline\'; connect-src \'self\' ifviewer:; img-src \'self\' ifviewer: data: blob:; font-src \'self\' ifviewer: data: blob:; base-uri \'none\'; form-action \'none\'">')
    .replace(/<input id="files"[\s\S]*?<\/dialog>/,'')
    .replace('檔案只在瀏覽器內處理，不會上傳','本機唯讀檢視，檔案不會上傳')
    .replace('有外部圖片？請選取包含 .ai 及 Links 的資料夾。','自動尋找圖稿旁的 Links 圖片及 Fonts 字體。')
    .replace('<script src="overprint.js"></script>','')
    .replace('<script type="module" src="ui.js"></script>','<script src="parse.js"></script><script src="bridge.js"></script><script src="ui.js"></script>')
let ui=(await text('ui.js')).replace(/^import \{createFileController,copyText\} from '\.\/browser\.js'/,"'use strict'")
if(ui.startsWith('import ')||!html.includes('src="bridge.js"'))throw Error('Missing renderer entry point')
if(smoke)ui=ui.replace('await links(opened)', 'await links(opened); window.renderForCheck=(i)=>{const b=doc.boards[i],c=document.createElement("canvas");c.width=Math.round(b.w);c.height=Math.round(b.h);render(c.getContext("2d"),b,0,0,1,true);return c.toDataURL("image/png").split(",")[1]}')
await writeFile(resolve(dest,'index.html'),html)
await writeFile(resolve(dest,'ui.js'),ui)
await writeFile(resolve(dest,'bridge.js'),(await text('ink-table.js'))+'\n'+(await text('overprint.js'))+'\n'+(await readFile('Mac/bridge.js','utf8')))
for(const f of ['parse.js','style.css','icon.svg'])await copyFile(resolve(src,f),resolve(dest,f))
const demo=resolve('work/mac/assets')
await mkdir(resolve(demo,'dist'),{recursive:true})
process.chdir(demo)
await import(pathToFileURL(resolve(src,'demo.mjs')))
await copyFile('dist/scene.svg',resolve(dest,'scene.svg'))
await copyFile('dist/sample.ai',resolve(dest,'Seaside.ai'))

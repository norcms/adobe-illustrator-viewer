import {mkdir,readFile,writeFile,cp,copyFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const root='dist/'
await mkdir(root+'lib',{recursive:true})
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
for(const f of ['parse.js','ui.js','style.css'])await copyFile('../Web/'+f,root+f)
for(const f of ['browser.js','read-worker.js','image-worker.js','print-color.js','browser.css','icon.svg'])await copyFile(f,root+f)
const template=await readFile('../Web/index.html','utf8')
const home=await readFile('home.html','utf8')
const html=template
    .replace(/<meta http-equiv="Content-Security-Policy".*?>/,'')
    .replace('<title>LayerPeek</title>','<title>LayerPeek · Illustrator 圖稿檢視器</title><link rel="icon" href="icon.svg">')
    .replace('</head>','<link rel="stylesheet" href="browser.css"></head>')
    .replace(/<section id="home">[\s\S]*?<\/section>/,()=>home)
    .replace('<button id="reload"', '<button id="back" title="關閉圖稿" data-i="x"></button><button id="pair" hidden></button><button id="sample" data-i="layer">試用範例</button><button id="package" data-i="group">開啟資料夾</button><button id="reload"')
    .replace('<script src="parse.js"></script>','<script src="browser.js"></script>')
    .replace('<span>正在讀取圖稿…</span>','<span id="progress">正在讀取圖稿…</span><button id="cancel">取消</button>')
await writeFile(root+'index.html',html)
await import('./demo.mjs')

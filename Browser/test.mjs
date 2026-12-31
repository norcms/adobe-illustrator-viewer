// Use the exact worker scripts shipped in the static site, with in-memory
// fixtures. No browser, network, customer files or GUI are required.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {deflateSync,zstdCompressSync} from 'node:zlib'
import {PDFDocument,PDFName} from 'pdf-lib'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('./dist/',import.meta.url)))

const html=readFileSync('index.html','utf8')
assert(html.includes('<title>Illustrator File Viewer</title>'))
assert(html.includes('<script type="module" src="ui.js"></script>'))
for(const file of ['ui.js','browser.js','parse.js','read-worker.js','image-worker.js','style.css','viewport.js','engine-worker.js']){
    const source=readFileSync(file,'utf8')
    assert(source.length>0, file+' is missing or empty')
}
const sample=readFileSync('sample.ai')
const wasm=new WebAssembly.Module(readFileSync('lib/ifv_engine.wasm'))
assert.deepEqual(WebAssembly.Module.imports(wasm),[])
assert(readFileSync('lib/ENGINE-NOTICES.txt','utf8').includes('tiny-skia'))
async function inspect(bytes,{legacy=false,offline=false}={}){
    let message
    const worker={console,TextDecoder,TextEncoder,ArrayBuffer,Uint8Array,DataView,Float32Array,
        setTimeout,clearTimeout,onmessage:null,WebAssembly,performance,
        async fetch(path){
            if(offline)throw Error('Module unavailable')
            assert(['lib/ifv_engine.wasm','lib/wasm/qcms_bg.wasm','lib/iccs/CGATS001Compat-v2-micro.icc'].includes(path))
            return new Response(readFileSync(path),{headers:{'Content-Type':'application/wasm'}})
        },
        postMessage(data,transfer=[]){message=structuredClone(data,{transfer})},
        importScripts(...names){for(const name of names)runInNewContext(readFileSync(name,'utf8'),worker)}
    }
    worker.self=worker
    worker.importScripts('read-worker.js')
    const command=data=>{
        message=null
        worker.onmessage({data})
        return message
    }
    await worker.onmessage({data:{file:new File([bytes],'fixture.ai'),legacy}})
    return {...message,command}
}
async function pdf(payload){
    const doc=await PDFDocument.create()
    const page=doc.addPage([800,640])
    if(payload){
        const dict={}
        let i=0
        for(let at=0;at<payload.length;at+=500){
            dict['AIPrivateData'+(++i)]=doc.context.register(doc.context.stream(payload.subarray(at,at+500)))
        }
        page.node.set(PDFName.of('PieceInfo'),
            doc.context.obj({Illustrator:{Private:dict}}))
    }
    return doc.save()
}
for(const legacy of [false,true])for(const data of [
    sample,
    await pdf(Buffer.concat([Buffer.from('%AI24_ZStandard_Data'),zstdCompressSync(sample)])),
    await pdf(Buffer.concat([Buffer.from('%AI12_CompressedData'),deflateSync(sample)]))
]){
    const {meta,error}=await inspect(data,{legacy})
    assert.equal(error,undefined)
    assert.equal(meta.engine,legacy?'js':'rust')
    assert.equal(meta.parsed.layers.length,8)
    assert.equal(meta.parsed.boards.length,1)
    assert.equal(meta.parsed.layers[5].name,'燈塔')
    assert.equal(meta.parsed.layers[5].children[0].parent,meta.parsed.layers[5])
    if(legacy){
        assert(meta.coords.length>1500)
        assert(meta.parsed.nodes.filter(o=>o.path).every(o=>o.path.start<o.path.end&&o.path.end<=meta.coords.length))
    }else assert.equal(meta.coords,undefined)
}
const fallback=await inspect(await pdf())
assert.deepEqual(fallback.meta.pages,[[800,640]])
assert.equal(fallback.meta.native,false)
assert((await inspect('not a document')).error)
const unavailable=await inspect(sample,{offline:true})
assert.equal(unavailable.meta.engine,'js')
assert(unavailable.meta.fallback)
console.log('OK  browser worker, transferable paths, PDF fallback, split Zstandard/zlib streams and invalid input')

// A grayscale shading pass must not replace the underlying color when sent
// from the worker to the renderer. Verify plain-geometry and PDF containers.
const pathLines=['4 As','0 0 m','30 0 L','30 30 L','0 30 L','f']
const blendSample=Buffer.from([
    '%!PS-Adobe-3.0','%%BoundingBox: 0 0 30 30','%AI5_BeginLayer',
    '1 1 1 1 0 0 1 2 130 120 230 0 50 0 Lb','(Appearance) Ln',
    '0 0 0 0 0.75 0.4 0.16 Xa',...pathLines,
    'u','0 0.35 0 0 0 Xy','0.4 g',...pathLines,'0.6 g',...pathLines,'U',
    '1 0.45 0 1 0 Xy','0 0 Xd','6 () XW','4 As','4 1 0 0 0 Xy',
    ...pathLines,...pathLines,'LB','%AI5_EndLayer--','%%EOF'
].join('\n'))
for(const payload of [blendSample,await pdf(Buffer.concat([Buffer.from('%AI24_ZStandard_Data'),zstdCompressSync(blendSample)]))]){
    const {meta}=await inspect(payload)
    const [base,shading,lgt1,lgt2]=meta.parsed.layers[0].children
    assert.equal(base.fill,'#bf6629')
    assert.equal(shading.blend,'multiply')
    assert.equal(shading.alpha,.45)
    assert.equal(shading.knockout,true)
    assert.equal(lgt1.blend,'soft-light')
    assert.equal(lgt2.blend,'soft-light')
}
console.log('OK  transfer of isolated shading and repeated blend modes')

const {meta,command}=await inspect(sample)
const render=extras=>command({op:'frame',board:0,x:0,y:0,scale:1,width:32,height:32,...extras})
const first=render()
assert.equal(first.error,undefined)
assert.equal(first.pixels.byteLength,32*32*4)
assert.deepEqual([...first.pixels.slice(0,4)],[248,131,115,255])
const hidden=new Uint8Array(meta.parsed.nodes.length)
const hit=()=>command({op:'hit',board:0,x:12,y:12}).id
assert.equal(meta.parsed.nodes[hit()].parent,meta.parsed.layers[0])
hidden[meta.parsed.layers[0].id]=1
command({op:'visibility',hidden,solo:-1})
assert.equal(hit(),-1)
assert(render().pixels.every(v=>v===255))
hidden.fill(0)
command({op:'visibility',hidden,solo:meta.parsed.layers[5].id})
assert(render().pixels.every(v=>v===0))
assert(render({x:548,y:260,scale:2}).pixels.some(v=>v!==0))
assert(render({board:9}).error)
console.log('OK  WASM worker rasterization, layer visibility, isolation, viewport offsets and bad board rejection')

const place=x=>['%AI5_BeginPlace','%%FileType: 0','[1 0 0 1 '+x+' 0] 0 0 10 10 4 4 0','(image.eps)','%AI5_EndPlace']
const links=await inspect([
    '%!PS-Adobe-3.0','%%BoundingBox: 0 0 20 10','%AI5_BeginLayer',
    '1 1 1 1 0 0 1 2 130 120 230 0 50 0 Lb','(Links) Ln',
    ...place(0),...place(10),'LB','%AI5_EndLayer--','%%EOF'
].join('\n'))
const ids=links.meta.parsed.images.map(o=>o.id)
assert.equal(ids.length,2)
const img={width:2,height:2,data:new Uint8ClampedArray([0,80,255,255,0,80,255,255,0,80,255,255,0,80,255,255])}
assert.equal(links.command({op:'link',ticket:1,ids,img}).ticket,1)
const paired=links.command({op:'frame',ticket:2,board:0,x:0,y:0,scale:1,width:20,height:10})
for(const at of [5,15])assert.deepEqual([...paired.pixels.slice(4*(100+at),4*(101+at))],[0,80,255,255])
console.log('OK  WASM linked image transfer and shared repeated placements')

// The fitting viewport is reused during a short pan. Long movements or a
// visibility change must request a fresh Rust raster at the visible position.
const geometry=readFileSync('viewport.js','utf8')
const viewport=runInNewContext(geometry.slice(geometry.indexOf('function viewport('),geometry.indexOf('export function createViewport'))+'\nviewport')
const camera={board:{w:5000,h:3000,page:2},left:-800,top:-400,zoom:1,ratio:2,w:1000,h:600}
const tile=viewport(camera,1,[])
assert(tile.x<800&&tile.width>2000&&tile.height>1200)
assert.deepEqual(viewport({...camera,left:-810},1,[tile]),tile)
assert.notDeepEqual(viewport({...camera,left:-1000},1,[tile]),tile)
assert.notDeepEqual(viewport(camera,2,[tile]),tile)
const large=viewport({...camera,w:10000,h:8000},1,[])
assert(Math.max(large.width,large.height)<=4096&&large.width*large.height<8100000)
assert.equal(viewport({...camera,left:1200},1,[]),undefined)
console.log('OK  viewport cache margin, pan bounds, visibility invalidation and pixel limits')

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
for(const file of ['ui.js','browser.js','parse.js','read-worker.js','image-worker.js','style.css']){
    const source=readFileSync(file,'utf8')
    assert(source.length>0, file+' is missing or empty')
}
const sample=readFileSync('sample.ai')
async function inspect(bytes){
    let message
    const worker={console,TextDecoder,TextEncoder,ArrayBuffer,Uint8Array,DataView,Float32Array,
        setTimeout,clearTimeout,onmessage:null,
        postMessage(data){message=structuredClone(data)},
        importScripts(...names){for(const name of names)runInNewContext(readFileSync(name,'utf8'),worker)}
    }
    worker.self=worker
    worker.importScripts('read-worker.js')
    await worker.onmessage({data:new File([bytes],'fixture.ai')})
    return message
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
for(const data of [
    sample,
    await pdf(Buffer.concat([Buffer.from('%AI24_ZStandard_Data'),zstdCompressSync(sample)])),
    await pdf(Buffer.concat([Buffer.from('%AI12_CompressedData'),deflateSync(sample)]))
]){
    const {meta,error}=await inspect(data)
    assert.equal(error,undefined)
    assert.equal(meta.parsed.layers.length,8)
    assert.equal(meta.parsed.boards.length,1)
    assert.equal(meta.parsed.layers[5].name,'燈塔')
    assert.equal(meta.parsed.layers[5].children[0].parent,meta.parsed.layers[5])
    assert(meta.coords.length>1500)
    assert(meta.parsed.nodes.filter(o=>o.path).every(o=>o.path.start<o.path.end&&o.path.end<=meta.coords.length))
}
const fallback=await inspect(await pdf())
assert.deepEqual(fallback.meta.pages,[[800,640]])
assert.equal(fallback.meta.native,false)
assert((await inspect('not a document')).error)
console.log('OK  browser worker, transferable paths, PDF fallback, split Zstandard/zlib streams and invalid input')

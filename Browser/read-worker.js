'use strict'
importScripts('lib/pdf-lib.js','engine-worker.js')

// The worker only receives a File chosen by the user. No document scripts are run.
const { PDFDocument, PDFName, decodePDFRawStream } = PDFLib
const get=(o,key)=>o?.lookup?.(PDFName.of(key))
const readStream=obj=>decodePDFRawStream(obj).decode()
const asText=data=>new TextDecoder('latin1').decode(data)
const maxBytes=384*1024*1024
const progress=text=>postMessage({progress:text})
const fail=text=>{throw new Error(text)}
function join(parts,length){
    if(length>maxBytes)fail('圖稿資料超過 384 MiB。')
    const out=new Uint8Array(length)
    let at=0
    for(const part of parts){out.set(part,at);at+=part.length}
    return out
}
function unpack(input){
    const head=asText(input.subarray(0,128))
    if(/^(%!PS|%%|%AI5_)/.test(head))return input
    const magic=head.indexOf('(\xb5/\xfd')
    const marker=head.indexOf('CompressedData')
    let total=0
    const chunks=[]
    function collect(b){
        total+=b.length
        if(total>maxBytes)fail('解壓後的資料超過 384 MiB。')
        chunks.push(b)
    }
    if(magic!==-1){
        const body=input.subarray(magic)
        if(!(body[4]&32)&&body[5]>144)fail('此圖稿需要較大的 Zstandard 視窗。')
        new fzstd.Decompress(collect).push(body,true)
    }else if(marker!==-1||input[0]===120){
        let pos=marker===-1?0:marker+'CompressedData'.length
        while([0,10,13,32].includes(input[pos]))pos++
        const decoder=new fflate.Unzlib(collect)
        for(;pos<input.length;pos+=32768)decoder.push(input.subarray(pos,pos+32768),pos+32768>=input.length)
    }else fail('未支援這個 Illustrator 壓縮格式。')
    return join(chunks,total)
}
function privateData(pages){
    for(const page of pages.slice(0,32)){
        const entry=['PieceInfo','Illustrator','Private'].reduce(get,page.node)
        if(!entry)continue
        const parts=[]
        let length=0
        for(let i=1;i<=65536;i++){
            const ref=get(entry,'AIPrivateData'+i)
            if(!ref)break
            const block=readStream(ref)
            if((length+=block.length)>maxBytes)fail('原生資料過大。')
            parts.push(block)
        }
        if(length){
            progress('正在解壓 Illustrator 資料…')
            return join(parts,length)
        }
    }
}
function placeholder(page){
    const form=['Resources','XObject','Fm0'].reduce(get,page.node)
    if(!form?.getContents||form.getContents().length>32768)return false
    try{
        const stream=asText(readStream(form))
        const text=[...stream.matchAll(/\(([^()]*)\)/g)].map(m=>m[1]).join('')
        return /savedwithoutpdfcontent/i.test(text.replace(/\s+/g,''))
    }catch{return false}
}
function thumbnail(pdf){
    try{
        const obj=get(pdf.catalog,'Metadata')
        if(!obj||obj.getContents().length>12000000)return
        const encoded=asText(readStream(obj)).match(/<xmpGImg:image>([\s\S]*?)<\/xmpGImg:image>/)?.[1]
        if(encoded)return 'data:image/jpeg;base64,'+encoded.replace(/&#x(?:A|D);|\s/gi,'').replace(/[^a-zA-Z0-9+/=]/g,'')
    }catch{}
}
// Path2D cannot be structured-cloned. Return a compact, transferable command
// buffer and rebuild each path in the window using its half-open scalar range.
let coords,used=0
function put(...values){
    if(used+values.length>coords.length){
        if(coords.length>=33554432)fail('路徑數量超過瀏覽器版上限。')
        const next=new Float32Array(coords.length*2)
        next.set(coords);coords=next
    }
    for(const n of values)coords[used++]=n
}
class PathRecord {
    constructor(){this.start=used}
    moveTo(x,y){put(0,x,y);this.end=used}
    lineTo(x,y){put(1,x,y);this.end=used}
    bezierCurveTo(a,b,c,d,x,y){put(2,a,b,c,d,x,y);this.end=used}
    closePath(){put(3);this.end=used}
}
// Use the same 17-point-per-channel print grid as the Mac renderer.
// The web worker converts the grid using the bundled qcms profile.
async function printGrid(){
    importScripts('print-color.js','ink-table.js')
    const size=17**4
    const colors=new Uint8Array(size*4)
    for(let i=0;i<size;i++){
        let n=i
        for(let c=3;c>=0;c--){colors[4*i+c]=Math.round((n%17)*255/16);n=Math.floor(n/17)}
    }
    await printToRGB(colors)
    const table=new Uint8Array(size*3)
    for(let i=0;i<size;i++)for(let c=0;c<3;c++)table[3*i+c]=colors[4*i+c]
    return table
}
async function parseNative(bytes,meta,{legacy=false,fonts=[]}={}){
    if(bytes.byteLength>maxBytes)fail('原生資料超過 384 MiB。')
    progress('正在整理畫板、圖層及路徑…')
    const plain=asText(bytes.subarray(0,8)).startsWith('%!PS')
    let table=null
    // A compressed header can't report its color model until the Rust
    // decoder has opened it. The small grid is ignored by RGB documents.
    if(!plain||/%AI9_ColorModel:\s*2\b/.test(asText(bytes.subarray(0,1024*1024)))){
        try{table=await printGrid()}catch{}
    }
    if(!legacy)try{
        progress('正在用 Rust 解析圖稿…')
        const engine=await openEngine(bytes,table,fonts)
        meta.native=true
        meta.engine='rust'
        meta.parseMS=engine.parseMS
        meta.parsed=engine.parsed
        if(table&&meta.parsed.colorMode==='CMYK'){
            meta.parsed.printTable=table
            meta.parsed.printProfile='CMYK 螢幕模擬'
        }
        return engine.command
    }catch{
        meta.fallback=true
        progress('正在使用相容模式讀取圖稿…')
    }
    importScripts('lib/fzstd.js','lib/fflate.js','parse.js')
    coords=new Float32Array(65536)
    const start=performance.now()
    bytes=unpack(bytes)
    const data=parseArtwork(bytes.buffer,PathRecord,{printColor:table&&makePrintConverter(table)})
    meta.parseMS=performance.now()-start
    if(table&&data.colorMode==='CMYK'){
        data.printTable=table
        data.printProfile='CMYK 螢幕模擬'
    }
    if(data.boards.length||data.layers.length){
        // Retain just the actual embedded pixels, not the whole decoded PS buffer.
        for(const item of data.images)if(item.pixel)item.pixel.pixels=item.pixel.pixels.slice()
        meta.native=true
        meta.engine='js'
        meta.parsed=data
        meta.coords=coords.subarray(0,used)
    }
}
async function inspect(options){
    const file=options.file||options
    if(!file.size||file.size>512*1024*1024)fail('請選取非空白、大小不超過 512 MiB 的檔案。')
    progress('正在讀取檔案結構…')
    const input=new Uint8Array(await file.arrayBuffer())
    const head=asText(input.subarray(0,1024))
    const meta={name:file.name,size:file.size,native:false,pages:[],pdfLayers:[]}
    let bytes,reason,command
    if(head.startsWith('%!PS'))bytes=input
    else if(head.includes('%PDF-')){
        let pdf
        try{pdf=await PDFDocument.load(input,{updateMetadata:false,capNumbers:true})}
        catch(error){
            if(/encrypted/i.test(error.message))fail('這份檔案受密碼保護。')
            fail('無法讀取 PDF 檔案結構，請檢查檔案是否完整。')
        }
        const pages=pdf.getPages()
        if(!pages.length)fail('檔案沒有任何頁面。')
        if(!placeholder(pages[0]))meta.pages=pages.slice(0,1000).map(page=>{
            const {width,height}=page.getCropBox()
            return page.getRotation().angle%180?[height,width]:[width,height]
        })
        meta.thumbnail=thumbnail(pdf)
        try{
            const groups=get(get(pdf.catalog,'OCProperties'),'OCGs')
            for(let i=0;groups&&i<Math.min(groups.size(),20000);i++){
                const name=get(groups.lookup(i),'Name')?.decodeText()
                if(name)meta.pdfLayers.push(name)
            }
        }catch{}
        try{bytes=privateData(pages)}catch(e){reason=e.message}
    }else fail('無法辨認格式，請開啟 .ai、.ait、PDF 或相容的 EPS。')
    if(bytes)try{command=await parseNative(bytes,meta,options)}catch(error){reason=error.message}
    if(!meta.native&&!meta.pages.length&&!meta.thumbnail)fail(reason||'找不到可預覽的圖稿。')
    const transfers=[]
    if(meta.parsed){
        if(meta.coords)transfers.push(meta.coords.buffer)
        if(meta.parsed.printTable)transfers.push(meta.parsed.printTable.buffer)
        for(const o of meta.parsed.images)if(o.pixel?.pixels)transfers.push(o.pixel.pixels.buffer)
    }
    progress('正在繪製圖稿…')
    if(command)onmessage=command
    postMessage({meta},transfers)
}
onmessage=e=>inspect(e.data).catch(error=>postMessage({error:error.message||'檔案讀取失敗。'}))

import {createViewport} from './viewport.js'

const appName=document.title

export function createFileController({load,close,command,notify}){

    const $=sel=>document.querySelector(sel)
    let request,active,dragDepth=0
    const apple=/Mac|iPad|iPhone/.test(navigator.platform)
    const key=s=>s.normalize('NFC').toLowerCase()
    const status=text=>$('#progress').textContent=text
    function release(job){
        if(!job)return
        job.closed=true
        if(job.raster)job.raster.close()
        else job.worker?.terminate()
        job.images?.terminate()
        job.end?.()
        job.pdf?.then(pdf=>pdf.destroy()).catch(()=>{})
        if(job.doc)for(const item of job.doc.images)item.bitmap?.close?.()
        job.doc=null
    }
    function cancel(){
        release(request);request=null
        $('#loading').hidden=true
    }
    function hydrate(meta){
        if(!meta.coords)return
        const a=meta.coords
        function path(ref){
            const p=new Path2D()
            for(let i=ref.start;i<ref.end;){
                switch(a[i++]){
                    case 0:p.moveTo(a[i++],a[i++]);break
                    case 1:p.lineTo(a[i++],a[i++]);break
                    case 2:p.bezierCurveTo(a[i++],a[i++],a[i++],a[i++],a[i++],a[i++]);break
                    case 3:p.closePath();break
                    default:throw Error('圖稿路徑資料不完整。')
                }
            }
            return p
        }
        for(const o of meta.parsed.nodes){
            if(o.path)o.path=path(o.path)
            if(o.clip)o.clip=path(o.clip)
        }
        delete meta.coords
    }
    async function pdfFile(file){
        const pdfjs=await import('./lib/pdf.mjs')
        const base=new URL('./lib/',location.href).href
        pdfjs.GlobalWorkerOptions.workerSrc=base+'pdf.worker.mjs'
        return pdfjs.getDocument({
            data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,
            cMapUrl:base+'cmaps/',cMapPacked:true,standardFontDataUrl:base+'standard_fonts/',
            wasmUrl:base+'wasm/',iccUrl:base+'iccs/',maxImageSize:100000000
        }).promise
    }
    async function page(job,n,size){
        if(job.closed)throw Error('已關閉')
        job.pdf??=pdfFile(job.file)
        const pdf=await job.pdf
        const p=await pdf.getPage(n+1)
        const initial=p.getViewport({scale:1})
        const viewport=p.getViewport({scale:size/Math.max(initial.width,initial.height)})
        const canvas=document.createElement('canvas')
        canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height)
        const task=p.render({canvas,canvasContext:canvas.getContext('2d'),viewport})
        await task.promise
        return canvas
    }
    function match(job,name,size,keepInk){
        if(job.closed)return
        const file=job.assets.get(key(name))
        if(!file)return
        $('#pair').textContent='載入連結圖 '+(++job.loaded)+' / '+job.total
        job.images??=new Worker('image-worker.js')
        // Calls are sequential. Release the worker if a particular file cannot be decoded.
        return new Promise(resolve=>{
            const w=job.images
            const done=img=>{
                clearTimeout(timeout);job.end=null
                w.onmessage=w.onerror=null
                resolve(img)
            }
            const reset=()=>{w.terminate();job.images=null;done()}
            const timeout=setTimeout(reset,30000)
            job.end=reset;w.onerror=reset;w.onmessage=e=>done(e.data)
            w.postMessage({file,size,keepInk,raw:!!job.raster})
        })
    }
    function choose(entry,assets,legacy=new URLSearchParams(location.search).get('engine')==='js'){
        cancel()
        const job=request={entry,file:entry.file,assets,legacy,loaded:0,worker:new Worker('read-worker.js')}
        $('#catalog').close()
        $('#about').close()
        $('#message').hidden=true
        $('#loading').hidden=false
        status('正在讀取檔案…')
        const failed=msg=>{
            if(request!==job)return
            cancel()
            notify(msg||'未能開啟圖稿。')
        }
        job.worker.onerror=()=>failed('讀取程式無法啟動，請重新整理網頁後再試。')
        job.worker.onmessage=async({data:{progress,meta,error}})=>{
            if(request!==job)return
            if(progress){status(progress);return}
            if(error)return failed(error)
            if(meta.engine==='rust'){
                job.raster=meta.parsed.raster=createViewport(job.worker,$('#stage'),()=>{
                    if(request===job||(!request&&active===job))choose(entry,assets,true)
                })
            }else job.worker.terminate()
            try{
                hydrate(meta)
                if(meta.parsed){
                    meta.parsed.engine=meta.engine
                    meta.parsed.parseMS=meta.parseMS
                    if(meta.fallback)meta.parsed.warnings.push('Rust 引擎未能載入或解析圖稿，已使用 JavaScript 相容模式。')
                }
                meta.readLink=(name,size,keepInk)=>match(job,name,size,keepInk)
                meta.renderPage=(idx,size)=>page(job,idx,size)
                const opened=await load(meta,()=>request===job)
                if(active===job)finish(opened)
                if(request===job)cancel()
            }catch(e){failed(e.message)}
        }
        job.worker.postMessage({file:job.file,legacy,fonts:entry.fonts||[]})
    }
    function openEntry(entry,list){
        const dir=entry.path.slice(0,-entry.file.name.length)
        const assets=new Map()
        // Only files explicitly selected together or in the document's own Links directory.
        entry.fonts=[]
        for(const x of list){
            const path=x.path.slice(0,-x.file.name.length)
            if(key(path)===key(dir+'Links/')||(!path&&!dir))assets.set(key(x.file.name),x.file)
            if(entry.fonts.length<100&&x.file.size<=64*1024*1024&&/\.(otf|ttf)$/i.test(x.file.name)
                &&[key(dir+'Fonts/'),key(dir+'Document fonts/')].includes(key(path)))entry.fonts.push(x.file)
        }
        choose(entry,assets)
    }
    function select(list){
        list=list.filter(e=>e.file&&!e.file.name.startsWith('.')&&!e.path.includes('__MACOSX/'))
        let choices=list.filter(x=>/\.(ai|ait)$/i.test(x.file.name))
        if(!choices.length)choices=list.filter(x=>/\.pdf$/i.test(x.file.name))
        if(!choices.length)choices=list.filter(x=>/\.eps$/i.test(x.file.name)&&!/(^|\/)Links\//i.test(x.path))
        if(!choices.length)return notify('找不到 .ai 或 PDF 檔案，請選取包含圖稿的資料夾。')
        if(choices.length===1)return openEntry(choices[0],list)
        const picker=$('#choices')
        picker.replaceChildren()
        for(const choice of choices){
            const option=document.createElement('button')
            option.textContent=choice.path
            option.onclick=()=>openEntry(choice,list)
            picker.append(option)
        }
        $('#catalog').showModal()
    }
    async function collect(entry,found){
        if(!entry||entry.name.startsWith('.')||found.length>=8000)return
        if(entry.isFile){
            const file=await new Promise((ok,no)=>entry.file(ok,no))
            found.push({file,path:entry.fullPath.replace(/^\//,'')})
        }else if(entry.isDirectory){
            const reader=entry.createReader()
            for(;;){
                const files=await new Promise((ok,no)=>reader.readEntries(ok,no))
                if(!files.length)break
                for(const child of files)await collect(child,found)
            }
        }
    }
    function fromFiles(files){
        return Array.from(files,file=>({file,path:file.webkitRelativePath||file.name}))
    }
    function setup(){
        const fileInput=$('#files'),folderInput=$('#directory')
        for(const input of [fileInput,folderInput])input.onchange=()=>{
            if(input.files.length)select(fromFiles(input.files))
            input.value=''
        }
        for(const el of [$('#package'),$('#folder'),$('#pair')])el.onclick=()=>folderInput.click()
        $('#cancel').onclick=cancel
        $('#cancelChoice').onclick=()=>$('#catalog').close()
        $('#back').onclick=()=>{
            cancel();release(active);active=null;close()
            $('#pair').hidden=true;document.title=appName
        }
        $('#sample').onclick=async()=>{
            try{
                const r=await fetch('sample.ai')
                if(!r.ok)throw Error()
                const file=new File([await r.blob()],'Seaside.ai')
                select(fromFiles([file]))
            }catch{notify('未能載入範例。')}
        }
        window.addEventListener('keydown',e=>{
            if(e.key==='Escape'&&!$('#loading').hidden){cancel();return}
            if(e.metaKey||e.ctrlKey){
                if(e.key.toLowerCase()==='o'){e.preventDefault();(e.shiftKey?folderInput:fileInput).click()}
                if(!active||$('#about').open||$('#catalog').open)return
                const cmd={f:'find','0':'fit','1':'actual','=':'in','+':'in','-':'out','[':'prev',']':'next','\\':'panel'}[e.key.toLowerCase()]
                if(cmd){e.preventDefault();e.stopImmediatePropagation();command(cmd)}
            }
        },true)
        const dragging=e=>e.dataTransfer?.types?.includes('Files')
        window.addEventListener('dragenter',e=>{
            if(dragging(e)){e.preventDefault();dragDepth++;document.body.classList.add('dragging')}
        })
        window.addEventListener('dragleave',e=>{
            if(dragging(e)&&--dragDepth<=0){dragDepth=0;document.body.classList.remove('dragging')}
        })
        window.addEventListener('dragover',e=>{if(dragging(e)){e.preventDefault();e.dataTransfer.dropEffect='copy'}})
        window.addEventListener('drop',async e=>{
            if(!dragging(e))return
            e.preventDefault();dragDepth=0;document.body.classList.remove('dragging')
            const entries=Array.from(e.dataTransfer.items,i=>i.webkitGetAsEntry?.()).filter(Boolean)
            const files=fromFiles(e.dataTransfer.files)
            if(!entries.some(e=>e.isDirectory))return select(files)
            try{
                const list=[]
                for(const item of entries)await collect(item,list)
                if(list.length>=8000)return notify('資料夾內檔案太多，請選取較小的圖稿資料夾。')
                select(list)
            }catch{notify('未能讀取拖入的資料夾，請按「開啟資料夾」再試。')}
        })
        if(!apple)for(const el of document.querySelectorAll('[title],kbd')){
            if(el.title){
                el.title=el.title.replaceAll('⌘','Ctrl + ')
                el.setAttribute('aria-label',el.title)
            }
            if(el.tagName==='KBD')el.textContent=el.textContent.replaceAll('⌘','Ctrl + ')
        }
        for(const id of ['#open','#browse'])$(id).onclick=()=>fileInput.click()
        $('#reload').onclick=()=>{if(active)choose(active.entry,active.assets,active.legacy)}
        $('#changeEngine').onclick=()=>{if(active)choose(active.entry,active.assets,!!active.raster)}
        $('#panel').addEventListener('click',()=>$('#panel').setAttribute('aria-expanded',String(!$('aside').hidden)))
    }
    function displayed(doc){
        release(active);active=request;request=null
        active.doc=doc
        $('#changeEngine').hidden=!doc.native
        $('#changeEngine').textContent=active.raster?'以 JavaScript 相容模式重新開啟':'以 Rust 引擎重新開啟'
        $('#loading').hidden=true
        document.title=doc.name+' · '+appName
        if(matchMedia('(max-width: 760px)').matches)$('aside').hidden=true
        const refs=doc.images.filter(i=>i.linked)
        const unique=new Set(refs.map(i=>key(i.name)).filter(n=>active.assets.has(n)))
        active.total=unique.size
        $('#pair').hidden=!refs.length
        $('#pair').textContent='配對連結影像'
    }
    function finish(doc){
        if(!doc||active?.doc!==doc)return
        active.images?.terminate()
        active.images=null
        const links=doc.images.filter(o=>o.linked).length
        const paired=doc.images.filter(o=>o.high).length
        $('#pair').textContent='連結圖 '+paired+' / '+links
        $('#pair').title='重新選取包含圖稿及 Links 的資料夾'
        if(paired<links)notify('部分圖片只有檔內預覽或缺少連結。請開啟包含 .ai 和 Links 的資料夾。')
    }
    return {setup,displayed}
}

export async function copyText(value){
    if(navigator.clipboard?.writeText)return navigator.clipboard.writeText(value)
    const el=document.createElement('textarea')
    el.value=value
    document.body.append(el)
    try{
        el.select()
        if(!document.execCommand('copy'))throw Error('複製失敗')
    }finally{el.remove()}
}

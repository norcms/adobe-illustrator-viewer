'use strict'
function sendToApp(action,text){window.webkit.messageHandlers.app.postMessage({action,text})}
function copyText(text){sendToApp('copy',text)}
function createFileController({load,close,command,notify}){
    const $=sel=>document.querySelector(sel)
    const pendingFonts=new Map()
    const table=fetch('print.rgb').then(r=>r.arrayBuffer()).then(b=>new Uint8Array(b)).catch(()=>null)
    const converter=table.then(t=>t&&makePrintConverter(t))
    let revision=0,current=null,job=null
    function clearFonts(id){
        for(const [k,faces] of pendingFonts)if(k!==id){
            for(const face of faces)document.fonts.delete(face)
            pendingFonts.delete(k)
        }
    }
    async function addFonts(meta,data,url,isCurrent){
        const loaded=new Map(),faces=[]
        if(!meta.fontIndex||!data.stories.length)return
        pendingFonts.set(meta.id,faces)
        let total=0
        for(const name of new Set(data.stories.flatMap(t=>t.fonts))){
            const id=meta.fontIndex[name]
            if(!Number.isInteger(id)||total>=128*1024*1024)continue
            try{
                const buf=await (await fetch(url+'font/'+id)).arrayBuffer()
                total+=buf.byteLength
                const key='FileFace'+meta.id.replaceAll('-','')+'_'+id
                const face=await new FontFace(key,buf).load()
                if(!isCurrent())return
                document.fonts.add(face);faces.push(face);loaded.set(name,key)
            }catch{}
        }
        data.packageFonts=[...loaded.keys()]
        for(const s of data.stories)for(const g of s.glyphs)if(loaded.has(g.font))g.face=loaded.get(g.font)
    }
    async function fetchAsset(url,asImage){
        const controller=new AbortController()
        const timer=setTimeout(()=>controller.abort(),20000)
        try{
            const res=await fetch(url,{signal:controller.signal})
            return await (asImage?res.blob():res.arrayBuffer())
        }finally{clearTimeout(timer)}
    }
    async function getImage(url){
        // Use the actual transcoded content type, not the source extension.
        const source=URL.createObjectURL(await fetchAsset(url,true))
        try{
            const img=new Image()
            img.src=source
            await img.decode()
            return img
        }finally{URL.revokeObjectURL(source)}
    }
    function loading(text){
        $('#about').close();$('#message').hidden=true;$('#loading').hidden=false
        $('#progress').textContent=text
    }
    function stop(){
        revision++;job=null;$('#loading').hidden=true
        clearFonts(current?.id)
        sendToApp('cancel')
    }
    function displayed(doc){
        current=job;job=null
        clearFonts(current.id)
        sendToApp('displayed',current.id)
        $('#loading').hidden=true
        const pair=$('#pair')
        pair.hidden=!doc.images.some(i=>i.linked)
        pair.title='在 Finder 顯示圖稿及相關素材'
        pair.textContent='正在配對連結圖…'
    }
    async function read(meta){
        const token=revision
        const valid=()=>token===revision
        const url='ifviewer://app/'+meta.id+'/'
        job={id:meta.id}
        if(meta.native){
            loading('正在解析畫板與圖層…')
            try{
                const bytes=await (await fetch(url+'data')).arrayBuffer()
                if(!valid())return
                const printColor=await converter
                meta.parsed=parseArtwork(bytes,Path2D,{includeGuides:true,printColor})
                if(printColor&&meta.parsed.colorMode==='CMYK'){
                    meta.parsed.printProfile='CGATS 001 · CMYK 模擬'
                    meta.parsed.printTable=await table
                }
                // Retain the actual embedded rasters, not their entire backing stream.
                for(const item of meta.parsed.images)if(item.pixel)item.pixel.pixels=item.pixel.pixels.slice()
                await addFonts(meta,meta.parsed,url,valid)
            }catch(err){
                if(!meta.pages?.length&&!meta.thumbnail)throw err
                meta.native=false
            }
        }
        if(!valid())return
        if(meta.thumbnail)meta.thumbnail=url+'thumbnail'
        meta.readLink=async(name,size,keepInk)=>{
            const target=size+'/'+encodeURIComponent(name)
            const img=await getImage(url+'link/'+target)
            if(keepInk&&valid()){
                try{
                    const inkURL=url+'ink/'+Math.min(1800,size)+'/'+encodeURIComponent(name)
                    const data=await fetchAsset(inkURL,false)
                    const header=new DataView(data)
                    const width=header.getUint32(0,true),height=header.getUint32(4,true)
                    if(width*height*4+8===data.byteLength)
                        return {img,ink:{width,height,pixels:new Uint8Array(data,8)}}
                }catch{} // An RGB preview is still usable without native ink data.
            }
            return {img}
        }
        meta.renderPage=(n,size)=>getImage(url+'page/'+(n+1)+'/'+size)
        const doc=await load(meta,valid)
        if(!doc||!valid())return
        const linked=doc.images.filter(i=>i.linked)
        const paired=linked.filter(i=>i.high).length
        $('#pair').textContent='連結圖 '+paired+' / '+linked.length
        if(paired<linked.length)notify('部分影像找不到原圖，請確認 Links 資料夾與圖稿放在一起。')
        sendToApp('report',{boards:doc.boards.length,layerNames:doc.layers.map(o=>o.name),
            text:doc.stories.length,images:doc.images.length,paired,linked:linked.length,
            fonts:doc.packageFonts||[],guides:doc.nodes.filter(o=>o.guide).length})
    }
    function setup(){
        const bind=(id,action)=>$(id).onclick=()=>sendToApp(action)
        for(const id of ['#open','#browse'])bind(id,'open')
        for(const id of ['#package','#folder'])bind(id,'folder')
        bind('#reload','reload');bind('#sample','sample');bind('#pair','reveal')
        $('#cancel').onclick=stop
        $('#back').onclick=()=>{
            current=null;stop();close()
            $('#pair').hidden=true;sendToApp('close')
        }
        window.receive=({action,value})=>{
            switch(action){
                case 'loading':revision++;loading('正在開啟 '+value+'…');break
                case 'document':{
                    const token=revision
                    read(value).catch(e=>{
                        if(revision!==token)return
                        stop();notify(e.message||'讀取失敗')
                        sendToApp('report',{error:e.message})
                    })
                    break
                }
                case 'command':command(value);break
                case 'error':stop();notify(value);sendToApp('report',{error:value});break
            }
        }
        window.addEventListener('error',e=>sendToApp('log',e.message+' at '+e.lineno))
        sendToApp('ready')
    }
    return {setup,displayed}
}

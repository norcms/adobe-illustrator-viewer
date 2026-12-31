'use strict'
// One document per dedicated worker. No imported WASM functions, filesystem,
// or document-provided code. Only the local application module is executable.
async function openEngine(bytes,table,fonts=[]){
    const response=await fetch('lib/ifv_engine.wasm')
    if(!response.ok)throw Error('無法載入 WebAssembly 模組。')
    const binary=response.headers.get('Content-Type')?.split(';')[0]==='application/wasm'
        ?await WebAssembly.instantiateStreaming(response,{})
        :await WebAssembly.instantiate(await response.arrayBuffer(),{})
    const api=binary.instance.exports
    const decoder=new TextDecoder()
    // Any exported function may grow memory and detach a previous view.
    const read=(p,len)=>new Uint8Array(api.memory.buffer,p>>>0,len)
    const error=()=>Error(decoder.decode(read(api.ifv_error(),api.ifv_error_len()))||'渲染引擎無法讀取這份圖稿。')
    function send(src,fn){
        if(!src?.byteLength)return fn(0,0)
        const len=src.byteLength,p=api.ifv_alloc(len)
        if(!p)throw Error('可用記憶體不足。')
        try{
            read(p,len).set(src)
            return fn(p,len)
        }finally{api.ifv_free(p,len)}
    }
    const t0=performance.now()
    const handle=send(bytes,(src,n)=>send(table,(palette,count)=>api.ifv_open(src,n,palette,count,0)))
    if(!handle)throw error()
    function asset(id,img,kind){
        const {width,height}=img
        if(!send(img.data||img.pixels,(ptr,len)=>api.ifv_asset(handle,id,width,height,ptr,len,kind)))throw error()
    }
    try{
        const parsed=JSON.parse(decoder.decode(read(api.ifv_json(handle),api.ifv_json_len(handle))))
        if(!parsed.boards.length&&!parsed.layers.length)throw Error('圖稿沒有畫板或圖層。')
        // Keep paths, gradient stops and full image/mask planes in Rust. The
        // UI only needs hierarchy, bounds, labels, swatches and link metadata.
        const nodes=parsed.nodes=parsed.nodes.map(n=>{
            const {id,type,name,children,parent,visible,original,box}=n
            const item={id,type,name,children,parent,visible,original,box}
            if(n.locked)item.locked=true
            if(n.color)item.color=n.color
            if(n.hint)item.hint=n.hint
            if(n.blend)item.blend=n.blend
            if(n.alpha!==1)item.alpha=n.alpha
            if(n.knockout)item.knockout=true
            if(n.guide)item.guide=true
            if(n.overprintK)item.overprintK=n.overprintK
            if(n.fill)item.fill=n.fill
            if(n.stroke)item.stroke=n.stroke
            if(type==='image'){item.pixel=n.pixel;item.linked=n.linked}
            if(type==='text'){item.fonts=n.fonts;item.glyphs=n.glyphs;item.text=n.text}
            return item
        })
        const byID=i=>nodes[i]
        for(const n of nodes){
            n.children=(n.children||[]).map(byID)
            n.parent=n.parent==null?null:byID(n.parent)
        }
        parsed.root={children:parsed.root.children.map(byID)}
        for(const group of ['layers','stories','images'])parsed[group]=parsed[group].map(byID)
        const parseMS=performance.now()-t0
        if(parsed.stories.length)await textAssets(parsed,fonts,asset,(name,data)=>{
            send(new TextEncoder().encode(name),(p,n)=>send(data,(q,m)=>api.ifv_font(handle,p,n,q,m)))
        })
        // Keep just the module and handle in the command handler. Rust retains
        // scene geometry, embedded images, font tiles and decoded link pixels.
        return {parsed,parseMS,command:engineCommands(api,handle,send,read,error,asset)}
    }catch(e){api.ifv_close(handle);throw e}
}
function engineCommands(api,handle,send,read,error,asset){
    return ({data})=>{
        const {op,ticket}=data
        try{
            switch(op){
                case 'visibility':
                    if(!send(data.hidden,(p,n)=>api.ifv_visibility(handle,p,n,data.solo)))throw error()
                    break
                case 'hit':
                    postMessage({ticket,id:api.ifv_hit(handle,data.board,data.x,data.y)})
                    break
                case 'link':{
                    const [id,...others]=data.ids
                    asset(id,data.img,0)
                    if(data.ink)asset(id,data.ink,1)
                    for(const target of others)if(!api.ifv_clone_asset(handle,target,id))throw error()
                    postMessage({ticket})
                    break
                }
                case 'frame':{
                    const {board,x,y,scale,width,height}=data
                    const t0=performance.now()
                    const ptr=api.ifv_render(handle,board,x,y,scale,width,height)
                    if(!ptr)throw error()
                    const pixels=read(ptr,width*height*4).slice()
                    postMessage({ticket,pixels,ms:performance.now()-t0},[pixels.buffer])
                    break
                }
                case 'close':api.ifv_close(handle);self.close();break
                default:throw Error('不支援的引擎要求。')
            }
        }catch{postMessage({ticket,error:'Rust 引擎未能繪製這份圖稿。'})}
    }
}

// File names may be localized or end in "copy". Read PostScript name 6 in the
// sfnt naming table before loading any complete font from a selected package.
async function postScriptName(file){
    const view=async(start,end)=>new DataView(await file.slice(start,end).arrayBuffer())
    const header=await view(0,12)
    const count=header.getUint16(4)
    if(count>512||12+16*count>file.size)return
    const tags=await view(12,12+count*16)
    for(let i=0;i<count*16;i+=16){
        if(tags.getUint32(i)!==0x6e616d65)continue
        const start=tags.getUint32(i+8),len=tags.getUint32(i+12)
        if(len<6||len>1048576||start+len>file.size)return
        const table=await view(start,start+len)
        const records=table.getUint16(2),strings=table.getUint16(4)
        if(6+12*records>len)return
        for(let at=6;at<6+12*records;at+=12){
            if(table.getUint16(at+6)!==6)continue
            const n=table.getUint16(at+8),pos=strings+table.getUint16(at+10)
            if(!n||n>512||pos+n>len)continue
            const encoding=table.getUint16(at)===1?'macintosh':'utf-16be'
            const name=new TextDecoder(encoding).decode(new Uint8Array(table.buffer,pos,n))
            if(/^[!-~]+$/.test(name))return name
        }
    }
}

// The browser resolves local fonts. Each live text story becomes a transparent
// tile at its own position in the Rust paint order, including its parent clips.
async function textAssets(doc,files,asset,font){
    const key=name=>name.normalize('NFC').toLowerCase().replace(/[\s_-]/g,'')
    const names=new Set(doc.stories.flatMap(s=>s.fonts))
    const faces=new Map()
    let left=96*1024*1024
    if(typeof FontFace==='function'&&self.fonts&&files.length){
        const index=new Map()
        for(const f of files){
            try{
                const name=await postScriptName(f)
                if(name)index.set(key(name),f)
            }catch{}
        }
        for(const name of names){
            const file=index.get(key(name))
            if(!file||file.size>left)continue
            left-=file.size
            try{
                const id='PackageFace'+faces.size
                const data=await file.arrayBuffer()
                const face=await new FontFace(id,data).load()
                if(face.status==='loaded')font(name,new Uint8Array(data))
                self.fonts.add(face)
                faces.set(name,id)
            }catch{}
        }
    }
    doc.packageFonts=[...faces.keys()]
    let budget=24000000
    for(const story of doc.stories){
        if(!story.glyphs?.length||!story.box)continue
        const [l,b,r,t]=story.box,w=r-l,h=t-b
        if(!(w>0&&h>0))continue
        const ratio=Math.min(4,4096/Math.max(w,h),Math.sqrt(2000000/(w*h)))
        const width=Math.max(1,Math.round(w*ratio)),height=Math.max(1,Math.round(h*ratio))
        if((budget-=width*height)<0)throw Error('文字範圍超出預覽上限。')
        const surface=new OffscreenCanvas(width,height)
        const c=surface.getContext('2d',{willReadFrequently:true})
        c.scale(width/w,height/h)
        for(const g of story.glyphs){
            c.save()
            c.translate(g.x-l,t-g.y)
            c.rotate(-g.angle)
            const family=/MSung|Agatho|Times/i.test(g.font)?'"Songti TC","Times New Roman",serif':'"PingFang HK","Helvetica Neue",sans-serif'
            const weight=/Bold/i.test(g.font)?650:/Medium/i.test(g.font)?500:400
            c.font=faces.has(g.font)?g.size+'px '+faces.get(g.font):weight+' '+g.size+'px '+family
            if(g.stroke){c.strokeStyle=g.stroke;c.lineWidth=g.weight;c.lineJoin='round';c.strokeText(g.ch,0,0)}
            c.fillStyle=g.color;c.fillText(g.ch,0,0)
            c.restore()
        }
        asset(story.id,c.getImageData(0,0,width,height),0)
        surface.width=surface.height=0
        delete story.glyphs
    }
}

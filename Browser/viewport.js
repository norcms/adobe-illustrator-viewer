// The Rust worker rasterizes only the visible part of an artboard. Keep its last
// tile on the GPU so pinch, pan and wheel feedback need not wait for a redraw.
// Selection, keyboard navigation and hit testing stay on the transparent overlay.
const shader=`
struct Varying {
    @builtin(position) pos: vec4f,
    @location(0) uv: vec2f,
}
@group(0) @binding(0) var<uniform> rect: vec4f;
@group(0) @binding(1) var linearFilter: sampler;
@group(0) @binding(2) var tile: texture_2d<f32>;
@vertex fn vertex(@builtin(vertex_index) i: u32) -> Varying {
    let uv = vec2f(f32(i & 1u), f32(i >> 1u));
    let point = rect.xy + rect.zw * uv;
    return Varying(vec4f(point.x * 2 - 1, 1 - point.y * 2, 0, 1), uv);
}
@fragment fn fragment(frag: Varying) -> @location(0) vec4f {
    return textureSample(tile, linearFilter, frag.uv);
}`

async function webGPU(canvas,lost){
    if(!navigator.gpu||!isSecureContext)return
    const adapter=await navigator.gpu.requestAdapter()
    if(!adapter)return
    const device=await adapter.requestDevice()
    let disposed=false
    function close(){disposed=true;device.destroy()}
    device.lost.then(()=>{if(!disposed)lost()})
    try{
        const context=canvas.getContext('webgpu')
        const format=navigator.gpu.getPreferredCanvasFormat()
        const module=device.createShaderModule({code:shader})
        const pipeline=await device.createRenderPipelineAsync({
            layout:'auto',vertex:{module,entryPoint:'vertex'},
            fragment:{module,entryPoint:'fragment',targets:[{format}]},
            primitive:{topology:'triangle-strip'}
        })
        context.configure({device,format,alphaMode:'premultiplied'})
        const transform=device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST})
        const sampler=device.createSampler({minFilter:'linear',magFilter:'linear'})
        let current,texture,bind
        return {close,draw(frame,x,y,w,h){
            if(Math.max(canvas.width,canvas.height)>device.limits.maxTextureDimension2D)throw Error('Texture limit')
            if(frame!==current){
                const {width,height,pixels}=frame
                texture?.destroy()
                texture=device.createTexture({size:[width,height],format:'rgba8unorm',
                    usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST})
                device.queue.writeTexture({texture},pixels,{bytesPerRow:width*4},[width,height])
                bind=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
                    {binding:0,resource:{buffer:transform}},{binding:1,resource:sampler},
                    {binding:2,resource:texture.createView()}
                ]})
                current=frame
            }
            device.queue.writeBuffer(transform,0,new Float32Array([x,y,w,h]))
            const encoder=device.createCommandEncoder()
            const pass=encoder.beginRenderPass({colorAttachments:[{
                view:context.getCurrentTexture().createView(),clearValue:[0,0,0,0],loadOp:'clear',storeOp:'store'
            }]})
            pass.setPipeline(pipeline)
            pass.setBindGroup(0,bind)
            pass.draw(4)
            pass.end()
            device.queue.submit([encoder.finish()])
        }}
    }catch{close()}
}

// WebGPU takes premultiplied bytes directly. ImageData requires straight RGBA.
function toCanvas(frame,solo,canvas=document.createElement('canvas')){
    const {width,height,pixels}=frame
    const bytes=new Uint8ClampedArray(solo?pixels.slice().buffer:pixels.buffer)
    if(solo)for(let i=0;i<bytes.length;i+=4){
        const a=bytes[i+3]
        if(a>0&&a<255)for(let k=0;k<3;k++)bytes[i+k]=bytes[i+k]*255/a
    }
    canvas.width=width;canvas.height=height
    canvas.getContext('2d').putImageData(new ImageData(bytes,width,height),0,0)
    return canvas
}

function viewport({board,left,top,zoom,ratio,w,h},revision,cached){
    const b=board
    const x=Math.max(0,-left/zoom),y=Math.max(0,-top/zoom)
    const right=Math.min(b.w,(w-left)/zoom),bottom=Math.min(b.h,(h-top)/zoom)
    if(x>=right||y>=bottom)return
    const pw=right-x,ph=bottom-y
    const scale=Math.min(4096,zoom*ratio,4096/Math.max(pw,ph),Math.sqrt(8000000/(pw*ph)))
    // Reuse the current or pending texture during short pans. Limit the extra
    // margin to a few device pixels on very large displays.
    for(const frame of cached){
        if(frame&&!frame.canvas&&frame.board===b.page&&frame.revision===revision&&
            frame.scale===scale&&x>=frame.x&&y>=frame.y&&
            right<=frame.x+frame.width/scale&&bottom<=frame.y+frame.height/scale){
            return {board:frame.board,x:frame.x,y:frame.y,width:frame.width,height:frame.height,scale,revision}
        }
    }
    const pad=Math.max(0,Math.min(96,(4096-Math.max(pw,ph)*scale)/2,
        (Math.sqrt(8000000/(pw*ph))-scale)*Math.min(pw,ph)/2))/scale
    const ox=Math.max(0,x-pad),oy=Math.max(0,y-pad)
    const pixels=n=>Math.max(1,Math.min(4096,Math.ceil(n*scale)))
    return {board:b.page,x:ox,y:oy,scale,revision,
        width:pixels(Math.min(b.w,right+pad)-ox),height:pixels(Math.min(b.h,bottom+pad)-oy)}
}

export function createViewport(worker,stage,failed){
    let closed=false,serial=0,revision=0,solo=-1,hidden,view,last,requested,rendering,gpu
    const thumbnails=new Map(),callbacks=new Map()
    const sheet=document.createElement('div'),tile=document.createElement('canvas')
    const cpu=document.createElement('canvas'),status=document.querySelector('#engine')
    sheet.className='page-sheet'
    tile.className=cpu.className='page-tile'
    sheet.hidden=tile.hidden=cpu.hidden=true
    stage.insertBefore(sheet,stage.firstChild)
    sheet.after(cpu,tile)
    const describe=()=>{
        if(!view||closed)return
        status.textContent='Rust · '+(gpu?'WebGPU':'Canvas')
        status.title='Rust / WASM 繪製圖稿，'+(gpu?'WebGPU':'Canvas 2D')+' 顯示及縮放。查看檔案資料'
    }
    function fallback(){
        gpu?.close();gpu=null
        tile.hidden=true
        if(!closed&&view){describe();present()}
    }
    if(!new URLSearchParams(location.search).has('noGPU')){
        webGPU(tile,fallback).then(result=>{
            if(closed){result?.close();return}
            gpu=result;describe();present()
        }).catch(fallback)
    }
    function close(){
        if(closed)return
        closed=true
        gpu?.close()
        sheet.remove();cpu.remove();tile.remove()
        for(const callback of callbacks.values())callback(null)
        worker.terminate()
        callbacks.clear();thumbnails.clear()
        view=last=rendering=requested=null
    }
    function fail(){
        if(closed)return
        close();failed()
    }
    worker.onerror=fail
    worker.onmessage=({data})=>{
        if(data.error){fail();return}
        const fn=callbacks.get(data.ticket)
        callbacks.delete(data.ticket)
        fn?.(data)
    }
    function post(data,done,transfers=[]){
        if(closed){done(null);return}
        const ticket=++serial
        callbacks.set(ticket,done)
        worker.postMessage({...data,ticket},transfers)
    }
    function present(){
        if(!view||closed)return
        const {board,left,top,zoom,w,h,ratio}=view
        const bw=board.w*zoom,bh=board.h*zoom
        // CSS clipping also covers the fractional final row/column of a tile.
        const area='inset('+[top,w-left-bw,h-top-bh,left].map(n=>Math.max(0,n)+'px').join(' ')+')'
        Object.assign(sheet.style,{left:left+'px',top:top+'px',width:bw+'px',height:bh+'px'})
        sheet.classList.toggle('isolated',solo>=0)
        sheet.hidden=false
        if(!last||last.board!==board.page){
            tile.hidden=cpu.hidden=true
            return
        }
        const dest=gpu?tile:cpu
        const width=Math.round(w*ratio),height=Math.round(h*ratio)
        if(dest.width!==width||dest.height!==height){dest.width=width;dest.height=height}
        dest.style.clipPath=area
        const x=(left+last.x*zoom)/w,y=(top+last.y*zoom)/h
        const dw=last.width*zoom/last.scale/w,dh=last.height*zoom/last.scale/h
        if(gpu){
            try{gpu.draw(last,x,y,dw,dh)}catch{return fallback()}
        }else{
            const c=cpu.getContext('2d')
            c.clearRect(0,0,width,height)
            last.source??=toCanvas(last,solo>=0)
            c.drawImage(last.source,x*width,y*height,dw*width,dh*height)
        }
        tile.hidden=!gpu
        cpu.hidden=!!gpu
    }
    const exact=(a,b)=>a&&b&&['board','x','y','scale','width','height','revision'].every(k=>a[k]===b[k])
    // At most one outstanding render. Pan events replace the pending region.
    // A visible frame always wins over background filmstrip requests.
    function next(){
        if(closed||rendering)return
        let job=requested
        requested=null
        if(!job||exact(job,last)){
            const first=thumbnails.values().next().value
            if(!first)return
            thumbnails.delete(first.board)
            job=first
        }
        rendering=job
        const {canvas,...args}=job
        post({op:'frame',...args},result=>{
            rendering=null
            if(!result||closed)return
            if(revision===job.revision){
                const completed={...args,pixels:result.pixels}
                if(canvas){
                    if(canvas.isConnected)toCanvas(completed,solo>=0,canvas)
                }else if(view&&view.board.page===job.board){
                    last=completed
                    status.dataset.renderMs=result.ms.toFixed(1)
                    status.dataset.board=String(job.board+1)
                    status.dataset.ready=String(!requested||!!exact(job,requested))
                    present()
                }
            }
            next()
        })
    }
    function refresh(clear=false){
        revision++
        requested=null;thumbnails.clear()
        if(clear)last=null
        if(view)status.dataset.ready='false'
    }
    return {
        close,
        visibility(nodes,id){
            let changed=!hidden||solo!==id
            hidden??=new Uint8Array(nodes.length)
            for(let i=0;i<nodes.length;i++){
                const bit=nodes[i].visible?0:1
                if(hidden[i]!==bit){changed=true;hidden[i]=bit}
            }
            if(!changed)return
            solo=id
            refresh(true)
            worker.postMessage({op:'visibility',hidden,solo})
        },
        link(ids,img,ink){
            const transfers=[img.data.buffer]
            if(ink)transfers.push(ink.pixels.buffer)
            return new Promise(resolve=>post({op:'link',ids,img,ink},resolve,transfers))
        },
        hit(board,x,y){
            const epoch=revision
            return new Promise(resolve=>post({op:'hit',board,x,y},reply=>{
                resolve(epoch===revision?reply?.id:null)
            }))
        },
        refresh,
        hide(){
            view=requested=null
            thumbnails.clear()
            sheet.hidden=tile.hidden=cpu.hidden=true
        },
        thumb(b,canvas,scale){
            if(closed)return
            thumbnails.set(b.page,{revision,board:b.page,x:0,y:0,scale,canvas,width:canvas.width,height:canvas.height})
            next()
        },
        draw(state){
            if(closed)return
            view=state
            describe();present()
            requested=viewport(view,revision,[last,rendering])
            status.dataset.ready=String(!requested||!!exact(last,requested))
            // A completed task will call next() again with the latest target.
            next()
        }
    }
}

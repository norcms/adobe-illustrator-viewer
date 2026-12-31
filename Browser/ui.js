import {createFileController,copyText} from './browser.js'

function gradientPaint(ctx,solid,gradient){
    if(!gradient)return solid
    const paint=ctx.createLinearGradient(...gradient.start)
    for(const [offset,color] of gradient.stops)paint.addColorStop(offset,color)
    return paint
}

// Resolve supersampled coverage with a box filter. Ordinary image scaling can
// blur a one-pixel stem. Weight colors by alpha to avoid dark edge fringes.
function resolveCoverage(source,target,width,height,scale){
    const pitch=width*scale*4
    let out=0
    for(let y=0;y<height;y++){
        for(let x=0;x<width;x++){
            let a=0,r=0,g=0,b=0
            for(let row=0;row<scale;row++){
                let i=(y*scale+row)*pitch+x*scale*4
                for(let col=0;col<scale;col++,i+=4){
                    const alpha=source[i+3]
                    a+=alpha
                    r+=alpha*source[i];g+=alpha*source[i+1];b+=alpha*source[i+2]
                }
            }
            if(a){
                target[out]=r/a;target[out+1]=g/a;target[out+2]=b/a
                target[out+3]=a/(scale*scale)
            }
            out+=4
        }
    }
}

function start(){
    const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)]
    const make=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e}
    const icons={
        panel:'M3 4h18v16H3z M10 4v16 M6 8h1 M6 11h1',open:'M2 18V5h7l2 3h9v3 M2 19l3-8h17l-3 8H2Z',
        reload:'M20 10a8 8 0 1 0-1 7 M20 4v6h-6',search:'M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0',
        left:'m15 6-6 6 6 6',right:'m9 6 6 6-6 6',down:'m6 9 6 6 6-6',plus:'M5 12h14M12 5v14',minus:'M5 12h14',
        fit:'M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6 M8 9h8v6H8z',strip:'M2 5h20v14H2z M2 14h20m-14 0v5m8-5v5',
        layer:'m2 7 10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',
        group:'M2 5h8l2 3h10v12H2z',text:'M5 8V4h14v4M12 4v16M8 20h8',image:'M3 4h18v16H3zM4 18l6-7 5 5 2-3 4 4M17 8a1.4 1.4 0 1 1-2.8 0 1.4 1.4 0 1 1 2.8 0',
        eye:'M1 12Q12-4 23 12Q12 28 1 12ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
        off:'M3 3l18 18M10 5q7-1 13 7l-3 4M6 7l-5 5q8 11 16 6M9 10q-1 5 5 5',
        lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3',x:'M6 6l12 12M18 6 6 18',
        copy:'M9 9h12v12H9zM15 6V3H3v12h3',info:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5M12 7v.6',
        shield:'M12 2 3 6v5c0 5 5 9 9 11 4-2 9-6 9-11V6z M8 12l3 3 5-6',
        focus:'M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0'
    }
    function icon(name){
        const s=document.createElementNS('http://www.w3.org/2000/svg','svg')
        s.setAttribute('viewBox','0 0 24 24');s.setAttribute('class','icon')
        const p=document.createElementNS(s.namespaceURI,'path')
        for(const [key,val] of Object.entries({d:icons[name],stroke:'currentColor','stroke-width':1.7,fill:'none','stroke-linejoin':'round','stroke-linecap':'round'}))p.setAttribute(key,val)
        s.append(p);return s
    }
    for(const el of $$('[data-i]')){el.prepend(icon(el.dataset.i));if(el.title)el.setAttribute('aria-label',el.title)}
    function button(key,label,fn,show=false){
        const b=make('button');b.title=label;b.setAttribute('aria-label',label)
        if(key)b.append(icon(key));if(show)b.append(label)
        b.onclick=e=>{e.stopPropagation();fn(e)};return b
    }
    const canvas=$('#paper'),stage=$('#stage'),tree=$('#tree'),film=$('#film')
    const ctx=canvas.getContext('2d')
    let doc=null,idx=0,selection=null,solo=null,tab='layer',expanded=new Set(),limit=300
    let zoom=1,dx=0,dy=0,auto=true,mode='native',drag=null,space=false
    let messageID,frameID,thumbID
    const typeName={layer:'圖層',group:'群組',text:'文字',path:'向量路徑',image:'影像',pdf:'PDF 圖層'}
    const current=()=>doc.boards[idx]
    const digits=x=>String(x).padStart(2,'0')
    const fileSize=x=>x>=1048576?(x/1048576).toFixed(1)+' MB':Math.ceil(x/1024)+' KB'
    function notify(msg){
        const el=$('#message');el.textContent=msg;el.hidden=false;clearTimeout(messageID)
        messageID=setTimeout(()=>el.hidden=true,4400)
    }
    function image(url){
        return new Promise((ok,no)=>{
            const img=new Image();img.onload=()=>ok(img);img.onerror=()=>no(Error('影像讀取失敗'));img.src=url
        })
    }
    function within(o,b){
        const r=o.box
        return r && r[0]<b.x+b.w && r[1]<b.y && r[2]>b.x && r[3]>b.y-b.h
    }
    function ancestor(top,object){
        for(let q=object;q;q=q.parent)if(q===top)return true
        return false
    }
    function shown(obj){
        if(solo && !ancestor(solo,obj) && !ancestor(obj,solo))return false
        for(let n=obj;n;n=n.parent)if(!n.visible)return false
        return true
    }
    function pixels(o){
        if(o.bitmap)return o.bitmap
        if(!o.pixel)return
        const {width:w,height:h,pixels:p,stride,mode}=o.pixel
        const plane=make('canvas');plane.width=w;plane.height=h
        const c=plane.getContext('2d'),im=c.createImageData(w,h),rgba=im.data
        let q=0
        const argb=mode==='argb', cmyk=mode.startsWith('cmyk'),alpha=mode.endsWith('A')
        for(let y=0;y<h;y++)for(let x=0;x<w;x++){
            const j=y*stride+(argb||cmyk?4:3)*x
            if(cmyk){
                const k=1-p[j+3]/255
                rgba[q++]=(255-p[j])*k;rgba[q++]=(255-p[j+1])*k;rgba[q++]=(255-p[j+2])*k
            }else{
                rgba[q++]=p[argb?j+1:j];rgba[q++]=p[argb?j+2:j+1];rgba[q++]=p[argb?j+3:j+2]
            }
            rgba[q++]=argb?p[j]:alpha?p[stride*h+y*w+x]:255
        }
        c.putImageData(im,0,0)
        return o.bitmap=plane
    }
    // Soft light as specified by W3C Compositing and Blending, in sRGB.
    // Some canvas implementations use a different curve above mid-gray.
    function softLight(b,s){
        if(s<=.5)return b-(1-2*s)*b*(1-b)
        const d=b<=.25?((16*b-12)*b+4)*b:Math.sqrt(b)
        return b+(2*s-1)*(d-b)
    }
    let nativeSoftLight
    function hasStandardSoftLight(){
        if(nativeSoftLight!==undefined)return nativeSoftLight
        const surface=make('canvas')
        surface.width=surface.height=1
        const c=surface.getContext('2d')
        c.fillStyle='#808080';c.fillRect(0,0,1,1)
        c.globalCompositeOperation='soft-light'
        c.fillStyle='#fff';c.fillRect(0,0,1,1)
        nativeSoftLight=Math.abs(c.getImageData(0,0,1,1).data[0]-255*softLight(128/255,1))<2
        return nativeSoftLight
    }
    function renderNative(ctx,board){
        function region(c,o){
            const t=c.getTransform(),[x0,y0,x1,y1]=o.box
            const corners=[[x0,y0],[x1,y0],[x0,y1],[x1,y1]]
            const xs=corners.map(([x,y])=>t.a*x+t.c*y+t.e)
            const ys=corners.map(([x,y])=>t.b*x+t.d*y+t.f)
            const pad=2+Math.ceil((o.strokeExtent||o.width||0)*Math.max(Math.hypot(t.a,t.b),Math.hypot(t.c,t.d)))
            const x=Math.max(0,Math.floor(Math.min(...xs))-pad)
            const y=Math.max(0,Math.floor(Math.min(...ys))-pad)
            const w=Math.min(c.canvas.width,Math.ceil(Math.max(...xs))+pad)-x
            const h=Math.min(c.canvas.height,Math.ceil(Math.max(...ys))+pad)-y
            return {x,y,w,h,t}
        }
        function softFill(c,o){
            const {x,y,w,h,t}=region(c,o)
            if(!(w>0&&h>0))return true
            if(w*h>1024*1024)return false
            const surface=make('canvas')
            surface.width=w;surface.height=h
            const src=surface.getContext('2d',{willReadFrequently:true})
            if(!src)return false
            src.setTransform(t.a,t.b,t.c,t.d,t.e-x,t.f-y)
            src.fillStyle=c.fillStyle
            src.fill(o.path,o.fillRule)
            const pixels=src.getImageData(0,0,w,h),data=pixels.data
            const back=c.getImageData(x,y,w,h).data
            for(let j=0;j<data.length;j+=4){
                if(!data[j+3])continue
                const a=back[j+3]/255
                for(let k=j;k<j+3;k++){
                    const s=data[k]/255
                    data[k]=255*((1-a)*s+a*softLight(back[k]/255,s))
                }
            }
            src.putImageData(pixels,0,0)
            c.save()
            c.setTransform(1,0,0,1,0,0)
            c.globalCompositeOperation='source-over'
            c.drawImage(surface,x,y)
            c.restore()
            surface.width=surface.height=0
            return true
        }
        // A group blends against the backdrop once. Drawing all its children
        // at the group opacity would darken every overlapping transition.
        function compositeGroup(c,o){
            const {x,y,w,h,t}=region(c,o)
            if(!(w>0&&h>0))return
            // A stepped vector blend can have several subpaths per output
            // pixel. Sample the knockout mask before filtering the group.
            const scale=o.knockout&&o.children.length>1&&w*h<16384?4:1
            const buffer=make('canvas')
            buffer.width=w*scale;buffer.height=h*scale
            const layer=buffer.getContext('2d')
            if(!layer)return
            layer.scale(scale,scale)
            layer.transform(t.a,t.b,t.c,t.d,t.e-x,t.f-y)
            for(const child of o.children)paint(layer,child,o.knockout)
            c.setTransform(1,0,0,1,0,0)
            if(scale>1)c.imageSmoothingQuality='high'
            c.drawImage(buffer,x,y,w,h)
            buffer.width=buffer.height=0
        }
        // Render small runs of opaque compound outlines at higher resolution.
        // Compensate only a fraction of a device pixel, independent of document
        // units. At high zoom preserve the exact original contours.
        function paintFineRun(c,o){
            const {x,y,w,h,t}=region(c,o)
            if(!(w>0&&h>0))return true
            const resolution=Math.max(Math.hypot(t.a,t.b),Math.hypot(t.c,t.d))
            if(resolution<0.3||resolution>2.5||w*h>210000||w>3800||h>3800)return false
            const scale=w*h<90000?4:2
            const buffer=make('canvas')
            buffer.width=w*scale;buffer.height=h*scale
            const ink=buffer.getContext('2d',{willReadFrequently:true})
            if(!ink)return false
            ink.scale(scale,scale)
            ink.transform(t.a,t.b,t.c,t.d,t.e-x,t.f-y)
            const weight=Math.min(1,resolution*1.6,2.5-resolution)/resolution
            if(o.path)paint(ink,o,false,0)
            else for(const child of o.children)paint(ink,child,false,weight)
            const resolved=ink.createImageData(w,h)
            resolveCoverage(ink.getImageData(0,0,w*scale,h*scale).data,resolved.data,w,h,scale)
            ink.putImageData(resolved,0,0)
            c.save()
            c.setTransform(1,0,0,1,0,0)
            c.drawImage(buffer,0,0,w,h,x,y,w,h)
            c.restore()
            buffer.width=buffer.height=0
            return true
        }
        function paint(c,o,knockout=false,fineWeight=null){
            if(!o.visible||!within(o,board))return
            if(solo&&!ancestor(o,solo)&&!ancestor(solo,o))return
            if(o.coveredBy!=null&&shown(doc.nodes[o.coveredBy]))return
            const fineRule=o.strokeGrad&&!o.fill&&!o.blend&&o.width<4
            if(fineWeight===null&&!knockout&&(o.fineRun||fineRule)&&c.getTransform&&paintFineRun(c,o))return
            c.save()
            if(knockout&&o.path&&o.fill){
                // Knock out the previous silhouette before applying the next
                // step's opacity. This runs only inside the group's own buffer.
                c.save()
                c.globalCompositeOperation='destination-out'
                c.fillStyle='#000'
                c.fill(o.path,o.fillRule)
                c.restore()
            }
            if(o.alpha!=null)c.globalAlpha*=o.alpha
            if(o.blend)c.globalCompositeOperation=o.blend
            if(o.clip)c.clip(o.clip)
            if(o.type==='group'&&(o.blend||o.isolated||o.knockout||o.alpha<1)){
                compositeGroup(c,o)
            }else if(o.path){
                if(o.inkPaint&&o.inkPaint.sources.every(shown)){
                    const {canvas,box:[l,b,r,t]}=o.inkPaint
                    c.save()
                    c.clip(o.path,o.fillRule)
                    c.globalCompositeOperation='source-over'
                    c.translate(l,t);c.scale(1,-1)
                    c.drawImage(canvas,0,0,r-l,t-b)
                    c.restore()
                }else if(o.fill){
                    c.fillStyle=gradientPaint(c,o.fill,o.grad)
                    if(fineWeight>0){
                        c.strokeStyle=c.fillStyle
                        c.lineWidth=fineWeight*(o.grad ? .28 : .30)
                        c.lineJoin='round'
                        c.stroke(o.path)
                    }
                    if(o.blend!=='soft-light'||hasStandardSoftLight()||!softFill(c,o))
                        c.fill(o.path,o.fillRule)
                }
                if(o.stroke&&o.width>0){
                    c.strokeStyle=gradientPaint(c,o.stroke,o.strokeGrad)
                    c.lineWidth=o.width;c.lineJoin=['miter','round','bevel'][o.join]||'miter'
                    c.lineCap=['butt','round','square'][o.cap]||'butt';c.setLineDash(o.dash);c.stroke(o.path)
                }
            }else if(o.type==='image'){
                const img=pixels(o)
                if(img){c.transform(...o.matrix);c.drawImage(img,0,0,1,1)}
            }else if(o.type==='text'){
                for(const g of o.glyphs){
                    c.save();c.translate(g.x,g.y);c.rotate(g.angle);c.scale(1,-1)
                    const family=/MSung|Agatho|Times/i.test(g.font)?'"Songti TC","Times New Roman",serif':'"PingFang HK","Helvetica Neue",sans-serif'
                    c.font=g.face?g.size+'px "'+g.face+'"':(/Bold/i.test(g.font)?650:/Medium/i.test(g.font)?500:400)+' '+g.size+'px '+family
                    c.fillStyle=g.color
                    if(g.stroke){c.strokeStyle=g.stroke;c.lineWidth=g.weight;c.lineJoin='round';c.strokeText(g.ch,0,0)}
                    c.fillText(g.ch,0,0);c.restore()
                }
            }else for(const child of o.children)paint(c,child,false,fineWeight)
            c.restore()
        }
        for(const o of doc.root.children)paint(ctx,o)
    }
    function render(c,b,x,y,scale,small=false){
        const w=b.w*scale,h=b.h*scale
        c.save()
        if(!small){c.shadowColor='#0007';c.shadowBlur=16;c.shadowOffsetY=5}
        c.fillStyle=solo?'#535762':'#fff';c.fillRect(x,y,w,h);c.shadowColor='transparent'
        if(solo){
            const pattern=make('canvas');pattern.width=pattern.height=24
            const tile=pattern.getContext('2d')
            tile.fillStyle='#616572';tile.fillRect(0,0,12,12);tile.fillRect(12,12,12,12)
            c.fillStyle=c.createPattern(pattern,'repeat');c.fillRect(x,y,w,h)
        }
        c.beginPath();c.rect(x,y,w,h);c.clip()
        if(mode!=='native'){
            const bmp=small?(b.mini||b.img):(b.img||b.mini)
            if(bmp)c.drawImage(bmp,x,y,w,h)
            else if(mode==='structure'&&!small){
                c.fillStyle='#575764';c.font='16px -apple-system';c.textAlign='center'
                c.fillText('可在左側查閱圖層，未能重組此畫面。',x+w/2,y+h/2)
            }
        }else{
            c.translate(x-b.x*scale,y+b.y*scale);c.scale(scale,-scale)
            renderNative(c,b)
        }
        c.restore()
    }
    const left=()=>stage.clientWidth/2+dx-current().w*zoom/2
    const topY=()=>stage.clientHeight/2+dy-current().h*zoom/2
    function draw(){
        if(!doc||!stage.clientWidth)return
        const b=current(),r=Math.min(window.devicePixelRatio||1,2),w=stage.clientWidth,h=stage.clientHeight
        if(auto){
            zoom=Math.max(.0001,Math.min((w-76)/b.w,(h-76)/b.h));dx=dy=0
            if(solo?.box&&within(solo,b)){
                const r=solo.box
                const x1=Math.max(r[0],b.x),y1=Math.max(r[1],b.y-b.h),x2=Math.min(r[2],b.x+b.w),y2=Math.min(r[3],b.y)
                zoom=Math.max(zoom,Math.min(8,w*.68/Math.max(x2-x1,.01),h*.68/Math.max(y2-y1,.01)))
                dx=(b.x+b.w/2-(x1+x2)/2)*zoom;dy=((y1+y2)/2-b.y+b.h/2)*zoom
            }
        }
        if(canvas.width!==w*r||canvas.height!==h*r){canvas.width=w*r;canvas.height=h*r}
        ctx.setTransform(r,0,0,r,0,0)
        ctx.clearRect(0,0,w,h)
        if(doc.raster&&mode==='native'){
            doc.raster.draw({board:b,left:left(),top:topY(),zoom,w,h,ratio:r})
        }else render(ctx,b,left(),topY(),zoom)
        if(selection&&shown(selection)&&within(selection,b)){
            const [x,y,x2,y2]=selection.box
            const ax=left()+(Math.max(x,b.x)-b.x)*zoom-2,ay=topY()+(b.y-Math.min(b.y,y2))*zoom-2
            const rw=(Math.min(x2,b.x+b.w)-Math.max(x,b.x))*zoom+4,rh=(Math.min(y2,b.y)-Math.max(y,b.y-b.h))*zoom+4
            ctx.fillStyle='#8162ff12';ctx.fillRect(ax,ay,rw,rh)
            ctx.strokeStyle='#8062fa';ctx.lineWidth=1.6;ctx.strokeRect(ax,ay,rw,rh)
            for(const a of [ax,ax+rw])for(const v of [ay,ay+rh]){ctx.fillStyle='#fff';ctx.fillRect(a-3,v-3,6,6);ctx.strokeRect(a-3,v-3,6,6)}
        }
        $('#percent').textContent=(zoom<.1?(zoom*100).toFixed(1):Math.round(zoom*100))+'%'
        if(mode==='pdf')loadPage(b,false)
    }
    let drawTimer
    function flush(){
        clearTimeout(drawTimer)
        if(frameID!=null)cancelAnimationFrame(frameID)
        frameID=null
        draw()
    }
    function invalidate(){
        if(frameID!=null)return
        frameID=requestAnimationFrame(flush)
        // WKWebView can suspend animation frames when a window is obscured.
        drawTimer=setTimeout(flush,120)
    }
    async function loadPage(b,mini){
        const d=doc
        const size=mini?220:Math.min(5000,Math.max(1600,Math.ceil(Math.max(b.w,b.h)*zoom*devicePixelRatio/640)*640))
        if(mini?(b.mini||b.low):(b.pending||b.pixels>=size))return
        if(mini)b.low=true;else b.pending=true
        try{
            const img=await d.renderPage(b.page,size)
            if(d!==doc)return
            if(mini){b.mini=img;thumbnail(b)}
            else{
                b.img=img;b.pixels=size
                for(const page of doc.boards)if(page!==current()&&page.img){page.img=null;page.pixels=0}
            }
            if(b===current())invalidate()
        }catch{if(d===doc&&!mini){b.pixels=size;notify('未能繪製這個 PDF 頁面。')}}
        finally{if(!mini)b.pending=false}
    }
    function thumbnail(b){
        const p=b.canvas
        if(!p||!p.isConnected)return
        const z=Math.min(152/b.w,104/b.h)
        p.width=Math.max(1,Math.round(b.w*z));p.height=Math.max(1,Math.round(b.h*z))
        if(doc.raster&&mode==='native')doc.raster.thumb(b,p,z)
        else render(p.getContext('2d'),b,0,0,z,true)
        if(mode==='pdf')loadPage(b,true)
    }
    const observer=new IntersectionObserver(entries=>{
        for(const e of entries)if(e.isIntersecting&&doc&&e.target.board)thumbnail(e.target.board)
    },{root:film,rootMargin:'180px'})
    function thumbs(){
        clearTimeout(thumbID)
        thumbID=setTimeout(()=>{if(doc)for(const b of doc.boards)if(b.canvas?.width)thumbnail(b)},40)
    }
    function makeStrip(){
        observer.disconnect();film.replaceChildren();$('#choose').replaceChildren()
        doc.boards.forEach((b,i)=>{
            const btn=button(null,b.name,()=>switchTo(i))
            const p=make('canvas');p.width=p.height=0;p.board=b;b.canvas=p
            btn.append(p,make('span','',digits(i+1)));film.append(btn);observer.observe(p)
            $('#choose').add(new Option(digits(i+1)+'   '+b.name,i))
        })
    }
    function switchTo(i,keep=false){
        if(!doc||i<0||i>=doc.boards.length)return
        idx=i;auto=true
        if(!keep){selection=null;if(solo&&!within(solo,current())){solo=null;auto=true;thumbs()}}
        const b=current()
        $('#prev').disabled=i===0;$('#next').disabled=i===doc.boards.length-1
        $('#choose').selectedIndex=i
        $('#counter').textContent=(mode==='pdf'&&!doc.layers.length?'頁面 ':'畫板 ')+digits(i+1)+' / '+digits(doc.boards.length)
        $('#dimensions').textContent= Math.round(b.w)+' × '+Math.round(b.h)+(mode==='thumb'?' px':' pt')
        for(const btn of film.children)btn.classList.toggle('active',btn===b.canvas.parentElement)
        b.canvas.parentElement.scrollIntoView({block:'nearest',inline:'nearest'})
        tree.scrollTop=0;limit=300
        sync();flush()
    }
    function describe(o){
        if(o.type==='group'&&o.hint)return o.name+' · '+o.hint.replace(/\s+/g,' ').slice(0,55)
        return o.name
    }
    function matchBoard(o){
        if(within(o,current()))return idx
        return doc.boards.findIndex(b=>within(o,b))
    }
    function pick(o,reveal=false){
        if(!o){selection=null;sync();return}
        selection=o
        if(solo&&!ancestor(solo,o)&&!ancestor(o,solo)){solo=null;auto=true;thumbs()}
        if(reveal){
            tab='layer';$('#query').value=''
            for(let n=o.parent;n;n=n.parent)expanded.add(n.id)
        }
        const i=matchBoard(o)
        if(i>=0&&i!==idx)switchTo(i,true)
        else sync()
        if(reveal){
            if(!tree.querySelector('.selected')&&tree.querySelector('.more')){
                limit=Math.min(doc.nodes.length+1,30000);renderTree()
            }
            const el=tree.querySelector('.selected')
            if(el)el.scrollIntoView({block:'nearest'})
        }
        if(i<0&&o.box)notify('物件位於畫板範圍以外')
    }
    function toggle(o){
        if(solo){solo=null;auto=true}
        if(o.visible&&shown(o))o.visible=false
        else for(let n=o;n;n=n.parent)n.visible=true
        useNative()
        sync();thumbs()
    }
    function isolate(o){
        auto=true
        if(solo===o)solo=null
        else{solo=o;for(let n=o;n;n=n.parent)n.visible=true}
        useNative()
        pick(o);thumbs()
    }
    function reset(){
        auto=true
        solo=null;selection=null
        for(const o of doc.nodes)o.visible=o.original
        sync();thumbs()
    }
    function canDraw(){return !!doc.native && doc.root.children.some(n=>n.box)}
    function useNative(){
        if(mode==='pdf'&&canDraw()&&doc.aligned){
            mode='native';notify('已切換至原生圖層重組預覽')
        }
    }
    function renderTree(){
        const scroll=tree.scrollTop
        const q=$('#query').value.trim().toLowerCase(),local=$('#local').checked&&!q
        const colors={layer:doc.layers.length||doc.pdfLayers.length,text:doc.stories.length,image:doc.images.length}
        for(const t of $$('[data-tab]')){
            t.classList.toggle('on',tab===t.dataset.tab);t.querySelector('span').textContent=colors[t.dataset.tab]
        }
        $('#local').disabled=!!q
        $('#scope').textContent=q?'搜尋全部畫板':'目前畫板的物件'
        $('#reset').disabled=!solo&&!doc.nodes.some(o=>o.visible!==o.original)
        const allow=o=>!local||o.type==='layer'||within(o,current())||!o.box
        const fragment=document.createDocumentFragment()
        let count=0,more=false
        function row(o,depth){
            if(!allow(o))return
            if(count>=limit){more=true;return}
            const el=make('div','row '+o.type+(shown(o)?'':' dim')+(selection===o?' selected':''))
            el.tabIndex=0;el.setAttribute('role','treeitem');el.setAttribute('aria-selected',String(o===selection))
            el.style.paddingLeft=2+Math.min(8,depth)*13+'px'
            const kids=q?[]:o.children.filter(allow)
            const has=kids.length>0,ex=expanded.has(o.id)
            const expand=()=>{ex?expanded.delete(o.id):expanded.add(o.id);renderTree()}
            if(has){
                el.append(button(ex?'down':'right',ex?'收合':'展開',expand));el.setAttribute('aria-expanded',String(ex))
            }else if(!q&&tab==='layer')el.append(make('span','twisty'))
            const symbol=make('span','kind')
            if(o.type==='path'||o.type==='layer'){
                const color=make('span','color');color.style.background=o.color||o.fill||o.stroke||'#6d707f';symbol.append(color)
            }else symbol.append(icon(o.type==='pdf'?'layer':o.type))
            el.append(symbol,make('span','title',describe(o)))
            el.title=typeName[o.type]+' · '+o.name
            if(o.locked){const l=make('span','lock');l.title='原檔鎖定';l.append(icon('lock'));el.append(l)}
            if(q||(!local&&o.type!=='layer')){
                const k=matchBoard(o);if(o.box)el.append(make('span','count',k<0?'板外':'#'+digits(k+1)))
            }else if(has)el.append(make('span','count',kids.length))
            if(o.type!=='pdf'&&canToggle()){
                const eye=button(shown(o)?'eye':'off',(shown(o)?'隱藏':'顯示')+' · Option 點按以獨立檢視',e=>e.altKey?isolate(o):toggle(o))
                eye.className='eye';el.append(eye)
            }
            el.onclick=()=>{if(o===selection&&has)expand();else pick(o)}
            el.onkeydown=e=>{if(e.target===el&&e.key==='Enter')el.click()}
            fragment.append(el);count++
            if(has&&ex)for(let k=kids.length-1;k>=0&&!more;k--)row(kids[k],depth+1)
        }
        if(q){
            const found=tab==='text'?doc.stories:tab==='image'?doc.images:doc.layers.concat(doc.pdfLayers,doc.nodes.filter(o=>o.type!=='layer'&&(o.type!=='group'||o.children.length)))
            for(const o of found)if(o.name.toLowerCase().includes(q))row(o,0)
        }else if(tab==='layer'){
            for(const top of [...doc.root.children].reverse())row(top,0)
            if(!doc.layers.length)for(const lyr of doc.pdfLayers)row(lyr,0)
        }else{
            const all=tab==='text'?doc.stories:doc.images
            for(const o of [...all].sort((a,b)=>(b.box?.[3]||0)-(a.box?.[3]||0)))row(o,0)
        }
        if(more){const moreButton=button(null,'載入更多物件',()=>{limit+=400;renderTree()},true);moreButton.className='more';fragment.append(moreButton)}
        if(!count){
            let line=q?'找不到相符項目。':tab==='layer'?'未能取得圖層結構。':'這個範圍沒有可讀取的'+(tab==='image'?'影像':'文字')+'物件。'
            if(!q&&doc.native&&tab==='text'&&!doc.stories.length)line='檔內沒有可讀取的文字物件。已轉為輪廓的字可在圖層中以路徑查看。'
            if(!doc.native&&!q)line='只有'+(mode==='thumb'?'縮圖':'PDF 畫面')+'，未能取得 AI 原生'+(tab==='layer'?'圖層':tab==='image'?'影像':'文字')+'。'
            fragment.append(make('div','blank',line))
        }
        tree.replaceChildren(fragment);tree.scrollTop=scroll
    }
    function canToggle(){return canDraw()&&(mode==='native'||(mode==='pdf'&&doc.aligned))}
    function details(){
        const info=$('#details'),o=selection
        info.replaceChildren()
        if(!o){
            info.append(make('div','caption',modeTitle()+'　·　'+fileSize(doc.size)))
            if(doc.layers.length){
                info.append(make('strong','',doc.layers.length+' 個圖層　'+doc.boards.length+' 個畫板'))
                info.append(make('div','desc','點圖稿定位物件。⌥ 點眼睛可獨立檢視。'))
            }else info.append(make('div','desc',doc.pdfLayers.length?'以下為 PDF 顯示群組，未取得 AI 原生圖層。':'未取得原檔的圖層名稱。'))
            return
        }
        const b=o.box
        info.append(make('div','caption',(o.guide?'非印刷參考線':typeName[o.type])+(o.locked?'　·　原檔鎖定':'')+(b?'　·　'+Math.round(b[2]-b[0])+' × '+Math.round(b[3]-b[1])+' pt':'')))
        info.append(make('strong','',o.name))
        const desc=o.type==='image'?(o.high?'來自 Links 的高清圖':o.pixel?(o.linked?'檔內預覽':'內嵌影像')+'　'+o.pixel.width+' × '+o.pixel.height+' px':'找不到可顯示的影像'):o.type==='text'?o.fonts.join('、'):o.children.length?'全檔共 '+o.children.length+' 個直屬項目':o.fill||o.stroke
        if(desc)info.append(make('div','desc',desc))
        const actions=make('div','actions')
        if(canToggle()&&o.box){
            const f=button('focus',o===solo?'結束獨立檢視':'獨立檢視',()=>isolate(o),true)
            if(o===solo)f.classList.add('on')
            actions.append(f)
        }
        actions.append(button('copy',o.text?'複製文字':'複製名稱',async()=>{
            try{await copyText(o.text||o.name);notify('已複製')}
            catch{notify('請選取側欄文字手動複製。')}
        },true))
        info.append(actions)
    }
    function modeTitle(){return mode==='pdf'?'PDF 預覽':mode==='thumb'?'檔內縮圖':mode==='structure'?'僅圖層資料':'原生資料重組'}
    function sync(){
        $('#focusBar').hidden=!solo;$('#focusName').textContent=solo?.name||''
        $('#mode').textContent=modeTitle()+(doc.aligned?' ⇄':'')
        $('#mode').title=doc.aligned?'切換 PDF 與原生重組預覽':'查看檔案資料'
        const engine=$('#engine')
        engine.hidden=!doc.engine||mode!=='native'
        if(doc.raster){
            doc.raster.visibility(doc.nodes,solo?.id??-1)
            if(mode!=='native')doc.raster.hide()
        }else if(doc.engine){
            engine.dataset.ready='true'
            engine.textContent='JS · Canvas'
            engine.title='JavaScript 相容模式，查看檔案資料'
        }
        renderTree();details();invalidate()
    }
    function fileInfo(){
        if(!doc)return
        const el=$('#data');el.replaceChildren()
        function add(k,v){const row=make('p');row.append(make('span','',k),make('span','',v));el.append(row)}
        add('檔案',doc.name);add('大小',fileSize(doc.size));add('預覽',modeTitle())
        add('畫板或頁面',doc.boards.length)
        add('AI 圖層',doc.layers.length||'未取得')
        if(doc.pdfLayers.length)add('PDF 顯示群組',doc.pdfLayers.length)
        if(doc.native){
            if(doc.engine){
                add('圖稿引擎',doc.raster?'Rust · WebAssembly':'JavaScript 相容模式')
                if(doc.raster&&mode==='native')add('顯示方式',$('#engine').textContent.split(' · ').at(-1))
            }
            add('文字物件',doc.stories.length)
            add('影像物件',doc.images.length)
            add('已配對的連結影像',doc.images.filter(o=>o.high).length+' / '+doc.images.filter(o=>o.linked).length)
            const fonts=[...new Set(doc.stories.flatMap(t=>t.fonts))]
            if(fonts.length)add('原稿字體',fonts.join('\n'))
            if(doc.colorMode)add('原稿色彩模式',doc.colorMode)
            if(doc.printProfile&&doc.colorMode==='CMYK')add('向量色彩預覽',doc.printProfile)
            if(doc.packageFonts?.length)add('隨檔載入的字體',doc.packageFonts.join('\n'))
            const guides=doc.nodes.filter(o=>o.guide).length
            if(guides)add('參考線',guides+' 條，預設隱藏')
            el.append(make('div','note','原生預覽按可讀取的路徑及文字重組，字體、透明度、特效與原稿可能有差異。連結影像優先取用同一資料夾內 Links 的同名檔案。'))
        }
        for(const t of doc.warnings)el.append(make('div','note',t))
        $('#about').showModal()
    }
    function zoomTo(z,x=stage.clientWidth/2,y=stage.clientHeight/2){
        if(!doc)return
        const next=Math.min(Math.max(24,zoom),Math.max(.0001,z))
        dx=(dx-x+stage.clientWidth/2)*next/zoom+x-stage.clientWidth/2
        dy=(dy-y+stage.clientHeight/2)*next/zoom+y-stage.clientHeight/2
        zoom=next;auto=false;invalidate()
    }
    function commands(k){
        if(!doc)return
        if(k==='find'){ $('aside').hidden=false;$('#query').focus();$('#query').select() }
        if(k==='fit'){auto=true;invalidate()}
        if(k==='actual')zoomTo(1)
        if(k==='in')zoomTo(zoom*1.25)
        if(k==='out')zoomTo(zoom/1.25)
        if(k==='prev')switchTo(idx-1)
        if(k==='next')switchTo(idx+1)
        if(k==='panel')$('aside').hidden=!$('aside').hidden
    }
    const bindClick=(id,fn)=>$('#'+id).onclick=fn
    bindClick('dismiss',()=>$('#about').close())
    bindClick('info',fileInfo)
    bindClick('engine',fileInfo)
    bindClick('mode',()=>{
        if(!doc.aligned)return fileInfo()
        if(mode==='native'){mode='pdf';reset()}
        else{mode='native';sync();thumbs()}
    })
    for(const [action,k] of Object.entries({prev:'prev',next:'next',fit:'fit',minus:'out',plus:'in',percent:'actual',panel:'panel'}))bindClick(action,()=>commands(k))
    bindClick('stripButton',()=>{film.hidden=!film.hidden;$('#stripButton').classList.toggle('on',!film.hidden)})
    bindClick('reset',reset)
    bindClick('unfocus',()=>{solo=null;auto=true;sync();thumbs()})
    $('#choose').onchange=e=>switchTo(+e.target.value)
    $('#local').onchange=()=>{tree.scrollTop=0;limit=300;renderTree()}
    $('#query').oninput=()=>{tree.scrollTop=0;limit=300;renderTree()}
    for(const el of $$('[data-tab]'))el.onclick=()=>{tab=el.dataset.tab;tree.scrollTop=0;limit=300;renderTree()}
    const splitter=$('#splitter')
    splitter.onpointerdown=e=>splitter.setPointerCapture(e.pointerId)
    splitter.onpointermove=e=>{
        if(splitter.hasPointerCapture(e.pointerId))document.documentElement.style.setProperty('--side',Math.max(250,Math.min(innerWidth*.44,e.clientX))+'px')
    }
    new ResizeObserver(()=>invalidate()).observe(stage)
    function hit(px,py){
        const b=current(),x=(px-left())/zoom+b.x,y=b.y-(py-topY())/zoom
        if(x<b.x||y>b.y||x>b.x+b.w||y<b.y-b.h)return null
        let found=null
        ctx.save();ctx.resetTransform()
        function visit(o){
            const t=o.box
            if(!shown(o)||!t||x<t[0]-1||x>t[2]+1||y<t[1]-1||y>t[3]+1)return
            if(o.clip&&!ctx.isPointInPath(o.clip,x,y))return
            for(let i=o.children.length-1;i>=0&&!found;i--)visit(o.children[i])
            if(found)return
            if(o.type==='text')found=o
            else if(o.type==='image'){
                if(o.pixel?.mode.endsWith('A')){
                    const [a,b,c,d,u,v]=o.matrix,det=a*d-b*c
                    const {pixels,width,height}=o.pixel
                    const ix=Math.floor(width*(d*(x-u)-c*(y-v))/det)
                    const iy=Math.floor(height*(a*(y-v)-b*(x-u))/det)
                    if(!(pixels[o.pixel.stride*height+iy*width+ix]>20))return
                }
                found=o
            }
            else if(o.path){
                ctx.lineWidth=Math.max(4/zoom,o.width)
                if((o.fill&&ctx.isPointInPath(o.path,x,y,o.fillRule))||(o.stroke&&ctx.isPointInStroke(o.path,x,y)))found=o
            }
        }
        for(let i=doc.root.children.length-1;i>=0&&!found;i--)visit(doc.root.children[i])
        ctx.restore();return found
    }
    canvas.onpointerdown=e=>{
        if(!doc||e.button===2)return
        drag={x:e.clientX,y:e.clientY,dx,dy,moved:space||e.button===1}
        canvas.setPointerCapture(e.pointerId)
    }
    canvas.onpointermove=e=>{
        if(!drag)return
        const x=e.clientX-drag.x,y=e.clientY-drag.y
        if(Math.hypot(x,y)>3)drag.moved=true
        if(drag.moved){canvas.style.cursor='grabbing';auto=false;dx=drag.dx+x;dy=drag.dy+y;invalidate()}
    }
    let pickSerial=0
    canvas.onpointerup=e=>{
        if(drag&&!drag.moved&&canToggle()){
            if(doc.raster){
                const board=current(),d=doc,serial=++pickSerial
                const x=(e.offsetX-left())/zoom,y=(e.offsetY-topY())/zoom
                if(x<0||x>board.w||y<0||y>board.h)pick(null)
                else doc.raster.hit(idx,x,y).then(id=>{
                    if(serial===pickSerial&&doc===d&&current()===board&&id!=null)pick(doc.nodes[id]||null,true)
                })
            }else pick(hit(e.offsetX,e.offsetY),true)
        }
        drag=null;canvas.style.cursor=space?'grab':''
    }
    canvas.onpointercancel=()=>{drag=null}
    canvas.ondblclick=()=>commands('fit')
    canvas.onwheel=e=>{
        e.preventDefault()
        if(!e.deltaY)return
        zoomTo(zoom*Math.exp(-Math.min(160,Math.max(-160,e.deltaY))*(e.ctrlKey?.012:.004)),e.offsetX,e.offsetY)
    }
    let pinch=1
    canvas.addEventListener('gesturestart',e=>{e.preventDefault();pinch=zoom})
    canvas.addEventListener('gesturechange',e=>{e.preventDefault();zoomTo(pinch*e.scale)})
    document.onkeydown=e=>{
        if(!doc||$('#about').open)return
        if(e.key==='Escape'){
            if($('#query').value){$('#query').value='';renderTree()}
            else if(solo){solo=null;auto=true;sync();thumbs()}
            else pick(null)
            return
        }
        if(['INPUT','SELECT'].includes(e.target.tagName)||e.metaKey)return
        if(e.key==='ArrowLeft')commands('prev')
        if(e.key==='ArrowRight')commands('next')
        if(e.key===' ')space=true
        if(e.key==='+'||e.key==='=')commands('in')
        if(e.key==='-')commands('out')
        if(e.key==='0')commands('fit')
        if(e.key==='1')commands('actual')
    }
    document.onkeyup=e=>{if(e.key===' ')space=false}
    window.onblur=()=>{space=false;drag=null}
    async function links(d){
        const files=new Map()
        const linked=d.images.filter(i=>i.linked)
        // Load visible and preview-less assets first. Size each decode to the
        // placed extent rather than decoding every source at full resolution.
        const maxPixels=new Map()
        const placements=new Map()
        const inkLinks=new Set()
        const overprints=d.printTable?d.nodes.filter(o=>o.overprintK>0&&o.overprintK<1&&o.box):[]
        let inkChecks=250000
        for(const o of linked){
            if(!placements.has(o.name))placements.set(o.name,[])
            placements.get(o.name).push(o.id)
            const extent=o.box?Math.max(o.box[2]-o.box[0],o.box[3]-o.box[1]):600
            const cap=linked.length>16?Math.max(2048,Math.ceil(extent*1.1)):3200
            const size=Math.max(512,Math.min(3200,cap,Math.ceil(extent*2.6)))
            maxPixels.set(o.name,Math.max(size,maxPixels.get(o.name)||0))
            if(o.box&&/\.(?:psd|tiff?)$/i.test(o.name)){
                for(const path of overprints){
                    if(--inkChecks<0)break
                    const [l,b,r,t]=path.box
                    if(o.id<path.id&&l<o.box[2]&&r>o.box[0]&&b<o.box[3]&&t>o.box[1]){
                        inkLinks.add(o.name);break
                    }
                }
            }
        }
        const priority=o=>(within(o,current())?2:0)+(o.pixel?0:1)
        linked.sort((a,b)=>priority(b)-priority(a))
        let budget=95000000,inkBudget=22000000,updated=0
        for(const item of linked){
            if(doc!==d)return
            if(!item.linked||!item.name||item.name.length>255)continue
            const key=item.name
            if(!files.has(key)){
                const size=Math.min(maxPixels.get(key),Math.floor(Math.sqrt(budget)))
                if(size<128)continue
                let result
                try{result=await d.readLink(key,size,inkLinks.has(key)&&size*size<=inkBudget)}catch{}
                if(doc!==d)return
                const {img,ink}=result||{}
                if(img)budget-=(img.naturalWidth||img.width)*(img.naturalHeight||img.height)
                if(ink)inkBudget-=ink.width*ink.height
                if(img&&d.raster){
                    const ack=await d.raster.link(placements.get(key),img,ink)
                    if(!ack||doc!==d)return
                }
                files.set(key,result)
            }
            if(files.get(key)?.img){
                const {img,ink}=files.get(key)
                item.high=true
                if(!d.raster){
                    item.bitmap=img
                    if(ink)item.ink=ink
                }
                if(d.nodes.length<10000&&within(item,current())&&performance.now()-updated>460){
                    d.raster?.refresh()
                    invalidate()
                    updated=performance.now()
                }
            }
        }
        if(doc===d){
            if(d.raster){
                if(linked.some(o=>o.high))d.raster.refresh()
            }else if(inkLinks.size){
                prepareInkPaint(d,d.printTable)
                for(const item of linked)delete item.ink
            }
            flush();thumbs();details()
        }
    }
    async function load(meta,isCurrent){
        const d=meta.parsed??{boards:[],root:{children:[]},layers:[],stories:[],images:[],nodes:[],warnings:[]}
        const hasNative=d.root.children.some(n=>n.box)&&d.boards.length>0
        const pages=meta.pages||[]
        const aligned=!!(hasNative&&pages.length===d.boards.length&&pages.every(([w,h],i)=>Math.abs(d.boards[i].w-w)<2&&Math.abs(d.boards[i].h-h)<2))
        let display
        if(pages.length && (!hasNative||aligned)){
            display='pdf'
            if(!aligned)d.boards=pages.map(([w,h],n)=>({name:'頁面 '+(n+1),x:0,y:h,w,h}))
        }else if(hasNative)display='native'
        else if(meta.thumbnail){
            const img=await image(meta.thumbnail)
            display='thumb';d.boards=[{name:'檔案縮圖',x:0,y:img.height,w:img.width,h:img.height,img}]
            d.warnings.push('只有低解像度的檔內縮圖可供顯示。')
        }else if(d.layers.length){
            display='structure'
            if(!d.boards.length)d.boards=[{name:'未能重組圖稿',x:0,y:600,w:800,h:600}]
            d.warnings.push('只讀取到部分結構，沒有可重組的圖形。')
        }else throw Error('找不到可顯示的圖稿，這個 AI 版本可能尚未支援。')
        if(!d.boards.every(b=>Number.isFinite(b.w)&&Number.isFinite(b.h)&&b.w>0&&b.h>0))throw Error('無法讀取畫板尺寸。')
        d.boards.forEach((b,i)=>b.page=i)
        if(!isCurrent())return
        doc=Object.assign(d,{name:meta.name,size:meta.size,native:meta.native,aligned,renderPage:meta.renderPage,readLink:meta.readLink,
            pdfLayers:(meta.pdfLayers||[]).map((name,i)=>({type:'pdf',id:-i-1,children:[],name,visible:true}))})
        mode=display;tab='layer';idx=0;solo=selection=null;expanded=new Set()
        if(doc.layers.length===1){
            const layer=doc.layers[0]
            expanded.add(layer.id)
            const largest=layer.children.filter(o=>o.type==='group'&&within(o,current())).sort((a,b)=>b.children.length-a.children.length)[0]
            if(largest&&largest.children.length<120)expanded.add(largest.id)
        }
        $('#query').value='';$('#local').checked=true
        $('#filename').textContent=doc.name
        $('#filename').title=doc.name
        const engine=$('#engine')
        engine.dataset.parseMs=doc.parseMS?.toFixed(1)||''
        engine.dataset.engine=doc.engine||''
        delete engine.dataset.board
        delete engine.dataset.renderMs
        document.body.classList.add('opened')
        $('#home').hidden=true;$('main').hidden=false;$('aside').hidden=false
        // Prefer a selected overview when the original file also contains its individual panels.
        const overview=doc.boards.findIndex(b=>b.selected&&doc.boards.some(p=>p!==b&&p.w*p.h<b.w*b.h*.8&&p.x>=b.x&&p.x+p.w<=b.x+b.w&&p.y<=b.y&&p.y-p.h>=b.y-b.h))
        makeStrip();switchTo(Math.max(0,overview))
        const opened=doc
        files.displayed(opened)
        if(opened.warnings.length)notify(opened.warnings[0])
        await links(opened)
        return opened
    }
    function close(){
        doc=null;solo=selection=null;expanded.clear()
        observer.disconnect();film.replaceChildren();tree.replaceChildren()
        $('#details').replaceChildren();$('#choose').replaceChildren();$('#query').value=''
        $('#filename').textContent='';$('#filename').title=''
        $('main').hidden=true;$('#home').hidden=false;$('#message').hidden=true
        document.body.classList.remove('opened')
        canvas.width=canvas.height=0
    }
    const files=createFileController({load,close,command:commands,notify})
    files.setup()
}
start()

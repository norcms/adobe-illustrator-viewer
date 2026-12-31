'use strict'
// A black-only overprint replaces the black ink plate, leaving the underlying
// C, M and Y plates intact. RGB multiply would count the old black ink twice.
// Precompute a slice through the 17^4 CMYK-to-sRGB table at the new K value.
function blackSlice(table,k){
    const at=Math.min(15,Math.floor(k*16)),mix=k*16-at
    const lut=new Float32Array(17*17*17*3)
    for(let i=0;i<lut.length;i+=3){
        const offset=i*17+at*3
        for(let j=0;j<3;j++)lut[i+j]=table[offset+j]*(1-mix)+table[offset+j+3]*mix
    }
    return lut
}

function inkRGB(lut,c,m,y,out,pos){
    const i=Math.min(15,Math.floor(c)),j=Math.min(15,Math.floor(m)),k=Math.min(15,Math.floor(y))
    c-=i;m-=j;y-=k
    const origin=3*((i*17+j)*17+k)
    for(let channel=0;channel<3;channel++){
        const a=origin+channel,b=a+17*17*3
        const near=(lut[a]*(1-y)+lut[a+3]*y)*(1-m)+(lut[a+51]*(1-y)+lut[a+54]*y)*m
        const far=(lut[b]*(1-y)+lut[b+3]*y)*(1-m)+(lut[b+51]*(1-y)+lut[b+54]*y)*m
        out[pos+channel]=near*(1-c)+far*c
    }
    out[pos+3]=255
}

function prepareInkPaint(doc,printTable){
    if(!printTable||printTable.length!==17**4*3)return
    // Keep both texture memory and scene traversal bounded for detailed maps.
    let budget=4000000,checks=2000000,allocations=256
    const overlaps=(a,b)=>a[0]<b[2]&&a[1]<b[3]&&a[2]>b[0]&&a[3]>b[1]
    function extent(o){
        const box=o.box.slice()
        for(let p=o.parent;p;p=p.parent){
            if(p.blend||p.isolated||p.knockout||p.alpha<1)return null
            if(!p.clipBox)continue
            const r=p.clipBox
            box[0]=Math.max(box[0],r[0]);box[1]=Math.max(box[1],r[1])
            box[2]=Math.min(box[2],r[2]);box[3]=Math.min(box[3],r[3])
        }
        return box[2]>box[0]&&box[3]>box[1]&&box.every(Number.isFinite)?box:null
    }
    function sampler(o){
        const channel=o.linked?o.ink:o.pixel
        if(!channel||!o.matrix)return null
        const {width:w,height:h,pixels:p,mode}=channel
        if(!o.linked&&(o.blend!=='multiply'||!['cmykA','cmyk'].includes(mode)))return null
        if(o.linked&&(o.blend||o.alpha<1))return null
        if(!(w>0&&h>0&&p?.length>=w*h*(mode==='cmykA'?5:4)))return null
        const [a,b,c,d,x0,y0]=o.matrix,det=a*d-c*b
        if(!Number.isFinite(det)||Math.abs(det)<1e-10)return null
        return {p,opacity:o.alpha??1,alpha:mode==='cmykA'?w*h*4:0,
            index(x,y){
                const u=((x-x0)*d-(y-y0)*c)/det,v=((y-y0)*a-(x-x0)*b)/det
                if(!(u>=0&&u<1&&v>=0&&v<1))return -1
                return Math.floor(v*h)*w+Math.floor(u*w)
            }}
    }
    function prepare(o,n){
        const box=extent(o)
        if(!box)return
        const [left,bottom,right,top]=box
        const samples=[],sources=[]
        const clips=new Set(),ancestors=new Set()
        for(let p=o.parent;p;p=p.parent)ancestors.add(p)
        // Walk back to the nearest fully covering linked image. Only a stack of
        // normal groups and multiply rasters can be recomputed from raw plates.
        for(let i=n-1;i>=0;i--){
            if(--checks<0)return
            const item=doc.nodes[i]
            if(!item.box||!overlaps(box,item.box)||item.type==='layer'||item.type==='group')continue
            if(item.type==='path'&&!item.fill&&!item.stroke)continue
            if(item.type!=='image'||sources.length>8)return
            const sample=sampler(item),r=extent(item)
            if(!sample||!r)return
            for(let p=item.parent;p;p=p.parent)if(p.clip&&!ancestors.has(p))clips.add(p.clip)
            sources.unshift(item);samples.unshift(sample)
            if(item.linked){
                if(r[0]>left||r[1]>bottom||r[2]<right||r[3]<top)return
                break
            }
        }
        if(!sources[0]?.linked)return
        const w=right-left,h=top-bottom
        const ratio=Math.min(3,Math.sqrt(Math.min(1000000,budget)/(w*h)),4096/w,4096/h)
        const width=Math.max(1,Math.floor(w*ratio)),height=Math.max(1,Math.floor(h*ratio))
        if(!Number.isFinite(width+height)||width*height>budget)return
        budget-=width*height;allocations--
        const canvas=document.createElement('canvas')
        canvas.width=width;canvas.height=height
        const ctx=canvas.getContext('2d')
        if(!ctx)return
        // Clips common to the source and target are enforced by the renderer.
        // Other source clips must cover this entire texture, including holes.
        if(clips.size){
            ctx.save()
            ctx.setTransform(width/w,0,0,-height/h,-left*width/w,top*height/h)
            for(const clip of clips)ctx.clip(clip)
            ctx.resetTransform();ctx.fillRect(0,0,width,height);ctx.restore()
            const mask=ctx.getImageData(0,0,width,height).data
            for(let q=3;q<mask.length;q+=4)if(mask[q]<255)return
        }
        const texture=ctx.createImageData(width,height)
        const base=samples.shift(),lut=blackSlice(printTable,o.overprintK)
        for(let y=0;y<height;y++){
            const py=top-(y+.5)*h/height
            for(let x=0;x<width;x++){
                const px=left+(x+.5)*w/width,offset=base.index(px,py)*4
                if(offset<0)return
                let c=1-base.p[offset]/255,m=1-base.p[offset+1]/255,yellow=1-base.p[offset+2]/255
                for(const s of samples){
                    const i=s.index(px,py)
                    if(i<0)continue
                    const a=s.opacity*(s.alpha?s.p[s.alpha+i]/255:1)/255
                    c*=1-s.p[i*4]*a;m*=1-s.p[i*4+1]*a;yellow*=1-s.p[i*4+2]*a
                }
                inkRGB(lut,16*(1-c),16*(1-m),16*(1-yellow),texture.data,(y*width+x)*4)
            }
        }
        ctx.putImageData(texture,0,0)
        o.inkPaint={canvas,box,sources}
    }
    for(let n=0;n<doc.nodes.length;n++){
        const o=doc.nodes[n]
        if(o.overprintK==null)continue
        delete o.inkPaint
        if(budget>0&&checks>0&&allocations>0&&o.overprintK>0&&o.overprintK<1&&o.box&&!o.grad&&!(o.alpha<1))prepare(o,n)
    }
}

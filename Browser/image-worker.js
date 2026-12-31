'use strict'
importScripts('print-color.js')
// Decode only a selected linked file at a time. Rasterize to the requested
// preview size before transferring pixels to the UI.
const invalid=()=>{throw Error('未支援此連結影像格式。')}
const read=async(f,start,len)=>new DataView(await f.slice(start,start+len).arrayBuffer())
function dimensions(w,h,max){
    if(!w||!h||w>50000||h>50000||w*h>150000000)invalid()
    const ratio=Math.min(1,max/Math.max(w,h))
    return [Math.max(1,Math.round(w*ratio)),Math.max(1,Math.round(h*ratio))]
}
function packbits(src,row){
    let p=0,q=0
    while(q<row.length&&p<src.length){
        const code=src[p++]
        if(code<128){
            const n=code+1
            if(p+n>src.length)invalid()
            row.set(src.subarray(p,p+n),q);p+=n;q+=n
        }else if(code>128){
            const n=257-code
            if(p>=src.length)invalid()
            row.fill(src[p++],q,q+n);q+=n
        }
    }
    if(q!==row.length)invalid()
}
// Keep a preview-sized copy of native ink channels only for overprint requests.
// printToRGB mutates its input, and the alpha channel is applied separately.
async function convertPreview(result,reply){
    const {width,height,data}=result
    if(reply&&data.byteLength<=3200*3200*4){
        reply.ink={width,height,pixels:data.slice()}
    }
    await printToRGB(data)
}
async function psd(file,max,reply){
    const header=await read(file,0,30)
    if(header.getUint32(0)!==0x38425053||header.getUint16(4)!==1||header.getUint16(22)!==8)invalid()
    const channels=header.getUint16(12),h=header.getUint32(14),w=header.getUint32(18)
    const space=header.getUint16(24),cmyk=space===4
    const [width,height]=dimensions(w,h,max)
    if((space!==3&&!cmyk)||channels<space||channels>56)invalid()
    // The three variable-length sections precede the merged image. Seek
    // directly over resources and layer data instead of loading the PSD.
    let off=26
    for(let i=0;i<2;i++)off+=4+(await read(file,off,4)).getUint32(0)
    const layers=await read(file,off,10)
    const alpha=channels>space&&layers.getUint32(0)>=6&&layers.getInt16(8)<0
    off+=4+layers.getUint32(0)
    const codec=(await read(file,off,2)).getUint16(0)
    off+=2
    if(codec>1||file.size-off>400*1024*1024)invalid()
    const bytes=new Uint8Array(await file.slice(off).arrayBuffer())
    const table=new DataView(bytes.buffer)
    let at=codec?2*channels*h:0
    const scratch=new Uint8Array(w)
    const result=new ImageData(width,height),rgba=result.data
    const alphaPlane=alpha?new Uint8Array(width*height):null
    for(let channel=0;channel<space+Number(alpha);channel++){
        let oy=0
        for(let y=0;y<h;y++){
            const len=codec?table.getUint16(2*(h*channel+y)):w
            const start=at;at+=len
            if(at>bytes.length)invalid()
            if(oy>=height||Math.floor((oy+.5)*h/height)!==y)continue
            const row=bytes.subarray(start,at)
            if(codec)packbits(row,scratch)
            const samples=codec?scratch:row
            for(let x=0;x<width;x++){
                const p=oy*width+x,val=samples[Math.floor((x+.5)*w/width)]
                if(channel===space)alphaPlane[p]=val
                else rgba[4*p+channel]=val
            }
            oy++
        }
    }
    if(cmyk){
        // PSD stores the complement of each CMYK component.
        for(let j=0;j<rgba.length;j++)rgba[j]=255-rgba[j]
        await convertPreview(result,reply)
    }
    for(let j=0;j<rgba.length;j+=4){
        rgba[j+3]=alpha?alphaPlane[j/4]:255
    }
    return result
}
// TIFF LZW strips use MSB-first codes and early width changes.
function lzw(src,dst){
    const prev=new Uint16Array(4096),last=new Uint8Array(4096),stack=new Uint8Array(4097)
    let bit=0,next=258,bits=9,prior=-1,first=0,q=0
    while(bit+bits<=src.length*8&&q<dst.length){
        const byte=bit>>3
        const code=((src[byte]<<16|src[byte+1]<<8|src[byte+2])>>>(24-bits-(bit&7)))&((1<<bits)-1)
        bit+=bits
        if(code===257)break
        if(code===256){bits=9;next=258;prior=-1;continue}
        let n=code,len=0
        if(n>=next){
            if(n!==next||prior<0)invalid()
            stack[len++]=first;n=prior
        }
        while(n>=258){
            if(len>=4095)invalid()
            stack[len++]=last[n];n=prev[n]
        }
        first=n;dst[q++]=n
        while(len)dst[q++]=stack[--len]
        if(prior>=0&&next<4096){
            prev[next]=prior;last[next++]=first
            if(bits<12&&next===(1<<bits)-1)bits++
        }
        prior=code
    }
    if(q!==dst.length)invalid()
}
async function tiff(file,max,reply){
    if(file.size>256*1024*1024)invalid()
    const dv=new DataView(await file.arrayBuffer()),le=dv.getUint16(0)===0x4949
    const u16=p=>dv.getUint16(p,le),u32=p=>dv.getUint32(p,le)
    if(u16(2)!==42)invalid()
    const ifd=u32(4),tags=new Map()
    for(let i=0;i<u16(ifd);i++){
        const p=ifd+2+i*12,key=u16(p),type=u16(p+2),count=u32(p+4)
        if(![256,257,258,259,262,273,277,278,279,284,317,338].includes(key))continue
        if((type!==3&&type!==4)||count>65536)invalid()
        const step=type===3?2:4,pos=count*step<=4?p+8:u32(p+8)
        tags.set(key,Array.from({length:count},(_,n)=>(step===2?u16:u32)(pos+n*step)))
    }
    const tag=(k,d=0)=>tags.get(k)?.[0]??d
    const w=tag(256),h=tag(257),c=tag(277),rows=tag(278,h),codec=tag(259,1),cmyk=tag(262)===5
    const offsets=tags.get(273),lengths=tags.get(279)
    const [width,height]=dimensions(w,h,max)
    if(![2,5].includes(tag(262))||tag(284,1)!==1||!offsets||!lengths||!rows||tag(258)!==8||
        c<(cmyk?4:3)||c>8||Math.min(h,rows)*w*c>64000000||![1,5,32773].includes(codec))invalid()
    const result=new ImageData(width,height),rgba=result.data
    const alphas=c>(cmyk?4:3)&&[1,2].includes(tag(338))?new Uint8Array(width*height):null
    let prev=-1,block
    for(let y=0;y<height;y++){
        const sy=Math.floor((y+.5)*h/height),idx=Math.floor(sy/rows)
        if(idx!==prev){
            const src=new Uint8Array(dv.buffer,offsets[idx],lengths[idx])
            const count=Math.min(rows,h-idx*rows)
            block=new Uint8Array(count*w*c)
            if(codec===5)lzw(src,block)
            else if(codec===32773)packbits(src,block)
            else block.set(src)
            if(tag(317)===2){
                for(let j=0;j<count;j++)for(let q=j*w*c+c;q<(j+1)*w*c;q++)block[q]+=block[q-c]
            }
            prev=idx
        }
        for(let x=0;x<width;x++){
            const pos=((sy%rows)*w+Math.floor((x+.5)*w/width))*c,q=(y*width+x)*4
            for(let i=0;i<(cmyk?4:3);i++)rgba[q+i]=block[pos+i]
            if(alphas)alphas[q/4]=block[pos+(cmyk?4:3)]
        }
    }
    if(cmyk)await convertPreview(result,reply)
    for(let j=0;j<rgba.length;j+=4)rgba[j+3]=alphas?alphas[j/4]:255
    return result
}
function ascii85(a){
    const result=new Uint8Array(Math.min(a.length*2,100000000))
    let val=0,n=0,pos=0
    for(const b of a){
        if(b<=32)continue
        if(b===126){
            if(n===1)invalid()
            for(let k=n;k<5;k++)val=val*85+84
            for(let i=1;i<n;i++)result[pos++]=val>>>(32-i*8)
            return result.subarray(0,pos)
        }
        if(pos+4>result.length)invalid()
        if(b===122&&!n){pos+=4;continue}
        if(b<33||b>117)invalid()
        val=val*85+b-33
        if(++n===5){
            if(val>0xffffffff)invalid()
            for(let i=0;i<4;i++)result[pos++]=val>>>(24-8*i)
            val=n=0
        }
    }
    invalid()
}
async function eps(file,max){
    if(file.size>160*1024*1024)invalid()
    const input=new Uint8Array(await file.arrayBuffer())
    const header=new TextDecoder('latin1').decode(input.subarray(0,8000000))
    const marker=/%%BeginBinary:\s*\d+\s+beginimage\s+/.exec(header)
    if(!marker)invalid()
    const config=header.slice(Math.max(0,marker.index-800),marker.index)
    if(!config.includes('/ASCII85Decode')||!config.includes('/DCTDecode'))invalid()
    const bytes=ascii85(input.subarray(marker.index+marker[0].length))
    const {JpegImage}=await import('./lib/jpeg.mjs')
    const jpg=new JpegImage()
    jpg.parse(bytes)
    const [width,height]=dimensions(jpg.width,jpg.height,max)
    const normal=/\/Decode\s*\[0 1 0 1 0 1 0 1\]/.test(config)
    const data=jpg.getData({width,height,forceRGBA:jpg.numComponents!==4,isSourcePDF:normal})
    if(data.length!==width*height*4)invalid()
    if(jpg.numComponents===4)await printToRGB(data)
    return new ImageData(new Uint8ClampedArray(data.buffer,data.byteOffset,data.length),width,height)
}
async function render(file,size,reply){
    if(/\.psd$/i.test(file.name))return psd(file,size,reply)
    if(/\.tiff?$/i.test(file.name))return tiff(file,size,reply)
    if(/\.eps$/i.test(file.name))return eps(file,size)
    if(!/\.(?:png|webp|jpg|jpeg|avif|gif|heic)$/i.test(file.name))invalid()
    const img=await createImageBitmap(file)
    const [width,height]=dimensions(img.width,img.height,size)
    if(width===img.width&&height===img.height)return img
    try{return await createImageBitmap(img,{resizeWidth:width,resizeHeight:height,resizeQuality:'high'})}
    finally{img.close()}
}
onmessage=async e=>{
    const {file,size,keepInk,raw}=e.data
    try{
        const reply={}
        let img=await render(file,size,keepInk===true?reply:null)
        // Rust consumes straight RGBA. For PSD, TIFF and EPS this avoids a
        // lossy canvas premultiply/unpremultiply round trip and a GPU upload.
        if(raw&&!(img instanceof ImageData)){
            const {width,height}=img
            const surface=new OffscreenCanvas(width,height)
            const c=surface.getContext('2d',{willReadFrequently:true})
            c.drawImage(img,0,0);img.close()
            img=c.getImageData(0,0,width,height)
            surface.width=surface.height=0
        }else if(!raw&&img instanceof ImageData)img=await createImageBitmap(img)
        reply.img=raw?{width:img.width,height:img.height,data:img.data}:img
        const transfers=[raw?img.data.buffer:img]
        if(reply.ink)transfers.push(reply.ink.pixels.buffer)
        postMessage(reply,transfers)
    }catch{postMessage({unavailable:true})}
}

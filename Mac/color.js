'use strict'
// Four-dimensional multilinear interpolation, using a generic CMYK profile.
function makePrintConverter(bytes){
    const cache=new Map()
    if(bytes.length!==17**4*3)throw Error('色彩表不完整')
    return values=>{
        const v=values.map(n=>Math.max(0,Math.min(16,n*16)))
        if(v.every(x=>x===0))return [1,1,1]
        const key=v.join(',')
        if(cache.has(key))return cache.get(key)
        const start=v.map(x=>Math.min(15,Math.floor(x)))
        const rgb=[0,0,0]
        for(let i=0;i<16;i++){
            let factor=1,idx=0
            for(let d=0;d<4;d++){
                const hi=(i>>d)&1,t=v[d]-start[d]
                factor*=hi?t:1-t
                idx=idx*17+start[d]+hi
            }
            if(!factor)continue
            for(let j=0;j<3;j++)rgb[j]+=bytes[3*idx+j]*factor/255
        }
        if(cache.size<16000)cache.set(key,rgb)
        return rgb
    }
}

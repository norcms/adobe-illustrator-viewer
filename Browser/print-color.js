'use strict'
// Use the qcms WASM module and generic print profile bundled with our pinned
// PDF.js dependency. Only the bundled profile is passed to qcms. If WASM is
// unavailable, use a simple CMYK approximation. The fourth byte becomes alpha.
let printConverter
async function initConverter(){
    const [module,profile]=await Promise.all([
        WebAssembly.compileStreaming(fetch('lib/wasm/qcms_bg.wasm')),
        fetch('lib/iccs/CGATS001Compat-v2-micro.icc').then(r=>r.arrayBuffer())
    ])
    let wasm,dest,offset
    const imports={}
    for(const {name} of WebAssembly.Module.imports(module)){
        if(name.startsWith('__wbg_copyresult_'))imports[name]=(p,len)=>{
            const rgb=new Uint8Array(wasm.memory.buffer,p,len)
            for(let i=0;i<len;i+=3){
                dest[offset++]=rgb[i];dest[offset++]=rgb[i+1];dest[offset++]=rgb[i+2];dest[offset++]=255
            }
        }
        else if(name==='__wbindgen_init_externref_table')imports[name]=()=>{
            const t=wasm.__wbindgen_export_0,at=t.grow(4)
            t.set(0,undefined);[undefined,null,true,false].forEach((x,i)=>t.set(at+i,x))
        }
        else imports[name]=()=>{throw Error('未能進行色彩轉換')}
    }
    wasm=new WebAssembly.Instance(module,{wbg:imports}).exports
    wasm.__wbindgen_start()
    function copy(bytes){
        const ptr=wasm.__wbindgen_malloc(bytes.length,1)
        new Uint8Array(wasm.memory.buffer,ptr,bytes.length).set(bytes)
        return ptr
    }
    // qcms DataType.CMYK = 5, rendering intent Perceptual = 0.
    const transform=wasm.qcms_transformer_from_memory(copy(new Uint8Array(profile)),profile.byteLength,5,0)
    if(!transform)throw Error('未能載入 CMYK 設定檔')
    return data=>{
        dest=data
        try{
            for(let i=0;i<data.length;i+=262144){
                const src=data.subarray(i,i+262144)
                offset=i
                wasm.qcms_convert_array(transform,copy(src),src.length)
            }
        }finally{dest=null}
    }
}
async function printToRGB(bytes){
    printConverter??=initConverter().catch(()=>null)
    const convert=await printConverter
    if(convert)return convert(bytes)
    for(let j=0;j<bytes.length;j+=4){
        const k=1-bytes[j+3]/255
        for(let c=0;c<3;c++)bytes[j+c]=(255-bytes[j+c])*k
        bytes[j+3]=255
    }
}

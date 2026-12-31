// Synthetic CMYK image stack. No linked documents or application required.
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm')
const document={
    createElement(tag){
        assert.equal(tag,'canvas')
        const canvas={}
        canvas.getContext=()=>({
            createImageData(w,h){return {data:new Uint8ClampedArray(4*w*h)}},
            putImageData(image){canvas.rgba=image.data},
            save(){},restore(){},setTransform(){},resetTransform(){},fillRect(){},clip(){},
            // Only used by the incomplete source-clip fixture.
            getImageData(){return {data:new Uint8ClampedArray(4)}}
        })
        return canvas
    }
}
const prepare=vm.compileFunction(fs.readFileSync(__dirname+'/../Browser/overprint.js','utf8')+
    '\nreturn prepareInkPaint',['document'])(document)
// Simple subtractive profile. The original K bytes must not affect the output.
const table=new Uint8Array(17**4*3)
for(let i=0;i<17**4;i++){
    const white=1-(i%17)/16
    for(let j=0;j<3;j++)table[3*i+j]=Math.round(255*white*(1-Math.floor(i/17**(3-j))%17/16))
}
const box=[0,0,2,2],matrix=[2,0,0,-2,0,2]
const ink={width:2,height:2,pixels:Uint8Array.from([
    0,0,0,80, 0,0,0,250,
    255,0,0,255, 0,255,0,0
])}
const base={type:'image',linked:true,ink,box,matrix}
const shade={type:'image',linked:false,blend:'multiply',alpha:.5,box,matrix,
    pixel:{width:1,height:1,mode:'cmykA',pixels:Uint8Array.from([0,0,255,255,128])}}
const target={type:'path',box,overprintK:.5,blend:'multiply'}
const doc={nodes:[base,shade,target]}
prepare(doc,table)
const {canvas,sources}=target.inkPaint
assert.deepEqual(sources,[base,shade])
const sample=(x,y)=>Array.from(canvas.rgba.slice((canvas.width*y+x)*4,(canvas.width*y+x)*4+4))
assert.deepEqual(sample(0,0),[128,128,96,255])
assert.deepEqual(sample(canvas.width-1,0),sample(0,0))
assert.deepEqual(sample(0,canvas.height-1),[0,128,96,255])
assert.deepEqual(sample(canvas.width-1,canvas.height-1),[128,0,96,255])
const parent={clip:{},clipBox:[0,0,1,2]}
prepare({nodes:[{...base,parent},{...shade,parent},Object.assign(target,{parent})]},table)
assert.deepEqual(target.inkPaint.box,parent.clipBox)
delete target.parent
for(const stack of [
    [base,{type:'path',fill:'#fff',box}],
    [base,{...shade,blend:'screen'}],
    [{...base,matrix:[0,0,0,0,0,0]}],
    [{...base,ink:null}],
    [{...base,parent:{clip:{},clipBox:box}}],
    [{...base,parent:{alpha:.2}}],
    [shade],
    []
]){
    prepare({nodes:[...stack,target]},table)
    assert.equal(target.inkPaint,undefined)
}
console.log('OK  K-only plate replacement, CMY multiply with alpha, orientation and clipping fallbacks')

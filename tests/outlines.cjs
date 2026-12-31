// Opaque repeated silhouettes are drawn once but remain individually accessible.
const assert=require('node:assert/strict')
const {readFileSync}=require('node:fs')
const {compileFunction}=require('node:vm')
const read=f=>readFileSync(__dirname+'/../Browser/'+f,'utf8')
const parse=compileFunction(read('parse.js')+'\nreturn parseArtwork')()
class Outline{moveTo(){}lineTo(){}closePath(){}}
const square=['*u','10 10 m','18 10 L','18 18 L','10 18 L','f','*U']
const triangle=['*u','10 10 m','18 10 L','18 18 L','f','*U']
const layer=['%AI5_BeginLayer','1 1 1 1 0 0 1 0 81 137 255 0 50 0 Lb','(Demo) Ln']
const source=[
    '%!PS-Adobe-3.0','%%BoundingBox: 0 0 60 60',...layer,
    'u','0.5 g',...square,'0 g',...square,...square,...triangle,'U',
    '4 As','0 0.25 0 0 0 Xy',...square,'LB','%AI5_EndLayer--',...layer,'0 1 0 0 0 Xy',
    ...square,'LB','%AI5_EndLayer--','%%EOF'
].join('\r')
const d=parse(new TextEncoder().encode(source).buffer,Outline)
const [run,translucent]=d.layers[0].children
const [under,middle,top,distinct]=run.children
assert.equal(run.fineRun,true)
assert.equal(under.coveredBy,middle.id)
assert.equal(middle.coveredBy,top.id)
assert.equal(top.coveredBy,undefined)
assert.equal(distinct.coveredBy,undefined)
assert.equal(translucent.coveredBy,undefined)
assert.equal(under.visible,true)
assert.equal(middle.visible,true)
assert.equal(top.visible,true)
assert.equal(d.layers[1].children[0].coveredBy,undefined)

const js=read('ui.js')
const resolve=compileFunction(js.slice(js.indexOf('function resolveCoverage('),js.indexOf('function start('))+'\nreturn resolveCoverage')()
const target=new Uint8ClampedArray(8)
resolve(Uint8ClampedArray.from([
    255,0,0,255, 255,0,0,0, 0,0,255,0, 255,255,255,0,
    0,0,255,255, 0,0,0,0, 0,0,255,255, 255,255,255,0
]),target,2,1,2)
assert.deepEqual([...target],[128,0,128,128,0,0,255,64])
console.log('OK  outlined paths, transparent exceptions, separate layers and alpha-weighted filtering')

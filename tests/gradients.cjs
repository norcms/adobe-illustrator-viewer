// Synthetic Illustrator gradient strokes and fills. No browser or project artwork needed.
const {readFileSync}=require('node:fs')
const {compileFunction}=require('node:vm')
const assert=require('node:assert/strict')
const source=name=>readFileSync(__dirname+'/../Browser/'+name,'utf8')
const parse=compileFunction(source('parse.js')+'\nreturn parseArtwork')()
class Path {moveTo(){} lineTo(){} closePath(){}}
const fixture=[
  '%!PS-Adobe-3.0','%%BoundingBox: 0 0 100 100','%AI9_ColorModel: 2',
  '%AI5_BeginGradient: (Test ink)',
  '%_0 0 0 1 (Ink) 0 0 5 1 6 50 100 Bs',
  '%_0 0 0 0 (Paper) 0 0 5 1 6 75 50 Bs',
  '%_0 0 0 1 (Ink) 0 0 5 1 6 25 0 Bs',
  '%AI5_EndGradient',
  '%AI5_BeginGradient: (Plain fill)','%_1 0 0 6 50 100 Bs','%_0 0 1 6 50 0 Bs','%AI5_EndGradient',
  '%AI5_BeginLayer','1 1 1 1 0 0 1 2 130 120 230 0 50 0 Lb','(Table) Ln',
  '1 G','0.5 g','2 w','10 90 m','90 90 L','1 Bb','1 (Test ink) 0 0 0 1 Bg','80 0 0 -4 10 92 Xm','S','1 BB',
  '0.5 w','90 86 m','10 86 L','1 Bb','1 (Test ink) 0 0 0 1 Bg','-80 0 0 -4 90 88 Xm','S','1 BB',
  '10 60 m','90 60 L','90 70 L','1 Bb','1 (Test ink) 0 0 0 1 Bg','80 0 0 -4 10 66 Xm','b','1 BB',
  '10 40 m','90 40 L','90 50 L','Bb','1 (Plain fill) 0 0 0 1 Bg','80 0 0 -4 10 46 Xm','b','0 BB',
  '10 20 m','90 20 L','S','LB','%AI5_EndLayer--','%%EOF'
]
const bytes=new TextEncoder().encode(fixture.join('\r')).buffer
const doc=parse(bytes,Path)
const [top,thin,outline,filled,plain]=doc.layers[0].children
assert.deepEqual(top.strokeGrad.start,[10,92,90,92])
assert.deepEqual(thin.strokeGrad.start,[90,88,10,88])
assert.equal(top.fill,null)
assert.equal(top.width,2)
assert.equal(thin.width,.5)
assert.equal(outline.grad,null)
assert.equal(outline.fill,'#808080')
assert.equal(filled.strokeGrad,undefined)
assert.deepEqual(filled.grad.stops,[[0,'#000000ff'],[1,'#ffffff00']])
assert.equal(plain.strokeGrad,undefined)
assert.equal(plain.stroke,'#ffffff')
const stops=new Map(top.strokeGrad.stops)
assert.equal(stops.get(.125),'#808080ff')
assert.equal(stops.get(.5),'#ffffffff')
assert.equal(stops.get(.875),'#808080ff')
// A nonlinear destination transform should operate on interpolated inks.
const transform=([c,m,y,k])=>[1-k*k,1-k,1-k]
const profiled=parse(bytes,Path,{printColor:transform})
assert.equal(new Map(profiled.layers[0].children[0].strokeGrad.stops).get(.125),'#bf8080ff')

// Execute the actual painting code on a minimal Canvas2D recorder.
const ui=source('ui.js')
const helpers=ui.slice(ui.indexOf('function gradientPaint('),ui.indexOf('function start('))
const renderer=ui.slice(ui.indexOf('function renderNative('),ui.indexOf('function render(c,'))
const render=compileFunction(helpers+renderer+'\nreturn renderNative',['doc','within','solo'])(doc,()=>true,null)
const strokes=[],fills=[]
render({
  save(){},restore(){},setLineDash(){},
  createLinearGradient(...start){return {start,stops:[],addColorStop(...stop){this.stops.push(stop)}}},
  fill(){fills.push(this.fillStyle)},
  stroke(){strokes.push(this.strokeStyle)}
},doc.boards[0])
assert.deepEqual(strokes[0].stops,top.strokeGrad.stops)
assert.deepEqual(strokes[1].start,thin.strokeGrad.start)
assert.deepEqual(strokes[2].stops,outline.strokeGrad.stops)
assert.equal(strokes[3],'#ffffff')
assert.equal(strokes[4],'#ffffff')
assert.equal(fills[0],'#808080')
assert.deepEqual(fills[1].stops,filled.grad.stops)
console.log('OK  gradient stroke/fill routing, direction, opacity, asymmetric midpoints and CMYK conversion')

// Node.js 24. The parser only uses the path sink, so these tests need no GUI.
const fs=require('node:fs'),assert=require('node:assert/strict')
globalThis.Path2D=class {
  moveTo(x,y){ assert(Number.isFinite(x+y)) }
  lineTo(x,y){ assert(Number.isFinite(x+y)) }
  bezierCurveTo(...args){ assert(args.length===6&&args.every(Number.isFinite)) }
  closePath(){}
}
const vm=require('node:vm')
// Load the same classic script used by importScripts in the browser worker.
const source=fs.readFileSync(__dirname+'/../Browser/parse.js','utf8')
const parse=vm.compileFunction(source+'\nreturn parseArtwork',[],{filename:'parse.js'})()
const read=file=>parse(Uint8Array.from(fs.readFileSync(file)).buffer)
const doc=read(__dirname+'/multilayer.ai')
assert.deepEqual(doc.layers.map(n=>n.name),['底色','Shapes','Orange (front)','Hidden layer'])
assert.equal(doc.layers[3].visible,false)
assert.equal(doc.layers[0].locked,true)
assert.equal(doc.layers[2].parent,doc.layers[1])
assert.equal(doc.layers[2].children[0].children.length,2)
assert.equal(doc.boards.length,1)
assert.equal(doc.boards[0].w,480)
assert.equal(doc.boards[0].h,300)
assert.equal(doc.layers[0].children[0].fill,'#262e52')
assert.equal(parse(new ArrayBuffer(0)).nodes.length,0)
console.log('OK  layer hierarchy, Unicode and escaped names, clipping bounds, color, lock and visibility flags')
if (process.argv[2]) {
  const data=read(process.argv[2])
  assert.equal(data.boards.length,9)
  assert.equal(data.stories.length,247)
  assert.equal(data.stories.filter(t=>t.placed).length,247)
  assert.equal(data.images.length,13)
  assert.equal(data.images.filter(o=>o.linked).length,6)
  assert.equal(data.layers.length,1)
  assert.equal(data.layers[0].name,'Layer 1')
  assert(data.stories.some(t=>/\p{Script=Han}/u.test(t.text)))
  assert(data.stories.some(t=>/[A-Z]{2,} [A-Z]{2,}/.test(t.text)))
  assert.equal(data.stories.filter(t=>!t.glyphs.length).length,0)
  assert.equal(data.images.filter(o=>o.pixel?.mode==='rgbA').length,7)
  console.log('OK  native artboards, text, layer, links, masks and glyphs')
}

// Synthetic artwork, with reversed key order and a selected spread. Guide
// geometry must never leak into the following filled path or clip.
const fixture=[
 '%!PS-Adobe-3.0','%%BoundingBox: -10 -10 610 310',
 '%_/Dictionary :','%_0 300 /RealPointRelToROrigin','%_ (PositionPoint1) ,',
 '%_(Panel) /UnicodeString (Name) ,','%_200 0 /RealPointRelToROrigin','%_ (PositionPoint2) ,','%_; ,',
 '%_/Dictionary :','%_1 /Bool (IsArtboardSelected) ,','%_600 0 /RealPointRelToROrigin',
 '%_ (PositionPoint2) ,','%_0 300 /RealPointRelToROrigin','%_ (PositionPoint1) ,',
 '%_(Spread) /UnicodeString (Name) ,','%_; ,',
 '%%EndSetup','%AI5_BeginLayer','1 1 1 1 0 0 1 2 120 120 120 0 50 0 Lb','(Art) Ln',
 '0 0 m','600 0 L','600 300 L','0 300 L','0 0 L','(s) *',
 '-8000 120 m','8000 120 L','(N) *','0 0.5 1 0 (Orange) 0 0 Xk',
 '24 26 m','70 26 L','70 93 L','f',
 'q','%AI5_BeginPlace','%%FileType: 0','[1 0 0 1 5 6] 0 0 100 70 4 4 0','(/links/picture.eps)','%AI5_EndPlace',
 '0 0 1 0 k','10 10 m','50 10 L','50 50 L','h','W','f','Q',
 '1 0.5 0 0 1 Xy','%AI5_BeginRaster','() 1 XG','/DeviceCMYK XN','[ 1 0 0 1 40 30 ] 2 1 0 Xh',
 '%%BeginData: 11','XI\n'+String.fromCharCode(0,0,0,0, 0,0,0,255, 42,128)+'%%EndData','%AI5_EndRaster',
 'LB','%AI5_EndLayer--','%%EOF'
].join('\r')
const art=parse(Uint8Array.from(Buffer.from(fixture,'latin1')).buffer)
assert.deepEqual(art.boards.map(b=>[b.name,b.w,b.selected]),[['Panel',200,false],['Spread',600,true]])
const [first,group,raster]=art.layers[0].children
assert.deepEqual(first.box,[24,26,70,93])
assert.equal(first.fill,'#ff8000')
assert.deepEqual(group.box,[10,10,50,50])
assert.deepEqual(group.children.map(o=>o.type),['path','image'])
assert.deepEqual(group.children[1].matrix.map(x=>x||0),[100,0,0,-70,5,76])
assert.equal(raster.pixel.mode,'cmykA')
assert.equal(raster.alpha,.5)
assert.deepEqual(raster.box,[40,29,42,30])
assert.deepEqual([...raster.pixel.pixels.slice(-2)],[42,128])
console.log('OK  unordered artboard fields, non-printing guides, CMYK masks, clip fills and EPS orientation')

if(process.argv[3]){
  const large=read(process.argv[3])
  assert.equal(large.boards.length,12)
  assert.equal(large.boards.filter(b=>b.selected)[0].name,'Artboard 18')
  assert.equal(large.layers.length,9)
  assert.equal(large.stories.length,0)
  assert.deepEqual(large.warnings,[])
  assert.equal(large.images.filter(o=>o.linked).length,39)
  assert.equal(large.images.filter(o=>o.pixel?.mode==='cmykA').length,98)
  assert.equal(large.images.filter(o=>o.name.toLowerCase().endsWith('.eps')).length,5)
  assert(large.nodes.every(n=>![n.fill,n.stroke].some(c=>c&&c.includes('NaN'))))
  for(const board of large.boards){
    assert(large.nodes.some(n=>n.type==='path'&&n.box&&n.box[0]>board.x&&n.box[2]<board.x+board.w&&n.box[1]>board.y-board.h&&n.box[3]<board.y))
  }
  console.log('OK  12 boards, 9 layers, 39 placements, 98 alpha rasters and outlined artwork')
}

// Treat guides as optional, nonprinting layer items. The DSC plate list is
// the same in RGB and CMYK documents, so prefer the AI color model marker.
const modelTest=[
 '%!PS-Adobe-3.0','%%BoundingBox: 0 0 200 200',
 '%%DocumentProcessColors: Cyan Magenta Yellow Black','%AI9_ColorModel: 2',
 '%AI5_BeginLayer','1 1 1 1 0 0 1 0 90 120 240 0 50 0 Lb','(Test) Ln',
 '0 90 m','200 90 L','(N) *','8 10 m','60 50 L','N',
 '1 O','0 0 0 0 k','20 30 m','80 30 L','55 100 L','f',
 '%AI5_BeginPlace','%%FileType: 0','[1 0 0 1 0 0] 0 0 50 50 4 4 0','(photo.eps)','%AI5_EndPlace',
 '0 0.3 0 0 0 Xy','LB','%AI5_EndLayer--','%%EOF'
].join('\r')
const profile=v=>[1-v[0],1-v[1],1-v[2]]
const inspecting=parse(new TextEncoder().encode(modelTest).buffer,Path2D,{includeGuides:true,printColor:profile})
assert.equal(inspecting.colorMode,'CMYK')
const [guide,unpainted,knockout,photo]=inspecting.layers[0].children
assert(guide.guide&&!guide.visible&&!guide.original)
assert(unpainted.unpainted&&!unpainted.visible)
assert.equal(knockout.fill,null)
assert.equal(photo.alpha,.3)
const rgbTest=parse(new TextEncoder().encode(modelTest.replace('ColorModel: 2','ColorModel: 1')).buffer,Path2D,{printColor:profile})
assert.equal(rgbTest.colorMode,'RGB')
assert.equal(rgbTest.layers[0].children[0].fill,'#ffffff')
console.log('OK  optional guides, unpainted paths, post-placement opacity and document color model')

// Exercise the format's transparency state without any project artwork.
const tile=['4 As','0 0 m','20 0 L','20 20 L','0 20 L','f']
const testStyle=[
  '%!PS-Adobe-3.0','%%BoundingBox: 0 0 20 20','%AI9_ColorModel: 1',
  '%AI5_BeginLayer','1 1 1 1 0 0 1 2 130 120 230 0 50 0 Lb','(Blends) Ln',
  'u','1 1 0 0 0 Xy',...tile,'U','9 () XW','0 Ae','(Adobe Path Blends) 1 0 9 XP',
  '1 0.7 0 1 0 Xy','0 0 Xd','6 () XW',
  'u','0 1 0 0 0 Xy',...tile,'3 1 0 0 0 Xy',...tile,
  'u','0 0.25 0 0 0 Xy',...tile,'0 1 0 0 0 Xy',...tile,'U',
  '9 () XW','0 Ae','(Adobe Path Blends) 1 0 6 XP','1 0.35 0 1 0 Xy','0 0 Xd','6 () XW',
  '8 As','4 1 0 0 0 Xy',...tile,...tile,'2 1 0 0 0 Xy',...tile,
  'U','4 As','0 0.85 0 0 0 Xy',...tile,'0 1 0 0 0 Xy',...tile,'LB','%AI5_EndLayer--','%%EOF'
].join('\n')
const [shadow,marker,other,plain]=parse(new TextEncoder().encode(testStyle).buffer).layers[0].children
assert.equal(shadow.blend,'multiply')
assert.equal(shadow.alpha,.7)
assert.equal(shadow.children[0].alpha,1)
assert.equal(marker.alpha,undefined)
assert.deepEqual(marker.children.map(c=>c.blend),[undefined,'overlay','multiply','soft-light','soft-light','screen'])
const shading=marker.children[2]
assert.equal(shading.knockout,true)
assert.equal(shading.alpha,.35)
assert.deepEqual(shading.children.map(o=>o.alpha),[.25,1])
assert.equal(other.alpha,.85)
assert.equal(plain.blend,undefined)
console.log('OK  post-group transparency, knockout, blend inheritance and reset')

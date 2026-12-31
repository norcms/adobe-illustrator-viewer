'use strict';
function parseArtwork(input, Path=Path2D, {includeGuides=false,printColor=null}={}) {
    // Keep one character per byte. TextDecoder('latin1') performs Windows-1252
    // substitutions, which would corrupt raster data and the text engine stream.
    function binary(a) {
        const parts=[]
        for (let i=0;i<a.length;i+=16384) parts.push(String.fromCharCode(...a.subarray(i,i+16384)))
        return parts.join('')
    }
    const raw=binary(new Uint8Array(input))
    const utf16=new TextDecoder('utf-16be'),utf8=new TextDecoder('utf-8',{fatal:true})
    function string(s){
        const a=Uint8Array.from(s,c=>c.charCodeAt(0))
        if(a[0]===254 && a[1]===255)return utf16.decode(a)
        try{return utf8.decode(a)}catch{return new TextDecoder('macintosh').decode(a)}
    }
    const label=s=>string(s.replace(/\\([0-7]{1,3}|[\\()])/g,(_,c)=>c.match(/^\d/)?String.fromCharCode(parseInt(c,8)):c))
    function unpack85(encoded){
        const a=new Uint8Array(Math.min(encoded.length*4,64000000))
        let n=0,value=0,j=0
        function emit(count){
            if(n+count>a.length)throw Error('文字資料過大')
            for(let b=0;b<count;b++)a[n++]=value>>>(24-b*8)
            j=value=0
        }
        for(const line of encoded.split(/\r\n?|\n/)){
            for(let k=line.startsWith('%')?1:0;k<line.length;k++){
                const c=line.charCodeAt(k)
                if(c<=32)continue
                if(c===122 && !j){emit(4);continue}
                if(c<33||c>117)throw Error('ASCII85')
                value=value*85+c-33
                if(++j===5)emit(4)
            }
        }
        if(j>1){
            for(let i=j;i<5;i++)value=value*85+84
            emit(j-1)
        }
        return binary(a.subarray(0,n))
    }
    function engine(data) {
        // Read the ATE dictionary as data. Never evaluate document commands.
        const tokens=/\((?:\\[\s\S]|[^)\\])*\)|<<|>>|\[|\]|[^ ()\[\]<>\r\n\t]+/g
        let left=4000000
        function read(){
            if(--left<0)throw Error('文字資料過大')
            return tokens.exec(data)?.[0]
        }
        function parse(t,depth){
            if(!t||depth>90)throw Error('不支援的文字格式')
            if(t==='<<'){
                const dict=Object.create(null)
                for(let k=read();k!=='>>';k=read()){
                    if(!k?.startsWith('/'))throw Error('Invalid key')
                    dict[k.slice(1)]=parse(read(),depth+1)
                }
                return dict
            }
            if(t==='['){
                const a=[]
                for(let k=read();k!==']';k=read())a.push(parse(k,depth+1))
                return a
            }
            if(t.startsWith('('))return string(t.slice(1,-1).replace(/\\([\\()])/g,'$1'))
            if(t.startsWith('/'))return t
            return t==='true'?true:t==='false'?false:Number(t)
        }
        const root=Object.create(null)
        let key
        while((key=read()))root[key.slice(1)]=parse(read(),0)
        return root
    }
    const warnings=[],boards=[],stories=[],nodes=[],layers=[],images=[],paints=new Map()
    const rgb=a=>'#'+a.map(x=>Math.min(255,Math.max(0,Math.round(x*255))).toString(16).padStart(2,'0')).join('')
    function record(type,name){
        if(nodes.length>=250000)throw Error('物件數量過多，無法全部列出。')
        const obj={id:nodes.length,type,name,children:[],visible:true,original:true,parent:null,box:null}
        nodes.push(obj)
        return obj
    }
    function point(obj,x,y){
        if(!Number.isFinite(x)||!Number.isFinite(y))return
        if(!obj.box)obj.box=[x,y,x,y]
        else{
            const b=obj.box
            b[0]=Math.min(b[0],x);b[1]=Math.min(b[1],y)
            b[2]=Math.max(b[2],x);b[3]=Math.max(b[3],y)
        }
    }
    function board(x,y,w,h,name,selected=false){
        if(w>0&&h>0&&[x,y,w,h].every(Number.isFinite)&&boards.length<1000)
            boards.push({x,y,w,h,selected,name:name||'畫板 '+(boards.length+1)})
    }
    const firstLayer=raw.search(/%AI\d+_BeginLayer/)
    const header=raw.substring(0,firstLayer===-1?Math.min(raw.length,24000000):firstLayer)
    // The DSC plate list can name CMYK inks even in an RGB document.
    const model=/%AI9_ColorModel:\s*(\d+)/.exec(header)?.[1]
    const colorMode=model==='2'?'CMYK':model==='1'?'RGB':null
    if(colorMode==='RGB')printColor=null
    const bounds=/%%(?:HiRes)?BoundingBox:\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/g
    let fallback
    for(const m of header.matchAll(bounds))fallback=m.slice(1).map(Number)
    // Different Illustrator versions serialize the same dictionary in different orders.
    // Keep both corners and the label inside the same record, even on adjacent sheets.
    for(const block of header.split(/%_\/Dictionary\s*:/)){
        if(!block.includes('(PositionPoint1)'))continue
        const corners={}
        for(const pt of block.matchAll(/%_\s*([-\d.]+)\s+([-\d.]+)\s+\/RealPoint(?:RelToROrigin)?\s*%_\s*\(PositionPoint([12])\)/g)){
            corners[pt[3]]=[+pt[1],+pt[2]]
        }
        if(!corners[1]||!corners[2])continue
        const [l,t]=corners[1],[r,b]=corners[2]
        const name=/%_\((.*?)\) \/(?:UnicodeString|String) \(Name\)/.exec(block)
        board(l,t,r-l,t-b,name?label(name[1]):'',/%_1 \/Bool \(IsArtboardSelected\)/.test(block))
    }
    const processColor=([c,m,y,k],tint=0)=>printColor
        ?rgb(printColor([c,m,y,k].map(n=>n*(1-tint))))
        :rgb([c,m,y].map(n=>(1-n*(1-tint))*(1-k*(1-tint))))
    function gradientStops(source){
        // AI writes the stops in reverse order. A midpoint belongs to the
        // interval starting at that stop, as a percentage of its length.
        const ordered=source.sort((a,b)=>a.position-b.position)
        const stops=[]
        function add(position,channels,alpha){
            const color=channels.length===4?processColor(channels):rgb(channels)
            stops.push([position,color+Math.round(alpha*255).toString(16).padStart(2,'0')])
        }
        for(let i=0;i<ordered.length;i++){
            const a=ordered[i],b=ordered[i+1]
            add(a.position,a.channels,a.alpha)
            if(!b||b.position===a.position||a.channels.length!==b.channels.length)continue
            const m=a.midpoint
            // Canvas interpolates RGB linearly. Approximate the midpoint
            // curve and, for print colors, convert after mixing the inks.
            if(m===.5&&a.channels.length===3)continue
            const power=Math.log(.5)/Math.log(Math.max(m,1-m))
            for(let j=1;j<24;j++){
                const t=j/24
                const ratio=m<.5?1-(1-t)**power:t**power
                const channels=a.channels.map((v,k)=>v+(b.channels[k]-v)*ratio)
                add(a.position+(b.position-a.position)*t,channels,a.alpha+(b.alpha-a.alpha)*ratio)
            }
        }
        return stops
    }
    for(const g of header.matchAll(/%AI\d+_BeginGradient: ?\((.+?)\)([\s\S]*?)%AI\d+_EndGradient/g)){
        const stops=[]
        for(const stop of g[2].matchAll(/%_([-\d. ][^\r\n]*) Bs\b/g)){
            const v=stop[1].replace(/\(.*?\) /g,'').trim().split(/ +/).map(Number)
            if(v.length<6||!v.every(Number.isFinite))continue
            const channels=v.length===6?[v[0],v[0],v[0]]:v.length>=12?v.slice(4,7):v.slice(0,4)
            const alpha=Math.max(0,Math.min(1,v.at(-4)))
            const midpoint=Math.max(.01,Math.min(.99,v.at(-2)/100))
            const position=Math.max(0,Math.min(1,v.at(-1)/100))
            stops.push({channels,alpha,midpoint,position})
        }
        if(stops.length)paints.set(g[1],gradientStops(stops))
    }
    let fonts=[]
    const ate=/\/AI11TextDocument\s*:\s*\/ASCII85Decode\s*,\s*([\s\S]*?)~>([\s\S]{0,110})/.exec(header)
    if(ate)try{
        const data=engine(unpack85(ate[1]))
        const origin=/([-\d.]+)\s+([-\d.]+)\s+\/RulerOrigin/.exec(ate[2])
        const ox=Number(origin?.[1]||0),oy=Number(origin?.[2]||0)
        fonts=(data[0][1][0]||[]).map(f=>f[0][0][0])
        const frames=data[0][8]?.[0]||[]
        for(const s of data[1]?.[1]||[]){
            const src=s[0][0]
            const styles=[]
            for(const r of (s[0][6]?.[0]||[])){
                const count=Math.min(src.length-styles.length,r[1])
                for(let i=0;i<count;i++)styles.push(r[0][0][6]||{})
            }
            const text=src.replace(/\d/g,(c,i)=>styles[i]?.[13]===1?'⁰¹²³⁴⁵⁶⁷⁸⁹'[c]:c).replace(/\r+$/,'').replace(/\r/g,'\n')
            const obj=record('text',text||'空白文字')
            stories.push(obj);obj.text=text;obj.glyphs=[]
            obj.fonts=[...new Set(styles.map(st=>fonts[st[0]]).filter(Boolean))]
            try{
                const f=frames[s[1][0][0][0]][0]
                const [a,b,c,d,u,v]=f[2]?.[2]||[1,0,0,1,0,0]
                let pos=0
                function walk(g){
                    if(g[99]!=='/G'){
                        if(Array.isArray(g[6]))g[6].forEach(walk)
                        return
                    }
                    const run=g[21]
                    for(let j=0;j<run[0].length && pos<src.length;j++){
                        let ch=src[pos]
                        const st=styles[pos++]||{}
                        if(run[0][j]===58919 && ch==='f'&&src[pos]==='f'){ch='ff';pos++}
                        if(!ch.trim())continue
                        const gx=g[8][0]+run[1][j],gy=g[8][1]+(run[2][j]??run[2][0])
                        const x=a*gx+c*gy+u-ox,y=oy-b*gx-d*gy-v
                        const angle=-Math.atan2(b,a)-(run[3]?Math.atan2(run[3][6*j+1],run[3][6*j]):0)
                        const size=(st[1]||12)*(st[13]===1?.583:1)*Math.hypot(a,b)
                        if(!Number.isFinite(x+y+size+angle)||size<=0)continue
                        const color=rgb(st[53]?.[0]?.[1]?.slice(-3) || [0,0,0])
                        const stroke=st[57]?rgb(st[54]?.[0]?.[1]?.slice(-3)||[1,1,1]):null
                        obj.glyphs.push({x,y,angle,size,ch,color,stroke,weight:st[63]||0,font:fonts[st[0]]||''})
                        point(obj,x,y-size*.18);point(obj,x+size*(ch.charCodeAt(0)<128?.6:1),y+size*.87)
                    }
                }
                s[1][2].forEach(walk)
            }catch{obj.incomplete=true}
        }
    }catch(e){if(raw.includes('/StoryIndex'))warnings.push('部分文字資料未能解析')}
    // Remove binary payloads before line tokenization. Retain positions in the source byte array.
    const start=firstLayer>=0?firstLayer:Math.max(0,raw.indexOf('%%EndSetup'))
    const binaryParts=[]
    let content=raw.slice(start).replace(/%AI\d+_Begin(Place|Raster)\b[\s\S]*?%AI\d+_End\1\b/g,(block,kind,index)=>{
        const n=binaryParts.length
        binaryParts.push({block,kind,offset:index+start})
        return '\r'+n+' LPImage\r'
    }).replace(/\/ASCII85Decode\s*,[\s\S]*?~>/g,'')
    const root={children:[],type:'root'},stack=[root]
    let parent=root,lastObject=null
    function append(o){
        o.parent=parent===root?null:parent
        parent.children.push(o);lastObject=o
        return o
    }
    function enter(o){
        if(stack.length>220)throw Error('群組層數超出上限')
        append(o);stack.push(o);parent=o
    }
    function leave(){
        if(stack.length>1){lastObject=stack.pop();parent=stack.at(-1)}
    }
    function imagePart({block,kind,offset}){
        let ref,preview,pos=0,mode,width,height,stride
        if(kind==='Place'){
            ref=/\[ *([-\d. ]+) *\]\s*([-\d. ]+)[\r\n]+\((.*)\)/.exec(block)
            if(!ref)return
            preview=/%AI\d+_BeginPlacedObjectPreview\s+(\d+) (\d+) (\d+) 32 \d+ /.exec(block)
            if(preview){
                width=+preview[1];height=+preview[2];stride=+preview[3]
                pos=offset+preview.index+preview[0].length;mode='argb'
            }
        }else{
            ref=/\[ *([-\d. ]+) *\]\s+(\d+)\s+(\d+)\s+\d+\s+Xh/.exec(block)
            if(!ref)return
            const channels=block.includes('/DeviceCMYK XN')?4:block.includes('/DeviceRGB XN')?3:0
            width=+ref[2];height=+ref[3];stride=width*channels
            preview=/%%BeginData:\s*(\d+)[\r\n]+XI(?:\r\n|\n|\r)/.exec(block)
            if(preview&&channels&&Math.abs(+preview[1]-stride*height)<=4){
                pos=offset+preview.index+preview[0].length
                mode=channels===4?'cmyk':'rgb'
                if(block.lastIndexOf('%%EndData')>=pos-offset+width*height*(channels+1))mode+='A'
            }
        }
        const [a,b,c,d,u,v]=ref[1].trim().split(/ +/).map(Number)
        // In an XI raster, (u,v) anchors the top row. Subsequent rows go
        // down in image space, opposite to the artwork's positive y-axis.
        let [x1,y1,x2,y2]=kind==='Place'?ref[2].trim().split(/ +/).map(Number):[0,0,width,-height]
        // EPS source rectangles use a bottom-left origin, unlike a bitmap's first row.
        if(kind==='Place'&&/%%FileType:\s*0\b/.test(block)) [y1,y2]=[y2,y1]
        const name=kind==='Place'?label(ref[3]).split(/[\\/:]/).pop():'點陣影像'
        const obj=append(record('image',name||'連結影像'))
        obj.linked=kind==='Place'
        obj.alpha=obj.linked?1:alpha
        if(!obj.linked&&blend)obj.blend=blend
        images.push(obj)
        obj.matrix=[a*(x2-x1),b*(x2-x1),c*(y2-y1),d*(y2-y1),u+a*x1+c*y1,v+b*x1+d*y1]
        for(const x of [x1,x2])for(const y of [y1,y2])point(obj,u+a*x+c*y,v+b*x+d*y)
        const length=stride*height+(mode?.endsWith('A')?width*height:0)
        if(mode && width>0&&height>0&&width*height<=24000000 && pos+length<=offset+block.length)
            obj.pixel={width,height,stride,mode,pixels:new Uint8Array(input,pos,length)}
        return obj
    }
    let attrs=[],free=0,compound=false,lastOp,clip=false,stroke='#000000',fill='#000000',alpha=1,width=1,join=0,cap=0,dash=[],grad=null,gradName,fillRule='nonzero'
    let gradientStroke=false,strokeGrad=null
    let shape=null,justPlaced=null,overprintFill=false,blackPlate=false
    // Xy defines a persistent paint style, or the appearance of a just-finished
    // group / placed object. Unsupported blend codes fall back to normal.
    const blendNames=[null,'multiply','screen','overlay','soft-light','hard-light',
        'color-dodge','color-burn','darken','lighten','difference','exclusion',
        'hue','saturation','color','luminosity']
    let blend=null,closedGroup=null,pendingAppearance=false
    let firstCommand=0,lastCommand=0
    const geometry=new Map()
    function paint(op){
        if(!shape)return
        const mask=clip
        if(clip){
            parent.clip=shape.path
            parent.clipBox=shape.box
            clip=false
        }
        if(includeGuides&&!mask&&op==='N'){
            const item=append(record('path','無填色及描邊路徑'))
            Object.assign(item,shape,{unpainted:true,visible:false,original:false,fill:null,
                stroke:'#00bccc',width:1,cap:0,join:0,dash:[4,3],fillRule:'nonzero',alpha:1})
        }
        if(/[sbf]/i.test(op)){
            const obj=append(record('path',shape.complex?'複合路徑':'路徑'))
            Object.assign(obj,shape,{alpha,fill:/[bf]/i.test(op)?fill:null,stroke:/[sb]/i.test(op)?stroke:null,width,cap,join,dash,grad,fillRule})
            if(obj.stroke&&(strokeGrad||(!obj.fill&&grad)))obj.strokeGrad=strokeGrad||grad
            if(blend)obj.blend=blend
            // Zero-ink CMYK fills with overprint may sit above a shadow.
            // A white canvas fill here would cover the underlying appearance.
            if((printColor||colorMode==='CMYK')&&overprintFill&&obj.fill&&!grad&&!blend){
                if(obj.fill==='#ffffff')obj.fill=null
                else if(blackPlate){
                    obj.overprintK=blackPlate
                    obj.blend='multiply'
                }
            }
            if(obj.box&&obj.fill&&!mask&&!obj.stroke&&!obj.blend&&alpha===1&&
               obj.box[2]-obj.box[0]<=80&&obj.box[3]-obj.box[1]<=80&&
               (!grad||grad.stops.every(s=>s[1].endsWith('ff')))){
                geometry.set(obj,[firstCommand,lastCommand])
            }
            // Illustrator emits the clipping path last. Its fill is a backdrop
            // to the clipped art, not an opaque cover over the entire group.
            if(mask&&obj.fill){
                parent.children.pop()
                parent.children.unshift(obj)
            }
        }
        shape=null;grad=null;strokeGrad=null
    }
    for(const match of content.matchAll(/[^\r\n]+/g)){
        let ln=match[0].trim()
        if(!ln)continue
        if(/^%AI\d+_BeginLayer/.test(ln)){attrs=[];continue}
        if(ln.endsWith(' /FreeUndo ,')){free=Number(ln.replace(/^%_/,'').split(' ')[0]);continue}
        if(ln.endsWith(' /StoryIndex ,')){
            const t=stories[Number(ln.replace(/^%_/,'').split(' ')[0])]
            if(!free&&t&&!t.placed){append(t);t.placed=true}
            continue
        }
        if(ln.startsWith('%_') && (ln.endsWith(' Lb')||ln.endsWith(' Ln')||ln==='%_LB'))ln=ln.slice(2)
        if(ln.startsWith('%'))continue
        const tokens=ln.split(/\s+/), op=tokens.at(-1)
        const placed=justPlaced
        justPlaced=null
        // A path-blend plug-in may leave XW, Ae and XP records between the
        // closing U and its transparency operator. A new path ends that scope.
        const completed=closedGroup
        if(closedGroup&&op!=='XW'&&op!=='Ae'&&op!=='XP')closedGroup=null
        // Xd after an object's appearance closes the style. Don't apply its
        // opacity again to the following sibling's first fill.
        if(pendingAppearance){
            if(op==='Xd'){alpha=1;blend=null}
            if(op!=='w'&&op!=='d'&&op!=='XR')pendingAppearance=false
        }
        if(op==='Lb'){
            attrs=tokens.slice(0,-1).map(Number)
            const lyr=record('layer','圖層 '+(layers.length+1))
            lyr.visible=lyr.original=attrs[0]!==0;lyr.locked=attrs[2]===0
            lyr.color=attrs.length>=11?rgb(attrs.slice(8,11).map(x=>x/255)):'#9983fa'
            layers.push(lyr);enter(lyr)
        }else if(op==='Ln'&&parent.type==='layer'){
            const m=/\((.*)\)\s*Ln$/.exec(ln)
            if(m)parent.name=label(m[1])||parent.name
        }else if(op==='LB'){
            while(parent!==root&&parent.type!=='layer')leave()
            leave()
        }else if(op==='LPImage'){
            const item=imagePart(binaryParts[+tokens[0]])
            if(item?.linked)justPlaced=item
        }
        else if(op==='q'||op==='u'){
            enter(record('group',op==='q'?'剪裁群組':'群組'))
        }else if(op==='Q'||op==='U'){
            if(parent.type==='group'){closedGroup=parent;leave()}
        }else if(op==='XW'&&lastObject&&tokens[0]==='3'){
            const m=/\((.+)\)/.exec(ln)
            if(m&&!m[1].startsWith('Anon '))lastObject.name=label(m[1])
        }else if(['Xk','Xa','XK','XA','x','X','k','K','g','G'].includes(op)){
            let col
            const vals=tokens.slice(0,-1).map(Number)
            const spot=/\)\s+([-\d.]+)/.exec(ln)
            if(op==='g'||op==='G')col=rgb([vals[0],vals[0],vals[0]])
            else if(vals.length>=7&&vals.slice(4,7).every(Number.isFinite))col=rgb(vals.slice(4,7))
            else if(vals.slice(0,4).every(Number.isFinite)&&vals.length>=4)col=processColor(vals,Number(spot?.[1]||0))
            else continue
            if(op===op.toUpperCase())stroke=col
            else{
                fill=col
                blackPlate=vals.length>=4&&vals[0]===0&&vals[1]===0&&vals[2]===0&&vals[3]>0?
                    Math.min(1,vals[3]*(1-Number(spot?.[1]||0))):0
            }
        }else if(op==='O')overprintFill=+tokens[0]===1
        else if(op==='XR')fillRule=+tokens[0]?'evenodd':'nonzero'
        else if(op==='Xy'){
            const mode=blendNames[+tokens[0]]||null
            const opacity=Number.isFinite(+tokens[1])?Math.max(0,Math.min(1,+tokens[1])):1
            const target=placed||completed
            if(target){
                pendingAppearance=true
                target.alpha=opacity
                target.blend=mode
                if(completed){
                    target.knockout=+tokens[3]===1
                    target.isolated=+tokens[4]===1
                }
            }
            alpha=opacity
            blend=mode
        }else if(['d','j','w','M','J'].includes(op)){
            for(const m of ln.matchAll(/([\d.]+) ([jwJ])/g)){
                if(m[2]==='w')width=+m[1]
                if(m[2]==='J')cap=+m[1]
                if(m[2]==='j')join=+m[1]
            }
            if(op==='d')dash=(/\[(.*?)\]/.exec(ln)?.[1]||'').split(/\s+/).map(Number).filter(x=>x>0)
        }else if(op==='Bb')gradientStroke=tokens[0]==='1'
        else if(op==='BB'){gradientStroke=false;gradName=null}
        else if(op==='Bg')gradName=/\((.+?)\)/.exec(ln)?.[1]
        else if(op==='Xm'&&paints.has(gradName)){
            const [x,y,,,x0,y0]=tokens.map(Number)
            const gradient={start:[x0,y0,x0+x,y0+y],stops:paints.get(gradName)}
            if(gradientStroke)strokeGrad=gradient
            else grad=gradient
        }else if(['m','l','L','c','C','V','v','Y','y'].includes(op)){
            let v=tokens.slice(0,-1).map(Number)
            if(!v.every(Number.isFinite))continue
            if(op==='m'&&!shape){
                firstCommand=match.index
                shape={path:new Path(),box:null,complex:compound}
            }
            if(!shape)continue
            lastCommand=match.index+match[0].length
            if(op==='m')shape.path.moveTo(v[0],v[1])
            else if(op.toLowerCase()==='l')shape.path.lineTo(v[0],v[1])
            else{
                if(op.toLowerCase()==='v')v=[shape.x,shape.y,...v]
                if(op.toLowerCase()==='y')v.push(...v.slice(-2))
                if(v.length===6)shape.path.bezierCurveTo(...v)
            }
            shape.x=v.at(-2);shape.y=v.at(-1)
            for(let j=0;j<v.length;j+=2)point(shape,v[j],v[j+1])
        }else if(op==='*'&&/^\([sSfFbBnN]\)\s+\*$/.test(ln)){
            // Guide termination is a path boundary, even when the guide is not painted.
            // Otherwise its subpath becomes part of the next filled object.
            if(includeGuides&&shape?.box){
                if(ln[1]===ln[1].toLowerCase())shape.path.closePath()
                const guide=append(record('path','參考線'))
                Object.assign(guide,shape,{guide:true,visible:false,original:false,fill:null,stroke:'#00bccc',
                    width:1,cap:0,join:0,dash:[4,3],fillRule:'nonzero',alpha:1})
            }
            shape=null;clip=false;grad=null;strokeGrad=null
        }else if(op==='h')shape?.path.closePath()
        else if(op==='W')clip=true
        else if(op==='*u')compound=true
        else if(op==='*U'){compound=false;paint(lastOp)}
        else if(['s','b','f','n','S','F','N','B'].includes(op)){
            if(op===op.toLowerCase())shape?.path.closePath()
            lastOp=op
            if(!compound)paint(op)
        }
    }
    for(const t of stories)if(!t.placed){t.parent=null;root.children.push(t)}
    function settle(obj){
        obj.children=obj.children.filter(c=>settle(c))
        obj.children.forEach(child=>{
            const extent=child.stroke?child.width:child.strokeExtent
            if(extent>(obj.strokeExtent||0))obj.strokeExtent=extent
            if(child.box){
                point(obj,child.box[0],child.box[1]);point(obj,child.box[2],child.box[3])
            }
        })
        if(obj.type==='group'){
            if(!obj.children.length)return false
            if(obj.clipBox)obj.box=obj.clipBox
            const item=obj.children.find(c=>c.type==='text'||c.hint)
            if(item)obj.hint=item.hint||item.name
        }
        return true
    }
    settle(root)
    // Illustrator may emit a fallback fill plus multiple appearances over the
    // same outline. Alpha on coincident edges should not accumulate. Compare
    // actual drawing commands only after matching bounds, and retain every
    // item so hiding the top appearance still reveals the one below.
    function sameOutline(a,b){
        const ar=geometry.get(a),br=geometry.get(b)
        const left=content.slice(...ar),right=content.slice(...br)
        if(left===right)return true
        // Gradient metadata can be repeated between individual subpaths.
        const drawing=s=>s.match(/^(?:[-+.\d ]+ [mLlCcVvYy]|h)$/gm)?.join('\n')
        const signature=drawing(left)
        return !!signature&&signature===drawing(right)
    }
    function outlineRun(o,seen){
        if(geometry.has(o)){
            const key=o.fillRule+':'+o.box.join(',')
            const prev=seen.get(key)
            if(prev&&sameOutline(prev,o))prev.coveredBy=o.id
            seen.set(key,o)
            return [1,Number(o.complex)]
        }
        const boundary=o.type!=='group'||o.clip||o.blend||o.isolated||o.knockout||o.alpha<1
        if(boundary)seen=new Map()
        let count=0,compoundCount=0,eligible=!boundary
        for(const child of o.children){
            const stats=outlineRun(child,seen)
            if(!stats)eligible=false
            else {count+=stats[0];compoundCount+=stats[1]}
        }
        if(!eligible||!count)return
        if(count>=3&&compoundCount>0)o.fineRun=true
        return [count,compoundCount]
    }
    outlineRun(root,new Map())
    if(!boards.length && fallback)board(fallback[0],fallback[3],fallback[2]-fallback[0],fallback[3]-fallback[1],'畫板 1')
    if(!boards.length&&root.box){
        const [x,y,r,t]=root.box;board(x,t,r-x,t-y,'圖稿範圍')
    }
    if(nodes.some(n=>n.incomplete))warnings.push('部分文字缺少定位資料')
    return {boards,root,nodes,layers,stories,images,warnings,colorMode}
}

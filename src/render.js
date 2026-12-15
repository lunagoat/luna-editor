// Shared by the static site builder and by the local editor.
export const fonts = ['Arial', 'Georgia', 'Verdana', 'Courier New', 'Trebuchet MS', 'Times New Roman', 'Tahoma', 'Impact', 'Garamond', 'Palatino', 'Arial Black', 'Comic Sans MS', 'system-ui', 'serif', 'monospace']
export const effects = ['none', 'fade', 'rise', 'slide', 'pop', 'float', 'pulse', 'spin']
const esc = s => String(s ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const color = s => /^#[a-f\d]{6}$/i.test(s) ? s : 'transparent'
const num = (s, fallback=0) => Number.isFinite(s) ? s : fallback
const choice = (a,s) => a.includes(s) ? s : a[0]

let configuredHosts = []
export function setSiteHosts(hosts = []) {
  configuredHosts = Array.isArray(hosts)
    ? hosts.map(h => String(h || '').trim().toLowerCase()).filter(Boolean)
    : []
}

// Keep the existing backgroundImage field so older drafts and upload filtering work.
export function backdropVideo(page){
  const src=page.backgroundImage
  return typeof src==='string' && /^\/uploads\/[a-f0-9]{24}\.(mp4|webm)$/.test(src)?src:null
}

export function backdropStyle(page){
  const src=page.backgroundImage
  const valid=typeof src==='string' && /^\/uploads\/[a-f0-9]{24}\.(png|jpg|webp|gif)$/.test(src)
  const position=choice(['center','top','bottom','left','right','top left','top right','bottom left','bottom right'],page.backgroundPosition)
  const fit=choice(['cover','contain','tile','stretch'],page.backgroundFit)
  return {
    'background-image':valid?'url('+src+')':'none',
    'background-size':fit==='tile'?'auto':fit==='stretch'?'100% 100%':fit,
    'background-repeat':fit==='tile'?'repeat':'no-repeat',
    'background-position':position,
    'object-position':position,
    'object-fit':fit==='stretch'?'fill':fit==='contain'?'contain':'cover',
    opacity:Math.max(0,Math.min(100,num(page.backgroundOpacity,100)))/100
  }
}

function dropShadow(i){
  if(!i.dropShadow)return ''
  const px=(value,fallback,min=-100)=>Math.max(min,Math.min(100,num(value,fallback)))+'px'
  const alpha=Math.round(Math.max(0,Math.min(100,num(i.dropOpacity,75)))*255/100)
  const tint=color(i.dropColor)==='transparent'?'#000000':i.dropColor
  return 'filter:drop-shadow('+[px(i.dropX,4),px(i.dropY,4),px(i.dropBlur,2,0),tint+alpha.toString(16).padStart(2,'0')].join(' ')+');'
}

// Scale design pixels with the layer font on smaller screens.
export function textEffectStyle(layer){
  const fx=layer.textEffects
  const style={}
  if(!fx || !['text','button'].includes(layer.type))return style
  const em=n=>n/Math.max(1,num(layer.size,20))+'em'
  const width=Math.min(20,num(fx.width))
  if(width>0){
    // The fill covers the inside half of the stroke.
    style['paint-order']='stroke fill'
    style['-webkit-text-stroke']=em(width*2)+' '+color(fx.stroke)
  }
  if(fx.shadow && color(fx.tint)!=='transparent'){
    const offset=n=>em(Math.max(-100,Math.min(100,num(n))))
    const alpha=Math.round(Math.max(0,Math.min(100,num(fx.opacity,60)))*255/100)
    style['text-shadow']=[offset(fx.x),offset(fx.y),offset(Math.max(0,num(fx.blur))),fx.tint+alpha.toString(16).padStart(2,'0')].join(' ')
  }
  return style
}

export function paragraphGap(layer){
  return Math.max(0,Math.min(5,num(layer.paragraphGap,layer.article||layer.dropdown ? .25 : 0)))
}

function layout(i, mobile) {
  const {x,y,w,h,size} = mobile ? {...i,...i.mobile} : i
  const width = num(w,40)
  const height = num(h,20)
  const ratio = num(i.ratio)
  const box = ratio > 0
    ? 'width:min('+width+'cqw,'+height*ratio+'cqh);height:min('+height+'cqh,'+width/ratio+'cqw);'
    : 'width:'+width+'cqw;height:'+(i.type==='text'?'auto':height+'cqh')+';'
  // Keep an aligned edge flush as images and text reflow on narrower screens.
  const edge=key=>i.angle?null:(mobile && i.mobile?.[key]!=null?i.mobile:i)[key+'Edge']
  const ex=edge('x'),ey=(i.article||i.dropdown)?null:edge('y')
  const left=ex==='start'?'0%':ex==='end'?'100%':num(x)+'%'
  const top=ey==='start'?'0%':ey==='end'?'var(--page-height)':num(y)+'cqh'
  const shift=side=>side==='start'?'0%':side==='end'?'-100%':'-50%'
  return box+'left:'+left+';top:'+top+';translate:'+shift(ex)+' '+(i.article||i.dropdown?'0%':shift(ey))+';font-size:'+num(size,24)*100/(mobile?390:1280)+'cqw;'
}
// A dropdown title can have its own size. Without one it follows the body size.
function titleSize(i, mobile, id) {
  const size = (mobile ? {...i,...i.mobile} : i).titleSize
  return i.dropdown && Number.isFinite(size) ? '#'+id+' .fold>summary{font-size:'+size*100/(mobile?390:1280)+'cqw}' : ''
}

// Old pages with explicit phone positions keep their hand-arranged layout.
export function autoMobile(page){
  return page.autoMobile ?? !page.items.some(i=>i.mobile?.x!=null || i.mobile?.y!=null)
}

// Keep captions with their column, splitting on whitespace between desktop boxes.
// A wide heading shared by two columns is separated first by its vertical position.
export function mobileOrder(items){
  const boxes=items.map((i,index)=>{
    const half=(i.w||40)/2
    const height=i.type==='text'?(i.size||24)/6:(i.h||20)
    const top=num(i.y)-(i.article||i.dropdown?0:height/2)
    return {index,left:num(i.x)-half,right:num(i.x)+half,top,bottom:top+height}
  })
  function read(group){
    if(group.length<2)return group
    for(const [start,end] of [['left','right'],['top','bottom']]){
      group.sort((a,b)=>a[start]-b[start])
      let limit=-Infinity
      const parts=[]
      for(const box of group){
        if(box[start]>=limit-(start==='left'?2:0.5))parts.push([])
        parts.at(-1).push(box)
        limit=Math.max(limit,box[end])
      }
      if(parts.length>1){
        // Read adjacent columns left to right, placing detached headings first.
        if(start==='left'){
          const row=part=>Math.floor(Math.min(...part.map(r=>r.top))/10)
          parts.sort((a,b)=>row(a)-row(b))
        }else if(parts.length>2 && parts[0].length===1 && parts[1].length>1){
          // Retry column detection below a shared header before separating captions.
          return [...parts[0],...read(parts.slice(1).flat())]
        }
        return parts.flatMap(read)
      }
    }
    return group.sort((a,b)=>a.top-b.top||a.left-b.left)
  }
  const order=[]
  read(boxes).forEach((box,n)=>order[box.index]=n)
  return order
}

function stackStyle(i,order){
  const body=i.article||i.dropdown
  const size=Math.round(Math.max(16,Math.min(body?20:i.type==='button'?19:36,(i.size||20)*.72)))
  const heading=Math.round(Math.max(17,Math.min(26,(i.titleSize||i.size||20)*.78)))
  const ratio=Math.max(.05,num(i.ratio,((i.w||40)*16)/((i.h||20)*9)))
  return '--stack-order:'+order+';--stack-size:'+size+'px;--stack-title:'+heading+'px;--stack-ratio:'+ratio+';'
}

export function renderLayers(page,editing=false,siteHosts=configuredHosts){
  const auto=autoMobile(page)
  const order=auto?mobileOrder(page.items):[]
  const html=page.items.map((i,n)=>render(i,n,editing,order[n],siteHosts)).join('')
  return auto?'<div class="autoStack">'+html+'</div>':html
}

export function render(i, index, editing=false, order, siteHosts=configuredHosts) {
  const effect = choice(effects,i.effect)
  const repeat = ['float','pulse','spin'].includes(effect) || i.loop
  const animation = effect==='none' ? 'none' : 'lw-'+effect+' '+num(i.duration,1)+'s '+(effect==='spin'?'linear':'ease-in-out')+' '+num(i.delay)+'s '+(repeat?'infinite':'1')+' both'
  const style = (order==null?'':stackStyle(i,order))+'opacity:'+num(i.opacity,100)/100+';transform:rotate('+num(i.angle)+'deg);'
  const typeStyle='--paragraph-gap:'+paragraphGap(i)+'em;line-height:'+num(i.lineHeight,1.2)+';letter-spacing:'+num(i.tracking)/100+'em;text-transform:'+choice(['none','uppercase','lowercase','capitalize'],i.casing)+';'
  const fx=Object.entries(textEffectStyle(i))
  const ink=fx.length?'overflow:visible;'+fx.map(([key,value])=>key+':'+value+';').join(''):''
  const paint = typeStyle+ink+dropShadow(i)+'background:'+color(i.fill)+';color:'+color(i.color)+';border-radius:'+num(i.radius)+'px;font-family:'+choice(fonts,i.font)+';font-weight:'+(i.bold?700:400)+';text-align:'+choice(['center','left','right','justify'],i.align)+';animation:'+animation+';'
  const ops=i.rich ?? (i.type==='text' && paragraphGap(i)>0 && i.text?.includes('\n')?[{insert:i.text+'\n'}]:null)
  let body=Array.isArray(ops)?richText(ops,!editing && !destination(i.link,siteHosts),siteHosts):esc(i.text)
  if(i.type==='image'){
    const src=esc(i.src), alt=esc(i.alt)
    body='<img draggable="false" src="'+src+'" alt="'+alt+'">'
  }
  if(i.type==='video'){
    const fit=i.ratio?'fill':i.fit==='cover'?'cover':'contain'
    const controls=editing?'':(i.controls!==false||!i.autoplay?' controls':'')
    body='<video playsinline preload="metadata" draggable="false" style="object-fit:'+fit+'" aria-label="'+esc(i.alt||i.name||'Video')+'"'+
      (i.muted||i.autoplay?' muted':'')+(i.loopVideo?' loop':'')+(!editing && i.autoplay?' autoplay':'')+
      controls+' src="'+esc(i.src)+'"></video>'
  }
  const href = !editing && i.type!=='video' && destination(i.link,siteHosts)
  if(i.dropdown){
    const heading=esc(i.summary?.trim()||'Show details')
    if(href)body='<a href="'+esc(href)+'">'+body+'</a>'
    body='<details class="fold"'+(!editing && i.startOpen?' open':'')+'>'+
      '<summary'+(editing?' tabindex="-1"':'')+(fonts.includes(i.titleFont)?' style="font-family:'+i.titleFont+'"':'')+'>'+heading+'</summary><div class="foldBody">'+body+'</div></details>'
  }
  const link = !i.dropdown && href
  const tag = link ? 'a' : 'div'
  const id = 'item-'+Number(index)
  return '<style>#'+id+'{'+layout(i,false)+'}'+titleSize(i,false,id)+'@container(max-width:640px){#'+id+'{'+layout(i,true)+'}'+titleSize(i,true,id)+'}</style>'+
    '<'+tag+' class="element'+(i.article||i.dropdown?' article':'')+'" id="'+id+'" data-index="'+Number(index)+'" style="'+style+'"'+(link?' href="'+esc(link)+'"':'')+'><div class="paint '+choice(['text','button','image','shape','video'],i.type)+(i.type==='video' && i.ratio?' ratioLocked':'')+'" style="'+paint+'">'+body+'</div></'+tag+'>'
}

export const screens = site => Math.max(1,Math.min(100,num(site?.screens,1)))

// Internal links stay relative to the domain on localhost and in production.
export function destination(value, siteHosts=configuredHosts) {
  const raw=String(value??'').trim()
  if(!raw || /[\\\u0000-\u001f]/.test(raw))return ''
  if(/^(#|mailto:)/i.test(raw))return raw
  if(/^\/?[a-z0-9-]+(?:\/[a-z0-9-]+)*\/?$/i.test(raw))return '/'+raw.replace(/^\/|\/$/g,'').toLowerCase()
  if(/^\/(?!\/)/.test(raw))return raw
  try{
    const url=new URL(/^([a-z0-9-]+\.)+[a-z]{2,}(\/|$)/i.test(raw)?'https://'+raw:raw)
    if(!['https:','http:'].includes(url.protocol))return ''
    if(siteHosts.includes(url.hostname.toLowerCase()))return url.pathname+url.search+url.hash
    return url.href
  }catch{return ''}
}

export function validSlug(slug){
  if(typeof slug!=='string')return false
  const parts=slug.split('/')
  return !['index','editor','uploads','assets','src','public','node-modules','404','500'].includes(parts[0]) &&
    parts.every(part=>part.length<=255 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(part))
}
export function starter(slug,title){
  return {slug,title,autoMobile:true,background:'#ffffff',items:[
    {type:'text',text:title,x:50,y:40,w:86,size:64,bold:true,color:'#101116',mobile:{size:36},effect:'rise',duration:.6},
    {type:'button',text:'← Home',link:'/',x:50,y:55,w:16,h:8,size:20,fill:'#101116',color:'#ffffff',mobile:{w:45,h:7,size:16}}
  ]}
}

// Only emit known formatting from Quill's data. Never insert pasted HTML.
function richText(ops, allowLinks, siteHosts=configuredHosts) {
  const lines=[]
  let line='', list=''
  function finish(a){
    const level=[1,2,3,4,5,6].includes(a.header)?a.header:0
    const next=a.list==='bullet'?'ul':a.list==='ordered'?'ol':''
    if(list!==next){
      if(list)lines.push('</'+list+'>')
      if(next)lines.push('<'+next+'>')
      list=next
    }
    const tag=list?'li':level?'h'+level:a.blockquote?'blockquote':'p'
    const align=choice(['inherit','left','right','center','justify'],a.align)
    const indent=Math.max(0,Math.min(8,num(a.indent)))
    lines.push('<'+tag+' style="text-align:'+align+';margin-inline-start:'+indent*1.5+'em">'+(line||'<br>')+'</'+tag+'>')
    line=''
  }
  for(const op of ops){
    const a=op.attributes||{}
    if(typeof op.insert!=='string'){
      const src=op.insert?.image
      if(typeof src==='string' && /^\/uploads\/[a-f0-9]{24}\.(png|jpg|webp|gif)$/.test(src)){
        const width=Math.min(100,Math.max(5,parseInt(a.width)||100))
        const picture='<img src="'+esc(src)+'" alt="'+esc(a.alt)+'" style="width:'+width+'%">'
        const url=allowLinks && destination(a.link,siteHosts)
        line+=url?'<a href="'+esc(url)+'">'+picture+'</a>':picture
      }
      continue
    }
    const style=[]
    if(a.bold)style.push('font-weight:700')
    if(a.italic)style.push('font-style:italic')
    if(a.underline||a.strike)style.push('text-decoration:'+(a.underline?'underline ':'')+(a.strike?'line-through':''))
    if(a.color)style.push('color:'+color(a.color))
    if(a.background)style.push('background-color:'+color(a.background))
    if(fonts.includes(a.font))style.push('font-family:'+a.font)
    if(typeof a.size==='string' && /^\d{1,3}%$/.test(a.size))style.push('font-size:'+a.size)
    const href=allowLinks && destination(a.link,siteHosts)
    const parts=op.insert.split('\n')
    for(const [index,part] of parts.entries()){
      if(index)finish(a)
      if(!part)continue
      let text=esc(part)
      if(style.length)text='<span style="'+style.join(';')+'">'+text+'</span>'
      if(a.script==='super')text='<sup>'+text+'</sup>'
      if(a.script==='sub')text='<sub>'+text+'</sub>'
      if(a.code)text='<code>'+text+'</code>'
      if(href)text='<a href="'+esc(href)+'">'+text+'</a>'
      line+=text
    }
  }
  if(line)finish({})
  if(list)lines.push('</'+list+'>')
  return '<div class="formatted">'+lines.join('')+'</div>'
}

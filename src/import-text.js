import {fonts,destination} from './render.js'

export const sizes=['50%','65%','75%','85%','100%','110%','125%','150%','165%','175%','200%','225%','250%','300%']
const nearest=n=>sizes.reduce((best,s)=>Math.abs(parseInt(s)-n)<Math.abs(parseInt(best)-n)?s:best)
function fontName(raw){
  const name=raw.split(',')[0].replace(/['"]/g,'').trim()
  const known=fonts.find(f=>f.toLowerCase()===name.toLowerCase())
  if(known)return known
  if(/mono|courier|consolas/i.test(name))return 'monospace'
  if(/times|serif|cambria|georgia/i.test(name) && !/sans/i.test(name))return 'Times New Roman'
  return 'Arial'
}
function commonSize(runs){
  const counts=new Map()
  for(const {size,text} of runs)if(size)counts.set(size,(counts.get(size)||0)+text.length)
  return [...counts].sort((a,b)=>b[1]-a[1])[0]?.[0]||12
}
const joiner=(a,b)=>/[-‐‑/\s]$/.test(a)||/^[,.;:!?\s]/.test(b)?'':' '
const startsBlock=s=>/^(?:[•▪●#]|[-*]\s|\d+[.)]\s)/.test(s)

// Join visual line wraps without flattening short lines, questions or list items.
export function unwrap(text){
  const lines=text.replace(/\r\n?|\f/g,'\n').split('\n').map(s=>s.trim())
  const paragraphs=[]
  let previous=''
  for(const line of lines){
    if(!line){previous='';continue}
    const continued=previous && !startsBlock(line) &&
      (previous.endsWith('-') || (previous.length>=45 && !/[?!]["')”]?$/u.test(previous) &&
      (!/[.:]["')”]?$/u.test(previous)||/^[a-z]/.test(line))))
    if(continued)paragraphs[paragraphs.length-1]+=joiner(previous,line)+line
    else paragraphs.push(line)
    previous=line
  }
  return paragraphs.join('\n')
}

export function pdfContents(xml){
  const doc=new DOMParser().parseFromString(xml.replace(/<!DOCTYPE[^>]*>/,''),'application/xml')
  if(doc.querySelector('parsererror'))throw Error('Unable to read the PDF text layout.')
  const specs=new Map(),lines=[]
  for(const page of doc.querySelectorAll('page')){
    for(const node of page.querySelectorAll('fontspec')){
      const family=node.getAttribute('family')||''
      specs.set(node.id,{font:fontName(family),size:+node.getAttribute('size'),color:node.getAttribute('color'),family})
    }
    for(const node of page.querySelectorAll('text')){
      const text=node.textContent.trim()
      if(!text)continue
      const spec=specs.get(node.getAttribute('font'))||{size:12,font:'Arial'}
      const top=+node.getAttribute('top'),left=+node.getAttribute('left')
      const right=left+Number(node.getAttribute('width'))
      const prev=lines.at(-1)
      let line=prev
      if(!prev || prev.page!==page || Math.abs(top-prev.top)>spec.size*.35){
        line={page,top,left,right,size:spec.size,height:+node.getAttribute('height'),runs:[],text:''}
        lines.push(line)
      }else if(left>prev.right+spec.size*.15){
        line.runs.push({text:' ',size:spec.size})
        line.text+=' '
      }
      line.right=right
      line.text+=node.textContent
      const walker=doc.createTreeWalker(node,NodeFilter.SHOW_TEXT)
      while(walker.nextNode()){
        const leaf=walker.currentNode, parent=leaf.parentElement
        const attributes={font:spec.font}
        if(spec.color && /^#[\da-f]{6}$/i.test(spec.color))attributes.color=spec.color
        if(parent.closest('b')||/bold/i.test(spec.family))attributes.bold=true
        if(parent.closest('i')||/italic|oblique/i.test(spec.family))attributes.italic=true
        const href=destination(parent.closest('a')?.getAttribute('href'))
        if(href)attributes.link=href
        line.runs.push({text:leaf.nodeValue,size:spec.size,attributes})
      }
    }
  }
  // Poppler emits images before all text, even when a picture sits inside a list.
  // Reunite each picture with its baseline marker, then merge by page position.
  const all=[]
  for(const page of doc.querySelectorAll('page')){
    const rows=lines.filter(row=>row.page===page)
    const width=+page.getAttribute('width')
    const margin=Math.min(width*.12,...rows.map(row=>row.left))
    for(const picture of page.querySelectorAll('image')){
      const src=picture.getAttribute('src')
      if(!/^\/uploads\/[a-f0-9]{24}\.(png|jpg|webp|gif)$/.test(src))continue
      const [top,left,w,h]=['top','left','width','height'].map(k=>+picture.getAttribute(k))
      const marker=rows.find(r=>!r.image && /^\s*(?:[a-z]+|\d+)[.)]\s*$/i.test(r.text) &&
        r.right<=left && Math.abs(r.top+r.height-top-h)<12)
      const line=marker||{page,top,left,right:left+w,text:'',runs:[],size:12}
      if(!marker)rows.push(line)
      line.image=src
      line.imageWidth=Math.max(5,Math.min(marker?88:100,Math.round(100*w/(width-2*margin))))+'%'
      line.top=top
      line.height=h
    }
    for(const row of rows.sort((a,b)=>a.top-b.top)){
      row.margin=margin
      row.center=!row.image && Math.abs(row.left+row.right-width)<10
      all.push(row)
    }
  }
  if(!all.length)throw Error('No text or images found in this PDF.')
  const base=commonSize(lines)
  const ops=[]
  const marker=/^(?:[•▪●#]|[-*]\s|(?:\d+|[a-z]|[ivxlcdm]+)[.)](?:\s|$))/i
  let prev
  for(const line of all){
    const text=line.text.trim()
    const marked=marker.test(text)
    if(marked)line.center=false
    const gap=prev?line.top-prev.top:0
    // A centered line can wrap far from its first line's left edge.
    const samePage=prev && prev.page===line.page
    const continuation=prev && !prev.image && !line.image && !marked &&
      Math.abs(line.size-prev.size)<base*.2 &&
      (samePage
        ? gap>0 && gap<1.40*Math.max(prev.height,prev.size) &&
          (line.center && prev.center || !line.center && !prev.center &&
           Math.abs(line.left-prev.left)<base*3 &&
           (prev.right>Number(prev.page.getAttribute('width'))*.70 || line.left>prev.left+base))
        : !/[.!?:]["')”]?\s*$/u.test(prev.text) && !line.center &&
          prev.right>Number(prev.page.getAttribute('width'))*.72)
    if(!continuation && prev)ops.push({insert:'\n',attributes:prev.block})
    if(continuation && joiner(prev.text,line.text))ops.push({insert:' '})
    line.block=continuation?prev.block:{align:line.center || line.image&&!marked?'center':'left'}
    if(marked)line.block.indent=Math.max(0,Math.min(4,Math.round((line.left-line.margin)/36)))
    for(const run of line.runs){
      const attrs=run.attributes||{}
      if(run.size!==base)attrs.size=nearest(100*run.size/base)
      ops.push({insert:run.text,attributes:attrs})
    }
    if(line.image)ops.push({insert:{image:line.image},attributes:{width:line.imageWidth}})
    prev=line
  }
  ops.push({insert:'\n',attributes:prev.block})
  return ops
}

// Convert common word processor CSS into formats the editor can store.
export function normalizeMarkup(html){
  const template=document.createElement('template')
  template.innerHTML=html
  const root=template.content
  root.querySelectorAll('script,style,iframe,object,embed,svg,video,source,link,meta').forEach(n=>n.remove())
  const runs=[]
  for(const node of root.querySelectorAll('*')){
    if(node.tagName==='IMG'){
      const src=node.getAttribute('src')||''
      const alt=node.getAttribute('alt')||''
      const width=Math.min(100,Math.max(5,parseInt(node.getAttribute('width'))||100))
      const local=src.startsWith(location.origin+'/')?src.slice(location.origin.length):src
      if(!/^\/uploads\/[a-f0-9]{24}\.(png|jpg|webp|gif)$/.test(local)){node.remove();continue}
      for(const attr of [...node.attributes])node.removeAttribute(attr.name)
      node.setAttribute('src',local)
      node.setAttribute('alt',alt)
      node.setAttribute('width',width+'%')
      continue
    }
    const style=node.style
    const family=style.fontFamily||node.getAttribute('face')
    const color=style.color||node.getAttribute('color')
    const size=style.fontSize
    const keep={}
    if(family)keep.fontFamily=fontName(family)
    if(color)keep.color=color
    if(style.backgroundColor)keep.backgroundColor=style.backgroundColor
    for(const key of ['fontWeight','fontStyle','textAlign','textDecoration','verticalAlign','textIndent','whiteSpace'])
      if(style[key])keep[key]=style[key]
    if(size.endsWith('%'))keep.fontSize=nearest(parseFloat(size))
    else if(/(pt|px)$/.test(size))runs.push({node,size:parseFloat(size)*(size.endsWith('pt')?4/3:1),text:node.textContent})
    else if(size.endsWith('em'))keep.fontSize=nearest(100*parseFloat(size))
    const href=node.tagName==='A'?destination(node.getAttribute('href')):''
    for(const attr of [...node.attributes])node.removeAttribute(attr.name)
    if(href)node.setAttribute('href',href)
    Object.assign(style,keep)
  }
  const base=commonSize(runs)
  for(const run of runs)run.node.style.fontSize=nearest(run.size*100/base)
  return template.innerHTML
}

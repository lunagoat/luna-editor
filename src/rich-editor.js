// Loaded only when the local formatting dialog opens.
import { mountEffects } from './text-effects.js'
import { textEffectStyle, fonts, destination, paragraphGap } from './render.js'
import { sizes, normalizeMarkup, unwrap, pdfContents } from './import-text.js'

async function loadQuill() {
  if (globalThis.Quill) return globalThis.Quill
  await new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = '/editor/vendor/quill.js'
    script.onload = resolve
    script.onerror = () => reject(new Error('Could not load Quill from /editor/vendor/quill.js'))
    document.head.appendChild(script)
  })
  if (!globalThis.Quill) throw new Error('Quill failed to initialize')
  return globalThis.Quill
}

const Quill = await loadQuill()

const $=id=>document.getElementById(id)
const dialog=$('writer')
for(const [name,options] of [['font',fonts],['size',sizes]]){
  const attr=Quill.import('attributors/style/'+name)
  attr.whitelist=options
  Quill.register(attr,true)
}
const align=Quill.import('attributors/class/align')
align.whitelist=['left','right','center','justify']
Quill.register(align,true)
const editor=new Quill('#document',{
  formats:['image','bold','italic','underline','strike','script','color','background','font','size','code','header','align','list','blockquote','indent','link'],
  modules:{toolbar:false,history:{userOnly:true}}
})
const buttons=[...dialog.querySelectorAll('[data-format]')]
const selects={heading:'header',family:'font',relativeSize:'size',paragraph:'align'}
$('family').replaceChildren(new Option('Default font',''),...fonts.map(v=>new Option(v,v)))
$('relativeSize').replaceChildren(...sizes.map(v=>new Option(v,v==='100%'?'':v)))
let range,layer,commit,request,importedPage,initial=''
function sync(){
  if(!dialog.open)return
  range=editor.getSelection()||range
  const current=editor.getFormat(range)
  for(const button of buttons){
    const value=current[button.dataset.format]
    button.setAttribute('aria-pressed',String(button.value?value===button.value:!!value))
  }
  for(const [id,name] of Object.entries(selects))$(id).value=current[name]||''
  $('ink').value=typeof current.color==='string'?current.color:layer.color||'#000000'
  $('highlight').value=typeof current.background==='string'?current.background:'#ffed83'
  const count=editor.getText().match(/\S+/g)?.length||0
  $('wordCount').textContent=count+(count===1?' word':' words')
}
// Remember the selection before a native dropdown or color picker takes focus.
editor.on('selection-change',selection=>{if(selection)sync()})
editor.root.addEventListener('keyup',sync)
$('tools').addEventListener('pointerdown',()=>{if(editor.hasFocus())sync()},true)
editor.on('text-change',()=>queueMicrotask(sync))
function format(name,value){
  editor.setSelection(range,'silent')
  editor.format(name,value,'user')
  sync()
}
for(const [id,key] of Object.entries(selects)){
  $(id).onchange=e=>format(key,(key==='header'?Number(e.target.value):e.target.value)||false)
}
for(const [id,key] of [['ink','color'],['highlight','background']]){
  $(id).onchange=e=>format(key,e.target.value)
}
function link(){
  if(!range.length){alert('Select the words you want to link first.');return}
  const url=prompt('Enter a page path or website address. Leave blank to remove the link.',editor.getFormat(range).link||'')
  if(url===null)return
  const href=destination(url)
  if(url.trim()&&!href){alert('Use a page path like /about or a full website address.');return}
  format('link',href||false)
}
for(const button of $('tools').querySelectorAll('button')){
  button.onmousedown=e=>e.preventDefault()
  button.onclick=()=>{
    const {action,format:key}=button.dataset
    if(action==='link')return link()
    if(action==='clean'){
      if(editor.getContents(range.length?range.index:0,range.length||editor.getLength()).ops.some(op=>op.insert?.image)){
        $('pasteHint').textContent='Select the words between pictures to clear text formatting.'
        return
      }
      if(range.length)editor.removeFormat(range.index,range.length,'user')
      else editor.removeFormat(0,editor.getLength(),'user')
    }else if(action)editor.history[action]()
    else format(key,button.getAttribute('aria-pressed')==='true'?false:button.value||true)
    sync()
  }
}
const Delta=Quill.import('delta')
let selectedPicture, importing=false
function selectPicture(node){
  selectedPicture?.classList.remove('chosen')
  selectedPicture=node
  $('pictureTools').hidden=!node
  if(!node)return
  node.classList.add('chosen')
  $('pictureWidth').value=parseInt(node.getAttribute('width'))||100
  $('pictureAlt').value=node.alt
}
editor.root.addEventListener('click',e=>selectPicture(e.target.closest('img')))
function updatePicture(remove){
  if(!editor.root.contains(selectedPicture))return
  const index=editor.getIndex(Quill.find(selectedPicture))
  const width=Math.max(5,Math.min(100,+$('pictureWidth').value||100))+'%'
  const alt=$('pictureAlt').value
  selectPicture(null)
  if(remove)editor.deleteText(index,1,'user')
  else editor.formatText(index,1,{width,alt:alt||false},'user')
  editor.setSelection(index+(remove?0:1),0)
}
$('updatePicture').onclick=()=>updatePicture(false)
$('removePicture').onclick=()=>updatePicture(true)
async function insertFile(file,pdf=false){
  if(!file||importing||layer.type!=='text')return
  const {index,length}=range
  const before=editor.getLength()
  const whole=(index===0 && length>=before-1)||before===1||editor.getText()==='Your text\n'
  importing=true
  $('applyText').disabled=$('insertPicture').disabled=$('pdfImport').disabled=true
  $('pasteHint').textContent=pdf?'Reading PDF locally…':'Adding image…'
  const owner=commit
  editor.disable()
  try{
    if(file.size>(pdf?20:8)*1024*1024)throw Error(pdf?'Choose a PDF up to 20 MiB.':'Choose an image up to 8 MiB.')
    const data=await request(pdf?'pdf':'upload',file)
    if(!dialog.open||owner!==commit)return
    const ops=pdf?pdfContents(data.xml):[{insert:{image:data.url},attributes:{width:'85%'}}]
    const count=ops.filter(op=>op.insert?.image).length
    const content=new Delta(ops)
    editor.enable()
    editor.history.cutoff()
    if(whole)editor.setContents(content,'user')
    else {
      const prefix=pdf && index && editor.getText(index-1,1)!=='\n'?'\n':''
      editor.updateContents(new Delta().retain(index).delete(length).insert(prefix).concat(content),'user')
    }
    editor.history.cutoff()
    if(pdf || whole)autoArticle(true)
    if(pdf && whole){
      editor.root.style.background='#fff'
      editor.root.style.color='#101116'
      importedPage=true
    }
    editor.setSelection(whole?0:index,0)
    if(whole)editor.root.scrollTop=0
    selectPicture(null)
    $('pasteHint').textContent=(pdf?'PDF imported · '+count+' image'+(count===1?'':'s')+'. ':'')+
      (count?'Click a picture to resize it or add alt text.':'Review the text before applying.')
  }catch(error){$('pasteHint').textContent=error.message}
  finally{
    editor.enable()
    importing=false
    $('applyText').disabled=$('insertPicture').disabled=$('pdfImport').disabled=false
  }
}
for(const [key,input] of [['pdfImport','pdfFile'],['insertPicture','pictureFile']]){
  $(key).onclick=()=>$(input).click()
  $(input).onchange=e=>{
    const file=e.target.files[0]
    e.target.value=''
    insertFile(file,key==='pdfImport')
  }
}
editor.root.addEventListener('drop',e=>{
  const file=e.dataTransfer.files[0]
  if(!file)return
  e.preventDefault()
  e.stopImmediatePropagation()
  insertFile(file,file.type==='application/pdf')
},true)

function spacing(){
  const read=(input,fallback)=>Number.isFinite(input.valueAsNumber)
    ? Math.max(+input.min,Math.min(+input.max,input.valueAsNumber)) : fallback
  return {
    lineHeight:read($('writerLine'),layer.lineHeight??1.2),
    paragraphGap:read($('writerGap'),paragraphGap(layer))
  }
}
function previewSpacing(){
  const {lineHeight,paragraphGap:gap}=spacing()
  editor.root.style.lineHeight=lineHeight
  editor.root.style.setProperty('--paragraph-gap',gap+'em')
  for(const button of dialog.querySelectorAll('[data-spacing]')){
    const [line,space]=button.dataset.spacing.split(',').map(Number)
    button.setAttribute('aria-pressed',String(line===lineHeight && space===gap))
  }
}
function setSpacing(line,gap){
  $('writerLine').value=line
  $('writerGap').value=gap
  previewSpacing()
}
for(const id of ['writerLine','writerGap']){
  $(id).oninput=previewSpacing
  $(id).onchange=()=>setSpacing(spacing().lineHeight,spacing().paragraphGap)
}
for(const button of dialog.querySelectorAll('[data-spacing]')){
  button.onclick=()=>setSpacing(...button.dataset.spacing.split(','))
}
function autoArticle(enabled){
  if(layer.type!=='text')return
  $('articleMode').checked=enabled
  const usePreset=enabled && (!layer.article || layer.fresh)
  Object.assign(editor.root.style,{
    textAlign:usePreset?'left':layer.align||'center',
    letterSpacing:usePreset?'normal':(layer.tracking||0)/100+'em'
  })
}
$('articleMode').onchange=e=>autoArticle(e.target.checked)
function pasteContent({text,html,start,end}){
  const long=text.length>=350 || text.split('\n').length>8
  const all=start===0 && end>=editor.getLength()-1
  const wrapped=long && text.split(/\r?\n/).filter(line=>line.length>50).length>=3
  const clean=html?normalizeMarkup(html):''
  const pdfLike=wrapped && !/<(p|h[1-6]|li|strong|em|b|i|a|u)\b|style=/i.test(clean)
  let content=clean&&!pdfLike?editor.clipboard.convert({html:clean,text}):null
  if(!content?.length())content=new Delta().insert(pdfLike?unwrap(text):text.replace(/\r\n?/g,'\n'))
  if(long && all && layer.type==='text')autoArticle(true)
  const oldLength=editor.getLength()
  editor.history.cutoff()
  if(all)editor.setContents(content,'user')
  else editor.updateContents(new Delta().retain(start).delete(end-start).concat(content),'user')
  editor.history.cutoff()
  const cursor=all?0:Math.min(editor.getLength()-1,end+editor.getLength()-oldLength)
  editor.setSelection(cursor,0)
  if(all)editor.root.scrollTop=0
  $('pasteHint').textContent=pdfLike?'Joined likely PDF line wraps. Use Import PDF for the original fonts and layout.':clean?'Pasted supported formatting. Review it before applying.':'Only plain text was on the clipboard. Use Import PDF for PDF styles.'
}
editor.root.addEventListener('paste',e=>{
  const text=e.clipboardData.getData('text/plain')
  const html=e.clipboardData.getData('text/html')
  const file=e.clipboardData.files?.[0]
  if(file && (file.type==='application/pdf' || file.type.startsWith('image/'))){
    e.preventDefault()
    insertFile(file,file.type==='application/pdf')
    return
  }
  if(!text&&!html)return
  if(!html&&text.length<300&&!text.includes('\n'))return
  e.preventDefault()
  const {index,length}=editor.getSelection(true)
  pasteContent({text,html,start:index,end:index+length})
},true)
$('unwrap').onclick=()=>{
  const {index,length}=range
  const from=length?index:0
  const count=length||editor.getLength()-1
  if(editor.getContents(from,count).ops.some(op=>op.insert?.image)){
    $('pasteHint').textContent='Select just the text between images before joining lines.'
    return
  }
  if(editor.getContents(from,count).ops.some(op=>op.attributes) &&
    !confirm('Joining wrapped lines converts the selected content to plain text. Continue?'))return
  const joined=unwrap(editor.getText(from,count))
  editor.updateContents(new Delta().retain(from).delete(count).insert(joined),'user')
  editor.setSelection(from,0)
  if(joined.length>350)autoArticle(true)
}

let textEffects
const state=()=>JSON.stringify({
  textEffects,
  ops:editor.getContents().ops,
  ...spacing(),
  article:layer?.type==='text' && $('articleMode').checked,
  importedPage
})
const dirty=()=>dialog.open && state()!==initial
function cancel(){
  if(!dialog.open)return
  if(dirty() && !confirm('Discard your unsaved changes to this text?'))return
  dialog.close()
}
function applyText(){
  if(!dialog.open || importing || $('applyText').disabled)return false
  const rich=editor.getContents().ops
  const text=editor.getText().slice(0,-1)
  const article=layer.type==='text' && $('articleMode').checked
  const changes={rich,text,bold:false,article,textEffects,...spacing()}
  if(importedPage && !layer.fill && !layer.dropdown)changes.fill='#ffffff'
  if(article && (!layer.article || layer.fresh) && !layer.dropdown){
    Object.assign(changes,{size:20,w:72,x:50,y:6,align:'left',tracking:0,
      xEdge:null,yEdge:null,mobile:{size:17,w:90,x:50,y:4}})
  }
  if(layer.link && rich.some(op=>op.attributes?.link)){
    if(!confirm('This layer has a link on the whole box. Replace it with the links on individual words?'))return false
    changes.link=''
  }
  commit(changes)
  dialog.close()
  return true
}
$('discard').onclick=cancel
$('applyText').onclick=()=>{applyText()}
dialog.addEventListener('cancel',e=>{
  e.preventDefault()
  cancel()
})
window.addEventListener('beforeunload',e=>{
  if(dirty()){e.preventDefault();e.returnValue=true}
})
window.addEventListener('keydown',e=>{
  if(!dialog.open)return
  if(e.key==='Escape' && !e.isComposing){
    e.preventDefault()
    e.stopImmediatePropagation()
    if(!e.repeat)cancel()
    return
  }
  if(!e.ctrlKey&&!e.metaKey)return
  const k=e.key.toLowerCase()
  if(k==='s' && !e.altKey && !e.shiftKey){
    e.preventDefault()
    e.stopImmediatePropagation()
    if(!e.repeat && applyText())$('save')?.click()
    return
  }
  if(e.target?.matches?.('input,select'))return
  if((k==='k'||k==='enter') && !e.isComposing){
    e.preventDefault()
    e.stopImmediatePropagation()
    if(k==='k')link()
    else if(!e.repeat)applyText()
  }
},true)

export function openWriter(item,background,apply,paste=null,send){
  request=send
  importedPage=false
  selectPicture(null)
  $('mediaTools').hidden=item.type!=='text'
  layer=item
  commit=apply
  range={index:0,length:0}
  const root=editor.root
  Object.assign(root.style,{background:item.fill||background,color:item.color||'#101116',fontFamily:item.font||fonts[0],textAlign:item.align||'center',lineHeight:item.lineHeight||1.2,letterSpacing:(item.tracking||0)/100+'em'})
  function previewEffects(value){
    textEffects=value
    const style=textEffectStyle({...item,textEffects})
    for(const key of ['paint-order','-webkit-text-stroke','text-shadow'])root.style.setProperty(key,style[key]||'')
  }
  previewEffects(item.textEffects)
  mountEffects($('writerEffects'),textEffects,previewEffects)
  if(item.rich)editor.setContents(item.rich,'silent')
  else {
    editor.setText(item.text||'','silent')
    if(item.bold)editor.formatText(0,item.text.length,'bold',true,'silent')
  }
  $('articleTools').hidden=item.type!=='text'
  autoArticle(!!item.article)
  setSpacing(item.lineHeight??1.2,paragraphGap(item))
  $('pasteHint').textContent=''
  editor.history.clear()
  initial=state()
  dialog.showModal()
  editor.setSelection(0,0)
  root.scrollTop=0
  if(paste?.file)insertFile(paste.file,paste.file.type==='application/pdf')
  else if(paste)pasteContent(paste)
  else if(item.text==='Your text')editor.setSelection(0,item.text.length)
  sync()
}

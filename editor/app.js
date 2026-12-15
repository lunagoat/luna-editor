import { mountEffects } from '/editor/src/text-effects.js'
import { arrange } from '/editor/src/dropdowns.js'
import { setSiteHosts, backdropVideo, backdropStyle, paragraphGap, autoMobile, renderLayers, render, fonts, effects, screens, destination, validSlug, starter } from '/editor/src/render.js'

const $ = id => document.getElementById(id)
const canvas = $('canvas')
const panel = $('panel')
const clone = structuredClone
const clamp = (v,min,max) => Math.max(min,Math.min(max,v))
const round = v => Math.round(v*100)/100
let book, site, saved, selected=0, mobile=false, preview=false, scale=1, drag, timer, busy=false
const undo=[], redo=[]
let revision, recoveryTimer, previewOrigin
let config={siteName:'My Site',domain:'',siteId:'default',outDir:'dist',canPublish:false,confirmToken:'confirm-publish',siteHosts:[]}
let recoveryKey='luna-editor:recovery:default'
let bootId, updatePending=false
function applyConfig(next){
  config={...config,...next}
  recoveryKey='luna-editor:recovery:'+(config.siteId||'default')
  setSiteHosts(config.siteHosts)
  document.title=config.siteName+' · Luna Editor'
  $('siteBrand').textContent=config.siteName
  $('pathLabel').textContent=config.domain?'Path on '+config.domain:'Page path'
  $('publish').textContent=config.canPublish?'Publish ↗':'Build site ↗'
  if(config.canPublish){
    $('publishHeading').textContent='Publish '+(config.domain||config.siteName)+'?'
    $('publishBody').textContent='This will save all pages, build your static site to '+config.outDir+', and run your configured publish command.'
    $('live').textContent='Publish now'
  }else{
    $('publishHeading').textContent='Build static site?'
    $('publishBody').textContent='This will save all pages and build clean static HTML, CSS, JS, and used media into '+config.outDir+'. Upload that folder to any static host, or set publishCommand in luna-editor.json to publish directly.'
    $('live').textContent='Build now'
  }
}
function remember(){
  clearTimeout(recoveryTimer)
  if(!site)return
  try{
    if(changed())sessionStorage.setItem(recoveryKey,JSON.stringify({revision,book,path:currentPath(),selected,mobile}))
    else sessionStorage.removeItem(recoveryKey)
  }catch{notify('Browser recovery unavailable. Save your draft to keep changes.')}
}
function recover(){
  let entry
  try{entry=JSON.parse(sessionStorage.getItem(recoveryKey))}catch{return}
  if(!entry || JSON.stringify(entry.book)===saved)return
  if(entry.revision!==revision){
    if(confirm('An unsaved copy from this tab predates the current draft. Download that copy before continuing?'))download(entry.book)
    return
  }
  if(!confirm('Restore unsaved edits from this tab? Cancel discards them.'))return
  checkpoint()
  book=entry.book
  site=lookup(entry.path)||book
  selected=entry.selected
  mobile=entry.mobile
}
function download(data){
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
  const link=document.createElement('a')
  const fileBase=(config.siteName||'site').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'site'
  link.download=fileBase+'-draft.json'
  link.href=url
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}
$('backup').onclick=()=>download(book)
function problem(title,error){
  $('problemTitle').textContent=title
  $('reason').textContent=error.message
  $('backup').hidden=!site
  $('problem').showModal()
}
window.addEventListener('pagehide',remember)
const item = () => site.items[selected]
const stacked=()=>mobile && autoMobile(site)
const layout = i => mobile ? {...i,...i.mobile} : i
const position = i => mobile ? (i.mobile ??= {}) : i
const json = () => JSON.stringify(book)
const changed = () => json() !== saved
const title = i => i.layerName?.trim() || (i.dropdown && i.summary?.trim()) || i.name || i.text?.trim().slice(0,80) || i.type

async function request(route, body) {
  const options=body===undefined ? {} : {method:'POST',headers:{'X-Luna':'1'},body}
  if(body!==undefined && ['data','publish'].includes(route)){
    if(!revision)throw Error('Restart the local dev server and reload this tab to enable draft conflict checks. Download a copy first to keep unsaved changes.')
    options.headers['If-Match']=revision
  }
  const response=await fetch('/editor/'+route, options)
  const data=await response.json().catch(()=>{throw Error('Unexpected server response ('+response.status+'). Check the local dev server.')})
  if(!response.ok) throw new Error(data.error || 'Request failed')
  if(route==='data')revision=response.headers.get('ETag')
  return data
}
function notify(text) {
  $('message').textContent=text
  $('message').hidden=false
  clearTimeout(timer)
  timer=setTimeout(()=>$('message').hidden=true,5000)
}
function status(){
  const dirty=changed()
  const label=dirty?'Unsaved changes':'Saved locally'
  if($('status').textContent!==label)$('status').textContent=label
  $('status').classList.toggle('dirty',dirty)
  clearTimeout(recoveryTimer)
  recoveryTimer=setTimeout(remember,400)
  $('undo').disabled=!undo.length
  $('redo').disabled=!redo.length
  if(updatePending)reloadWhenSaved()
}
// After Luna Editor is updated, the local server restarts on the new version. Reload to match it,
// but never over unsaved changes or while a save or publish is still running.
async function checkForUpdate(){
  if(document.hidden||updatePending)return
  const cfg=await fetch('/editor/config').then(r=>r.ok?r.json():null).catch(()=>null)
  if(!cfg?.bootId||cfg.bootId===bootId)return
  updatePending=true
  reloadWhenSaved()
}
function reloadWhenSaved(){
  if(busy)return
  if(!changed()){location.reload();return}
  const text='Luna Editor was updated. Save your draft and the editor reloads with the new version.'
  if($('message').hidden||$('message').textContent!==text){
    $('message').textContent=text
    $('message').hidden=false
    clearTimeout(timer)
  }
}
const snapshot=()=>({book:clone(book),path:currentPath(),selected,mobile})
function checkpoint(){
  undo.push(snapshot())
  if(undo.length>100) undo.shift()
  redo.length=0
}
function restore(from,to){
  if(!from.length)return
  to.push(snapshot())
  const record=from.pop()
  book=record.book
  site=lookup(record.path)
  selected=record.selected
  mobile=record.mobile
  $('filter').value=''
  refresh()
}
$('undo').onclick=()=>restore(undo,redo)
$('redo').onclick=()=>restore(redo,undo)
window.onbeforeunload=e=>{if(site && changed()){e.preventDefault();e.returnValue=true}}

async function save(publish=false){
  if(busy||!site)return
  busy=true
  $('save').disabled=$('publish').disabled=true
  const data=json()
  try{
    await request('data',data)
    saved=data
    remember()
    status()
    if(publish){
      $('publish').textContent=config.canPublish?'Publishing…':'Building…'
      const res=await request('publish',config.confirmToken)
      notify(res.message || (config.canPublish?'Published '+(config.domain||config.siteName):'Built static site in '+config.outDir))
    }else notify(changed()?'Earlier edits saved. New changes still need saving.':'Draft saved on this computer')
  }catch(error){problem(publish?(config.canPublish?'Could not publish':'Could not build site'):'Could not save draft',error)}
  finally{
    busy=false
    $('publish').textContent=config.canPublish?'Publish ↗':'Build site ↗'
    $('save').disabled=$('publish').disabled=false
    if(updatePending)reloadWhenSaved()
  }
}
$('save').onclick=()=>save()
$('publish').onclick=()=>$('confirm').showModal()
$('cancel').onclick=()=>$('confirm').close()
$('live').onclick=()=>{$('confirm').close();save(true)}

const paths=()=>['/',...book.pages.map(page=>'/'+page.slug).sort()]
const currentPath=()=>site===book?'/':'/'+site.slug
const lookup=path=>path==='/'?book:book.pages.find(p=>'/'+p.slug===path)
const linkPath=link=>destination(link).split(/[?#]/)[0].replace(/\/$/,'')||'/'
const parentOf=path=>path.slice(0,path.lastIndexOf('/'))||'/'
function pageOption(path){
  const title=lookup(path)?.title || (path==='/'?'Home':path.split('/').at(-1))
  const depth=path.split('/').length-2
  return new Option((depth?'  '.repeat(depth)+'↳ ':'')+title+'  ·  '+path,path)
}
function switchPage(path){
  site=lookup(path)
  $('filter').value=''
  $('space').scrollLeft=0
  selected=site.items.length?0:-1
  $('space').scrollTop=panel.scrollTop=0
  refresh()
}
function pages(){
  $('pages').replaceChildren(...paths().map(pageOption))
  $('pages').value=currentPath()
  $('previewPath').textContent=$('currentAddress').textContent=currentPath()
  if($('viewSite'))$('viewSite').href=currentPath()
  $('removePage').hidden=site===book
}
function updateLinks(changes){
  for(const page of [book,...book.pages]){
    for(const layer of page.items){
      for(const holder of [layer,...(layer.rich||[]).map(op=>op.attributes)]){
        if(!holder?.link)continue
        const path=linkPath(holder.link)
        if(!changes.has(path))continue
        const target=changes.get(path)
        if(!target)delete holder.link
        else holder.link=target+(destination(holder.link).match(/[?#].*$/)?.[0]||'')
      }
    }
  }
}
$('pages').onchange=e=>switchPage(e.target.value)
$('removePage').onclick=()=>{
  if(site===book)return
  const path=currentPath()
  const children=paths().filter(p=>p.startsWith(path+'/')).length
  if(!confirm('Delete '+path+' and clear links to it? '+(children?'Its subpages will keep their current URLs. ':'')+'You can undo this before reloading.'))return
  checkpoint()
  book.pages=book.pages.filter(p=>p!==site)
  updateLinks(new Map([[path,null]]))
  switchPage(lookup(parentOf(path))?parentOf(path):'/')
}

const slugify=s=>s.trim().toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')
function readPath(){
  const raw=$('slug').value.trim()
  const parent=$('parentPage').value
  const prefix=parent && parent!=='/' && !raw.includes('/')?parent:''
  return prefix+'/'+raw.replace(/^\/+|\/+$/g,'').toLowerCase()
}
const inside=(path,root)=>path===root||path.startsWith(root+'/')
let pageMode,customPath
function setParent(parent){
  const select=$('parentPage')
  if(![...select.options].some(o=>o.value===parent)){
    select.querySelector('[data-extra]')?.remove()
    const option=pageOption(parent)
    option.dataset.extra='true'
    select.add(option)
  }
  select.value=parent
}
function suggestPath(leaf){
  const parent=$('parentPage').value
  $('slug').value=(parent==='/'?'':parent)+'/'+leaf
}
function startPage(mode='new'){
  pageMode=mode
  const edit=mode==='edit',home=edit&&site===book,copy=mode==='copy'
  customPath=edit
  $('pageHeading').textContent=edit?'Page settings':copy?'Duplicate page':'New page'
  $('pageTitle').value=copy?(site.title||'Home').slice(0,75)+' copy':edit?site.title||'Home':mode==='link'?item().text?.slice(0,80)||'':''
  $('parentField').hidden=$('pathField').hidden=home
  $('slug').disabled=home
  const options=paths().filter(path=>!edit||!inside(path,currentPath()))
  $('parentPage').replaceChildren(...options.map(pageOption))
  setParent(edit||copy?parentOf(currentPath()):currentPath())
  if(edit)$('slug').value=currentPath()
  else suggestPath(slugify($('pageTitle').value))
  $('create').textContent=edit?'Save changes':mode==='link'?'Create & link':'Create page'
  checkSlug()
  $('createPage').showModal()
  $('pageTitle').select()
}
function moves(path){
  const old=currentPath()
  return new Map(paths().filter(p=>inside(p,old)).map(p=>[p,path+p.slice(old.length)]))
}
function checkSlug(){
  const path=readPath()
  const edit=pageMode==='edit'
  const home=edit&&site===book
  const title=$('pageTitle').value.trim()
  $('pageTitle').setCustomValidity(title?'':'Enter a page title.')
  let error=''
  if(!home){
    if(!validSlug(path.slice(1)))error='Use letters, numbers and hyphens, with / between levels. Some addresses are reserved.'
    else if(edit && path.startsWith(currentPath()+'/'))error='Choose a parent outside this page.'
    else if(lookup(path) && (!edit||path!==currentPath()))error='This address is already in use.'
    else if(edit){
      const changes=moves(path)
      if([...changes.values()].some(p=>lookup(p)&&!changes.has(p)))error='Another page already uses a resulting subpage address.'
    }
  }
  $('slug').setCustomValidity(error)
  $('urlHint').classList.toggle('invalid',!!error)
  const hostPrefix=config.domain||location.host
  $('urlHint').textContent=error||hostPrefix+path+(edit&&path!==currentPath()?' · Subpage paths and internal links will update too.':'')
  return path
}
$('copyPage').onclick=()=>startPage('copy')
$('newPage').onclick=()=>startPage()
$('editPage').onclick=()=>startPage('edit')
$('cancelPage').onclick=()=>$('createPage').close()
$('pageTitle').oninput=e=>{
  if(!customPath)suggestPath(slugify(e.target.value))
  checkSlug()
}
$('parentPage').onchange=()=>{
  suggestPath($('slug').value.trim().split('/').at(-1))
  checkSlug()
}
$('slug').oninput=()=>{
  customPath=true
  if($('slug').value.trim())setParent(parentOf(readPath()))
  checkSlug()
}
$('pageForm').onsubmit=e=>{
  e.preventDefault()
  const path=checkSlug()
  if(!$('pageForm').reportValidity())return
  const title=$('pageTitle').value.trim()
  checkpoint()
  if(pageMode==='edit'){
    if(path!==currentPath()){
      const changes=moves(path)
      updateLinks(changes)
      for(const page of book.pages){
        const next=changes.get('/'+page.slug)
        if(next)page.slug=next.slice(1)
      }
    }
    site.title=title
  }else{
    if(pageMode==='copy'){
      const {pages,...page}=site
      book.pages.push({...clone(page),slug:path.slice(1),title})
    }else book.pages.push(starter(path.slice(1),title))
    if(pageMode==='link')item().link=path
  }
  $('createPage').close()
  switchPage(path)
  if(pageMode==='link')notify('Button linked. Use Pages to switch back.')
}
canvas.onclick=e=>{
  if(!preview)return
  const anchor=e.target.closest('a')
  if(!anchor)return
  const href=anchor.getAttribute('href')
  if(!href.startsWith('/')){
    anchor.target='_blank'
    anchor.rel='noopener'
    return
  }
  e.preventDefault()
  const path=linkPath(href)
  if(lookup(path))switchPage(path)
  else notify('No page at '+path+'. Create it under Pages.')
}

function playEffect(){
  const el=$('item-'+selected)
  if(!el)return
  if(matchMedia('(prefers-reduced-motion: reduce)').matches){
    notify('Reduced motion is enabled in your system. Animations are paused.')
    return
  }
  if(!item().effect||item().effect==='none'){notify('Choose an animation first.');return}
  el.classList.remove('playing')
  void el.offsetWidth
  el.classList.add('playing')
  const paint=el.querySelector('.paint')
  paint.onanimationend=()=>el.classList.remove('playing')
  if(item().delay)notify('Animation starts after '+item().delay+' s')
}

function extendArticles(){
  const stack=canvas.querySelector('.autoStack')
  const flowing=stack && getComputedStyle(stack).display==='flex'
  const min=flowing?Math.max(canvas.clientHeight,stack.offsetHeight):canvas.clientHeight*screens(site)
  let height=min
  if(preview)arrange(canvas)
  if(!flowing)for(const article of canvas.querySelectorAll('.element')){
    if(!article.classList.contains('article') && !article.style.marginTop)continue
    height=Math.max(height,article.offsetTop+article.offsetHeight+2)
  }
  canvas.style.setProperty('--extended-height',height+'px')
  $('frame').style.height=height*scale+'px'
}
function fit(){
  if(!site)return
  const space=$('space')
  const oldHeight=parseFloat($('frame').style.height)||1
  const fraction=space.scrollTop/oldHeight
  const full=preview && !mobile
  const w=full?space.clientWidth:mobile?390:1280
  const h=full?space.clientHeight:mobile?844:720
  const zoom=preview?0:parseFloat($('zoom').value)/100
  scale=zoom||Math.min(space.clientWidth/w,space.clientHeight/h)||1
  $('backdropSlot').style.setProperty('--view-height',h*scale+'px')
  Object.assign($('backdrop').style,{width:w+'px',height:h+'px',transform:'scale('+scale+')'})
  canvas.style.setProperty('--inverse',1/scale)
  Object.assign($('frame').style,{width:w*scale+'px',height:h*scale*screens(site)+'px'})
  Object.assign(canvas.style,{width:w+'px',height:h+'px',transform:'scale('+scale+')'})
  canvas.style.setProperty('--screen-height',h+'px')
  canvas.style.setProperty('--page-height',h*screens(site)+'px')
  if(site)extendArticles()
  space.scrollTop=fraction*parseFloat($('frame').style.height)
  $('hint').textContent=stacked()?'Auto layout · Turn off to position layers manually':w+' × '+Math.round(h*screens(site))+'   ·   '+Math.round(scale*100)+'%   ·   Drag to move · Alt to ignore guides'
}
$('zoom').onchange=()=>{
  fit()
  if(item())reveal()
  else $('space').scrollLeft=($('space').scrollWidth-$('space').clientWidth)/2
  $('space').focus()
}
new ResizeObserver(fit).observe($('space'))
canvas.addEventListener('load',e=>{
  if(e.target.matches('.formatted img'))extendArticles()
},true)
canvas.addEventListener('toggle',()=>{if(preview)extendArticles()},true)
function paint(){
  canvas.innerHTML=renderLayers(site,!preview)
  extendArticles()
  markSelection()
}
function markSelection(){
  canvas.querySelector('.handle')?.remove()
  canvas.querySelector('.selected')?.classList.remove('selected')
  if(!preview && item()){
    const el=$('item-'+selected)
    el.classList.add('selected')
    if(!stacked())el.insertAdjacentHTML('beforeend','<span class="handle"></span>')
  }
}
// Property edits should not reload other layers' media.
function paintSelection(){
  const el=$('item-'+selected)
  el.previousElementSibling.remove()
  const order=el.style.getPropertyValue('--stack-order')
  el.outerHTML=render(item(),selected,true,order===''?undefined:Number(order))
  markSelection()
  extendArticles()
}
const compact=matchMedia('(max-width:900px)')
function sidebar(side,open){
  document.body.classList.toggle('hide'+side,!open)
  $(side==='Left'?'libraryToggle':'propertiesToggle').setAttribute('aria-expanded',open)
  if(compact.matches && open)sidebar(side==='Left'?'Right':'Left',false)
}
function resetSides(){
  sidebar('Left',!compact.matches)
  sidebar('Right',!compact.matches)
}
compact.onchange=resetSides
resetSides()
for(const [id,side] of [['libraryToggle','Left'],['propertiesToggle','Right']]){
  $(id).onclick=()=>sidebar(side,document.body.classList.contains('hide'+side))
}
function reveal(){
  const el=$('item-'+selected)
  if(!el)return
  const space=$('space'),box=space.getBoundingClientRect(),rect=el.getBoundingClientRect()
  if(rect.left<box.left || rect.right>box.right)space.scrollLeft+=rect.left-box.left-Math.max(0,(space.clientWidth-rect.width)/2)
  if(rect.top<box.top || rect.bottom>box.bottom)space.scrollTop+=rect.top-box.top-Math.max(0,(space.clientHeight-rect.height)/2)
}
function choose(n){
  selected=n
  if(compact.matches)resetSides()
  panel.scrollTop=0
  markSelection();layers();inspect()
  reveal()
  $('space').focus({preventScroll:true})
}
const matches=(i,q)=>!q||[title(i),i.type,i.dropdown?'dropdown':'',i.text,i.alt,i.link].some(v=>v?.toLowerCase().includes(q))
let moving
function layers(){
  const list=$('layers'),q=$('filter').value.trim().toLowerCase()
  list.replaceChildren()
  site.items.forEach((i,n)=>{
    if(!matches(i,q))return
    const btn=document.createElement('button')
    btn.dataset.index=n
    const icon=document.createElement('i')
    icon.setAttribute('aria-hidden','true')
    icon.textContent=i.dropdown?'⌄':{image:'▧',video:'▷',text:'T',button:'▭',shape:'○'}[i.type]
    const name=document.createElement('span')
    name.textContent=title(i)
    btn.title=title(i)+' · Drag to reorder'
    btn.append(icon,name)
    btn.classList.toggle('active',n===selected)
    btn.setAttribute('aria-pressed',n===selected)
    btn.onclick=()=>choose(n)
    btn.draggable=true
    btn.ondragstart=e=>{
      moving=n
      e.dataTransfer.effectAllowed='move'
      e.dataTransfer.setData('text/plain',title(i))
    }
    btn.ondragover=e=>{
      if(moving==null||moving===n)return
      e.preventDefault()
      btn.classList.add('drop')
    }
    btn.ondragleave=()=>btn.classList.remove('drop')
    btn.ondragend=()=>{moving=null;list.querySelector('.drop')?.classList.remove('drop')}
    btn.ondrop=e=>{
      e.preventDefault()
      if(moving==null||moving===n)return
      checkpoint()
      site.items.splice(n,0,site.items.splice(moving,1)[0])
      moving=null
      selected=n
      paint()
      choose(n)
      status()
    }
    list.prepend(btn)
  })
  $('count').textContent=(q?list.childElementCount+' / ':'')+site.items.length
  if(!list.childElementCount)list.textContent=q?'No matching layers':'Insert a layer to get started.'
}
$('filter').oninput=layers
$('filter').onkeydown=e=>{
  if(e.key==='Enter')$('layers').querySelector('button')?.click()
}
$('help').onclick=()=>$('shortcuts').showModal()
$('find').querySelector('kbd').textContent=navigator.platform.includes('Mac')?'⌘ K':'Ctrl K'
$('find').onclick=()=>{
  $('query').value=''
  search()
  $('finder').showModal()
}
function search(){
  const list=$('results'),q=$('query').value.trim().toLowerCase()
  list.replaceChildren()
  function result(label,detail,path,n){
    const button=document.createElement('button')
    button.textContent=label
    const hint=document.createElement('small')
    hint.textContent=detail
    button.append(hint)
    button.onclick=()=>{
      $('finder').close()
      if(path!==currentPath())switchPage(path)
      $('filter').value=''
      choose(n??-1)
      if(n==null)$('space').scrollTo(0,0)
    }
    list.append(button)
  }
  for(const path of paths()){
    const page=lookup(path)
    const label=page.title||'Home'
    if((label+' '+path).toLowerCase().includes(q))result(label,'Page · '+path,path)
  }
  for(const path of new Set([currentPath(),...paths()])){
    if(!q && path!==currentPath())continue
    lookup(path).items.forEach((i,n)=>{
      if(matches(i,q))result(title(i),(i.dropdown?'Dropdown':i.type)+' · '+path,path,n)
    })
  }
  if(!list.firstChild)list.textContent='No matching pages or layers'
  else list.firstChild.classList.add('active')
  list.scrollTop=0
}
$('query').oninput=search
$('query').onkeydown=e=>{
  const active=$('results').querySelector('.active')
  if(!active)return
  if(e.key==='Enter'){e.preventDefault();active.click();return}
  if(!['ArrowDown','ArrowUp'].includes(e.key))return
  e.preventDefault()
  const next=e.key==='ArrowDown'?active.nextElementSibling:active.previousElementSibling
  if(!next)return
  active.classList.remove('active')
  next.classList.add('active')
  next.scrollIntoView({block:'nearest'})
}
function refresh(){
  pages()
  $('screens').value=screens(site)
  $('background').value=site.background
  updateBackdrop()
  $('autoMobile').checked=autoMobile(site)
  $('autoLabel').hidden=!mobile
  $('snapLabel').hidden=stacked()
  document.body.classList.toggle('stacked',stacked())
  $('desktop').classList.toggle('active',!mobile)
  $('mobile').classList.toggle('active',mobile)
  $('desktop').setAttribute('aria-pressed',!mobile)
  $('mobile').setAttribute('aria-pressed',mobile)
  $('editPreview').hidden=!preview || site===previewOrigin.site
  $('previewDevice').textContent=mobile?'Desktop':'Mobile'
  fit();paint();layers();inspect();status()
}
$('autoMobile').onchange=()=>{
  checkpoint()
  site.autoMobile=$('autoMobile').checked
  refresh()
  $('space').scrollTo(0,0)
}
function changeDevice(phone){
  mobile=phone
  refresh()
  $('space').scrollTo(0,0)
}
$('desktop').onclick=()=>changeDevice(false)
$('mobile').onclick=()=>changeDevice(true)
function togglePreview(){
  const space=$('space')
  if(!preview)previewOrigin={site,selected,mobile,x:space.scrollLeft,y:space.scrollTop,filter:$('filter').value,scroll:panel.scrollTop}
  preview=!preview
  document.body.classList.toggle('previewing',preview)
  if(preview){
    if(matchMedia('(prefers-reduced-motion: reduce)').matches)notify('Reduced motion is enabled. Animations are paused.')
    refresh()
    replayBackdrop()
    space.scrollTo(0,0)
    $('exit').focus()
  }else{
    site=previewOrigin.site
    selected=previewOrigin.selected
    mobile=previewOrigin.mobile
    $('filter').value=previewOrigin.filter
    refresh()
    space.scrollTo(previewOrigin.x,previewOrigin.y)
    panel.scrollTop=previewOrigin.scroll
    $('preview').focus()
  }
}
$('editPreview').onclick=()=>{
  previewOrigin={site,selected,mobile,x:0,y:0,scroll:0,filter:''}
  togglePreview()
}
$('previewDevice').onclick=()=>{mobile=!mobile;refresh()}
$('preview').onclick=$('exit').onclick=togglePreview
function replayBackdrop(){
  const clip=$('backdrop').querySelector('video')
  if(!clip)return
  clip.currentTime=0
  clip.play().catch(()=>{})
}
function refreshPreview(){
  replayBackdrop()
  $('space').scrollTop=0
  paint()
}
$('refreshPreview').onclick=refreshPreview
$('background').oninput=e=>{
  if(!e.target.editing)checkpoint()
  e.target.editing=true
  site.background=e.target.value
  $('frame').style.background=site.background
  status()
}
$('background').onchange=e=>e.target.editing=false

function updateBackdrop(){
  $('frame').style.background=site.background
  for(const [key,value] of Object.entries(backdropStyle(site)))$('backdrop').style.setProperty(key,value)
  const src=backdropVideo(site)
  let clip=$('backdrop').querySelector('video')
  if(!src)clip?.remove()
  else{
    if(!clip){
      clip=document.createElement('video')
      clip.className='backdropVideo'
      clip.muted=clip.playsInline=clip.autoplay=true
      $('backdrop').append(clip)
    }
    clip.loop=site.backgroundLoop!==false
    if(clip.getAttribute('src')!==src)clip.src=src
    else if(clip.loop && clip.ended)replayBackdrop()
  }
  $('backdropPlayback').hidden=!src
  $('backgroundLoop').checked=site.backgroundLoop!==false
  $('backgroundFit').querySelector('[value="tile"]').disabled=!!src
  $('chooseBackdrop').textContent=site.backgroundImage?'Replace media':'Add background media'
  $('backdropOptions').hidden=!site.backgroundImage
  $('backgroundFit').value=site.backgroundFit||'cover'
  $('backgroundPosition').value=site.backgroundPosition||'center'
  $('backgroundOpacity').value=site.backgroundOpacity??100
  $('backdropPercent').textContent=$('backgroundOpacity').value+'%'
}
$('chooseBackdrop').onclick=()=>$('backdropFile').click()
$('backdropFile').onchange=async e=>{
  const original=e.target.files[0]
  e.target.value=''
  if(!original)return
  const target=site
  $('chooseBackdrop').disabled=true
  $('chooseBackdrop').textContent='Importing…'
  try{
    const video=original.type.startsWith('video/') || /\.(mp4|webm)$/i.test(original.name)
    let url
    if(video){
      url=(await importClip(original)).url
    }else{
      const file=await uploadable(original)
      const bitmap=await readImage(file)
      bitmap.close()
      url=(await request('upload',file)).url
    }
    if(site!==target || preview)return notify('Page changed. Choose the background again on the intended page.')
    checkpoint()
    if(video && site.backgroundFit==='tile')site.backgroundFit='cover'
    if(!video)delete site.backgroundLoop
    site.backgroundImage=url
    updateBackdrop()
    status()
  }catch(err){notify(err.message)}
  finally{$('chooseBackdrop').disabled=false;updateBackdrop()}
}
$('removeBackdrop').onclick=()=>{
  checkpoint()
  for(const key of ['backgroundImage','backgroundFit','backgroundPosition','backgroundOpacity','backgroundLoop'])delete site[key]
  updateBackdrop()
  status()
}
$('backgroundLoop').onchange=e=>{
  checkpoint()
  site.backgroundLoop=e.target.checked
  updateBackdrop()
  status()
}
for(const key of ['backgroundFit','backgroundPosition','backgroundOpacity']){
  const control=$(key)
  control.oninput=()=>{
    if(!control.editing)checkpoint()
    control.editing=true
    site[key]=control.type==='range'?+control.value:control.value
    updateBackdrop()
    status()
  }
  control.onchange=()=>control.editing=false
}

function changeHeight(value){
  const height=clamp(round(value),1,100)
  $('screens').value=height
  if(height===screens(site))return
  if(height<screens(site) && site.items.some(i=>Math.max(i.y,i.mobile?.y??0)>height*100)){
    if(!confirm('Some layers will be outside the shorter page. They will stay in Layers. Shorten anyway?')){
      $('screens').value=screens(site)
      return
    }
  }
  checkpoint()
  site.screens=height
  refresh()
}
$('screens').onchange=e=>changeHeight(+e.target.value)
$('extend').onclick=()=>{
  changeHeight(screens(site)+1)
  $('space').scrollTop=$('space').scrollHeight
}
function visibleX(){
  const rect=canvas.getBoundingClientRect()
  const space=$('space').getBoundingClientRect()
  return round(((Math.max(rect.left,space.left)+Math.min(rect.right,space.right))/2-rect.left)*100/rect.width)
}
function visibleCenter(){
  const frame=$('frame').getBoundingClientRect()
  const space=$('space').getBoundingClientRect()
  return round(((Math.max(frame.top,space.top)+Math.min(frame.bottom,space.bottom))/2-frame.top)*100/(scale*canvas.clientHeight))
}
function add(type,extras={},record=true){
  if(record)checkpoint()
  site.autoMobile??=autoMobile(site)
  $('filter').value=''
  const [r,g,b]=site.background.slice(1).match(/../g).map(value=>parseInt(value,16))
  const ink=.299*r+.587*g+.114*b>150?'#101116':'#ffffff'
  const dropdown=type==='dropdown'
  if(dropdown){
    type='text'
    extras={dropdown:true,summary:'Dropdown title',text:'Your text',size:20,bold:false,align:'left',lineHeight:1.45,
      w:65,mobile:{w:90,size:17},fill:ink==='#ffffff'?'#252832':'#f2f4f7',radius:10}
  }
  const defaults={
    text:{text:'Your text',size:48,color:ink,bold:true,w:55,mobile:{w:85,size:28}},
    shape:{fill:'#97ecd4',radius:18,w:24,h:28,mobile:{w:65,h:22}},
    button:{text:'Click me',size:20,color:'#122824',fill:'#97ecd4',radius:12,bold:true,w:16,h:8,mobile:{w:48,h:7,size:16}},
    image:{w:40,h:50,mobile:{w:80}}
  }
  selected=site.items.push({type,x:visibleX(),y:visibleCenter(),...defaults[type],...extras})-1
  if(!record)return
  refresh()
  if(stacked())reveal()
  if(type==='text'){
    sidebar('Right',true)
    if($('text'))$('text').closest('details').open=true
    if(dropdown)$('summary').closest('details').open=true
  }else if(compact.matches)resetSides()
  if(dropdown)$('summary').select()
  else if(type==='text')$('text')?.select()
  else $('space').focus({preventScroll:true})
}
document.querySelectorAll('[data-add]').forEach(btn=>btn.onclick=()=>{
  const type=btn.dataset.add
  if(type==='video')$('videoFile').click()
  else if(type==='image')$('file').click()
  else add(type)
})
const IMAGE_LIMIT=8*1024*1024
async function readImage(file){
  try{return await createImageBitmap(file)}
  catch{throw Error('Cannot read '+file.name+'. Use PNG, JPEG, GIF or WebP.')}
}
// Browsers paste pictures as PNG, so a copied photo can exceed the limit. Re-encode it, keeping GIF and WebP as they are.
async function uploadable(file){
  const known=['image/png','image/jpeg','image/gif','image/webp'].includes(file.type)
  if(known && file.size<=IMAGE_LIMIT)return file
  if(['image/gif','image/webp'].includes(file.type))throw Error(file.name+' is larger than 8 MB.')
  const bitmap=await readImage(file)
  try{
    for(const [type,scale] of [...known?[]:[['image/png',1]],...[1,.75,.5,.35,.25].map(s=>['image/webp',s])]){
      const canvas=new OffscreenCanvas(Math.max(1,Math.round(bitmap.width*scale)),Math.max(1,Math.round(bitmap.height*scale)))
      canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height)
      const blob=await canvas.convertToBlob({type,quality:.9})
      if(blob.size<=IMAGE_LIMIT)return new File([blob],file.name.replace(/\.\w+$/,'')+'.'+blob.type.slice(6),{type:blob.type})
    }
  }finally{bitmap.close()}
  throw Error(file.name+' is too large to add.')
}
// Add pictures in one undo step, at the visible center or at a point picked in the context menu.
async function addImages(files,point=null){
  const page=currentPath(),images=[]
  let note=''
  for(const original of files){
    const file=await uploadable(original)
    if(file!==original)note='Saved '+original.name+' as '+file.type.slice(6).toUpperCase()+(original.size>IMAGE_LIMIT?' to fit the 8 MB limit.':'.')
    const bitmap=await readImage(file)
    const ratio=bitmap.width/bitmap.height
    bitmap.close()
    const {url}=await request('upload',file)
    images.push({src:url,ratio,name:original.name,alt:''})
  }
  if(page!==currentPath()||preview){notify('Page changed. Add the image again on the intended page.');return}
  checkpoint()
  const at=point||{x:visibleX(),y:visibleCenter()}
  images.forEach((image,n)=>{
    add('image',image,false)
    Object.assign(position(item()),{x:round(clamp(at.x+3*n,0,100)),y:round(clamp(at.y+3*n,0,screens(site)*100))})
  })
  refresh()
  if(compact.matches)resetSides()
  if(stacked())reveal()
  if(note)notify(note)
}
$('file').onchange=async e=>{
  const files=[...e.target.files]
  e.target.value=''
  if(files.length)addImages(files).catch(err=>notify(err.message))
}
// Import a group in one undo step. Every tile remains a normal movable layer.
function checkClipSize(file){
  if(file.size>25*1024*1024)throw Error(file.name+' exceeds 25 MiB. Trim or compress it first.')
}
async function importClip(file){
  checkClipSize(file)
  const {url,converted}=await request('video',file)
  const ratio=await readClip(url,file.name)
  if(converted)notify('Converted '+file.name+' to H.264 locally. Your original is unchanged.')
  return {url,ratio}
}
function readClip(src,name){
  return new Promise((resolve,reject)=>{
    const el=document.createElement('video')
    const done=ok=>{
      clearTimeout(timeout)
      if(ok && el.videoWidth)resolve(el.videoWidth/el.videoHeight)
      else reject(Error('Cannot play '+name+'. Try H.264 MP4 or WebM.'))
    }
    const timeout=setTimeout(()=>done(false),10000)
    el.onloadedmetadata=()=>done(true)
    el.onerror=()=>done(false)
    el.preload='metadata'
    el.src=src
  })
}
async function toggleVideoRatio(layer){
  if(layer.ratio){
    checkpoint()
    delete layer.ratio
  }else{
    const video=$('item-'+selected).querySelector('video')
    const button=$('snapVideo')
    button.disabled=true
    try{
      const ratio=video.videoHeight && video.videoWidth
        ? video.videoWidth/video.videoHeight
        : await readClip(layer.src,layer.name||'video')
      if(item()!==layer || preview || !button.isConnected)return
      checkpoint()
      layer.ratio=ratio
    }catch(error){
      notify(error.message)
      return
    }finally{button.disabled=false}
  }
  paintSelection()
  inspect()
  status()
}
const videoTool=document.querySelector('[data-add="video"]')
$('videoFile').onchange=async e=>{
  const files=[...e.target.files]
  e.target.value=''
  if(!files.length)return
  const page=currentPath(),clips=[]
  videoTool.disabled=true
  const label=videoTool.innerHTML
  videoTool.textContent='Importing…'
  try{
    for(const file of files)checkClipSize(file)
    for(const file of files){
      notify('Importing '+file.name+'…')
      const {url,ratio}=await importClip(file)
      clips.push({src:url,name:file.name,ratio})
    }
    if(page!==currentPath()||preview){notify('Page changed. Select the clips again on the intended page.');return}
    checkpoint()
    site.autoMobile??=autoMobile(site)
    const group=clips.length>1
    const cols=Math.ceil(Math.sqrt(clips.length)),rows=Math.ceil(clips.length/cols)
    const center=visibleCenter()
    clips.forEach(({src,name,ratio},n)=>{
      const col=n%cols,row=Math.floor(n/cols)
      const x=50+(col-(Math.min(cols,clips.length-row*cols)-1)/2)*94/cols
      const y=center+(row-(rows-1)/2)*88/rows
      const mobileCols=clips.length>3?2:1
      const mobileRows=Math.ceil(clips.length/mobileCols)
      const mobile={
        x:mobileCols===1 || (n===clips.length-1 && n%2===0)?50:26+48*(n%2),
        y:round(center+(Math.floor(n/mobileCols)-(mobileRows-1)/2)*86/mobileRows),
        w:mobileCols===1?90:46,h:round(Math.min(30,81/mobileRows))
      }
      selected=site.items.push({type:'video',src,name,alt:'',x:round(x),y:round(y),
        w:group?round(90/cols):50,h:group?round(83/rows):round(Math.min(78,50*16/9/ratio)),
        mobile,autoplay:group,muted:group,loopVideo:group,controls:!group,fit:group?'cover':'contain'})-1
    })
    $('filter').value=''
    if(compact.matches)resetSides()
    refresh()
    reveal()
    panel.scrollTop=0
    notify(group?'Clips arranged in a grid. Use Preview to play them.':'Video added. Use Preview to play it.')
  }catch(error){notify(error.message)}
  finally{videoTool.disabled=false;videoTool.innerHTML=label}
}

// Keep object data in this editor tab. Copying an object also puts a marker on the system
// clipboard, so Ctrl+V can tell whether the object or a picture from another app came last.
let clipboard=null, pasteCount=0
const menu=$('objectMenu')
const OBJECT_TYPE='application/x-luna-editor-object', tabToken=crypto.randomUUID()
function claimClipboard(){
  const write=e=>{e.preventDefault();e.clipboardData.setData(OBJECT_TYPE,tabToken)}
  document.addEventListener('copy',write,true)
  try{document.execCommand('copy')}finally{document.removeEventListener('copy',write,true)}
}
// A menu click gets no paste event, so read clipboard pictures directly. The browser may ask for permission once.
async function pasteHere(point){
  const images=[]
  let blocked=false
  try{
    for(const entry of await navigator.clipboard.read()){
      const type=entry.types.find(type=>type.startsWith('image/'))
      if(type)images.push(new File([await entry.getType(type)],'image.'+type.slice(6),{type}))
    }
  }catch(err){blocked=err.name==='NotAllowedError'}
  if(images.length)return addImages(images,point).catch(err=>notify(err.message))
  if(clipboard)return action('paste',point)
  notify(blocked?'Clipboard access is blocked. Press Ctrl+V to paste a picture.':'Copy a picture or an object first.')
}
function insertCopy(source,offset=0,point=null){
  site.autoMobile??=autoMobile(site)
  const copy=clone(source)
  const maxY=screens(site)*100
  for(const box of [copy,copy.mobile].filter(Boolean)){
    if(offset && box.x!=null){
      box.xEdge=null
      box.x=round(clamp(box.x+(box.x>85?-offset:offset),0,100))
    }
    if(box.y!=null && (offset || box.y>maxY)){
      box.yEdge=null
      box.y=box.y>maxY?visibleCenter():round(clamp(box.y+(box.y>maxY-15?-offset:offset),0,maxY))
    }
  }
  if(point)Object.assign(position(copy),point,{xEdge:null,yEdge:null})
  selected=site.items.push(copy)-1
}
function action(kind,point=null){
  if(kind!=='paste' && !item())return
  if(kind==='copy'||kind==='cut'){
    clipboard=clone(item())
    claimClipboard()
    pasteCount=kind==='cut'?0:1
    if(kind==='copy'){notify('Object copied');return}
  }
  if(kind==='paste' && !clipboard)return
  checkpoint()
  const items=site.items
  if(kind==='delete'||kind==='cut'){
    items.splice(selected,1)
    selected=Math.min(selected,items.length-1)
    if(kind==='cut')notify('Object cut')
  }else if(kind==='paste'){
    insertCopy(clipboard,point?0:3*pasteCount,point)
    pasteCount=pasteCount%5+1
  }else if(kind==='duplicate'){
    insertCopy(item(),3)
  }else if(kind==='reset')delete item().mobile
  else{
    const next=kind==='front'?items.length-1:kind==='back'?0:clamp(selected+(kind==='up'?1:-1),0,items.length-1)
    items.splice(next,0,items.splice(selected,1)[0])
    selected=next
  }
  refresh()
  if(kind==='paste'||kind==='duplicate'){reveal();$('space').focus({preventScroll:true})}
}

function closeMenu(){
  if(menu.contains(document.activeElement)){
    const button=$('layers').querySelector('.active')
    const target=menu.fromLayers && button?button:$('space')
    target.focus({preventScroll:true})
  }
  menu.hidden=true
}
function showMenu(event,index,point){
  if(preview || drag || !site)return
  event.preventDefault()
  menu.fromLayers=$('layers').contains(event.target)
  const anchor=event.target.getBoundingClientRect()
  selected=index
  markSelection();layers();inspect()
  menu.replaceChildren()
  function entry(label,shortcut,run,disabled=false){
    const button=document.createElement('button')
    button.type='button'
    button.setAttribute('role','menuitem')
    button.textContent=label
    button.disabled=disabled
    if(shortcut){
      const key=document.createElement('kbd')
      key.textContent=shortcut
      button.append(key)
    }
    button.onclick=()=>{closeMenu();run()}
    menu.append(button)
  }
  const divide=()=>menu.append(document.createElement('hr'))
  if(item()){
    if(['text','button'].includes(item().type)){
      entry('Edit text','',editText)
      divide()
    }
    entry('Cut','Ctrl+X',()=>action('cut'))
    entry('Copy','Ctrl+C',()=>action('copy'))
    entry('Duplicate','Ctrl+D',()=>action('duplicate'))
  }
  entry(point?'Paste here':'Paste','Ctrl+V',()=>pasteHere(point),!clipboard && !navigator.clipboard?.read)
  divide()
  if(item()){
    const first=selected===0,last=selected===site.items.length-1
    entry('Bring to front','',()=>action('front'),last)
    entry('Bring forward','',()=>action('up'),last)
    entry('Send backward','',()=>action('down'),first)
    entry('Send to back','',()=>action('back'),first)
    divide()
    entry('Delete','Del',()=>action('delete'))
    menu.lastChild.classList.add('danger')
  }else{
    entry('Undo','Ctrl+Z',()=>$('undo').click(),!undo.length)
    entry('Redo','Ctrl+Shift+Z',()=>$('redo').click(),!redo.length)
  }
  menu.hidden=false
  menu.style.left=clamp(event.clientX||anchor.left,6,innerWidth-menu.offsetWidth-6)+'px'
  menu.style.top=clamp(event.clientY||anchor.bottom,6,innerHeight-menu.offsetHeight-6)+'px'
  menu.querySelector('button:enabled')?.focus({preventScroll:true})
}
function canvasPoint(e){
  const rect=canvas.getBoundingClientRect()
  return {
    x:round(clamp((e.clientX-rect.left)*100/rect.width,0,100)),
    y:round(clamp((e.clientY-rect.top)*100/rect.height,0,screens(site)*100))
  }
}
$('frame').oncontextmenu=e=>{
  const el=e.target.closest('.element')
  showMenu(e,el?Number(el.dataset.index):-1,canvasPoint(e))
}
$('frame').ondragover=e=>{
  if(!preview && e.dataTransfer.types.includes('Files'))e.preventDefault()
}
$('frame').ondrop=e=>{
  if(preview || !e.dataTransfer.files.length)return
  e.preventDefault()
  const images=[...e.dataTransfer.files].filter(file=>file.type.startsWith('image/'))
  if(!images.length)return notify('Drop image files here. Use Insert for videos.')
  addImages(images,canvasPoint(e)).catch(err=>notify(err.message))
}
$('layers').oncontextmenu=e=>{
  const button=e.target.closest('button')
  if(button)showMenu(e,Number(button.dataset.index),null)
}
menu.oncontextmenu=e=>e.preventDefault()
document.addEventListener('pointerdown',e=>{if(!menu.contains(e.target))closeMenu()},true)
document.addEventListener('wheel',e=>{if(!menu.contains(e.target))closeMenu()},{capture:true,passive:true})
window.addEventListener('resize',closeMenu)
window.addEventListener('blur',closeMenu)
function menuKey(e){
  const buttons=[...menu.querySelectorAll('button:enabled')]
  if(['ArrowUp','ArrowDown'].includes(e.key)){
    e.preventDefault()
    const next=buttons.indexOf(document.activeElement)+(e.key==='ArrowDown'?1:-1)
    buttons[(next+buttons.length)%buttons.length]?.focus()
    return true
  }
  if(['Enter',' '].includes(e.key))return true
  closeMenu()
  return e.key==='Escape'||e.key==='Tab'
}

const alignments=['Left','Center','Right','Top','Middle','Bottom']
function alignTools(){
  return '<div class="alignButtons">'+alignments.map((name,n)=>{
    const vertical=n>2
    const stop=n%3
    const x=[2,12,22][stop]
    const icon='<svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><g transform="'+(vertical?'matrix(0 1 1 0 0 0)':'')+'"><path stroke="currentColor" d="M'+x+' 2v20"/><rect x="'+[4,5,6][stop]+'" y="5" width="14" height="5" rx="1"/><rect x="'+[4,8,12][stop]+'" y="14" width="8" height="5" rx="1"/></g></svg>'
    return '<button data-align="'+n+'" title="Align to page · '+name+'">'+icon+name+'</button>'
  }).join('')+'</div>'
}
function bounds(el){
  const rect=el.getBoundingClientRect(),base=canvas.getBoundingClientRect()
  return {x:(rect.left+rect.width/2-base.left)*100/base.width,y:(rect.top+rect.height/2-base.top)*100/base.height,
    halfX:rect.width*50/base.width,halfY:rect.height*50/base.height}
}
function alignPage(index){
  const vertical=index>=3
  const key=vertical?'y':'x'
  const limit=vertical?100*screens(site):100
  const rect=bounds($('item-'+selected))
  const half=vertical?rect.halfY:rect.halfX
  const articleTop=vertical && (item().article||item().dropdown)
  checkpoint()
  const pos=position(item())
  pos[key]=round(clamp([half,limit/2,limit-half][index%3]-(articleTop?half:0),0,limit))
  pos[key+'Edge']=articleTop?null:['start',null,'end'][index%3]
  refresh()
  reveal()
}
function snapTargets(el){
  const targets={x:[],y:[]}
  function add(axis,center,half){
    // A guide can match either edge or the center of the moving layer.
    targets[axis].push(center,center-half,center+half)
  }
  add('x',50,50)
  add('y',screens(site)*50,screens(site)*50)
  for(let n=0;n<screens(site);n++){
    const end=Math.min(n+1,screens(site))
    targets.y.push(n*100,(n+end)*50)
  }
  for(const other of canvas.querySelectorAll('.element')){
    if(other===el)continue
    const b=bounds(other)
    add('x',b.x,b.halfX)
    add('y',b.y,b.halfY)
  }
  return targets
}
function snapAxis(axis,value,half,enabled){
  const limit=axis==='x'?100:screens(site)*100
  const pixels=(axis==='x'?canvas.clientWidth:canvas.clientHeight)*scale/100
  let closest=8,center=value,line,edge=null
  if(enabled){
    for(const target of drag.targets[axis]){
      for(const offset of [0,-half,half]){
        const candidate=target-offset
        const distance=Math.abs(candidate-value)*pixels
        if(candidate<0||candidate>limit||distance>=closest)continue
        closest=distance
        center=candidate
        line=target
        edge=target===0&&offset===-half?'start':target===limit&&offset===half?'end':null
      }
    }
  }
  return {value:round(clamp(center,0,limit)),line,edge}
}
function guide(axis,line){
  if(line==null)return
  const node=document.createElement('div')
  node.className='guide '+axis
  node.style[axis==='x'?'left':'top']='clamp(0px, '+line+'%, '+(axis==='x'?'100%':'var(--page-height)')+' - 2px)'
  canvas.append(node)
}
const typing=el=>el.isContentEditable || (['INPUT','SELECT','TEXTAREA'].includes(el.tagName) && el!==$('pages'))
document.addEventListener('paste',e=>{
  if(preview || document.querySelector('dialog[open]'))return
  if(e.target!==$('text')){
    if(typing(e.target))return
    const images=[...e.clipboardData.files].filter(file=>file.type.startsWith('image/'))
    const object=clipboard && (!images.length || e.clipboardData.getData(OBJECT_TYPE)===tabToken)
    if(!object && !images.length)return
    e.preventDefault()
    closeMenu()
    if(object)action('paste')
    else addImages(images).catch(err=>notify(err.message))
    return
  }
  if(item()?.type!=='text')return
  const file=e.clipboardData.files[0]
  if(file){e.preventDefault();editText({file});return}
  const html=e.clipboardData.getData('text/html')
  const text=e.clipboardData.getData('text/plain')
  if(!html && text.length<300 && !text.includes('\n'))return
  e.preventDefault()
  const {selectionStart:start,selectionEnd:end}=e.target
  editText({html,text,start,end})
})
async function editText(paste){
  const target=item()
  try{
    const {openWriter}=await import('/editor/src/rich-editor.js')
    if(item()!==target)return
    openWriter(target,site.background,updates=>{
      checkpoint()
      site.autoMobile??=autoMobile(site)
      Object.assign(target,updates)
      refresh()
      if(updates.article)$('space').scrollTop=0
    },paste?.file||paste?.text!==undefined?paste:null,request)
  }catch(err){
    console.error(err)
    notify('Could not open the formatting tools. Reload the editor and try again.')
  }
}

const collapsed=new Set(['Animation','Align to page','Link'])
function inspect(){
  const focus=panel.contains(document.activeElement)?document.activeElement.id:null
  const i=item()
  if(!i){
    panel.innerHTML='<section><h2>Properties</h2><small>Select a layer or insert an element to edit its appearance.</small></section>'
    return
  }
  const box=layout(i)
  const values={}
  function field(key,label,type,value,min=0,max=100){
    values[key]=value
    let control
    if(Array.isArray(type))control='<select>'+type.map(v=>'<option>'+v+'</option>').join('')+'</select>'
    else if(type==='area')control='<textarea rows="2"></textarea>'
    else control='<input type="'+type+'" min="'+min+'" max="'+max+'" step="any">'
    return '<label class="'+(['color','checkbox'].includes(type)?'row':'')+'">'+label+control.replace(/^<(\w+)/,'<$1 id="'+key+'"')+'</label>'
  }
  const numeric=(key,label,value,min,max)=>field(key,label,'number',value,min,max)
  const grid=(...fields)=>'<div class="grid">'+fields.join('')+'</div>'
  const section=(label,...fields)=>'<details '+(collapsed.has(label)?'':'open')+'><summary>'+label+'</summary><section>'+fields.join('')+'</section></details>'
  const btn=(key,label,disabled=false)=>'<button id="'+key+'" '+(disabled?'disabled':'')+'>'+label+'</button>'
  let html=section('Layer · '+(i.dropdown?'Dropdown':i.type),
    field('layerName','Layer name','text',i.layerName||''),
    '<div class="row">'+btn('duplicate','Duplicate')+btn('delete','Delete')+'</div>',
    '<div class="row">'+btn('down','↓ Back',!selected)+btn('up','↑ Forward',selected===site.items.length-1)+'</div>')
  if(i.type==='video')html+=section('Playback',
    field('alt','Video description','text',i.alt||''),
    btn('snapVideo',i.ratio?'Unlock video ratio':'Snap to video ratio'),
    i.ratio?'<small>Locked to the original proportions on desktop and mobile. Drag the corner to resize.</small>':
      field('fit','Fit in frame',['contain','cover'],i.fit||'contain'),
    field('autoplay','Autoplay muted','checkbox',i.autoplay),
    field('muted','Muted','checkbox',i.muted),
    field('loopVideo','Loop','checkbox',i.loopVideo),
    field('controls','Show controls','checkbox',i.controls!==false),
    i.ratio?'':'<small>Snap fits the whole video inside this frame. Cover crops the clip. Contain can leave bars.</small>')
  if(i.type==='text')html+=section('Dropdown',
    field('dropdown','Collapsible body','checkbox',i.dropdown),
    i.dropdown?field('summary','Title','text',i.summary||''):'',
    i.dropdown?grid(field('titleFont','Title font',['Same as body',...fonts],i.titleFont||'Same as body'),
      numeric('titleSize','Title size (px)',box.titleSize??box.size,1,300)):'',
    i.dropdown?field('startOpen','Start expanded','checkbox',i.startOpen):'',
    i.dropdown?'<small>Click the title in Preview to show or hide the body.</small>':'')
  if(!stacked())html+=section('Align to page',alignTools())
  const links=section('Link','<label>Destination<select id="destination"></select></label>',
    field('link','Address','text',i.link||''),'<small id="linkHint"></small>',
    i.type==='button'?btn('linkNew','+ Create linked page'):'')
  if(i.type==='button')html+=links
  if(['text','button'].includes(i.type))html+=section('Typography',
    '<button id="formatText" class="primary">'+(i.dropdown?'Edit dropdown body':'Edit &amp; format text')+'</button>',
    i.rich?btn('plain','Convert to plain text'):field('text','Content','area',i.text),
    field('font',i.dropdown?'Body font':'Font',fonts,i.font||fonts[0]),
    grid(numeric('size',i.dropdown?'Body size (px)':'Size (px)',box.size,1,300),field('align','Align',['center','left','right','justify'],i.align||'center')),
    grid(numeric('lineHeight','Line spacing',i.lineHeight??1.2,.5,5),numeric('paragraphGap','Paragraph gap (em)',paragraphGap(i),0,5)),
    numeric('tracking','Letter space (%)',i.tracking??0,-30,200),
    field('casing','Case',['none','uppercase','lowercase','capitalize'],i.casing||'none'),
    field('bold','Bold all','checkbox',i.bold),field('color','Text color','color',i.color))
  if(['text','button'].includes(i.type))html+=section('Text effects','<div class="fxControls" id="layerEffects"></div>')
  html+=section('Drop shadow',
    field('dropShadow','Enable drop shadow','checkbox',i.dropShadow),
    '<div id="dropOptions" '+(i.dropShadow?'':'hidden')+'>'+
    field('dropColor','Shadow color','color',i.dropColor||'#000000')+
    grid(numeric('dropX','Horizontal (px)',i.dropX??4,-100,100),numeric('dropY','Vertical (px)',i.dropY??4,-100,100),
      numeric('dropBlur','Blur (px)',i.dropBlur??2),numeric('dropOpacity','Opacity (%)',i.dropOpacity??75))+
    '<small>Set blur to 0 for a sharp shadow. Applies to the entire layer.</small></div>')
  if(i.type==='image')html+=section('Image',field('alt','Image description','text',i.alt))
  if(stacked())html+=section('Mobile layout','<small>Desktop positions set the reading order. Auto layout adjusts widths, font sizes and spacing. Turn it off above to use manual mobile settings.</small>')
  else html+=section(mobile?'Mobile layout':'Layout',
    grid(numeric('x','Center X (%)',box.x),numeric('y',i.article||i.dropdown?'Top Y (%)':'Center Y (%)',box.y,0,screens(site)*100),
      numeric('w',i.ratio?'Max width (%)':'Width (%)',box.w,1,300),
      i.type==='text'?'':numeric('h',i.ratio?'Max height (%)':'Height (%)',box.h,1,300)),
    mobile?'<small>Position, size and font size apply to mobile only.</small>'+btn('reset','Use desktop layout'):'')
  html+=section('Style',
    grid(numeric('angle','Rotation (°)',i.angle??0,-360,360),numeric('opacity','Opacity (%)',i.opacity??100)),
    i.type!=='image'?field('fill','Background','color',i.fill||'#101116')+(i.type==='text'?btn('clear','Clear background'):''):'',
    numeric('radius','Corner radius (px)',i.radius??0,0,1000))
  html+=section('Animation',field('effect','On page load',effects,i.effect||'none'),
    grid(numeric('duration','Duration (s)',i.duration??1,.05,120),numeric('delay','Delay (s)',i.delay??0,0,120)),
    ['float','pulse','spin'].includes(i.effect)?'<small>This animation repeats.</small>':field('loop','Repeat','checkbox',i.loop),
    btn('play','▷ Replay on canvas'),'<small>Use Preview to test links and all animations together.</small>')
  if(i.type!=='button')html+=i.type==='video'?'<div hidden>'+links+'</div>':links
  panel.innerHTML=html
  if($('layerEffects'))mountEffects($('layerEffects'),i.textEffects,(value,first)=>{
    if(first)checkpoint()
    i.textEffects=value
    paintSelection()
    status()
  })
  if(stacked()){
    for(const id of ['angle','size','titleSize']){
      const el=$(id)
      if(el)el.closest('label').hidden=true
    }
  }
  for(const group of panel.querySelectorAll('details')){
    const label=group.firstElementChild.textContent
    group.ontoggle=()=>{
      if(!group.isConnected)return
      if(group.open)collapsed.delete(label)
      else collapsed.add(label)
    }
  }
  panel.querySelectorAll('[data-align]').forEach(el=>el.onclick=()=>alignPage(+el.dataset.align))
  if($('formatText'))$('formatText').onclick=editText
  if($('plain'))$('plain').onclick=()=>{checkpoint();delete i.rich;refresh()}
  const picker=$('destination')
  picker.replaceChildren(new Option('No link',''),...paths().map(pageOption),new Option('Custom address','custom'))
  function updateLink(){
    const href=destination(i.link)
    const known=paths().includes(href)
    picker.value=known?href:i.link?'custom':''
    $('linkHint').textContent=!i.link?'Choose a page or type an address.':!href?'Invalid address. Try /about or https://example.org':href.startsWith('/')&&!lookup(linkPath(href))?'Page missing. Create it under Pages.':'Test in Preview → '+href
  }
  picker.onchange=()=>{
    if(picker.value==='custom'){$('link').select();return}
    checkpoint()
    $('link').value=i.link=picker.value
    updateLink();status()
  }
  updateLink()
  if($('linkNew'))$('linkNew').onclick=()=>startPage('link')
  for(const [key,value] of Object.entries(values)){
    const el=$(key)
    if(key==='lineHeight'||key==='paragraphGap')el.step='0.05'
    if(el.type==='checkbox')el.checked=!!value
    else el.value=value??''
    el.oninput=()=>{
      if(el.type==='number' && el.value==='')return
      if(!el.editing)checkpoint()
      el.editing=true
      const target=['x','y','w','h','size','titleSize'].includes(key)?position(i):i
      target[key]=el.type==='checkbox'?el.checked:el.type==='number'?clamp(+el.value,+el.min,+el.max):el.value
      if(key==='titleFont' && !fonts.includes(i.titleFont))delete i.titleFont
      if(key==='size' && $('titleSize') && layout(i).titleSize==null)$('titleSize').value=layout(i).size
      if(key==='x'||key==='y')target[key+'Edge']=null
      if(key==='dropShadow')$('dropOptions').hidden=!i.dropShadow
      if(key==='link')updateLink()
      if(key!=='layerName')paintSelection()
      if(['layerName','alt','text','summary','link'].includes(key))layers()
      status()
    }
    el.onchange=()=>{
      el.editing=false
      if(el.type==='number')el.value=layout(i)[key]??value
      if(key==='autoplay'){
        if(i.autoplay)i.muted=true
        else i.controls=true
        paint();inspect()
      }
      if(key==='dropdown'){
        if(i.dropdown && !i.summary)i.summary=i.name?.replace(/\.pdf$/i,'')||'Dropdown title'
        refresh()
        if(i.dropdown)$('summary').select()
      }
      if(key==='effect')inspect()
      if(['effect','duration','delay','loop'].includes(key) && i.effect && i.effect!=='none')playEffect()
    }
  }
  if(i.type==='video'){
    $('snapVideo').onclick=()=>toggleVideoRatio(i)
    $('muted').disabled=!!i.autoplay
    $('controls').disabled=!i.autoplay
  }
  for(const key of ['duplicate','delete','up','down','reset'])if($(key))$(key).onclick=()=>action(key)
  if($('clear'))$('clear').onclick=()=>{checkpoint();delete i.fill;refresh()}
  $('play').onclick=playEffect
  if(focus)$(focus)?.focus({preventScroll:true})
}

canvas.onpointerdown=e=>{
  if(preview || e.button!==0)return
  if(compact.matches)resetSides()
  const el=e.target.closest('.element')
  if(!el){choose(-1);return}
  e.preventDefault()
  const n=Number(el.dataset.index)
  if(stacked()){choose(n);return}
  const resize=e.target.classList.contains('handle')
  $('space').focus({preventScroll:true})
  drag={left:$('space').scrollLeft,scroll:$('space').scrollTop,x:e.clientX,y:e.clientY,resize,w:el.offsetWidth,h:el.offsetHeight,box:layout(site.items[n])}
  drag.box={...drag.box,...bounds(el)}
  if(drag.box.article||drag.box.dropdown)drag.box.y=layout(site.items[n]).y
  drag.targets=snapTargets(el)
  canvas.setPointerCapture(e.pointerId)
  if(selected!==n){selected=n;markSelection();layers();inspect();panel.scrollTop=0}
}
canvas.onpointermove=e=>{
  if(!drag)return
  const dx=(e.clientX-drag.x+$('space').scrollLeft-drag.left)/scale, dy=(e.clientY-drag.y+$('space').scrollTop-drag.scroll)/scale
  if(!drag.started){
    if(Math.hypot(dx,dy)*scale<3)return
    drag.started=true
    checkpoint()
  }
  const p=position(item()), b=drag.box
  const width=canvas.clientWidth,height=canvas.clientHeight
  let x,y
  if(drag.resize){
    p.xEdge=p.yEdge=null
    let w=clamp(drag.w+dx,10,width*3),h=clamp(drag.h+dy,10,height*3)
    if(b.ratio){
      const desired=Math.abs(dx)>Math.abs(dy)?w:h*b.ratio
      w=clamp(desired,Math.max(10,10*b.ratio),Math.min(width*3,height*3*b.ratio))
      h=w/b.ratio
    }
    p.w=round(w*100/width)
    p.x=clamp(round(b.x+(w-drag.w)*50/width),0,100)
    if(b.article||b.dropdown)p.y=b.y
    if(b.type!=='text'){
      p.h=round(h*100/height)
      p.y=clamp(round(b.y+(h-drag.h)*50/height),0,screens(site)*100)
    }
  }else{
    const enabled=$('snap').checked && !e.altKey
    x=snapAxis('x',b.x+dx*100/width,b.halfX,enabled)
    y=snapAxis('y',b.y+dy*100/height,b.article||b.dropdown?0:b.halfY,enabled)
    Object.assign(p,{x:x.value,y:y.value,xEdge:x.edge,yEdge:y.edge})
  }
  // Update just the dragged node so a video collage doesn't reload on every pointer move.
  const el=$('item-'+selected)
  const template=document.createElement('template')
  template.innerHTML=render(item(),selected,true)
  el.previousElementSibling.textContent=template.content.querySelector('style').textContent
  if(drag.box.article||drag.box.dropdown)extendArticles()
  if(!$('status').classList.contains('dirty')||!$('redo').disabled)status()
  canvas.querySelectorAll('.guide').forEach(g=>g.remove())
  guide('x',x?.line);guide('y',y?.line)
  for(const key of ['x','y','w','h'])if($(key))$(key).value=layout(item())[key]
}
canvas.onlostpointercapture=()=>{
  if(drag?.started)status()
  drag=null
  canvas.querySelectorAll('.guide').forEach(el=>el.remove())
}
canvas.ondblclick=e=>{
  const hit=document.elementFromPoint(e.clientX,e.clientY)?.closest('.element')
  if(!preview && hit?.id==='item-'+selected && $('formatText'))editText()
}
let nudgeKey
window.addEventListener('keyup',()=>{nudgeKey=null})
function nudge(key,e){
  const vertical=key==='arrowup'||key==='arrowdown'
  const axis=vertical?'y':'x'
  const step=(e.shiftKey?10:1)*(key==='arrowup'||key==='arrowleft'?-1:1)
  const box=bounds($('item-'+selected))
  const start=vertical && (item().article||item().dropdown)?layout(item()).y:box[axis]
  const next=clamp(start+step*100/(vertical?canvas.clientHeight:canvas.clientWidth),0,vertical?screens(site)*100:100)
  if(next===start)return
  if(!e.repeat||nudgeKey!==key)checkpoint()
  nudgeKey=key
  const pos=position(item())
  pos[axis]=+next.toFixed(5)
  pos[axis+'Edge']=null
  $(axis).value=round(next)
  paintSelection();status();reveal()
}
window.onkeydown=e=>{
  if(document.querySelector('dialog[open]')||!site||drag)return
  if(preview){
    if(e.key==='Escape')togglePreview()
    if(!e.shiftKey && !e.altKey && (e.key==='F5'||((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='r'))){
      e.preventDefault()
      refreshPreview()
    }
    return
  }
  if(!menu.hidden && menuKey(e))return
  if(e.key==='F10' && e.shiftKey && e.target===$('space') && item()){showMenu(e,selected,null);return}
  const mod=e.ctrlKey||e.metaKey,key=e.key.toLowerCase()
  if(mod && key==='s'){e.preventDefault();save();return}
  if(e.target.matches('textarea,input:not([type=checkbox],[type=color]),[contenteditable=true]'))return
  if(mod && key==='k'){e.preventDefault();$('find').click();return}
  if(key==='?'){e.preventDefault();$('help').click();return}
  if(!mod && !e.altKey && item() && (e.target===document.body||e.target===$('space'))){
    if(!stacked() && key.startsWith('arrow')){e.preventDefault();nudge(key,e);return}
    if(key==='enter' && $('formatText')){e.preventDefault();editText();return}
    if(key==='delete'||key==='backspace'){
      e.preventDefault()
      if(!e.repeat)action('delete')
      return
    }
  }
  if(mod && !e.altKey && !e.shiftKey && ['x','c'].includes(key)){
    if(!item())return
    e.preventDefault()
    if(!e.repeat)action(key==='x'?'cut':'copy')
    return
  }
  // Ctrl+V is handled by the paste event, which carries pictures from other apps. Held keys paste once.
  if(mod && key==='v'){
    if(e.repeat)e.preventDefault()
    return
  }
  if(mod && ['z','y','d'].includes(key)){
    e.preventDefault()
    if(key==='d')action('duplicate')
    else if(key==='y'||e.shiftKey)$('redo').click()
    else $('undo').click()
  }
  if(key==='escape'){
    if(compact.matches)resetSides()
    choose(-1)
  }
}
for(const node of document.querySelectorAll('header,aside,main'))node.inert=true
try{
  const cfg=await request('config').catch(()=>null)
  if(cfg){applyConfig(cfg);bootId=cfg.bootId}
  book=await request('data')
  book.pages??=[]
  site=book
  saved=json()
  if(!revision)notify('Restart the local dev server and reload before editing. Saving requires the updated server.')
  recover()
  refresh()
  for(const node of document.querySelectorAll('header,aside,main'))node.inert=false
  if(bootId)setInterval(checkForUpdate,3000)
}catch(error){problem('Cannot open the draft',error)}

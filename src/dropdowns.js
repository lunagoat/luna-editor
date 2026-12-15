// Move layers below an open disclosure in the same column without changing saved positions.
export function arrange(stage){
  const toggles=[...stage.querySelectorAll('details.fold')]
  if(!toggles.length)return
  const elements=[...stage.querySelectorAll('.element')]
  for(const el of elements)el.style.removeProperty('margin-top')
  // In the phone stack the browser already moves later layers as a fold opens.
  const stack=stage.querySelector('.autoStack')
  if(stack && getComputedStyle(stack).display==='flex')return
  const frames=elements.map(el=>{
    const x=el.offsetLeft
    const w=el.offsetWidth
    const [tx,ty]=getComputedStyle(el).translate.split(' ')
    const left=x+(parseFloat(tx)||0)*w/100
    const top=el.offsetTop+(parseFloat(ty)||0)*el.offsetHeight/100
    return {el,left,right:left+w,top}
  })
  const opened=frames.filter(f=>f.el.querySelector('details.fold[open]')).map(f=>{
    const body=f.el.querySelector('.foldBody')
    return {...f,extra:body.offsetHeight}
  })
  for(const f of frames){
    let shift=0
    for(const active of opened){
      if(f.top>active.top+1 && f.left<active.right && f.right>active.left)shift+=active.extra
    }
    if(shift)f.el.style.marginTop=shift+'px'
  }
}

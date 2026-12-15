// Shared controls for the layer inspector and the writer's uncommitted draft.
const defaults={width:0,stroke:'#ffffff',shadow:false,tint:'#000000',opacity:60,x:0,y:2,blur:4}
const presets={
  'White outline':{width:1,stroke:'#ffffff'},
  'Black outline':{width:1,stroke:'#000000'},
  Shadow:{shadow:true,tint:'#000000',opacity:60,x:0,y:2,blur:4},
  Glow:{shadow:true,tint:'#ffffff',opacity:95,x:0,y:0,blur:8},
  Reset:defaults
}

export function mountEffects(root,current,change){
  let value={...defaults,...current}
  const number=(key,label,min,max,step=1)=>'<label>'+label+'<input data-fx="'+key+'" type="number" min="'+min+'" max="'+max+'" step="'+step+'"></label>'
  root.innerHTML=`
    <div class="fxPresets">${Object.keys(presets).map(name=>'<button type="button">'+name+'</button>').join('')}</div>
    <div class="grid">
      ${number('width','Stroke (px)',0,20,.25)}
      <label>Stroke color<input data-fx="stroke" type="color"></label>
    </div>
    <label class="row">Text shadow<input data-fx="shadow" type="checkbox"></label>
    <div class="grid" data-shadow>
      <label>Shadow color<input data-fx="tint" type="color"></label>
      ${number('opacity','Opacity (%)',0,100)}
      ${number('x','Horizontal (px)',-100,100)}
      ${number('y','Vertical (px)',-100,100)}
      ${number('blur','Blur (px)',0,100)}
    </div>`
  const inputs=root.querySelectorAll('[data-fx]')
  const toggle=()=>root.querySelector('[data-shadow]').hidden=!value.shadow
  function sync(){
    for(const el of inputs)el[el.type==='checkbox'?'checked':'value']=value[el.dataset.fx]
    toggle()
  }
  for(const button of root.querySelectorAll('button'))button.onclick=()=>{
    value={...value,...presets[button.textContent]}
    sync()
    change(value,true)
  }
  for(const el of inputs){
    let editing=false
    el.oninput=()=>{
      if(el.type==='number' && !el.value)return
      const next=el.type==='number'?Math.max(+el.min,Math.min(+el.max,+el.value)):el.type==='checkbox'?el.checked:el.value
      value={...value,[el.dataset.fx]:next}
      toggle()
      change(value,!editing)
      editing=true
    }
    el.onchange=()=>{editing=false;sync()}
  }
  sync()
}

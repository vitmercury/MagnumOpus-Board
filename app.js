const $=s=>document.querySelector(s)
const summary=$('#summary'), query=$('#query'), remove=$('#remove'), heading=$('#heading')
const login=$('#login'), tools=$('#tools')
const sessionKey='MagnumOpus-Board.session'
let session='', revisions={}
function clearSession(){
 session=''
 sessionStorage.removeItem(sessionKey)
 login.hidden=false
 tools.hidden=true
 query.hidden=true
 main.replaceChildren()
 tasks={}
 revisions={}
 summary.textContent='Session expired. Sign in again.'
}
async function call(action,params={}){
 const response=await fetch(endpoint,{method:'POST',credentials:'omit',
  headers:{'Content-Type':'application/json',Authorization:'Bearer '+session},
  body:JSON.stringify({action,...params})})
 const result=await response.json()
 if(response.status===401&&session){
  clearSession()
  throw Error('Session expired. Copy any unsaved edits and sign in again.')
 }
 if(!response.ok) throw Error(result)
 return result
}
function random(bytes=crypto.getRandomValues(new Uint8Array(32))){
 return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
}
login.onclick=async()=>{
 try{
  const client_id=await call('config'), state=random(), verifier=random()
  const code_challenge=random(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))))
  sessionStorage.setItem('board.login',JSON.stringify({state,verifier}))
  location.assign('https://github.com/login/oauth/authorize?'+new URLSearchParams({
   client_id,state,code_challenge,code_challenge_method:'S256',redirect_uri:location.origin+location.pathname}))
 }catch(e){summary.textContent=e.message}
}
async function start(){
 const params=new URLSearchParams(location.search)
 history.replaceState(null,'',location.pathname)
 if(!params.has('code')){
  session=sessionStorage.getItem(sessionKey)||''
  if(session)await load()
  return
 }
 try{
  const pending=JSON.parse(sessionStorage.getItem('board.login'))
  sessionStorage.removeItem('board.login')
  if(!pending||pending.state!==params.get('state')) throw Error('Login expired. Try again.')
  session=await call('login',{code:params.get('code'),verifier:pending.verifier})
  sessionStorage.setItem(sessionKey,session)
  await load()
 }catch(e){summary.textContent=e.message}
}
async function load(){
 $('#reload').disabled=true
 summary.textContent='Loading…'
 try{
  let settings
  try{settings=await call('schema')}
  catch(e){
   if(!['Invalid ID','Invalid action'].includes(e.message))throw e
   settings={schema:{stages:states,aliases,fields:[]}}
  }
  const cards=await call('list'), next={}, versions={}
  async function readNext(){
   while(cards.length){
    const {id:key,sha}=cards.pop()
    const item=revisions[key]===sha?{task:tasks[key],sha}:await call('read',{id:key})
    next[key]=item.task;versions[key]=item.sha
   }
  }
  await Promise.all(Array.from({length:4},readNext))
  rosterNotice=''
  try{
   users=await call('users')
   legacy=false
  }catch(e){
   if(!session)throw e
   legacy=e.message==='Invalid ID'
   users=[...new Set(Object.values(next).map(t=>t.owner).filter(Boolean))]
   rosterNotice=legacy?' · Worker update needed for Integration and full owner list':' · Collaborators unavailable. Showing existing owners.'
  }
  configure(settings.schema,settings.sha)
  if(legacy)form.elements.status.querySelector('[value="Integration"]').disabled=true
  tasks=next;revisions=versions
  login.hidden=true;tools.hidden=false;query.hidden=false;render()
 }catch(e){summary.textContent=e.message}
 finally{$('#reload').disabled=false}
}
$('#reload').onclick=load
$('#logout').onclick=()=>{
 clearSession()
 location.reload()
}
$('#new').onclick=()=>edit()
$('#cancel').onclick=()=>modal.close()
const modal=document.querySelector('dialog'), form=document.querySelector('form'), main=document.querySelector('main')
let states=['Todo','Queue','InProgress','Integration','Done']
let users=[], rosterNotice='', legacy=false
let aliases={Backlog:'Todo',Ready:'Queue','In progress':'InProgress'}
let fields=[], schemaSha
const stage=s=>Object.hasOwn(aliases,s)?aliases[s]:s
const extra=document.createElement('div')
form.querySelector('footer').before(extra)
let ownerFrom, claimSpec
const claimRows=form.querySelector('.claimRows')
const claimBox=form.querySelector('.claimBox')
const addClaim=form.querySelector('.addClaim')
// Intersect two glob patterns by walking pairs of positions. A star can
// consume a token or advance without consuming. Globstar works on segments.
function intersect(a,b,star,compatible){
 const pending=[[0,0]], seen=new Set()
 while(pending.length){
  const [i,j]=pending.pop(), key=i+','+j
  if(seen.has(key))continue
  seen.add(key)
  if(seen.size>20000)return true // conservatively warn on complex patterns
  if(i===a.length&&j===b.length)return true
  const x=a[i],y=b[j]
  if(x===star)pending.push([i+1,j])
  if(y===star)pending.push([i,j+1])
  if(x===undefined||y===undefined)continue
  if(x===star||y===star||compatible(x,y)){
   pending.push([i+(x!==star),j+(y!==star)])
  }
 }
 return false
}
function segmentsOverlap(a,b){
 if(a===b)return true
 if(/[\[\]{}]/.test(a+b))return true
 return intersect([...a],[...b],'*',(x,y)=>x===y||x==='?'||y==='?')
}
function parseClaims(text){
 const result=[]
 for(const raw of (text||'').split('\n')){
  const parts=raw.split('::').map(v=>v.trim())
  if(parts.length!==2||!parts.every(Boolean))continue
  const path=parts.join('/').split('/').filter(s=>s&&s!=='.')
  if(path.length)result.push({raw,path})
 }
 return result
}
function activeClaims(){
 if(!claimSpec)return []
 return Object.entries(tasks).filter(([,t])=>stage(t.status)==='InProgress')
  .map(([key,t])=>({key,t,claims:parseClaims(t[claimSpec.key])})).filter(x=>x.claims.length)
}
function overlaps(key,claims,active){
 const hits=[]
 for(const other of active){
  if(other.key===key)continue
  for(const mine of claims)for(const theirs of other.claims){
   if(intersect(mine.path,theirs.path,'**',segmentsOverlap))
    hits.push({other,mine:mine.raw,theirs:theirs.raw})
  }
 }
 return hits
}
function describe({other,mine,theirs}){
 return other.t.title+' · '+(other.t.owner?'@'+other.t.owner:'Unassigned')+' · '+other.key.slice(0,8)+'\n'+mine+' ↔ '+theirs
}
const warning=document.createElement('div')
warning.setAttribute('role','status')
warning.className='claimWarning'
warning.hidden=true
claimBox.append(warning)
function previewConflicts(){
 const hits=claimSpec&&form.elements.status.value==='InProgress'
  ?overlaps(id,parseClaims(readClaims()),activeClaims()):[]
 warning.hidden=!hits.length
 warning.textContent=hits.length?'⚠ File claim conflict\n'+hits.map(describe).join('\n\n'):''
}
function claimRequired(){
 return claimSpec?.requiredIn?.includes(form.elements.status.value)
}
function updateRequirements(){
 const {owner,status}=form.elements
 const required=!!ownerFrom && states.indexOf(status.value)>=states.indexOf(ownerFrom)
 owner.required=required
 owner.options[0].disabled=required
 owner.options[0].textContent=required?'Choose a person…':'Unassigned'
 const unknown=owner.value && !users.includes(owner.value)
 owner.setCustomValidity(required && unknown?'Select a current collaborator.':'')
 claimBox.hidden=!claimSpec
 claimBox.querySelector('legend').textContent=claimRequired()?'File claims · required':'File claims'
 if(claimRequired()&&!claimRows.children.length)appendClaim()
 for(const row of claimRows.children){
  const [dir,mask]=row.querySelectorAll('input')
  const needed=claimRequired()||!!(dir.value.trim()||mask.value.trim())
  dir.required=mask.required=needed
  for(const input of [dir,mask]){
   const value=input.value.trim()
   let error=''
   if(needed&&!value)error='Complete both parts of the claim.'
   else if(value&&(/^(?:\/|[A-Za-z]:)|\\|::|(?:^|\/)\.\.(?:\/|$)/.test(value)))
    error='Use a relative path with forward slashes and no parent traversal.'
   else if(input===dir&&/[*?\[\]]/.test(value))error='Put wildcard patterns in the file mask.'
   input.setCustomValidity(error)
  }
 }
 previewConflicts()
}
function appendClaim(directory='',pattern=''){
 const row=document.createElement('div')
 row.className='claimRow'
 for(const [name,value,hint] of [['Directory',directory,'src/ui'],['File mask',pattern,'**/*.ts']]){
  const label=document.createElement('label'),input=document.createElement('input')
  label.textContent=name; input.value=value; input.placeholder=hint
  input.oninput=updateRequirements
  label.append(input);row.append(label)
 }
 const del=document.createElement('button')
 del.type='button'; del.textContent='×'; del.setAttribute('aria-label','Remove claim')
 del.onclick=()=>{row.remove();updateRequirements()}
 row.append(del);claimRows.append(row)
}
function readClaims(){
 return [...claimRows.children].map(row=>[...row.querySelectorAll('input')].map(i=>i.value.trim()))
  .filter(pair=>pair.some(Boolean)).map(pair=>pair.join(' :: ')).join('\n')
}
addClaim.onclick=()=>{appendClaim();updateRequirements();claimRows.lastElementChild.querySelector('input').focus()}
form.elements.status.onchange=form.elements.owner.onchange=updateRequirements
function configure(schema,sha){
 const {stages,aliases:map,fields:spec}=schema
 if(!Array.isArray(stages)||!stages.length||!stages.every(v=>typeof v==='string'&&v.trim())||
    new Set(stages).size!==stages.length||!map||Object.entries(map).some(([k,v])=>stages.includes(k)||!stages.includes(v))||
    !Array.isArray(spec))throw Error('Check board.json workflow')
 const reserved=new Set(['title','notes','status','owner','after','prototype','constructor'])
 const controls=[]
 for(const f of spec){
  if(!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(f.key)||reserved.has(f.key)||!f.label||
     (f.options&&(!Array.isArray(f.options)||!f.options.length||!f.options.every(v=>typeof v==='string'&&v))))throw Error('Check board.json fields')
  reserved.add(f.key)
  if(f.type==="claims")continue
  const label=document.createElement('label')
  label.textContent=f.label
  const el=document.createElement(f.options?'select':f.multiline?'textarea':'input')
  el.name='extra_'+f.key
  el.required=!!f.required
  if(f.options){
   el.add(new Option('—',''))
   for(const v of f.options) el.add(new Option(v,v))
  }
  label.append(el); controls.push(label)
 }
 ownerFrom=schema.ownerRequiredFrom
 claimSpec=spec.find(f=>f.type==='claims')
 fields=spec.filter(f=>f.type!=='claims'); states=stages; aliases=map; schemaSha=sha
 extra.replaceChildren(...controls)
 form.elements.status.replaceChildren(...states.map(v=>new Option(v,v)))
 main.style.setProperty('--lanes',states.length)
}
function values(){
 const result={...before}
 if(pending.size)result.after=[...pending].join(' ')
 else delete result.after
 for(const [key,value] of new FormData(form)){
  if(key.startsWith('extra_')){
   const field=key.slice(6)
   if(value||Object.hasOwn(result,field))result[field]=value
  }else result[key]=value
 }
 if(claimSpec){
  const text=readClaims()
  if(text)result[claimSpec.key]=text
  else delete result[claimSpec.key]
 }
 return result
}
function populateOwners(current){
 const field=form.elements.owner
 field.replaceChildren(new Option('Unassigned',''))
 const names=new Set(users)
 if(current) names.add(current)
 for(const name of [...names].sort((a,b)=>a.localeCompare(b))){
  field.add(new Option('@'+name+(users.includes(name)?'':' (current)'),name))
 }
}

// B.after is the only stored copy of A → B. Always derive Before from the full board.
const prerequisites=t=>t?.after?.trim().split(/\s+/).filter(Boolean)||[]
const successors=key=>Object.keys(tasks).filter(k=>prerequisites(tasks[k]).includes(key))
const taskName=k=>tasks[k]?tasks[k].title+' · '+stage(tasks[k].status)+' · '+k.slice(0,8):'Missing · '+k
const relations=document.querySelector('#relations')
let pending, following, initial
function successorChanges(){
 const changes={}
 const original=new Set(successors(id))
 for(const key of new Set([...original,...following])){
  if(original.has(key)!==following.has(key))changes[key]=following.has(key)
 }
 return changes
}
function follow(key){
 const dirty=JSON.stringify(values())!==initial||Object.keys(successorChanges()).length
 if(dirty&&!confirm('Discard unsaved edits and open '+taskName(key)+'?'))return
 edit(key)
}
function renderOrder(){
 relations.replaceChildren()
 const keys=Object.keys(tasks).filter(key=>key!==id)
 keys.sort((a,b)=>tasks[a].title.localeCompare(tasks[b].title))
 for(const [direction,selected] of [['After',pending],['Before',following]]){
  const picker=document.createElement('details'), summary=document.createElement('summary')
  const search=document.createElement('input'), list=document.createElement('div')
  const links=document.createElement('div')
  picker.className='orderPicker'
  list.className='orderOptions'
  search.type='search'
  search.placeholder='Find tasks by title or ID'
  search.setAttribute('aria-label','Search '+direction)
  function refresh(){
   summary.textContent=direction+' · '+selected.size+' selected'
   links.replaceChildren()
   for(const key of selected){
    const row=document.createElement('div'), open=document.createElement('button')
    row.className='orderRow'
    open.type='button'
    open.textContent=taskName(key)
    open.disabled=!tasks[key]
    open.onclick=()=>follow(key)
    row.append(open)
    links.append(row)
   }
  }
  for(const key of keys){
   const label=document.createElement('label'), box=document.createElement('input')
   box.type='checkbox'
   box.value=key
   box.checked=selected.has(key)
   box.onchange=()=>{
    if(box.checked)selected.add(key)
    else selected.delete(key)
    refresh()
   }
   label.append(box,taskName(key))
   label.dataset.match=(tasks[key].title+' '+key).toLowerCase()
   list.append(label)
  }
  search.oninput=()=>{
   for(const label of list.children)label.hidden=!label.dataset.match.includes(search.value.trim().toLowerCase())
  }
  search.onkeydown=e=>{if(e.key==='Enter')e.preventDefault()}
  picker.append(summary,search,list)
  relations.append(picker,links)
  refresh()
 }
}
let tasks={}, id, before, revision
let dragged=null
function clearDrag(){
 dragged=null
 main.querySelector('.dragging')?.classList.remove('dragging')
 main.querySelector('.dropTarget')?.classList.remove('dropTarget')
}
function enableDrop(lane,state){
 lane.ondragover=e=>{
  if(!dragged||dragged.state===state)return
  e.preventDefault()
  e.dataTransfer.dropEffect='move'
  lane.classList.add('dropTarget')
 }
 lane.ondragleave=e=>{
  if(!lane.contains(e.relatedTarget))lane.classList.remove('dropTarget')
 }
 lane.ondrop=e=>{
  if(!dragged)return
  e.preventDefault()
  const {key,state:from}=dragged
  clearDrag()
  if(from!==state)edit(key,state,true)
 }
}
function render(){
 clearDrag()
 main.replaceChildren()
 const rows=Object.entries(tasks).filter(([key,t])=>[key,...Object.values(t)].join(' ').toLowerCase().includes(query.value.toLowerCase()))
 summary.textContent=rows.length+' shown · '+rows.filter(([,t])=>stage(t.status)===states.at(-1)).length+' done · main · Saves commit directly'
 summary.textContent+=rosterNotice
 const active=activeClaims(), conflicts=new Map()
 for(const {key,claims} of active){
  const hits=overlaps(key,claims,active)
  if(hits.length)conflicts.set(key,hits)
 }
 summary.classList.toggle('hasConflicts',conflicts.size>0)
 if(conflicts.size)summary.textContent+=' · ⚠ '+conflicts.size+' tasks with overlapping claims across board' 
 const lanes=[...new Set([...states,...rows.map(([,t])=>stage(t.status))])]
 lanes.forEach((state,i)=>{
  const lane=document.createElement('section'), title=document.createElement('h2')
  lane.style.setProperty('--dot',['#8795ad','#547fe7','#ec9828','#9257cb','#13a881'][i%5])
  const cards=rows.filter(([,t])=>stage(t.status)===state)
  title.textContent=state+' · '+cards.length
  lane.append(title)
  if(states.includes(state)&&!(legacy&&state==='Integration'))enableDrop(lane,state)
  for(const [key,t] of cards){
   const card=document.createElement('button'), owner=document.createElement('small')
   card.textContent=t.title
   owner.textContent=(t.owner||'Unassigned')+' · '+key.slice(0,8)
   card.append(owner)
   if(t.notes?.trim()){
    const notes=document.createElement('small')
    notes.className='cardNotes'
    notes.textContent=t.notes.trim()
    card.append(notes)
   }
   const after=prerequisites(t), next=successors(key)
   if(after.length||next.length){
    const detail=document.createElement('small')
    detail.className='orderInfo'
    detail.textContent=[after.length?'After '+after.map(k=>tasks[k]?.title||k).join(', '):'',
      next.length?'Before '+next.map(k=>tasks[k].title).join(', '):''].filter(Boolean).join(' · ')
    card.append(detail)
   }
   card.draggable=true
   card.ondragstart=e=>{
    dragged={key,state}
    e.dataTransfer.effectAllowed='move'
    e.dataTransfer.setData('text/plain',key)
    card.classList.add('dragging')
   }
   card.ondragend=clearDrag
   if(conflicts.has(key)){
    const hits=conflicts.get(key), badge=document.createElement('small')
    const names=[...new Set(hits.map(h=>h.other.t.title+' ('+h.other.key.slice(0,8)+')'))]
    badge.className='claimWarning'
    badge.textContent='⚠ File claim conflict with '+names.join(', ')
    card.classList.add('conflict')
    card.title=hits.map(describe).join('\n')
    card.append(badge)
   }
   card.onclick=()=>edit(key);lane.append(card)
  }
  const add=document.createElement('button')
  add.className='add';add.textContent='＋ Add task';add.onclick=()=>edit(null,state)
  add.disabled=legacy&&state==='Integration'
  if(states.includes(state)) lane.append(add)
  main.append(lane)
 })
}
function edit(key,state=states[0],moving=false){
 if(main.inert)return
 id=key||crypto.randomUUID().replaceAll('-','')
 revision=revisions[id];before=tasks[id]||null
 pending=new Set(prerequisites(before))
 following=new Set(successors(id))
 form.reset()
 populateOwners(before?.owner)
 for(const key of ['title','owner','notes'])form.elements[key].value=before?.[key]||''
 form.elements.status.required=true
 form.elements.status.value=moving?state:stage(before?.status||state)
 for(const f of fields){
  const control=form.elements['extra_'+f.key]
  const value=before?.[f.key]||''
  control.value=value
  if(value&&control.value!==value)control.required=true
  else control.required=!!f.required
 }
 claimRows.replaceChildren()
 if(claimSpec && before?.[claimSpec.key]){
  for(const line of before[claimSpec.key].split('\n')){
   const pos=line.indexOf('::')
   appendClaim(pos<0?line:line.slice(0,pos).trim(),pos<0?'':line.slice(pos+2).trim())
  }
 }
 updateRequirements()
 renderOrder()
 initial=JSON.stringify(values())
 heading.textContent=before?'Edit · '+id.slice(0,8):'New task'
 if(moving&&form.checkValidity())return save({...before,status:state})
 if(moving)heading.textContent='Move to '+state+' · Complete required fields'
 remove.hidden=moving||!before
 if(!modal.open)modal.showModal()
 modal.scrollTop=0
 if(moving)form.querySelector(':invalid')?.focus()
}
async function save(after){
 if(main.inert)return
 const old=prerequisites(before), next=prerequisites(after)
 const successorsChanged=after?successorChanges():{}
 const dependencies=Object.fromEntries([...old,...next,...Object.keys(successorsChanged)].map(k=>[k,revisions[k]]))
 let breakLinks=[]
 if(after&&stage(after.status)==='InProgress'&&stage(before?.status)!=='InProgress'){
  const unfinished=k=>stage(tasks[k]?.status)!==states.at(-1)
  const blockers=[...new Set([...old,...next])].filter(unfinished)
  if(blockers.length){
   const message='Blocked by:\n'+blockers.map(taskName).join('\n')+
    '\n\nBreak these unfinished links and start “'+after.title+'”?'
   if(!confirm(message))return
   breakLinks=old.filter(unfinished).sort()
   const keep=next.filter(k=>!unfinished(k))
   if(keep.length)after.after=keep.join(' ')
   else delete after.after
  }
 }
 main.inert=true
 main.setAttribute('aria-busy','true')
 form.inert=true
 try{
  if(legacy&&after){
   if(after.status==='Integration') throw Error('Update the Worker to use Integration.')
   after.status={Todo:'Backlog',Queue:'Ready',InProgress:'In progress'}[after.status]||after.status
  }
  await call(!after?'delete':before?'update':'create',{id,sha:revision,task:after,schemaSha,dependencies,breakLinks,successorsChanged})
  modal.close();query.value='';await load()
 }catch(e){alert(e.message)}finally{form.inert=false;main.inert=false;main.removeAttribute("aria-busy")}
}
form.onsubmit=e=>{e.preventDefault();updateRequirements();if(form.reportValidity())save(values())}
remove.onclick=()=>{if(confirm('Delete this task from main?'))save(null)}
query.oninput=render
async function boot(){
 try {
  const service=await call('config',{features:true})
  if(service?.taskOrder!==1||!service.multiSelect){
   summary.textContent='Task order requires the updated board service. Reload after deployment.'
   return
  }
  if(typeof service.clientId!=='string'||!service.clientId.trim()) throw Error()
  await start()
  login.disabled=false
 }catch{
  summary.textContent='Sign-in service unavailable. Reload after setup.'
 }
}
boot()

import {setActionButton} from './ui-actions.mjs';
import {setUiHint} from './ui-tooltip.mjs';
const registries = new WeakMap();
function registry(doc) { let value = registries.get(doc); if (!value) registries.set(doc, value = { rows: new Map(), listeners: new Set(), z: 10 }); return value; }
export function localWindowOcclusions(doc = document) { return [...registry(doc).rows.values()].map(value => structuredClone(value)); }
export function subscribeLocalWindowOcclusions(doc, listener) { const value = registry(doc); value.listeners.add(listener); return () => value.listeners.delete(listener); }
export function ensureLocalWindowLayer(parent = document.body) {
  if(parent===parent.ownerDocument.body)parent=parent.querySelector('#app') || parent;
  let layer = [...parent.children].find(node => node.classList.contains('local-window-layer'));
  if (!layer) { layer = parent.ownerDocument.createElement('div'); layer.className = 'local-window-layer'; parent.append(layer); }
  return layer;
}
export function viewportWindowEnvironment(layer, { defaultRect = () => ({x:24,y:24,width:380,height:380}), epoch = () => 0 } = {}) {
  const doc = layer.ownerDocument, win = doc.defaultView;
  return {
    measure() { const viewport={x:0,y:0,width:doc.documentElement.clientWidth,height:doc.documentElement.clientHeight};const parent=layer.parentElement;const box=parent&&parent!==doc.body?parent.getBoundingClientRect():viewport;const x=Math.max(0,box.x),y=Math.max(0,box.y);return {bounds:{x,y,width:Math.max(0,Math.min(viewport.width,box.x+box.width)-x),height:Math.max(0,Math.min(viewport.height,box.y+box.height)-y)},defaultRect:typeof defaultRect === 'function' ? defaultRect() : defaultRect,epoch:typeof epoch === 'function' ? epoch() : epoch}; },
    toLocal: (x,y) => ({x,y}),
    subscribe(invalidate) {
      win.addEventListener('resize',invalidate);doc.addEventListener('scroll',invalidate,true);
      win.addEventListener('nozeli-editor-scroll',invalidate);
      win.visualViewport?.addEventListener('resize',invalidate);
      const observer=typeof win.ResizeObserver==='function'?new win.ResizeObserver(invalidate):null;
      if(layer.parentElement)observer?.observe(layer.parentElement);
      const visibility=typeof win.MutationObserver==='function'?new win.MutationObserver(invalidate):null;
      for(let ancestor=layer;ancestor;ancestor=ancestor.parentElement)visibility?.observe(ancestor,{attributes:true,attributeFilter:['hidden','style','class','inert','aria-hidden']});
      return ()=>{
        visibility?.disconnect();observer?.disconnect();win.removeEventListener('resize',invalidate);
        doc.removeEventListener('scroll',invalidate,true);win.removeEventListener('nozeli-editor-scroll',invalidate);
        win.visualViewport?.removeEventListener('resize',invalidate);
      };
    }
  };
}
export const defaultLocalWindowView = () => ({schema:1,revision:0,placement:{mode:'auto'},size:null,collapsed:false,hidden:false});
export function validLocalWindowView(value) {
  return (value?.schema === 1 || value?.schema === 2 && value.placement?.space === 'source-page') && Number.isSafeInteger(value.revision) && value.revision >= 0 && ['auto','manual'].includes(value.placement?.mode) && (value.placement.mode === 'auto' || [value.placement.x,value.placement.y].every(Number.isFinite)) && (value.size === null || value.size && [value.size.width,value.size.height].every(n => Number.isFinite(n) && n > 0)) && typeof value.collapsed === 'boolean' && typeof value.hidden === 'boolean';
}
// Only viewport defaults can supply a protected text rect. It is a live
// measurement, never part of a saved position or source-page coordinates.
function autoSource(state, measured) {
  return state.placement.mode === 'auto' && !state.placement.space ? measured.defaultRect.avoid : null;
}

function avoidSource(rect, bounds, source) {
  const {x,y,width,height} = source;
  if (!(width > 0 && height > 0 && Number.isFinite(x + width) && Number.isFinite(y + height))) return;
  if (rect.x >= x + width || rect.x + rect.width <= x || rect.y >= y + height || rect.y + rect.height <= y) return;

  const gap = 8, bottom = bounds.y + bounds.height;
  const above = y - bounds.y, below = bottom - (y + height);
  const room = Math.max(above, below);
  if (room < rect.height) {
    // Try a full-size window beside the source before shortening it.
    const right = bounds.x + bounds.width;
    if (right - (x + width) >= rect.width) {
      rect.x = Math.min(right - rect.width, x + width + gap);
      return;
    }
    if (x - bounds.x >= rect.width) {
      rect.x = Math.max(bounds.x, x - rect.width - gap);
      return;
    }
    // Don't trade the header and composer for a sliver of free space.
    // If neither side is usable, keep the window usable and allow overlap.
    if (room >= 240) rect.height = room;
  }
  rect.y = below >= above ? Math.min(bottom - rect.height, y + height + gap)
                          : Math.max(bounds.y, y - rect.height - gap);
}

export function localWindowRect(state, measured) {
  const b = measured.bounds, d = measured.defaultRect;
  // The compact width is a projection, never the user's preferred size.
  const width = Math.max(0,Math.min(b.width,state.size?.width ?? d.width,state.collapsed ? d.collapsedWidth ?? Infinity : Infinity));
  const height = Math.max(0,Math.min(b.height,state.collapsed ? 36 : state.size?.height ?? d.height));
  const x = state.placement.mode === 'manual' ? state.placement.x : d.x, y = state.placement.mode === 'manual' ? state.placement.y : d.y;
  const rect = {x:Math.max(b.x,Math.min(x,b.x+b.width-width)),y:Math.max(b.y,Math.min(y,b.y+b.height-height)),width,height};
  const source = autoSource(state, measured);
  if (source) avoidSource(rect, b, source);
  return rect;
}
export function mountLocalWindow({layer,key,title,body,actions,compact,state=defaultLocalWindowView(),environment=viewportWindowEnvironment(layer),commitView,beforeHide,requestClose,onError=()=>{}}) {
  const doc = layer.ownerDocument, win = doc.defaultView, reg = registry(doc), token = Symbol(), cleanups = [];
  let view = validLocalWindowView(state) ? structuredClone(state) : defaultLocalWindowView(), durable = structuredClone(view), measured, rect, confirmed = null;
  let gesture = null, frame = 0, sequence = 0, disposed = false, composing = false, entry = null, dirty = false, conflict = null, failure = null, operationFailure = null, keyboardTimer = 0;
  let saves = Promise.resolve(), publications = Promise.resolve(), visibility = Promise.resolve();
  const node = doc.createElement('section'); node.className = 'local-window'; node.dataset.localWindow = JSON.stringify(key); node.setAttribute('aria-label',typeof title === 'string' ? title : '局部窗口');
  node.dataset.localWindowOwnerKind=key.ownerKind;node.dataset.localWindowOwnerId=key.ownerId;node.dataset.localWindowSurfaceId=key.surfaceId;
  const header = doc.createElement('div'); header.className = 'local-window-header'; header.tabIndex = 0; header.setAttribute('aria-label','移动窗口：方向键移动，Shift微调，Home恢复默认位置');
  header.dataset.localWindowHeader='';
  const caption = doc.createElement('span'); caption.className = 'local-window-title'; if (typeof title === 'string') caption.textContent = title; else if (title) caption.append(title);
  const button = (label,action) => { const b=doc.createElement('button'); b.type='button'; b.textContent=label; b.addEventListener('click',()=>{void Promise.resolve().then(action).catch(reportOperation);}); return b; };
  const requestHide=()=>requestClose?.()??api.hide();
  const fold = button('收起',()=>api.collapse(!view.collapsed)), close = button('关闭',requestHide);
  fold.dataset.localWindowCollapse='';close.dataset.localWindowHide='';
  setActionButton(close,'close-view',{label:compact?'关闭'+compact.name:'关闭窗口'});
  header.append(caption);
  if(compact){header.append(compact.title);header.setAttribute('role','group');}
  header.append(fold,close);
  const content = doc.createElement('div'); content.className='local-window-body'; if(body)content.append(body); if(actions)content.append(actions);
  const notice = doc.createElement('div'); notice.className='local-window-error'; notice.hidden=true; notice.setAttribute('role','alert');
  const errorText=doc.createElement('span'), reload=button('重新载入位置',()=>{if(!conflict)return;view=structuredClone(conflict);durable=structuredClone(view);dirty=false;conflict=null;failure=null;saves=Promise.resolve();notice.hidden=true;return paint();}), retry=button('保存本次位置',async()=>{if(conflict){view.revision=conflict.revision;durable=structuredClone(conflict);conflict=null;}failure=null;await paint();return persist('move');}); notice.append(errorText,reload,retry);
  const resize=doc.createElement('button'); resize.type='button'; resize.className='local-window-resize'; resize.setAttribute('aria-label','调整窗口大小：方向键，Shift微调');
  resize.dataset.localWindowResize='';
  node.append(header,content,notice,resize); layer.append(node);
  let paintedFold;
  function paintFold(collapsed) {
    if(paintedFold===collapsed)return;
    paintedFold=collapsed;
    node.classList.toggle('is-collapsed',collapsed);content.hidden=collapsed;resize.hidden=collapsed;
    if(compact){
      caption.hidden=collapsed;compact.title.hidden=!collapsed;
      header.setAttribute('aria-label',(collapsed?'点击或按回车、空格展开'+compact.name+'，拖动移动。':'')+'移动窗口：方向键移动，Shift微调，Home恢复默认位置');
      setActionButton(fold,collapsed?'expand-window':'collapse-window',{label:(collapsed?'展开':'收起')+compact.name,text:collapsed?'展开':''});
      if(collapsed)setUiHint(fold,null);
    }else setActionButton(fold,collapsed?'expand-window':'collapse-window');
    fold.setAttribute('aria-expanded',String(!collapsed));
  }
  function paintNotice() {const error=failure||operationFailure;notice.hidden=!error;errorText.textContent=error?.message||'';reload.hidden=!conflict;retry.hidden=!failure;}
  function report(error) {failure=error;paintNotice();onError(error);}
  function reportOperation(error) {if(error===failure||error===operationFailure)return;operationFailure=error;paintNotice();onError(error);}
  let paintedRect;
  function placement(mode,x,y) {return {mode,...(environment.coordinateSpace?{space:environment.coordinateSpace}:{}),...(mode==='manual'?{x,y}:{})};}
  function paintRect(value) {
    const painted=environment.paintRect?.(value,measured)??value;paintedRect=painted;
    Object.assign(node.style,{left:painted.x+'px',top:painted.y+'px',width:painted.width+'px',height:painted.height+'px'});
    const clip=environment.clipRect?.(measured);
    node.style.clipPath=clip?`inset(${Math.max(0,clip.top-painted.y)}px ${Math.max(0,painted.x+painted.width-clip.right)}px ${Math.max(0,painted.y+painted.height-clip.bottom)}px ${Math.max(0,clip.left-painted.x)}px)`:'';
  }
  function publish(geometryRetries=0) {
    const current=++sequence, frame=measured, epoch=frame.epoch, row={key,epoch,sequence:current,rect:{...rect}};
    if(compact)row.collapsed=view.collapsed;
    const visible=!view.hidden&&!disposed&&node.isConnected&&win.getComputedStyle(node).visibility!=='hidden'&&node.getClientRects().length>0;
    if(!visible)reg.rows.delete(token);else reg.rows.set(token,{...row,rect:{...paintedRect}});
    const rows=localWindowOcclusions(doc);
    const run=Promise.all([...reg.listeners].map(listener=>Promise.resolve().then(()=>listener(rows))).concat(environment.publishOcclusion ? [Promise.resolve().then(()=>environment.publishOcclusion({...row,visible},frame))] : []));
    publications=run.then(()=>{
      if(current===sequence&&!disposed&&epoch===measured.epoch)confirmed={rect:{...row.rect},hidden:node.hidden,collapsed:row.collapsed};
    },error=>{
      if(disposed)return;
      if(current!==sequence||epoch!==measured.epoch)return publications;
      if(error.code==='REVIEW_GEOMETRY_STALE'&&geometryRetries===0&&environment.measure().epoch>epoch)return paint(1);
      cancel(false);
      if(confirmed){
        rect={...confirmed.rect};paintRect(rect);node.hidden=confirmed.hidden;
        if(compact&&view.collapsed!==confirmed.collapsed){
          view.collapsed=row.collapsed=confirmed.collapsed;paintFold(view.collapsed);
          if(!view.collapsed&&!node.hidden)compact.afterExpand();
        }
        if(confirmed.hidden)reg.rows.delete(token);else reg.rows.set(token,{...row,rect:{...paintedRect}});
      }
      report(error);throw error;
    });
    publications.catch(()=>{}); return publications;
  }
  function paint(geometryRetries=0) {
    if(disposed)return; const next=environment.measure();
    if(gesture && measured && (next.epoch!==measured.epoch||next.visible===false))cancel(false);
    const migrated=environment.migrateView?.(view,next);if(migrated){view=migrated;dirty=true;}
    measured=next;rect=localWindowRect(view,measured);
    paintRect(rect);
    node.classList.toggle('has-auto-source', Boolean(autoSource(view, measured)));
    node.hidden=view.hidden||next.visible===false;paintFold(view.collapsed);
    const publication=publish(geometryRetries);if(migrated)void persist('reset').catch(()=>{});return publication;
  }
  function schedule() { if(!frame)frame=win.requestAnimationFrame(()=>{frame=0;paint();}); }
  function persist(reason) {
    dirty=true;
    const next=structuredClone(view);
    const run=saves.catch(()=>{}).then(async()=>{
      await publications;
      if(conflict)throw failure;
      if(!commitView)throw Error('窗口位置没有可用的保存通路，当前内容仍保留。');
      const result=await commitView({key,expectedRevision:durable.revision,next:{...next,revision:durable.revision},reason});
      if(result?.conflict){conflict=result.current;throw Error(`窗口位置冲突：本次基于版本 ${durable.revision}，已保存版本 ${conflict.revision}。请选择重新载入或保存本次位置。`);}
      const revision=typeof result==='number'?result:result?.revision;
      if(!Number.isSafeInteger(revision))throw Error('窗口位置保存未获确认。');
      durable={...next,revision};view.revision=revision;
      if(JSON.stringify({...view,revision})===JSON.stringify(durable))dirty=false;
      failure=null;paintNotice();return revision;
    }).catch(error=>{report(error);throw error;});
    saves=run;run.catch(()=>{});return run;
  }
  function release() { const old=gesture;gesture=null;if(old){try{if(old.target.hasPointerCapture(old.id))old.target.releasePointerCapture(old.id);}catch{}} }
  function cancel(redraw=true) { if(!gesture)return;view={...gesture.original,revision:durable.revision};release();if(frame){win.cancelAnimationFrame(frame);frame=0;}if(redraw)paint(); }
  function down(event,mode) {
    if(gesture||event.button!==0||event.isPrimary===false)return;
    if(mode==='move'&&event.composedPath().some(el=>el!==header&&el!==caption&&el.matches?.('button,input,textarea,select,a,summary,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="textbox"],[role="menuitem"],[data-no-drag]')))return;
    // Clicking a geometry control leaves the editor. Let the browser finish
    // its composition before checking the guard, rather than losing the first
    // drag while the default pointer focus change ends composition afterwards.
    event.currentTarget.focus({preventScroll:true});if(composing)return;
    const start=environment.toLocal(event.clientX,event.clientY,event); gesture={id:event.pointerId,pointerType:event.pointerType,target:event.currentTarget,mode,start,rect:{...rect},original:structuredClone(view),moved:false};
    event.currentTarget.setPointerCapture(event.pointerId);node.style.zIndex=String(++reg.z);event.preventDefault();
  }
  function manualMove(base,dx,dy){
    // First move adopts an auto-shortened window's visible size. Home still
    // resets both size and placement; a collapsed header never sets size.
    if(autoSource(view,measured)&&!view.collapsed&&base.height<Math.min(measured.bounds.height,view.size?.height??measured.defaultRect.height)){
      view.size={width:base.width,height:base.height};
    }
    view.placement=placement('manual',base.x+dx,base.y+dy);
  }
  function track(g,event) {
    const point=environment.toLocal(event.clientX,event.clientY,event),dx=point.x-g.start.x,dy=point.y-g.start.y;
    if(!g.moved&&Math.hypot(dx,dy)<3)return false;
    g.moved=true;
    if(g.mode==='move')manualMove(g.rect,dx,dy);
    else{
      view.placement=placement('manual',g.rect.x,g.rect.y);
      view.size={width:Math.max(160,g.rect.width+dx),height:Math.max(100,g.rect.height+dy)};
    }
    return true;
  }
  function moving(event) {
    const g=gesture;if(!g||g.id!==event.pointerId)return;
    // Native surfaces can emit hover samples during re-hit-testing. A hover
    // is not a release and must not roll back a still-active drag.
    if(g.pointerType==='mouse') {
      if(!(event.buttons&1))return;
      if(!g.target.hasPointerCapture(g.id))g.target.setPointerCapture(g.id);
    }
    if(track(g,event)){schedule();event.preventDefault();}
  }
  function up(event) {
    const g=gesture;if(!g||g.id!==event.pointerId||g.pointerType==='mouse'&&event.button!==0)return;
    const next=environment.measure();
    if(next.epoch!==measured.epoch||next.visible===false){cancel();return;}
    track(g,event);release();
    if(frame){win.cancelAnimationFrame(frame);frame=0;}
    if(g.moved){paint();void persist(g.mode).catch(()=>{});}
    else if(compact&&view.collapsed&&g.mode==='move'&&!composing)void api.collapse(false).catch(reportOperation);
  }
  function keys(event,mode) {
    if(event.target!==event.currentTarget||event.isComposing||composing)return;
    if(compact&&view.collapsed&&mode==='move'&&(event.key==='Enter'||event.key===' ')){
      event.preventDefault();void api.collapse(false).catch(reportOperation);return;
    }
    if(event.key==='Home'){event.preventDefault();void api.reset().catch(()=>{});return;}
    if(!event.key.startsWith('Arrow'))return;
    event.preventDefault();
    const step=event.shiftKey?1:10,dx=event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0,dy=event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0;
    if(mode==='move')manualMove(rect,dx,dy);
    else{
      view.placement=placement('manual',rect.x,rect.y);
      view.size={width:Math.max(160,rect.width+dx),height:Math.max(100,rect.height+dy)};
    }
    paint();dirty=true;clearTimeout(keyboardTimer);keyboardTimer=setTimeout(()=>{keyboardTimer=0;void persist('move');},180);
  }
  function listen(target,type,fn,options) { target.addEventListener(type,fn,options);cleanups.push(()=>target.removeEventListener(type,fn,options)); }
  for(const [target,mode] of [[header,'move'],[resize,'resize']]){listen(target,'pointerdown',e=>down(e,mode));listen(target,'keydown',e=>keys(e,mode));listen(target,'lostpointercapture',()=>{if(gesture?.pointerType!=='mouse')cancel();});}
  // If a platform dropped the release entirely, the next press starts clean.
  listen(doc,'pointerdown',event=>{if(gesture?.id===event.pointerId&&event.button===0)cancel();},true);
  listen(doc,'pointermove',moving,true);listen(doc,'pointerup',up,true);listen(doc,'pointercancel',e=>{if(gesture?.id===e.pointerId)cancel();},true);listen(win,'blur',()=>cancel());
  listen(node,'compositionstart',()=>{composing=true;});listen(node,'compositionend',()=>{composing=false;});
  listen(node,'keydown',event=>{if(event.key!=='Escape'||event.isComposing||composing||event.defaultPrevented)return;if(gesture){event.preventDefault();event.stopPropagation();cancel();return;}if([...doc.querySelectorAll('dialog[open],[aria-modal="true"]:not([hidden]),.nozeli-context-menu:not([hidden])')].some(overlay=>overlay.getClientRects().length&&!overlay.contains(node)))return;event.preventDefault();event.stopPropagation();void Promise.resolve().then(requestHide).catch(reportOperation);});
  listen(node,'pointerdown',()=>{node.style.zIndex=String(++reg.z);});
  let unsubscribe=environment.subscribe?.(schedule);
  function transition(run) {const next=visibility.catch(()=>{}).then(run);visibility=next;return next;}
  async function flushStable() {cancel();if(keyboardTimer){clearTimeout(keyboardTimer);keyboardTimer=0;await persist('move');}await saves;await publications;if(failure)throw failure;}
  const api={node,header,snapshot:()=>structuredClone(view),
    show(opener) {return transition(async()=>{entry=opener?.focus?opener:doc.activeElement;node.style.zIndex=String(++reg.z);view.hidden=false;view.collapsed=false;await paint();return persist('hide');});},
    async collapse(value=true) {
      if(compact&&composing)throw Object.assign(Error('请先完成输入法组合，草稿仍保留。'),{code:'COMPOSING'});
      cancel();
      const changed=view.collapsed!==value;
      if(changed&&value)compact?.beforeCollapse();
      view.collapsed=value;await paint();
      if(changed&&!value&&!view.collapsed&&!node.hidden)compact?.afterExpand();
      return persist('collapse');
    },
    hide() {return transition(async()=>{try{if(composing)throw Error('请先完成输入法组合，草稿仍保留。');await beforeHide?.();}catch(error){reportOperation(error);throw error;}operationFailure=null;paintNotice();await flushStable();cancel();view.hidden=true;await paint();try{await persist('hide');}catch(error){view.hidden=false;paint();throw error;}entry?.focus?.({preventScroll:true});});},
    async reset() {cancel();view.placement=placement('auto');view.size=null;await paint();return persist('reset');},
    update(value={}) {if(value.title!==undefined){caption.replaceChildren();if(typeof value.title==='string')caption.textContent=value.title;else caption.append(value.title);}if(value.state&&validLocalWindowView(value.state)&&!gesture&&!dirty){view=structuredClone(value.state);durable=structuredClone(view);}if(value.environment){cancel();unsubscribe?.();environment=value.environment;unsubscribe=environment.subscribe?.(schedule);}if(value.error)report(value.error);paint();},
    async flush() {await visibility.catch(()=>{});await flushStable();},
    async dispose() {await api.flush();cancel(false);const previousHidden=view.hidden;view.hidden=true;try{await paint();}catch(error){view.hidden=previousHidden;throw error;}disposed=true;if(frame)win.cancelAnimationFrame(frame);clearTimeout(keyboardTimer);unsubscribe?.();cleanups.forEach(fn=>fn());reg.rows.delete(token);node.remove();}
  };
  node.localWindow=api;
  if(!validLocalWindowView(state))report(Error('窗口展示数据版本未知或损坏，原记录已保留。'));
  paint();return api;
}

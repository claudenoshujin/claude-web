import { preferencesFor, chatAvatarsVisible, setChatAvatarsVisible } from './preferences.js?v=2.0.180';
import { CHAT_TOOLS_CSS } from './chat-tools-style.js?v=2.0.180';

const bare = f => String(f ?? '').replace(/\.jsonl$/i, '');
export const chatRecordKey = r => JSON.stringify([r.group ? 'group' : 'character', String(r.group || r.avatar || ''), bare(r.file_name ?? r.file)]);
const P = { dots:'<circle cx="5" cy="12" r=".7"/><circle cx="12" cy="12" r=".7"/><circle cx="19" cy="12" r=".7"/>',down:'<path d="M12 4v16m-6-6 6 6 6-6"/>',prev:'<path d="M5 20V5m-3 3 3-3 3 3M12 9h9M12 14h7M12 19h5"/>',bookmark:'<path d="M6 3h12v18l-6-4-6 4z"/>',x:'<path d="m6 6 12 12M18 6 6 18"/>',paper:'<path d="M14 3H6v18h12V7zM14 3v5h4"/>',font:'<path d="m4 18 5-12 5 12M6 14h6M16 18v-5a2 2 0 0 1 4 0v5m-4-3h4"/>' };
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${P[name] || P.dots}</svg>`;
export function installChatTools(options) {
  let instance=null,disposed=false;
  // A host fork missing these exports must not prevent the rest of CW loading.
  const ready=Promise.all([import('/scripts/user.js'),import('/script.js')]).then(([user,host])=>{
    const dependencies={getCurrentUserHandle:user.getCurrentUserHandle,showMoreMessages:host.showMoreMessages,getRequestHeaders:host.getRequestHeaders};
    if(Object.values(dependencies).some(value=>typeof value!=='function'))throw new Error('宿主缺少聊天工具所需接口');
    if(disposed)return;
    instance=installReadyChatTools(options,dependencies);instance.sync();options.onFavoritesChange();
  }).catch(error=>{instance?.destroy();instance=null;if(!disposed)options.win.console.warn('[Claude Web] 聊天工具未启用，其他功能保留。',error);});
  return {ready,sync:()=>instance?.sync(),isEnabled:()=>instance?.isEnabled()||false,isFavorite:record=>instance?.isFavorite(record)||false,favoriteRecords:()=>instance?.favoriteRecords()||[],toggleFavorite:record=>instance?.toggleFavorite(record)||false,removeChat:record=>instance?.removeChat(record),reconcileFavorites:(records,requested)=>instance?.reconcileFavorites(records,requested),destroy(){disposed=true;instance?.destroy();instance=null;}};
}
function installReadyChatTools({win, doc, getContext, enabled, follow, onFavoritesChange, openChat},{getCurrentUserHandle,showMoreMessages,getRequestHeaders}) {
  let destroyed=false, frame=0, pendingCopy=null, boundChat=null, account='', selected=null, sequence=0, fontControl=null;
  let holdTimer=0, held=false, holdPoint=null, highlighted=null, jumpFrame=0;
  const deletedNames=new Set(),currentCopies=new WeakMap();
  const timers=new Set(),subs=[],listeners=[],copyTimers=new Map();
  const NAV_IDLE_MS=1500;let navAwake=false,navTimer=0,navHover=false,navPress=false,navLiftNow=-1;
  const root=doc.documentElement;
  const windowsTauri = (win.__TAURITAVERN__ || win.__TAURI_INTERNALS__)
    && /^Win/i.test(win.navigator.userAgentData?.platform || win.navigator.platform);
  const settingsCoverNav = () => windowsTauri && root.dataset.cwV4Settings === 'open';
  const fixedYuziDock = '.yuzi-bottom-dock[data-position="fixed"]';
  const fixedYuziPanel = 'body>.yuzi-bottom-root[data-position="fixed"]>.yuzi-bottom-panel';
  const navigationResize = windowsTauri && new win.ResizeObserver(schedule);
  const navigationMutation = windowsTauri && new win.MutationObserver(schedule);
  let navigationNodes = [];
  const read=(kind, fallback)=>{try{return JSON.parse(preferencesFor(win).getItem(storageKey(kind)))??fallback}catch{return fallback}};
  const storageKey=kind=>'claude-web:chat-tools:'+getCurrentUserHandle()+':'+kind;
  const write=(kind,value)=>{try{preferencesFor(win).setItem(storageKey(kind),JSON.stringify(value));return true}catch{toast('无法保存，浏览器本地存储不可用或已满。','error');return false}};
  const on=()=>!destroyed&&enabled()&&preferencesFor(win).getItem('claude-web:chat-tools')!=='off';
  const visual=()=>on()&&root.hasAttribute('data-cw-v4')&&root.dataset.claudeUi!=='classic';
  const toast=(text,type='info')=>win.toastr?.[type]?.(text);
  const later=(fn,ms)=>{const id=win.setTimeout(()=>{timers.delete(id);if(!destroyed)fn()},ms);timers.add(id);return id};
  const cancel=id=>{win.clearTimeout(id);timers.delete(id)};
  function listen(node,type,fn,opts){node?.addEventListener(type,fn,opts);listeners.push(()=>node?.removeEventListener(type,fn,opts))}
  function make(tag,cls,text){const el=doc.createElement(tag);el.className=cls;if(text!=null)el.textContent=text;return el}
  function button(text,fn,cls='cw-b34-item'){const el=make('button',cls,text);el.type='button';el.addEventListener('click',fn);return el}
  const favorites=()=>{const data=read('favorites',[]);return Array.isArray(data)?data.filter(r=>r&&typeof r==='object'&&typeof r.file_name==='string'):[]};
  const quotes=()=>{const data=read('quotes',[]);return Array.isArray(data)?data.filter(q=>q&&typeof q==='object'&&typeof q.text==='string'&&q.owner):[]};
  const owner=()=>{const c=getContext();return {group:String(c?.groupId||''),avatar:c?.groupId?'':String(c?.characters?.[c?.characterId]?.avatar||''),file_name:bare(c?.getCurrentChatId?.()||c?.chatId),name:c?.groupId?c?.groups?.find(g=>String(g.id)===String(c.groupId))?.name:c?.name2}};
  function toggleFavorite(record){const data=favorites(),key=chatRecordKey(record),has=data.some(r=>chatRecordKey(r)===key);if(!write('favorites',has?data.filter(r=>chatRecordKey(r)!==key):[...data,{group:record.group||'',avatar:record.avatar||'',file_name:bare(record.file_name)+'.jsonl'}]))return false;onFavoritesChange();return true}
  function removeChat(record){const key=chatRecordKey(record),f=favorites(),q=quotes();if(f.some(r=>chatRecordKey(r)===key))write('favorites',f.filter(r=>chatRecordKey(r)!==key));if(q.some(r=>chatRecordKey(r.owner)===key))write('quotes',q.map(r=>chatRecordKey(r.owner)===key?{...r,sourceMissing:true}:r));onFavoritesChange();renderQuotes()}
  function reconcileFavorites(records,requested){const requestedKeys=new Set(requested.map(chatRecordKey)),live=new Set(records.map(chatRecordKey));const f=favorites(),kept=f.filter(r=>!deletedNames.has(bare(r.file_name))||!requestedKeys.has(chatRecordKey(r))||live.has(chatRecordKey(r)));if(kept.length!==f.length)write('favorites',kept);for(const r of requested)deletedNames.delete(bare(r.file_name))}
  // The native pointerup delegate still reads and copies the original raw message.
  // Observe its actual write result; do not start another copy or replace its handler.
  function feedback(token,success){if(destroyed||(!visual()&&root.dataset.cwHalloween!=="on")||!token?.button.isConnected||currentCopies.get(token.button)!==token)return;const b=token.button;doc.dispatchEvent(new win.CustomEvent('cw-copy-result',{detail:{button:b,success,startedAt:token.startedAt}}));cancel(copyTimers.get(b));b.dataset.cwCopy=success?'success':'error';copyTimers.set(b,later(()=>{delete b.dataset.cwCopy;copyTimers.delete(b)},1500))}
  function captureCopy(e){if(!visual()&&root.dataset.cwHalloween!=="on")return;const b=e.target.closest?.('.mes_copy');if(!b)return;const c=getContext(),id=Number(b.closest('.mes')?.getAttribute('mesid'));if(!c?.chat?.[id])return;pendingCopy={event:e,button:b,text:c.chat[id].mes,startedAt:win.performance.now()};currentCopies.set(b,pendingCopy);later(()=>{if(pendingCopy?.event===e)pendingCopy=null},0)}
  listen(doc,'pointerup',captureCopy,true);
  const clipboard=win.navigator.clipboard,originalWrite=clipboard?.writeText,originalExec=doc.execCommand;
  const tokenFor=text=>pendingCopy&&pendingCopy.event.eventPhase!==0&&(text===undefined||text===pendingCopy.text)?pendingCopy:null;
  let wrappedWrite=null,wrappedExec=null;
  if(originalWrite)try{wrappedWrite=function(text){const token=tokenFor(text);let result;try{result=originalWrite.apply(this,arguments)}catch(e){feedback(token,false);throw e}if(token)Promise.resolve(result).then(()=>feedback(token,true),()=>feedback(token,false));return result};clipboard.writeText=wrappedWrite}catch{wrappedWrite=null}
  if(originalExec)try{wrappedExec=function(command){const token=String(command).toLowerCase()==='copy'?tokenFor():null;try{const result=originalExec.apply(this,arguments);if(token)feedback(token,result===true);return result}catch(e){feedback(token,false);throw e}};doc.execCommand=wrappedExec}catch{wrappedExec=null}
  const style=make('style','cw-b34-owned');style.textContent=CHAT_TOOLS_CSS;doc.head.append(style);
  const nav=make('div','cw-b34-nav cw-b34-owned');
  const previous=button('',jumpPrevious,'cw-b34-round');previous.innerHTML=icon('prev');previous.title='上一条我说的 · 长按选择楼层';previous.setAttribute('aria-label',previous.title);
  const bottom=button('',()=>{cancelJumpCorrection();if(settingsCoverNav())return;follow()?.resume();const chat=doc.getElementById('chat');if(chat)chat.scrollTop=chat.scrollHeight;closeFloor();schedule()},'cw-b34-round');bottom.innerHTML=icon('down');bottom.title='回到底部';bottom.setAttribute('aria-label','回到底部');nav.append(previous,bottom);listen(nav,'pointerenter',()=>{navHover=true;schedule()});listen(nav,'pointerleave',()=>{navHover=false;wakeNav()});listen(nav,'pointerdown',()=>{navPress=true;schedule()});for(const type of ['pointerup','pointercancel'])listen(doc,type,()=>{if(navPress){navPress=false;wakeNav()}});listen(nav,'focusin',schedule);listen(nav,'focusout',()=>wakeNav());
  const floor=make('div','cw-b34-floor cw-b34-owned');floor.hidden=true;floor.setAttribute('role','dialog');floor.setAttribute('aria-label','跳到楼层');
  const floorHead=make('div','cw-b34-floor-head');floorHead.append(make('span','','跳到楼层'));const goto=make('div','cw-b34-floor-go');goto.append(make('span','','#'));const floorInput=make('input','');floorInput.inputMode='numeric';floorInput.placeholder='楼层';floorInput.setAttribute('aria-label','楼层号');goto.append(floorInput,button('跳转',goFloor));floorHead.append(goto);const floorList=make('div','cw-b34-floor-list');floor.append(floorHead,make('div','cw-b34-sub','我说过的话'),floorList);
  const menu=make('div','cw-b34-menu cw-b34-owned');menu.hidden=true;menu.setAttribute('role','dialog');menu.setAttribute('aria-label','聊天快捷操作');
  const fontRow=make('div','cw-b34-font-row');fontRow.innerHTML=icon('font');fontRow.append(make('span','','字号'));const steps=make('div','cw-b34-step');const minus=button('−',()=>changeFont(-.05)),reset=button('100%',()=>changeFont(null)),plus=button('＋',()=>changeFont(.05));minus.setAttribute('aria-label','缩小字号');plus.setAttribute('aria-label','放大字号');reset.title='恢复默认字号';steps.append(minus,reset,plus);fontRow.append(steps);
  menu.setAttribute('aria-label','阅读外观');
  const readingHead=make('div','cw-b34-reading-head','阅读外观');
  const readingClose=button('×',()=>{toggleMenu(fontButton);fontButton.focus()},'cw-b34-close');
  readingClose.setAttribute('aria-label','收起阅读外观');
  readingHead.append(readingClose);

  const spacingKey='claude-web:readingSpacing';
  const readSpacing=()=>{
    const value=Number(preferencesFor(win).getItem(spacingKey));
    return value>=1.2&&value<=2.2&&Math.abs(value*10-Math.round(value*10))<1e-6 ? value.toFixed(1) : null;
  };
  let readingSpacing=readSpacing();
  const spacingSection=make('div','cw-b34-reading-section');
  const spacingRow=make('div','cw-b34-reading-row');
  const spacingLabel=make('label','','正文行距'), spacingValue=make('output','','');
  const spacing=make('input','cw-b34-reading-range');
  spacing.id='cw-b34-reading-spacing';
  Object.assign(spacing,{type:'range',min:'1.2',max:'2.2',step:'0.1',value:'1.5'});
  spacingLabel.htmlFor=spacing.id;
  spacingValue.setAttribute('for',spacing.id);
  spacingRow.append(spacingLabel,spacingValue);
  const spacingLimits=make('div','cw-b34-reading-row cw-b34-reading-limits');
  spacingLimits.append(make('span','','紧凑 · 1.2'),make('span','','宽松 · 2.2'));
  const spacingReset=button('恢复主题行距',()=>setReadingSpacing(null),'cw-b34-reading-reset');
  spacingSection.append(spacingRow,spacing,spacingLimits,spacingReset);
  listen(spacing,'input',()=>setReadingSpacing(Number(spacing.value).toFixed(1)));

  const avatarRow=make('label','cw-b34-reading-section cw-b34-reading-row');
  const showAvatars=make('input','cw-b34-reading-avatar');
  showAvatars.type='checkbox';
  showAvatars.setAttribute('role','switch');
  const avatarTrack=make('span','cw-b34-reading-switch');
  avatarTrack.setAttribute('aria-hidden','true');
  avatarRow.append(make('span','','显示头像'),showAvatars,avatarTrack);
  listen(showAvatars,'change',()=>{
    setChatAvatarsVisible(win,showAvatars.checked);
    syncReadingAvatars();
  });
  menu.append(readingHead,fontRow,spacingSection,avatarRow);

  function paintReadingSpacing() {
    if (readingSpacing===null) {
      delete root.dataset.cwReadingSpacing;
      root.style.removeProperty('--cw-reading-spacing');
    } else {
      root.dataset.cwReadingSpacing='custom';
      root.style.setProperty('--cw-reading-spacing',readingSpacing);
    }
    spacing.value=readingSpacing||'1.5';
    spacingValue.textContent=readingSpacing===null?'跟随主题':readingSpacing+' 倍';
    spacing.setAttribute('aria-valuetext',spacingValue.textContent);
    spacingReset.disabled=readingSpacing===null;
  }
  function setReadingSpacing(value) {
    readingSpacing=value;
    const preferences=preferencesFor(win);
    if (value===null) preferences.removeItem(spacingKey);
    else preferences.setItem(spacingKey,value);
    paintReadingSpacing();
  }
  function syncReadingAvatars() {showAvatars.checked=chatAvatarsVisible(doc)}
  paintReadingSpacing();
  const toolbar=make('div','cw-b34-toolbar cw-b34-owned');toolbar.setAttribute('role','group');toolbar.setAttribute('aria-label','聊天工具');
  // 11-26 「悬浮窗收纳」会把右上角这排当悬浮球收走；打上它认得的浮层标记，整块跳过。
  toolbar.setAttribute('data-popper-placement','bottom');
  const fontButton=button('Aa',()=>toggleMenu(fontButton),'cw-b34-font-button');fontButton.title='阅读外观';fontButton.setAttribute('aria-label','阅读外观');fontButton.setAttribute('aria-expanded','false');
  const paperButton=button('',()=>showPanel(panel.hidden),'cw-b34-paper-button');paperButton.innerHTML=icon('paper');paperButton.title='收藏句子';paperButton.setAttribute('aria-label','收藏句子');paperButton.setAttribute('aria-expanded','false');toolbar.append(fontButton,paperButton);
  const panel=make('section','cw-b34-panel cw-b34-owned');panel.hidden=true;panel.setAttribute('role','dialog');panel.setAttribute('aria-label','收藏句子');
  const panelHead=make('div','cw-b34-panel-head');panelHead.append(make('span','','收藏句子'),button('×',()=>showPanel(false),'cw-b34-close'));const panelSub=make('div','cw-b34-panel-sub'),count=make('span','');panelSub.append(count,button('导出文本',exportQuotes,'cw-b34-text'));const quoteList=make('div','cw-b34-quotes');const selectionDraft=make('div','cw-b34-draft');selectionDraft.hidden=true;const draftText=make('p','');const draftSave=button('收藏选中文字',()=>{saveSelection();renderQuotes()},'cw-b34-save-selection');selectionDraft.append(draftText,draftSave);panel.append(panelHead,selectionDraft,panelSub,quoteList,make('div','cw-b34-panel-foot','点原文片段，回到它所在的消息。'));
  const selectionButton=button('',saveSelection,'cw-b34-selection cw-b34-owned');selectionButton.innerHTML=icon('bookmark');selectionButton.append(make('span','','收藏'));selectionButton.hidden=true;
  doc.body.append(menu,panel,toolbar,selectionButton);
  function currentRows(){return [...(boundChat?.querySelectorAll(':scope > .mes[mesid]')||[])].filter(n=>Number.isInteger(Number(n.getAttribute('mesid'))))}
  function chatZoom(){return windowsTauri ? boundChat.currentCSSZoom || 1 : 1}
  function yOf(el){return (el.getBoundingClientRect().top-boundChat.getBoundingClientRect().top)/chatZoom()+boundChat.scrollTop}

  function cancelJumpCorrection() {
    if (jumpFrame) win.cancelAnimationFrame(jumpFrame);
    jumpFrame = 0;
  }

  function jump(el) {
    const chat = boundChat;
    if (!el || !chat || settingsCoverNav()) return;
    cancelJumpCorrection();
    follow()?.pause();
    if (windowsTauri) {
      const head = doc.querySelector('#sheld>.cw-v4-chat-head')?.getBoundingClientRect();
      const offset = head?.height ? Math.max(20,(head.bottom-chat.getBoundingClientRect().top+8)/chatZoom()) : 20;
      let remaining = 5;
      // Distant rows can grow when WebView brings their content into view.
      // Re-anchor after layout without continuing through a new user gesture.
      const settle = () => {
        jumpFrame = 0;
        if (!visual() || settingsCoverNav() || boundChat !== chat || el.parentElement !== chat) return;
        const target = Math.max(0,Math.min(chat.scrollHeight-chat.clientHeight,yOf(el)-offset));
        if (Math.abs(chat.scrollTop-target)>1) chat.scrollTop=target;
        if (remaining-- > 0) jumpFrame=win.requestAnimationFrame(settle);
      };
      settle();
    } else chat.scrollTop = Math.max(0,yOf(el)-20);
    closeFloor();
    schedule();
  }
  async function jumpToId(id){const identity=chatRecordKey(owner()),chat=getContext()?.chat;let n=currentRows().find(n=>Number(n.getAttribute('mesid'))===id);if(!n){const first=Number(currentRows()[0]?.getAttribute('mesid'));if(Number.isFinite(first)&&id<first)await showMoreMessages(first-id+1);if(identity!==chatRecordKey(owner())||chat!==getContext()?.chat)return;n=currentRows().find(n=>Number(n.getAttribute('mesid'))===id)}if(n)jump(n);else toast('这条消息暂时无法显示。','warning')}
  function jumpPrevious(){if(held){held=false;return}if(!boundChat)return;const before=currentRows().filter(n=>n.getAttribute('is_user')==='true'&&yOf(n)<boundChat.scrollTop-8).at(-1);if(before){jump(before);return}const first=Number(currentRows()[0]?.getAttribute('mesid'));const c=getContext();for(let i=first-1;i>=0;i--)if(c.chat[i]?.is_user){jumpToId(i).catch(()=>toast('无法加载更早的消息。','error'));break}}
  function closeFloor(){const was=!floor.hidden;floor.hidden=true;previous.setAttribute('aria-expanded','false');if(was)wakeNav()}
  function openFloor(){if(!visual()||!boundChat||settingsCoverNav())return;floorList.replaceChildren();const messages=getContext()?.chat||[];for(let i=messages.length-1;i>=0;i--){const m=messages[i];if(!m?.is_user)continue;const b=button('',()=>jumpToId(i).catch(()=>toast('无法加载该楼层。','error')),'cw-b34-floor-row');b.append(make('span','cw-b34-floor-no','#'+i),make('span','',String(m.mes||'').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').slice(0,160)));floorList.append(b)}floorInput.value='';floorInput.removeAttribute('aria-invalid');floor.hidden=false;previous.setAttribute('aria-expanded','true');schedule()}
  function goFloor(){const value=floorInput.value.trim(),id=Number(value);if(!/^\d+$/.test(value)||!Number.isSafeInteger(id)||!getContext()?.chat?.[id]){floorInput.setAttribute('aria-invalid','true');toast('这个楼层不在当前聊天中。');return}jumpToId(id).catch(()=>toast('无法加载该楼层。','error'))}
  listen(floorInput,'keydown',e=>{if(e.key==='Enter')goFloor()});
  listen(previous,'pointerdown',e=>{if(e.button>0)return;held=false;holdPoint={id:e.pointerId,x:e.clientX,y:e.clientY};cancel(holdTimer);holdTimer=later(()=>{held=true;openFloor()},450)});
  listen(doc,'pointermove',e=>{if(holdPoint&&e.pointerId===holdPoint.id&&Math.hypot(e.clientX-holdPoint.x,e.clientY-holdPoint.y)>9){cancel(holdTimer);holdPoint=null}},true);
  for(const type of ['pointerup','pointercancel'])listen(doc,type,()=>{cancel(holdTimer);holdPoint=null;if(type==='pointercancel')held=false},true);
  listen(previous,'contextmenu',e=>e.preventDefault());listen(previous,'click',e=>{if(held){e.preventDefault();e.stopImmediatePropagation();held=false}},true);
  function syncFont(){fontControl=doc.getElementById('font_scale');const value=Number(getContext()?.powerUserSettings?.font_scale||fontControl?.value||1);const min=Number(fontControl?.min||.5),max=Number(fontControl?.max||1.5);const text=Math.round(value*100)+'%';if(reset.textContent!==text)reset.textContent=text;minus.disabled=value<=min+.001;plus.disabled=value>=max-.001}
  function changeFont(step){const input=doc.getElementById('font_scale');if(!input){toast('找不到酒馆原生字号设置。','warning');return}const value=step===null?1:Math.round((Number(input.value)+step)*100)/100;input.value=String(Math.max(Number(input.min||.5),Math.min(Number(input.max||1.5),value)));win.jQuery(input).trigger('input',{forced:true});input.dispatchEvent(new win.Event('change',{bubbles:true}));syncFont()}
  function toggleMenu(anchor){if(!visual())return;closeFloor();menu.hidden=!menu.hidden;fontButton.setAttribute('aria-expanded',String(!menu.hidden));anchor?.setAttribute('aria-expanded',String(!menu.hidden));syncFont();syncReadingAvatars();positionMenu(anchor)}
  function positionMenu(anchor) {
    if(menu.hidden)return;
    const r=anchor?.getBoundingClientRect();
    if(!r)return;
    const viewport=win.visualViewport, left=viewport?.offsetLeft||0, top=viewport?.offsetTop||0;
    const width=viewport?.width||win.innerWidth, height=viewport?.height||win.innerHeight;
    const y=Math.max(top+8,r.bottom+5);
    menu.style.setProperty('--cw-b34-reading-width',Math.max(0,width-16)+'px');
    menu.style.setProperty('--cw-b34-reading-height',Math.max(0,top+height-y-8)+'px');
    menu.style.left=Math.max(left+8,Math.min(left+width-menu.offsetWidth-8,r.right-menu.offsetWidth))+'px';
    menu.style.top=y+'px';
  }
  listen(doc,'click',e=>{if(!e.target.closest?.('.cw-b34-menu,.cw-b34-font-button')){menu.hidden=true;fontButton.setAttribute('aria-expanded','false')}},true);
  for(const control of [paperButton,selectionButton,draftSave])listen(control,'pointerdown',e=>{if(e.pointerType==='mouse')e.preventDefault()});
  listen(doc,'pointerdown',e=>{if(!e.target.closest?.('.cw-b34-floor,.cw-b34-nav'))closeFloor()},true);
  function showPanel(value){panel.hidden=!value;paperButton.setAttribute('aria-expanded',String(value));if(value){menu.hidden=true;closeFloor();renderQuotes();positionPanel()}schedule()}
  function renderQuotes(){if(panel.hidden)return;selectionDraft.hidden=!selected;draftText.textContent=selected?.text||'';quoteList.replaceChildren();const data=quotes();count.textContent=data.length+' 条';if(!data.length)quoteList.append(make('p','cw-b34-empty','还没有收藏句子。选中正文，再点纸张或浮动收藏按钮。'));for(const q of data){const card=make('div','cw-b34-quote');card.append(button(q.text,()=>visitQuote(q),'cw-b34-quote-go'));const from=make('div','cw-b34-source',(q.owner.name||'')+' · '+bare(q.owner.file_name)+'\n'+new Date(q.at).toLocaleString());card.append(from,button('×',()=>{if(write('quotes',quotes().filter(x=>x.id!==q.id)))renderQuotes()},'cw-b34-remove'));quoteList.append(card)}}
  async function visitQuote(q){if(q.sourceMissing){toast('原聊天已删除，收藏的文字仍可导出。','warning');return}try{if(chatRecordKey(owner())!==chatRecordKey(q.owner)){const response=await win.fetch(new win.URL('/api/chats/recent',doc.baseURI),{method:'POST',headers:getRequestHeaders(),body:JSON.stringify({max:0,pinned:[{avatar:q.owner.avatar,group:q.owner.group,file_name:bare(q.owner.file_name)+'.jsonl'}]})});if(!response.ok)throw Error('source lookup failed');const records=await response.json();if(!Array.isArray(records)||!records.some(r=>chatRecordKey(r)===chatRecordKey(q.owner))){toast('原聊天已不存在，收藏的文字仍可导出。','warning');return}await openChat({fileName:bare(q.owner.file_name),avatar:q.owner.avatar,group:q.owner.group,isGroup:!!q.owner.group})}const c=getContext();const matches=(c?.chat||[]).map((m,i)=>({m,i})).filter(({m})=>m?.mes===q.raw&&String(m.send_date)===q.sendDate&&!!m.is_user===q.user);if(matches.length!==1){toast('原消息已更改、删除或无法唯一定位。','warning');return}const id=matches[0].i;const first=Number(currentRows()[0]?.getAttribute('mesid'));if(Number.isFinite(first)&&id<first)await showMoreMessages(first-id+1);if(chatRecordKey(owner())!==chatRecordKey(q.owner))return;let el;for(let i=0;i<20;i++){el=doc.querySelector('#chat > .mes[mesid="'+id+'"]');if(el)break;await new Promise(resolve=>win.setTimeout(resolve,50))}if(!el||getContext()?.chat?.[id]?.mes!==q.raw||String(getContext()?.chat?.[id]?.send_date)!==q.sendDate||!normalize(el.querySelector('.mes_text')?.textContent).includes(normalize(q.text))){toast('当前原文中已找不到这句话。','warning');return}showPanel(false);jump(el);highlighted?.classList.remove('cw-b34-highlight');highlighted=el;el.classList.add('cw-b34-highlight');later(()=>el.classList.remove('cw-b34-highlight'),2000)}catch{toast('无法打开收藏的原聊天。','error')}}
  function exportQuotes(){const data=quotes();if(!data.length)return;const text=data.map(q=>q.text+'\n来源：'+(q.owner.name||'')+' · '+bare(q.owner.file_name)+'\n收藏时间：'+new Date(q.at).toLocaleString()).join('\n\n---\n\n');const url=win.URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));const a=doc.createElement('a');a.href=url;a.download='收藏句子.txt';a.click();later(()=>win.URL.revokeObjectURL(url),1000)}
  const normalize=s=>String(s||'').replace(/\s+/g,' ').trim();
  function clearSelection(){selected=null;selectionButton.hidden=true;selectionDraft.hidden=true;schedule()}
  function captureSelection(){if(!visual())return;const s=win.getSelection();if(!s||!s.rangeCount||s.isCollapsed){if(panel.hidden&&!doc.activeElement?.closest?.('.cw-b34-selection,.cw-b34-paper-button,.cw-b34-save-selection'))clearSelection();return}const range=s.getRangeAt(0),start=(range.startContainer.nodeType===1?range.startContainer:range.startContainer.parentElement)?.closest('.mes_text'),end=(range.endContainer.nodeType===1?range.endContainer:range.endContainer.parentElement)?.closest('.mes_text');if(!start||start!==end||!start.closest('#chat')){clearSelection();return}const id=Number(start.closest('.mes').getAttribute('mesid')),m=getContext()?.chat?.[id],o=owner();if(!m||!o.file_name||(!o.group&&!o.avatar)){clearSelection();return}selected={owner:o,index:id,raw:m.mes,sendDate:String(m.send_date),user:!!m.is_user,text:s.toString().trim(),rect:range.getBoundingClientRect()};if(!selected.text)return clearSelection();selectionButton.hidden=!panel.hidden;renderQuotes();schedule()}
  function saveSelection(){if(!selected)return;if(chatRecordKey(selected.owner)!==chatRecordKey(owner())||getContext()?.chat?.[selected.index]?.mes!==selected.raw){clearSelection();toast('原消息已改变，请重新选择文字。','warning');return}const q=selected,data=quotes();if(data.some(x=>chatRecordKey(x.owner)===chatRecordKey(q.owner)&&x.raw===q.raw&&x.text===q.text&&x.sendDate===q.sendDate)){toast('这句话已经收藏过了。');return}if(write('quotes',[{...q,rect:undefined,id:Date.now()+'-'+(++sequence),at:Date.now()},...data])){clearSelection();win.getSelection()?.removeAllRanges();toast('已收藏这句话。')}}
  listen(doc,'selectionchange',captureSelection);listen(doc,'pointerup',()=>{if(!doc.activeElement?.closest?.('.cw-b34-selection'))captureSelection()});
  function positionPanel(){if(panel.hidden)return;const chat=doc.getElementById('chat'),r=chat?.getBoundingClientRect();panel.style.setProperty('--cw-b34-panel-top',Math.max(8,r?.top||54)+'px');panel.style.setProperty('--cw-b34-panel-bottom',Math.max(0,win.innerHeight-(win.visualViewport?.height||win.innerHeight)-(win.visualViewport?.offsetTop||0))+'px')}

  function watchWindowsNavigation(form) {
    const dock = doc.querySelector(fixedYuziDock);
    const panel = doc.querySelector(fixedYuziPanel);
    const toastContainer = doc.getElementById('toast-container');
    const nodes = [form, dock, panel, toolbar, toastContainer];
    if (nodes.every((node, i) => node === navigationNodes[i])) return;
    navigationNodes = nodes;
    navigationResize.disconnect();
    navigationMutation.disconnect();
    for (const node of nodes) if (node) navigationResize.observe(node);
    if (toastContainer) navigationMutation.observe(toastContainer, {subtree:true,childList:true,attributes:true,attributeFilter:['style','class','hidden']});
    if (dock) navigationMutation.observe(dock, {attributes:true, attributeFilter:['style','class','hidden','data-position']});
    if (panel) {
      navigationMutation.observe(panel, {attributes:true, attributeFilter:['style','class','hidden','data-region']});
      navigationMutation.observe(panel.parentElement, {attributes:true, attributeFilter:['style','class','hidden','data-position'],childList:true});
    }
  }

  function placeWindowsNavigation(form, box, chatBox) {
    const zoom = form.currentCSSZoom || 1;
    const vv = win.visualViewport;
    const edge = 8, gap = 10 * zoom;
    const left = (vv?.offsetLeft || 0) + edge;
    const right = left - 2 * edge + (vv?.width || win.innerWidth);
    const head = doc.querySelector('#sheld>.cw-v4-chat-head')?.getBoundingClientRect();
    const viewportTop = (vv?.offsetTop || 0) + edge;
    const top = Math.max(viewportTop, chatBox?.top || 0, head?.height ? head.bottom + edge : 0);
    const bottom = Math.min(box.top - gap, viewportTop - 2 * edge + (vv?.height || win.innerHeight));
    const navZoom = nav.currentCSSZoom || 1;
    const width = nav.offsetWidth * navZoom, height = nav.offsetHeight * navZoom;
    const [, dock, panel, , toastContainer] = navigationNodes;
    const visibleBox = el => {
      if (!el || el.hidden || win.getComputedStyle(el).visibility !== 'visible') return null;
      const rect = el.getBoundingClientRect();
      return rect.width > 1 && rect.height > 1 ? rect : null;
    };
    const dockBox = visibleBox(dock), panelBox = visibleBox(panel);
    const obstacles = [dockBox, panelBox, visibleBox(toolbar), visibleBox(doc.querySelector('.cw-v4-newchat-top')),
      ...Array.from(toastContainer?.children || [], visibleBox),
      ...[...form.querySelectorAll(':scope>#qr--bar,:scope>.clawd-composer-clawd>.clawd-rig,:scope>.clawd-pile>.clawd-pile-c')].map(visibleBox)]
      .filter(Boolean).sort((a, b) => b.top - a.top);

    const horizontalOverlap = (x, w, r) => x < r.right + gap && x + w > r.left - gap;
    const clearBottom = (x, w, h, limit, ignore) => {
      for (const r of obstacles) {
        if (r === ignore) continue;
        if (horizontalOverlap(x,w,r) && r.top - gap < limit && r.bottom + gap > limit - h) limit = r.top - gap;
      }
      return limit;
    };
    const outer = box.right + gap;
    const inner = Math.max(left, Math.min(box.right - width - 6 * zoom, right - width));
    const preferredX = outer + width <= right ? outer : inner;
    let x = preferredX;
    let yBottom = clearBottom(x, width, height, bottom);
    if (yBottom - height < top) {
      // Look around the visible dock and the chat toolbar before moving the rail upward.
      const options = [right-width,
        ...obstacles.flatMap(rect=>[rect.left-gap-width,rect.right+gap])];
      options.sort((a,b)=>Math.abs(a-x)-Math.abs(b-x));
      for (const otherX of options) {
        if (otherX < left || otherX + width > right || otherX + width < (box.left+box.right)/2) continue;
        const otherBottom = clearBottom(otherX,width,height,bottom);
        if (otherBottom > yBottom) { x = otherX; yBottom = otherBottom; }
        if (yBottom-height >= top) break;
      }
    }

    if (panelBox && yBottom-height < top) {
      // No full-height slot remains between the title bar and the expanded table.
      // Float at its right edge while keeping the separate dock and title controls usable.
      x = preferredX;
      yBottom = clearBottom(x,width,height,bottom,panelBox);
    }
    const setPx = (element, name, value) => {
      const px = value + 'px';
      if (element.style.getPropertyValue(name) !== px) element.style.setProperty(name,px);
    };
    yBottom = Math.max(viewportTop + height,yBottom);
    setPx(nav,'--cw-b34-left',x / navZoom);
    setPx(nav,'--cw-b34-bottom',(win.innerHeight - yBottom) / navZoom);
    if (floor.hidden) return;

    const floorZoom = floor.currentCSSZoom || 1;
    let floorWidth = Math.min(300 * floorZoom,right - left);
    const idealHeight = 350 * floorZoom;
    const above = Math.max(left,Math.min(x + width - floorWidth,right - floorWidth));
    let floorX = above;
    let floorBottom = clearBottom(above,floorWidth,idealHeight,Math.max(viewportTop,yBottom - height - gap));
    // Use a side only if the above placement would unnecessarily shorten the list.
    if (floorBottom - top < idealHeight) {
      for (const side of [x - gap - floorWidth,x + width + gap]) {
        if (side < left || side + floorWidth > right) continue;
        const sideBottom = clearBottom(side,floorWidth,idealHeight,bottom);
        if (sideBottom > floorBottom) { floorX = side; floorBottom = sideBottom; }
      }
    }
    let floorTop = top;
    const floatsOverPanel = floorBottom - top < 145 * floorZoom;
    if (floatsOverPanel) {
      // If the entire area above the plug-in is too short, open beside the buttons
      // as a temporary popup. This still leaves both circular buttons reachable.
      const leftSpace = x - gap - left, rightSpace = right - x - width - gap;
      const sideSpace = Math.max(leftSpace,rightSpace);
      if (sideSpace >= 185 * floorZoom) {
        floorWidth = Math.min(floorWidth,sideSpace);
        floorX = leftSpace >= rightSpace ? x - gap - floorWidth : x + width + gap;
        floorBottom = clearBottom(floorX,floorWidth,idealHeight,bottom,panelBox);
      } else if (bottom - yBottom > yBottom - height - top) {
        floorTop = yBottom + gap;
        floorBottom = clearBottom(floorX,floorWidth,bottom-floorTop,bottom,panelBox);
      }
    }
    setPx(floor,'--cw-b34-left',floorX / floorZoom);
    setPx(floor,'--cw-b34-bottom',(win.innerHeight - Math.max(floorTop,floorBottom)) / floorZoom);
    setPx(floor,'--cw-b34-floor-width',floorWidth / floorZoom);
    setPx(floor,'--cw-b34-floor-height',Math.max(0,floorBottom - floorTop) / floorZoom);
    floorList.style.maxHeight = '';
  }

  function layout() {
    frame = 0;
    if (destroyed) return;
    const active = visual();
    if (active && root.dataset.cwChatTools !== 'on') root.dataset.cwChatTools = 'on';
    else if (!active && root.hasAttribute('data-cw-chat-tools')) delete root.dataset.cwChatTools;
    const chat = doc.getElementById('chat'), form = doc.getElementById('send_form');
    if (chat !== boundChat) {
      boundChat?.removeEventListener('scroll',onChatScroll);
      boundChat = chat;
      boundChat?.addEventListener('scroll',onChatScroll,{passive:true});
    }
    const navHost = windowsTauri ? doc.body : form;
    if (form && nav.parentNode !== navHost) navHost.append(nav,floor);
    const ownerNow = owner(), hasChat = !!ownerNow.file_name && !!(ownerNow.group || ownerNow.avatar);
    const formRect = form?.getBoundingClientRect(), chatRect = chat?.getBoundingClientRect();
    const visible = active && hasChat && !doc.body.classList.contains('clawd-welcome') &&
      formRect?.height > 0 && !doc.querySelector('dialog:modal') && !doc.body.hasAttribute('data-clawd-menu');
    const covered = settingsCoverNav();
    if (covered) {
      cancel(holdTimer);
      held = navHover = navPress = false;
      holdPoint = null;
      closeFloor();
    }
    const navOff = covered || !visible || !!selected || !chat || chat.scrollHeight-chat.clientHeight-chat.scrollTop < 90;
    if (windowsTauri) watchWindowsNavigation(form);
    let navSide = nav.dataset.side || 'in';
    let navLift = 0;
    if (!navOff && formRect) {
      navSide = windowsTauri ? 'windows' :
        root.dataset.claudeLayout !== 'mobile' && win.innerWidth - formRect.right >= 62 ? 'out' : 'in';
      if (navSide === 'in') {
        for (const el of form.querySelectorAll(':scope>#qr--bar,:scope>.clawd-composer-clawd>.clawd-rig,:scope>.clawd-pile>.clawd-pile-c')) {
          const rect = el.getBoundingClientRect();
          if (rect.height > 1 && rect.right > formRect.right - 36 && rect.left < formRect.right && rect.top < formRect.top) {
            navLift = Math.max(navLift, Math.ceil(formRect.top - rect.top));
          }
        }
      }
    }
    nav.hidden = navOff;
    if (!navOff) {
      const awake = navAwake || navHover || navPress || !floor.hidden || nav.contains(doc.activeElement);
      if (nav.dataset.side !== navSide) { nav.dataset.side = navSide; floor.dataset.side = navSide; }
      nav.classList.toggle('cw-b34-awake',awake);
      if (windowsTauri) {
        if (awake) placeWindowsNavigation(form,formRect,chatRect);
      } else {
        const lift = awake ? Math.max(navLiftNow,navLift) : navLift;
        if (lift !== navLiftNow) {
          navLiftNow = lift;
          nav.style.setProperty('--cw-b34-lift',lift+'px');
          floor.style.setProperty('--cw-b34-lift',lift+'px');
        }
      }
    }
    if(!active){floor.hidden=menu.hidden=panel.hidden=selectionButton.hidden=true;toolbar.hidden=true;return}const mobile=root.dataset.claudeLayout==='mobile';fontButton.setAttribute('aria-expanded',String(!menu.hidden));paperButton.setAttribute('aria-expanded',String(!panel.hidden));toolbar.hidden=!hasChat||doc.body.classList.contains('clawd-welcome')||doc.body.hasAttribute('data-clawd-menu');if(!windowsTauri&&!floor.hidden){const available=Math.max(80,(formRect?.top||win.innerHeight)-Math.max(chatRect?.top||0,win.visualViewport?.offsetTop||0)-65);floorList.style.maxHeight=Math.min(270,available)+'px'}if(!selectionButton.hidden&&selected&&formRect){if(mobile){selectionButton.style.left=Math.max(12,formRect.left+12)+'px';selectionButton.style.top=Math.max(chatRect?.top||0,formRect.top-selectionButton.offsetHeight-12)+'px'}else{const r=selected.rect;selectionButton.style.left=Math.max(8,Math.min(win.innerWidth-selectionButton.offsetWidth-8,r.right-selectionButton.offsetWidth))+'px';selectionButton.style.top=Math.max(chatRect?.top||0,Math.min(formRect.top-selectionButton.offsetHeight-10,r.bottom+7))+'px'}}if(!menu.hidden){syncReadingAvatars();positionMenu(fontButton)}positionPanel();syncFont()}
  // 11-24（Lulu 定）：两个圆按钮竖着放到侧边，只在滑动聊天时出现，停下 1.5 秒淡出；悬停、按住、楼层列表开着、键盘焦点在上面时一直显示。
  // 桌面优先用输入框外侧。贴着输入框时避让快捷回复和 Clawd，一次显示期间只升不降。
  function wakeNav(){navAwake=true;cancel(navTimer);navTimer=later(()=>{navAwake=false;navTimer=0;schedule()},NAV_IDLE_MS);schedule()}
  function onChatScroll(){wakeNav()}
  function schedule(){if(!destroyed&&!frame)frame=win.requestAnimationFrame(layout)}
  function settings(){const host=doc.querySelector('#claude-web-section-components > .claude-web-section-body');if(!host||doc.getElementById('cw-b34-settings'))return;const box=make('div','cw-b34-owned');box.id='cw-b34-settings';const label=make('label','checkbox_label claude-web-check');const checkbox=make('input','');checkbox.type='checkbox';checkbox.checked=on();label.append(checkbox,make('span','','聊天快捷操作'));box.append(label,make('div','claude-web-help','复制反馈、收藏聊天、回看楼层、字号与收藏句子。仅保存在当前浏览器。'));listen(checkbox,'change',()=>{try{preferencesFor(win).setItem('claude-web:chat-tools',checkbox.checked?'on':'off')}catch{checkbox.checked=on();toast('无法保存设置。','error');return}clearSelection();floor.hidden=menu.hidden=panel.hidden=true;onFavoritesChange();schedule()});host.append(box)}
  listen(doc,'cw-settings-mounted',settings);
  const surfaceObserver = new win.MutationObserver(schedule);
  surfaceObserver.observe(root,{attributes:true,attributeFilter:['data-cw-v4','data-cw-v4-settings','data-claude-layout','data-claude-avatars']});
  surfaceObserver.observe(doc.body,{childList:!!windowsTauri,attributes:true,attributeFilter:['class','data-clawd-menu']});
  if (windowsTauri) {
    listen(doc,'wheel',cancelJumpCorrection,{capture:true,passive:true});
    listen(doc,'pointerdown',cancelJumpCorrection,true);
    listen(doc,'keydown',cancelJumpCorrection,true);
  }
  listen(win,'resize',schedule);listen(win.visualViewport,'resize',schedule);listen(win.visualViewport,'scroll',schedule);listen(doc,'input',e=>{if(e.target.id==='font_scale')schedule()});listen(doc,'keydown',e=>{if(e.key==='Escape'&&!settingsCoverNav()&&(!floor.hidden||!menu.hidden||!panel.hidden||selected)){e.preventDefault();e.stopImmediatePropagation();closeFloor();menu.hidden=panel.hidden=true;clearSelection()}},true);
  const source=getContext()?.eventSource,types=getContext()?.eventTypes||getContext()?.event_types||{};
  function subscribe(key,fn){const type=types[key]||key.toLowerCase();source?.on?.(type,fn);subs.push({type,fn})}
  subscribe('MORE_MESSAGES_LOADED',schedule);
  subscribe('MESSAGE_RECEIVED',schedule);
  subscribe('MESSAGE_SENT',schedule);
  subscribe('CHAT_CHANGED',()=>{cancelJumpCorrection();clearSelection();closeFloor();panel.hidden=menu.hidden=true;schedule()});
  subscribe('CHAT_RENAMED',data=>{if(!data)return;const old={avatar:data.avatarId||'',group:data.groupId||'',file_name:data.oldFileName},key=chatRecordKey(old);const rename=r=>({...r,file_name:bare(data.newFileName)+'.jsonl'});const f=favorites(),q=quotes();if(f.some(r=>chatRecordKey(r)===key))write('favorites',f.map(r=>chatRecordKey(r)===key?rename(r):r));if(q.some(r=>chatRecordKey(r.owner)===key))write('quotes',q.map(r=>chatRecordKey(r.owner)===key?{...r,owner:rename(r.owner)}:r));onFavoritesChange();renderQuotes()});
  for(const event of ['MESSAGE_DELETED','MESSAGE_UPDATED','MESSAGE_SWIPED','CHARACTER_DELETED','GROUP_DELETED'])subscribe(event,()=>{clearSelection();closeFloor();schedule()});
  for(const event of ['CHAT_DELETED','GROUP_CHAT_DELETED'])subscribe(event,name=>{if(typeof name==='string')deletedNames.add(bare(name));onFavoritesChange()});
  return {sync(){if(destroyed)return;const handle=getCurrentUserHandle();if(account!==handle){account=handle;clearSelection();panel.hidden=menu.hidden=true}settings();schedule()},isEnabled:visual,isFavorite:record=>visual()&&favorites().some(r=>chatRecordKey(r)===chatRecordKey(record)),favoriteRecords:()=>visual()?favorites():[],toggleFavorite,removeChat,reconcileFavorites,
    destroy(){destroyed=true;delete root.dataset.cwReadingSpacing;root.style.removeProperty('--cw-reading-spacing');cancelJumpCorrection();surfaceObserver.disconnect();if(windowsTauri){navigationResize.disconnect();navigationMutation.disconnect()} delete root.dataset.cwChatTools;win.cancelAnimationFrame(frame);for(const id of timers)win.clearTimeout(id);boundChat?.removeEventListener('scroll',onChatScroll);for(const off of listeners)off();for(const {type,fn} of subs){source?.removeListener?source.removeListener(type,fn):source?.off?.(type,fn)}if(clipboard?.writeText===wrappedWrite)clipboard.writeText=originalWrite;if(doc.execCommand===wrappedExec)doc.execCommand=originalExec;doc.querySelectorAll('[data-cw-copy]').forEach(n=>delete n.dataset.cwCopy);highlighted?.classList.remove('cw-b34-highlight');doc.querySelectorAll('.cw-b34-owned').forEach(n=>n.remove())}
  };
}

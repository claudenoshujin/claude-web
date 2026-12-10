export function installStreamFollow({ win, doc, getContext, enabled }) {
  const chat = doc.getElementById('chat');
  const context = getContext();
  const source = context?.eventSource;
  const types = context?.eventTypes || context?.event_types || {};
  if (!chat || !source?.on) return null;

  let nativeBottom = null;
  let destroyed = false;
  let active = false;
  let following = false;
  let gesture = null;
  let touchTarget = null;
  let restoredChat = null;
  const restoredFrames = new Map();
  let visibleHeight = 0;
  const visibleProperty = "--cl-mobile-chat-viewport-height";
  const counts = { renderedBatches: 0, nativeRequests: 0, pauses: 0, resumes: 0, decorations: 0, gestureStarts: 0, upwardMoves: 0, detachedMoves: 0 };
  const subscriptions = [];
  const listeners = [];
  // 按页面地址找酒馆本体，不按本文件位置数层级：前瞻版在正式仓 preview/ 里，多一层目录。
  import(new win.URL('script.js', doc.baseURI).href).then(module => {
    if (!destroyed && typeof module.scrollChatToBottom === 'function') nativeBottom = module.scrollChatToBottom;
  }).catch(() => { following = false; });

  const atBottom = () => Math.abs(chat.scrollHeight - chat.clientHeight - chat.scrollTop) < 5;
  const isEnabled = () => enabled() && getContext()?.powerUserSettings?.auto_scroll_chat_to_bottom
    && !getContext()?.powerUserSettings?.waifuMode;
  const requestNativeBottom = () => {
    if (!destroyed && following && isEnabled() && nativeBottom) {
      counts.nativeRequests += 1;
      nativeBottom({ waitForFrame: false });
    }
  };
  // A restore belongs to the messages present when CHAT_CHANGED fired. A
  // placeholder iframe may expand in several stages, even after a long wait.
  // Observe its actual size for that chat's lifetime, without timers or polling.
  const restoreObserver = win.ResizeObserver && new win.ResizeObserver(entries => {
    if (!restoredChat || !entries.some(e => restoredFrames.has(e.target) && chat.contains(e.target))) return;
    if (!isEnabled() || likelyUnseenScroll()) { stopRestoring(); return; }
    if (restoredChat.pinned && !atBottom()) chat.scrollTop = chat.scrollHeight;
    readRestoredPosition();
  });
  function forgetRestoredFrame(frame) {
    const off = restoredFrames.get(frame);
    if (!off) return;
    restoredFrames.delete(frame);
    restoreObserver.unobserve(frame);
    off();
  }
  function stopRestoring() {
    restoredChat = null;
    for (const frame of restoredFrames.keys()) forgetRestoredFrame(frame);
    restoreObserver?.disconnect();
  }
  function readRestoredPosition() {
    if (!atBottom()) return;
    restoredChat.pinned = true;
    restoredChat.anchor = chat.scrollTop;
    // Sample the first visible content, where the browser normally anchors.
    // Its layout position is independent of scrollTop. If an earlier card
    // shrinks, the browser can move scrollTop up to keep this content still.
    const rect = chat.getBoundingClientRect();
    const x = Math.max(0, Math.min(win.innerWidth - 1, rect.left + rect.width / 2));
    const top = Math.max(0, rect.top + chat.clientTop);
    const bottom = Math.min(win.innerHeight, rect.bottom);
    const nodes = new Set();
    for (const y of [top + 2, top + 24]) {
      if (y >= bottom) continue;
      const hit = doc.elementsFromPoint(x, y).find(el => el.closest('#chat > .mes'));
      if (hit) nodes.add(hit);
    }
    restoredChat.refs = Array.from(nodes, node => ({
      node, offset: node.getBoundingClientRect().top - rect.top + chat.scrollTop,
    }));
  }
  function likelyUnseenScroll() {
    if (!restoredChat.pinned) return false;
    const top = chat.scrollTop;
    // Growth increases the bottom gap without reducing scrollTop. Shrink or
    // viewport growth can clamp scrollTop; that alone isn't reader input.
    let expected = Math.min(restoredChat.anchor, Math.max(0, chat.scrollHeight - chat.clientHeight));
    if (expected - top < 32) return false;
    if (restoredChat.refs.length) {
      const origin = chat.getBoundingClientRect().top;
      for (const { node, offset } of restoredChat.refs) {
        if (!chat.contains(node) || !node.getClientRects().length) continue;
        const shift = node.getBoundingClientRect().top - origin + top - offset;
        // Only account for movement of the visible layout itself, not
        // movement of the scrollbar or an increase in the bottom gap.
        if (shift < 0) expected = Math.min(expected, Math.max(0, restoredChat.anchor + shift));
      }
    }
    // Browser-only fallback for opaque frames, scrollbars and accessibility.
    // A small move without input can also be scroll anchoring, so tolerate it.
    return expected - top >= 32;
  }
  const upwardKey = event => {
    if (!event.isTrusted || event.defaultPrevented || event.isComposing || event.altKey
      || event.metaKey || event.ctrlKey || event.target?.isContentEditable) return false;
    const closest = selector => event.target?.closest?.(selector);
    if (closest('input,textarea,select,[role="textbox"],[role="slider"],[role="spinbutton"],[role="combobox"],[role="listbox"],[role="menu"],[role="tablist"],[role="tree"],[role="grid"]')) return false;
    // An ordinary button consumes Space, not the scroll navigation keys.
    if (event.key === ' ') return event.shiftKey && !closest('button,[role="button"],summary');
    return ['ArrowUp', 'PageUp', 'Home'].includes(event.key);
  };
  function watchRestoredFrame(frame) {
    if (restoredFrames.has(frame) || !chat.contains(frame)
      || !restoredChat.owners.has(frame.closest('.mes'))) return;
    // Events inside embedded cards don't bubble to #chat. Listen only to
    // directional input in accessible documents; don't inspect card contents.
    let frameDoc = null, touch = null;
    const opts = { capture: true, passive: true };
    const onStart = e => {
      const p = e.touches[0];
      touch = e.isTrusted && e.touches.length === 1 && p ? [p.identifier, p.clientX, p.clientY] : null;
    };
    const onMove = e => {
      if (!e.isTrusted || !touch || e.touches.length !== 1) return;
      const p = e.touches[0], dy = p.clientY - touch[2];
      if (p.identifier === touch[0] && dy > 6 && dy > Math.abs(p.clientX - touch[1])) stopRestoring();
    };
    const onEnd = () => { touch = null; };
    const onWheel = e => {
      if (e.isTrusted && !e.ctrlKey && e.deltaY < 0 && -e.deltaY > Math.abs(e.deltaX)) stopRestoring();
    };
    const onKey = e => { if (upwardKey(e)) stopRestoring(); };
    const handlers = [['touchstart', onStart], ['touchmove', onMove], ['touchend', onEnd],
      ['touchcancel', onEnd], ['wheel', onWheel]];
    const detach = () => {
      for (const [type, fn] of handlers) frameDoc?.removeEventListener(type, fn, true);
      frameDoc?.removeEventListener('keydown', onKey);
      frameDoc = null; touch = null;
    };
    const attach = () => {
      detach();
      try { frameDoc = frame.contentDocument; } catch { /* opaque frame */ }
      for (const [type, fn] of handlers) frameDoc?.addEventListener(type, fn, opts);
      frameDoc?.addEventListener('keydown', onKey);
    };
    frame.addEventListener('load', attach);
    restoredFrames.set(frame, () => { frame.removeEventListener('load', attach); detach(); });
    attach();
    restoreObserver.observe(frame, { box: 'border-box' });
  }
  function startRestoring() {
    stopRestoring();
    if (!restoreObserver || !isEnabled()) return;
    const owners = chat.querySelectorAll(':scope > .mes');
    if (!owners.length) return;
    restoredChat = { pinned: false, owners: new WeakSet(owners) };
    readRestoredPosition();
    chat.querySelectorAll('.mes iframe').forEach(watchRestoredFrame);
  }
  let visibleRegionRaf = 0;
  const updateVisibleRegion = () => {
    const root = doc.documentElement;
    if (!enabled()) { root.style.removeProperty(visibleProperty); visibleHeight = 0; return; }
    const height = win.visualViewport?.height || win.innerHeight;
    if (!height || Math.abs(height - visibleHeight) < 0.5) return;
    visibleHeight = height;
    // Only the chat's visible box uses this live value. The surrounding
    // mobile shell retains its existing stable viewport and keyboard logic.
    root.style.setProperty(visibleProperty, height + 'px');
    requestNativeBottom();
  };
  const scheduleVisibleRegion = () => {
    if (visibleRegionRaf || destroyed) return;
    visibleRegionRaf = win.requestAnimationFrame(() => { visibleRegionRaf = 0; if (!destroyed) updateVisibleRegion(); });
  };
  win.addEventListener('resize', scheduleVisibleRegion, { passive: true });
  win.visualViewport?.addEventListener('resize', scheduleVisibleRegion, { passive: true });
  const pause = () => {
    if (following) counts.pauses += 1;
    following = false;
  };
  const subscribe = (key, fallback, fn) => {
    const type = types[key] || fallback;
    source.on(type, fn);
    subscriptions.push({ type, fn });
  };
  subscribe('GENERATION_STARTED', 'generation_started', (...args) => {
    if (args[2] === true || args[0] === 'quiet') return;
    stopRestoring();
    active = true;
    gesture = null;
    // Native streaming starts a new follow session and scrolls its initial
    // message to the bottom. A keyboard resize must not invalidate that start.
    following = !!isEnabled();
  });
  for (const [key, fallback] of [['GENERATION_ENDED','generation_ended'],
    ['GENERATION_STOPPED','generation_stopped'], ['GENERATION_FAILED','generation_failed']]) {
    subscribe(key, fallback, () => { active = false; });
  }
  subscribe('CHAT_CHANGED', 'chat_id_changed', () => {
    active = false; following = false; gesture = null;
    startRestoring();
  });

  const point = event => {
    const p = event.touches?.[0] || event;
    return { x: p.clientX, y: p.clientY };
  };
  const endTouch = () => {
    if (gesture) gesture.pressing = false;
    touchTarget?.removeEventListener('touchmove', move);
    touchTarget?.removeEventListener('touchend', endTouch);
    touchTarget?.removeEventListener('touchcancel', endTouch);
    touchTarget = null;
    win.removeEventListener('touchmove', move, true);
    win.removeEventListener('touchend', endTouch, true);
    win.removeEventListener('touchcancel', endTouch, true);
  };
  const start = event => {
    if (!event.isTrusted) return;
    endTouch();
    const p = point(event);
    gesture = { ...p, moved: false, pressing: true };
    counts.gestureStarts += 1;
    if (event.type === 'touchstart') {
      // The native formatter replaces mes_text.innerHTML during the drag.
      // Continue receiving the already-authorized chat gesture even if its
      // original target is detached, without capturing or blocking the event.
      touchTarget = event.target;
      touchTarget.addEventListener('touchmove', move, { passive: true });
      touchTarget.addEventListener('touchend', endTouch, { passive: true });
      touchTarget.addEventListener('touchcancel', endTouch, { passive: true });
      win.addEventListener('touchmove', move, { capture: true, passive: true });
      win.addEventListener('touchend', endTouch, { capture: true, passive: true });
      win.addEventListener('touchcancel', endTouch, { capture: true, passive: true });
    }
  };
  const move = event => {
    if (!gesture || !event.isTrusted || gesture.lastEvent === event) return;
    gesture.lastEvent = event;
    if (touchTarget && !touchTarget.isConnected) counts.detachedMoves += 1;
    const p = point(event), dx = p.x - gesture.x, dy = p.y - gesture.y;
    if (Math.abs(dy) <= 6 || Math.abs(dy) <= Math.abs(dx)) return;
    gesture.moved = true;
    gesture.direction = dy > 0 ? 'away' : 'toward-bottom';
    // A downward finger drag moves the conversation upward. A layout scroll
    // has no preceding gesture and cannot cancel the intent to follow.
    if (dy > 0) { counts.upwardMoves += 1; pause(); stopRestoring(); }
  };
  const listen = (type, fn) => {
    chat.addEventListener(type, fn, { passive: true });
    listeners.push({ type, fn });
  };
  listen('touchstart', start);
  listen('pointerdown', event => { if (event.pointerType !== 'touch') start(event); });
  listen('pointermove', event => { if (event.pointerType !== 'touch' && event.buttons) move(event); });
  listen('wheel', event => {
    if (!event.isTrusted || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    gesture = { moved: true, direction: event.deltaY < 0 ? 'away' : 'toward-bottom' };
    if (event.deltaY < 0) { pause(); stopRestoring(); }
  });
  listen('scroll', () => {
    if (restoredChat) {
      if (!isEnabled() || likelyUnseenScroll()) stopRestoring();
      else if (atBottom()) readRestoredPosition();
    }
    if (gesture?.direction === 'toward-bottom' && isEnabled() && !following && atBottom()) {
      following = true;
      counts.resumes += 1;
    }
  });
  listen('scrollend', () => {
    // A native programmatic scroll can finish while a finger is still down.
    // Keep that input's ownership until release; scroll completion is not input completion.
    if (!gesture?.pressing) gesture = null;
  });
  for (const type of ['pointerup','pointercancel']) listen(type, event => {
    if (event.pointerType !== 'touch' && gesture) gesture.pressing = false;
  });
  listen('keydown', event => {
    if (!event.isTrusted || event.target.closest('input,textarea,[contenteditable="true"]')) return;
    if (upwardKey(event)) { gesture = { moved: true, direction: 'away' }; pause(); stopRestoring(); }
    if (['ArrowDown','PageDown','End'].includes(event.key)) gesture = { moved: true, direction: 'toward-bottom' };
  });

  const observer = new win.MutationObserver(records => {
    if (restoredChat) {
      if (records.some(r => r.removedNodes.length)) {
        for (const frame of restoredFrames.keys()) if (!chat.contains(frame)) forgetRestoredFrame(frame);
      }
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.tagName === 'IFRAME') watchRestoredFrame(node);
          else node.querySelectorAll('iframe').forEach(watchRestoredFrame);
        }
      }
    }
    if (!active || !following || !isEnabled()) return;
    const message = chat.querySelector(':scope > .mes.last_mes[is_user="false"]');
    if (!message) return;
    const relevant = records.some(record => {
      const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      const content = target?.closest?.('.mes_text,.mes_reasoning');
      if (content && content.closest('.mes') === message) return true;
      return record.target === chat && [...record.addedNodes].some(node => node === message);
    });
    if (!relevant) return;
    counts.renderedBatches += 1;
    requestNativeBottom();
  });
  // The observer runs after the native formatter's actual DOM write, before
  // its queued scroll event. No scheduler wrapping or extra paint loop.
  observer.observe(chat, { childList: true, subtree: true, characterData: true });
  updateVisibleRegion();
  return {
    pause,
    resume() {
      if (destroyed) return;
      gesture = null;
      if (!following) counts.resumes += 1;
      following = Boolean(isEnabled());
      requestNativeBottom();
    },
    afterDecoration() { counts.decorations += 1; requestNativeBottom(); },
    stats: () => ({ active, following, ready: !!nativeBottom, visibleHeight, gesture: gesture ? { pressing: gesture.pressing, moved: gesture.moved, direction: gesture.direction } : null, ...counts }),
    destroy() {
      destroyed = true;
      endTouch();
      observer.disconnect();
      stopRestoring();
      if (visibleRegionRaf) { win.cancelAnimationFrame(visibleRegionRaf); visibleRegionRaf = 0; }
      win.removeEventListener('resize', scheduleVisibleRegion);
      win.visualViewport?.removeEventListener('resize', scheduleVisibleRegion);
      doc.documentElement.style.removeProperty(visibleProperty);
      for (const { type, fn } of listeners) chat.removeEventListener(type, fn);
      for (const { type, fn } of subscriptions) {
        if (source.removeListener) source.removeListener(type, fn);
        else source.off?.(type, fn);
      }
    },
  };
}

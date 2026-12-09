import { BROWSER_GRAB_SELECTED_ATTRIBUTE } from '../../shared/browser-annotation-viewport-bridge'
import { GRAB_GUEST_DOM_NAVIGATION_SCRIPT } from './grab-guest-dom-navigation-script'

export const GRAB_GUEST_OVERLAY_SCRIPT = `  var host = document.createElement('div');
  host.id = '__quirky-grab-host';
  host.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:2147483647;pointer-events:all;cursor:crosshair;';
  document.documentElement.appendChild(host);

  var shadow = host.attachShadow({ mode: 'closed' });

  // The top layer paints the outline above modal dialogs, popovers and fullscreen elements.
  var overlay = document.createElement('div');
  overlay.popover = 'manual';
  overlay.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:transparent;overflow:visible;pointer-events:none;';
  shadow.appendChild(overlay);

  // Why: the highlight uses a white border with a dark outer shadow so it
  // reads well on both light and dark page backgrounds.
  var highlightBox = document.createElement('div');
  highlightBox.style.cssText = 'position:fixed;border:2px solid rgba(255,255,255,0.9);border-radius:3px;pointer-events:none;transition:all 0.05s ease-out;display:none;background:rgba(255,255,255,0.08);box-shadow:0 0 0 1px rgba(0,0,0,0.3),0 2px 8px rgba(0,0,0,0.15);';
  overlay.appendChild(highlightBox);

  // Hover label — dark neutral pill
  var hoverLabel = document.createElement('div');
  hoverLabel.style.cssText = 'position:fixed;padding:3px 8px;background:rgba(30,30,30,0.92);color:#e5e5e5;font:11px/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;border-radius:4px;pointer-events:none;white-space:nowrap;display:none;max-width:300px;overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 8px rgba(0,0,0,0.3);';
  overlay.appendChild(hoverLabel);

  var currentEl = null;
  var lastPointer = null;
${GRAB_GUEST_DOM_NAVIGATION_SCRIPT}

  function updateHighlight(el, boundsCache, frames) {
    var rect = el && pickerFrameDom.rect(el, 'visible', boundsCache, frames);
    if (!rect) {
      highlightBox.style.display = 'none';
      hoverLabel.style.display = 'none';
      currentEl = null;
      return;
    }
    currentEl = el;
    highlightBox.style.left = rect.x + 'px';
    highlightBox.style.top = rect.y + 'px';
    highlightBox.style.width = rect.width + 'px';
    highlightBox.style.height = rect.height + 'px';
    highlightBox.style.display = 'block';

    // Build label text
    var tag = el.tagName.toLowerCase();
    var role = el.getAttribute('role');
    var text = getBoundedText(el, 40);
    if (text.length > 40) text = text.slice(0, 37) + '...';
    var w = Math.round(rect.width);
    var h = Math.round(rect.height);
    var parts = [tag];
    if (role) parts.push('role=' + role);
    if (text) parts.push('"' + text + '"');
    parts.push(w + 'x' + h);
    hoverLabel.textContent = parts.join('  ');

    hoverLabel.style.display = 'block';
    var width = hoverLabel.offsetWidth;
    var height = hoverLabel.offsetHeight;
    var bottom = rect.bottom + 6;
    var top = rect.top - height - 6;
    var y = bottom + height <= window.innerHeight ? bottom : top;
    var x = Math.max(4, Math.min(rect.x, window.innerWidth - width - 4));
    if (labelAvoidArea) {
      var sx = window.innerWidth / labelAvoidArea.frameWidth;
      var sy = window.innerHeight / labelAvoidArea.frameHeight;
      var area = labelAvoidArea;
      function overlaps(px, py) {
        return px < (area.x + area.width) * sx && px + width > area.x * sx &&
          py < (area.y + area.height) * sy && py + height > area.y * sy;
      }
      if (overlaps(x, y)) {
        var otherY = y === bottom ? top : bottom;
        if (otherY >= 4 && otherY + height <= window.innerHeight - 4 && !overlaps(x, otherY)) {
          y = otherY;
        } else {
          var left = area.x * sx - width - 4;
          var right = (area.x + area.width) * sx + 4;
          if (left >= 4) x = left;
          else if (right + width <= window.innerWidth - 4) x = right;
        }
      }
    }
    hoverLabel.style.left = x + 'px';
    hoverLabel.style.top = Math.max(4, Math.min(y, window.innerHeight - height - 4)) + 'px';
  }

  function hitAt(x, y, boundsCache) {
    var oldPointerEvents = host.style.pointerEvents;
    host.style.pointerEvents = 'none';
    var el = null;
    try {
      el = pickerFrameDom.hit(x, y, boundsCache);
    } catch (err) {
    } finally {
      host.style.pointerEvents = oldPointerEvents;
    }
    return selectable(el) ? el : null;
  }

  var hoverFrame = null;
  var hoverBounds = new Map();
  function onPointerMove(e) {
    if (!e.isTrusted) return;
    lastPointer = { x: e.clientX, y: e.clientY };
    if (navAnchor) {
      var dx = e.clientX - navAnchor.x;
      var dy = e.clientY - navAnchor.y;
      if (dx * dx + dy * dy < 36) return;
    }
    resetDomNavigation();
    if (hoverFrame === null) {
      hoverFrame = requestAnimationFrame(function() {
        hoverFrame = null;
        if (!navAnchor) {
          updateHighlight(hitAt(lastPointer.x, lastPointer.y, hoverBounds), hoverBounds);
          hoverBounds.clear();
        }
      });
    }
  }

  // Later top-layer content stacks above the outline until it is shown again.
  function raiseOverlay(e) {
    if (e.type === 'toggle' && e.newState !== 'open') return;
    overlay.hidePopover();
    overlay.showPopover();
  }

  // Top-layer content covers the host and a modal dialog makes it inert, so the page gets that input directly.
  var PRESS_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'dblclick', 'auxclick', 'click', 'contextmenu'];
  function onPress(e) {
    // Page-scripted clicks and keyboard activation (click detail 0, contextmenu button -1) keep their default.
    if (!e.isTrusted || (e.type === 'click' && e.detail === 0) || (e.type === 'contextmenu' && e.button === -1)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === 'click' || e.type === 'contextmenu') {
      lastPointer = { x: e.clientX, y: e.clientY };
      var el = navAnchor ? currentEl : hitAt(e.clientX, e.clientY);
      deliverPick(el, e.type, e.shiftKey || e.metaKey || e.ctrlKey);
    }
  }

  function stopPointerInput() {
    window.removeEventListener('mousemove', onPointerMove, true);
    PRESS_EVENTS.forEach(function(type) { window.removeEventListener(type, onPress, true); });
    if (hoverFrame !== null) cancelAnimationFrame(hoverFrame);
    hoverFrame = null;
  }

  overlay.showPopover();
  window.addEventListener('toggle', raiseOverlay, true);
  window.addEventListener('fullscreenchange', raiseOverlay, true);
  window.addEventListener('mousemove', onPointerMove, true);
  PRESS_EVENTS.forEach(function(type) { window.addEventListener(type, onPress, true); });

  var selectedAttribute = ${JSON.stringify(BROWSER_GRAB_SELECTED_ATTRIBUTE)};
  var selectedEl = null;
  var selectedDocument = null;
  var selectedValue = null;
  var previousSelectedValue = null;
  var frozenFrame = 0;
  var stopWatchingSelection = null;

  function refreshFrozenHighlight() {
    frozenFrame = 0;
    updateHighlight(selectedEl, undefined, retainedFrames(selectedEl, selectedDocument));
  }

  function scheduleFrozenHighlight() {
    if (!frozenFrame) frozenFrame = requestAnimationFrame(refreshFrozenHighlight);
  }

  function stopTrackingSelection() {
    if (stopWatchingSelection) {
      stopWatchingSelection();
    }
    stopWatchingSelection = null;
    if (frozenFrame) {
      cancelAnimationFrame(frozenFrame);
    }
    frozenFrame = 0;
    if (selectedEl) {
      try {
        if (selectedEl.getAttribute(selectedAttribute) === selectedValue) {
          if (previousSelectedValue === null) {
            selectedEl.removeAttribute(selectedAttribute);
          } else {
            selectedEl.setAttribute(selectedAttribute, previousSelectedValue);
          }
        }
      } catch(e) {}
    }
    selectedEl = null;
    selectedDocument = null;
    selectedValue = null;
    previousSelectedValue = null;
  }

  var nextSelectionId = 0;
  var picks = new Map();
  var hoverPickId = null;
  function retainedFrames(el, owner) {
    return el && owner ? pickerFrameDom.framesFor(el, owner) : null;
  }

  function capturePayload(el, expectedDocument) {
    if (!selectable(el)) {
      return null;
    }
    var doc = pickerFrameDom.ownerDocument(el);
    if (!doc || (expectedDocument !== undefined && doc !== expectedDocument)) {
      return null;
    }
    var frames = pickerFrameDom.framesTo(doc);
    var rect = pickerFrameDom.rect(el, 'visible', undefined, frames);
    if (!rect) {
      return null;
    }
    var payload = extractPayload(el, doc, frames, rect);
    if (scoped && pickerId !== null) {
      if (picks.size === 64) {
        picks.delete(picks.keys().next().value);
      }
      var id = pickerId + '-' + (++nextSelectionId);
      picks.set(id, { element: new WeakRef(el), document: new WeakRef(doc) });
      payload.page.selectionId = id;
    }
    return payload;
  }

  function pickedElement(id) {
    var pick = picks.get(id);
    var el = pick && pick.element.deref();
    return retainedFrames(el, pick && pick.document.deref()) ? el : null;
  }

  function hoverPayload(el) {
    if (hoverPickId) {
      picks.delete(hoverPickId);
    }
    var payload = capturePayload(el);
    if (!payload) {
      return null;
    }
    hoverPickId = payload.page.selectionId;
    return payload;
  }

  function deliverPick(element, type, additive) {
    var event = {
      element: element,
      document: element && pickerFrameDom.ownerDocument(element),
      type: type,
      additive: paletteKeys && type === 'click' && additive
    };
    if (grab.onPick) {
      grab.onPick(event);
    } else if (grab.pendingPicks.length < 16) {
      grab.pendingPicks.push(event);
    }
  }

  var grab = window.__quirkyGrab = {
    id: pickerId,
    host: host,
    pendingPicks: [],
    extractPayload: capturePayload,
    extractHover: function() {
      if (selectedEl && !retainedFrames(selectedEl, selectedDocument)) {
        return null;
      }
      return hoverPayload((selectedEl || navAnchor) ? currentEl : lastPointer ? hitAt(lastPointer.x, lastPointer.y) : currentEl);
    },
    navigate: function(direction) {
      if (selectedEl && !retainedFrames(selectedEl, selectedDocument)) {
        return null;
      }
      var base = selectedEl || (navAnchor ? currentEl : lastPointer ? hitAt(lastPointer.x, lastPointer.y) : currentEl);
      var el = navigateDom(direction, base);
      if (!el) {
        return null;
      }
      if (!selectedEl) {
        updateHighlight(el);
        return hoverPayload(el);
      }
      var payload = capturePayload(el);
      if (!payload) {
        return null;
      }
      grab.freezeHighlight(payload.page.selectionId || payload.page.capturedAt, el);
      return payload;
    },
    confirm: function(additive) {
      var el = navAnchor ? currentEl : lastPointer ? hitAt(lastPointer.x, lastPointer.y) : currentEl;
      if (!selectedEl && selectable(el)) deliverPick(el, 'click', additive);
    },
    present: function(id) { return Boolean(pickedElement(id)); },
    snapshot: function(id) {
      var el = pickedElement(id);
      var rect = el && pickerFrameDom.rect(el);
      return rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height, viewportWidth: window.innerWidth } : null;
    },
    setLabelAvoidArea: function(area) {
      labelAvoidArea = area;
      if (currentEl) {
        updateHighlight(currentEl, undefined, selectedEl ? retainedFrames(selectedEl, selectedDocument) : undefined);
      }
      return true;
    },
    // Why: freeze the highlight so the selected element stays outlined while
    // the renderer shows the copy menu. Disabling pointer-events on the host
    // lets the cursor return to normal and prevents the crosshair from showing
    // over the dropdown menu's area in the webview.
    freezeHighlight: function(selectionId, el) {
      if (el) {
        updateHighlight(el);
      }
      stopPointerInput();
      stopTrackingSelection();
      grab.pendingPicks.length = 0;
      host.style.pointerEvents = 'none';
      host.style.cursor = 'default';
      // The outline tracks scrolling and resize in the selected element's frame chain.
      selectedEl = currentEl;
      if (!selectedEl) {
        return;
      }
      selectedDocument = pickerFrameDom.ownerDocument(selectedEl);
      // Why: the isolated-world viewport bridge finds the selection by this marker; it
      // cannot see this world's objects, and the page must not see the bridge's token.
      previousSelectedValue = selectedEl.getAttribute(selectedAttribute);
      selectedValue = selectionId;
      selectedEl.setAttribute(selectedAttribute, selectionId);
      highlightBox.style.transition = 'none';
      stopWatchingSelection = pickerFrameDom.observe(selectedEl, scheduleFrozenHighlight);
    },
    // Set by awaitClick to receive the next pick.
    onPick: null,
    cleanup: function() {
      if (grab.cancelAwait) grab.cancelAwait();
      grab.pendingPicks.length = 0;
      picks.clear();
      stopPointerInput();
      window.removeEventListener('toggle', raiseOverlay, true);
      window.removeEventListener('fullscreenchange', raiseOverlay, true);
      stopTrackingSelection();
      try { host.remove(); } catch(e) {}
      if (window.__quirkyGrab === grab) delete window.__quirkyGrab;
    }
  };

  return true;
})`

export const AWAIT_CLICK_SCRIPT = `(async function(pickerId) {
  // Electron unwraps the intrinsic async promise even when Zone.js patches the global constructor.
  return await new Promise(function(resolve, reject) {
    'use strict';
    var grab = window.__quirkyGrab;
    if (!grab || (pickerId !== null && grab.id !== pickerId)) {
      resolve({ __quirkyCancelled: true });
      return;
    }
    if (grab.cancelAwait) grab.cancelAwait();
    function finish() {
      grab.onPick = null;
      grab.cancelAwait = null;
    }
    grab.onPick = function(event) {
      finish();
      var element = event.element;
      if (!element) {
        reject(new Error('cancelled'));
        return;
      }
      try {
        var payload = grab.extractPayload(element, event.document);
        if (!payload) {
          throw new Error('cancelled');
        }
        if (event.additive) {
          resolve({ __quirkyAdditive: true, payload: payload });
          return;
        }
        grab.freezeHighlight(payload.page.selectionId || payload.page.capturedAt, element);
        resolve(event.type === 'contextmenu' ? { __quirkyContextMenu: true, payload: payload } : payload);
      } catch (error) {
        reject(error instanceof Error ? error : new Error('Failed to extract element context'));
      }
    };
    grab.cancelAwait = function() {
      finish();
      resolve({ __quirkyCancelled: true });
    };
    var next = grab.pendingPicks.shift();
    if (next) grab.onPick(next);
  });
})`

export const TEARDOWN_SCRIPT = `(function(pickerId) {
  'use strict';
  var grab = window.__quirkyGrab;
  if (grab && (pickerId === null || grab.id === pickerId)) grab.cleanup();
  return !document.getElementById('__quirky-grab-host');
})`

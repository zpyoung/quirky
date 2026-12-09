export const GRAB_GUEST_DOM_NAVIGATION_SCRIPT = `  var navAnchor = null;
  var navParents = [];
  var skippedTags = { HTML: true, BODY: true, HEAD: true, SCRIPT: true, STYLE: true, NOSCRIPT: true, TEMPLATE: true, LINK: true, META: true };
  function selectable(el) {
    return el && el.nodeType === 1 && el.isConnected && !Object.hasOwn(skippedTags, el.tagName.toUpperCase()) &&
      el !== host && !el.closest('[data-quirky-browser-annotation-overlay]');
  }

  function firstNavElement(elements) {
    var fallback = null;
    for (var el of elements) {
      if (!selectable(el)) continue;
      if (!fallback) fallback = el;
      var rect = el.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) return el;
    }
    return fallback;
  }

  function* siblings(el, direction) {
    var key = direction === 'left' ? 'previousElementSibling' : 'nextElementSibling';
    for (var sibling = el[key]; sibling; sibling = sibling[key]) yield sibling;
  }

  function resetDomNavigation() {
    navAnchor = null;
    navParents.length = 0;
  }

  function navigateDom(direction, base) {
    if (!selectable(base)) return null;
    var next = null;
    if (direction === 'up') {
      next = composedParent(base);
      while (next && !selectable(next)) next = composedParent(next);
      if (next) {
        if (navParents.length === 64) navParents.shift();
        navParents.push(base);
      }
    } else if (direction === 'down') {
      while (navParents.length && !next) {
        var previous = navParents.pop();
        if (selectable(previous) && composedParent(previous) === base) next = previous;
      }
      if (!next) {
        var roots = base.shadowRoot;
        var lightChildren = base.localName === 'slot' ? base.assignedElements() : base.children;
        next = (roots && roots.children && firstNavElement(roots.children)) || firstNavElement(lightChildren);
      }
    } else if (direction === 'left' || direction === 'right') {
      next = firstNavElement(siblings(base, direction));
      if (next) navParents.length = 0;
    } else {
      return null;
    }
    if (!navAnchor) navAnchor = lastPointer;
    return next || base;
  }
`

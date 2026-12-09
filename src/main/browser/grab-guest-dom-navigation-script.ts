export const GRAB_GUEST_DOM_NAVIGATION_SCRIPT = `  var navAnchor = null;
  var navParents = [];
  var skippedTags = { HTML: true, BODY: true, HEAD: true, SCRIPT: true, STYLE: true, NOSCRIPT: true, TEMPLATE: true, LINK: true, META: true };
  function selectable(el) {
    return el && el.nodeType === 1 && pickerFrameDom.isConnected(el) && !Object.hasOwn(skippedTags, el.tagName.toUpperCase()) &&
      el !== host && !el.closest('[data-quirky-browser-annotation-overlay]');
  }

  function firstNavElement(elements) {
    var fallback = null;
    for (var el of elements) {
      if (!selectable(el)) {
        continue;
      }
      var rect = pickerFrameDom.rect(el);
      if (!rect) {
        continue;
      }
      if (!fallback) {
        fallback = el;
      }
      if (rect.width > 0 || rect.height > 0) {
        return el;
      }
    }
    return fallback;
  }

  function navParent(el) {
    var parent = pickerFrameDom.parent(el);
    while (parent && !selectable(parent)) {
      parent = pickerFrameDom.parent(parent);
    }
    return parent || pickerFrameDom.frameElement(pickerFrameDom.ownerDocument(el));
  }

  function firstNavChild(el) {
    if (!el) {
      return null;
    }
    var shadow = pickerFrameDom.shadowRoot(el);
    return (shadow && firstNavElement(shadow.children)) ||
      firstNavElement(el.localName === 'slot' ? el.assignedElements() : el.children);
  }

  function navChild(el) {
    if (!pickerFrameDom.isFrame(el)) {
      return firstNavChild(el);
    }
    var child = pickerFrameDom.childDocument(el);
    if (!child) {
      return null;
    }
    var root = child.documentElement;
    var shadow = root && pickerFrameDom.shadowRoot(root);
    return (shadow && firstNavElement(shadow.children)) || firstNavChild(child.body) ||
      (root && firstNavElement(root.children));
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
    if (!selectable(base)) {
      return null;
    }
    var next = null;
    if (direction === 'up') {
      next = navParent(base);
      if (next) {
        if (navParents.length === 64) {
          navParents.shift();
        }
        navParents.push(base);
      }
    } else if (direction === 'down') {
      while (navParents.length && !next) {
        var previous = navParents.pop();
        if (selectable(previous) && navParent(previous) === base) {
          next = previous;
        }
      }
      if (!next) {
        next = navChild(base);
      }
    } else if (direction === 'left' || direction === 'right') {
      next = firstNavElement(siblings(base, direction));
      if (next) {
        navParents.length = 0;
      }
    } else {
      return null;
    }
    if (!navAnchor) {
      navAnchor = lastPointer;
    }
    return next || base;
  }
`

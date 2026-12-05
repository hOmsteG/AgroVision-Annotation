"use strict";

window.annotationEditorInteractions = function installEditorInteractions({ canvas, viewport, zoom, isDragging, menuFor }) {
  const menu = document.createElement("div");
  menu.className = "contour-menu";
  menu.setAttribute("role", "menu");
  menu.hidden = true;
  document.body.append(menu);

  let frame = 0;
  let targetX = 0, targetY = 0, currentX = 0, currentY = 0, lastFrame = 0;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  function close(focusCanvas = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    if (focusCanvas) canvas.focus({ preventScroll: true });
  }

  function stopScroll() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    lastFrame = 0;
  }

  function openMenu(event, fromKeyboard = false) {
    const selection = menuFor(fromKeyboard ? null : event);
    close();
    if (!selection) return;
    event.preventDefault();
    stopScroll();

    menu.setAttribute("aria-label", selection.title);
    const title = document.createElement("div");
    title.className = "contour-menu-title";
    title.textContent = selection.title;
    title.setAttribute("aria-hidden", "true");
    const items = selection.actions.map(action => {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.tabIndex = -1;
      button.textContent = action.label;
      if (action.danger) button.className = "danger";
      button.onclick = () => { close(true); action.run(); };
      return button;
    });
    menu.replaceChildren(title, ...items);
    menu.hidden = false;
    const bounds = viewport.getBoundingClientRect();
    const x = fromKeyboard ? bounds.left + 12 : event.clientX;
    const y = fromKeyboard ? bounds.top + 12 : event.clientY;
    menu.style.left = Math.max(6, Math.min(x, document.documentElement.clientWidth - menu.offsetWidth - 6)) + "px";
    menu.style.top = Math.max(6, Math.min(y, document.documentElement.clientHeight - menu.offsetHeight - 6)) + "px";
    items[0].focus({ preventScroll: true });
  }

  menu.addEventListener("keydown", event => {
    const items = [...menu.querySelectorAll("button")];
    const at = items.indexOf(document.activeElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === "Tab") {
      close(true);
    } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
        (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next].focus({ preventScroll: true });
    } else if (event.key === " ") {
      event.stopPropagation();
    }
  });

  function step(time) {
    const amount = 1 - Math.exp(-Math.min(lastFrame ? time - lastFrame : 16, 40) / 55);
    lastFrame = time;
    currentX += (targetX - currentX) * amount;
    currentY += (targetY - currentY) * amount;
    if (Math.abs(targetX - currentX) < 1 && Math.abs(targetY - currentY) < 1) {
      viewport.scrollTo({ left: targetX, top: targetY, behavior: "instant" });
      stopScroll();
    } else {
      viewport.scrollTo({ left: currentX, top: currentY, behavior: "instant" });
      frame = requestAnimationFrame(step);
    }
  }

  function wheel(event) {
    if (event.ctrlKey) {
      event.preventDefault();
      if (isDragging() || !event.deltaY) return;
      const index = Math.max(0, Math.min(zoom.options.length - 1, zoom.selectedIndex - Math.sign(event.deltaY)));
      if (zoom.selectedIndex === index) return;
      close();
      stopScroll();
      const before = canvas.getBoundingClientRect();
      const x = (event.clientX - before.left) / before.width;
      const y = (event.clientY - before.top) / before.height;
      zoom.selectedIndex = index;
      zoom.onchange();
      const after = canvas.getBoundingClientRect();
      viewport.scrollLeft += after.left + x * after.width - event.clientX;
      viewport.scrollTop += after.top + y * after.height - event.clientY;
      return;
    }

    if (isDragging()) { event.preventDefault(); return; }
    if (event.altKey || event.metaKey) return;
    const dx = (event.shiftKey ? event.deltaX || event.deltaY : event.deltaX) *
      (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientWidth : 1);
    const dy = (event.shiftKey ? 0 : event.deltaY) *
      (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1);
    if (!frame) {
      targetX = currentX = viewport.scrollLeft;
      targetY = currentY = viewport.scrollTop;
    }
    const x = Math.max(0, Math.min(viewport.scrollWidth - viewport.clientWidth, targetX + dx));
    const y = Math.max(0, Math.min(viewport.scrollHeight - viewport.clientHeight, targetY + dy));
    if (x === targetX && y === targetY) {
      if (frame || event.shiftKey) event.preventDefault();
      return;
    }
    event.preventDefault();
    if (reducedMotion.matches) {
      stopScroll();
      viewport.scrollTo({ left: x, top: y, behavior: "instant" });
      return;
    }
    targetX = x;
    targetY = y;
    if (!frame) frame = requestAnimationFrame(step);
  }

  canvas.addEventListener("contextmenu", event => openMenu(event));
  canvas.addEventListener("keydown", event => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) openMenu(event, true);
  });
  document.addEventListener("pointerdown", event => {
    if (!menu.contains(event.target)) close();
    if (viewport.contains(event.target)) stopScroll();
  }, true);
  document.addEventListener("scroll", () => close(), true);
  viewport.addEventListener("wheel", wheel, { passive: false });
  return { reset() { close(); stopScroll(); } };
};

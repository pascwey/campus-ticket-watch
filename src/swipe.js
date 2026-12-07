// Makes a sheet's grab handle work like in native apps: drag it down to dismiss
// (or collapse), tap it to toggle. Works with touch, pen and mouse (pointer events).

/**
 * @param {HTMLElement} sheet   element that moves with your finger
 * @param {HTMLElement} handle  the grab area (the bar at the top)
 * @param {{ onDown?: () => void, onUp?: () => void, onTap?: () => void, threshold?: number }} opts
 *   onDown: called after a drag down past the threshold (e.g. close)
 *   onUp:   called after a drag up past the threshold (e.g. expand)
 */
export function makeSwipeable(sheet, handle, { onDown, onUp, onTap, threshold = 60 } = {}) {
  let startY = null;
  let dy = 0;
  let pointer = null;

  handle.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    startY = e.clientY;
    dy = 0;
    pointer = e.pointerId;
    handle.setPointerCapture(e.pointerId);
    sheet.style.transition = 'none';
  });

  handle.addEventListener('pointermove', (e) => {
    if (startY === null || e.pointerId !== pointer) return;
    dy = e.clientY - startY;
    // Follow the finger downwards; resist a little when pulling up.
    const shown = dy > 0 ? dy : onUp ? dy / 3 : 0;
    sheet.style.transform = `translateY(${shown}px)`;
  });

  const finish = (e) => {
    if (startY === null || (e && e.pointerId !== pointer)) return;
    startY = null;
    sheet.style.transition = 'transform 180ms ease';
    sheet.style.transform = '';
    setTimeout(() => (sheet.style.transition = ''), 200);
    if (dy > threshold) onDown?.();
    else if (dy < -threshold / 2) onUp?.();
    else if (Math.abs(dy) < 6) onTap?.();
  };
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
}

export const $ = (sel) => document.querySelector(sel);

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else if (v !== false && v != null) node.setAttribute(k, v);
  }
  // Children are appended as text nodes, so user content is never parsed as HTML.
  for (const c of children.flat()) if (c != null) node.append(c);
  return node;
}

let toastTimer;
export function toast(message, ms = 3500) {
  const t = $('#toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

export function timeAgo(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.floor(m / 60)} h ${m % 60} min ago`;
}

export function formatDuration(ms) {
  const totalMin = Math.max(0, Math.ceil(ms / 60000));
  if (totalMin < 60) return `${totalMin} min`;
  return `${Math.floor(totalMin / 60)} h ${totalMin % 60} min`;
}

export function friendlyError(err) {
  const code = err?.code || '';
  if (code === 'permission-denied') return "Not allowed. You may be posting too fast (3 reports per 15 minutes, 30 seconds apart).";
  if (code === 'unavailable') return "You're offline. Try again when you have a connection.";
  if (code.startsWith('auth/')) return 'Sign-in failed: ' + code.replace('auth/', '').replaceAll('-', ' ');
  return err?.message || 'Something went wrong.';
}

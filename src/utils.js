export function deepClone(value) {
  if (value === undefined) return undefined;
  if (typeof structuredClone === 'function') {
    try { return structuredClone(value); } catch { /* JSON fallback */ }
  }
  return JSON.parse(JSON.stringify(value));
}

export function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

export function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function slugify(value, fallback = 'field') {
  const slug = String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return slug || fallback;
}

export function normalizeName(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase();
}

export function genUid(prefix = 'sd') {
  let random;
  try {
    random = globalThis.crypto?.randomUUID?.().replaceAll('-', '').slice(0, 16);
  } catch { /* fallback below */ }
  if (!random) random = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${random}`;
}

export function estimateTokens(value) {
  const text = String(value ?? '');
  return text ? Math.ceil(text.length / 4) : 0;
}

export function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
}

export function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  }
  if (typeof a === 'object') {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    return aKeys.length === bKeys.length && aKeys.every(key => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
  }
  return false;
}

export function isEmptyValue(value) {
  return value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
}

export function asArray(value) {
  if (Array.isArray(value)) return value.map(item => String(item)).filter(Boolean);
  if (value === undefined || value === null || value === '') return [];
  return String(value).split(';').map(item => item.trim()).filter(Boolean);
}

export function coerceFieldValue(value, type) {
  if (type === 'list') return asArray(value);
  if (Array.isArray(value)) return value.join('; ');
  return value === undefined || value === null ? '' : String(value);
}

export function neutralizeMacros(value, { preserveUser = false } = {}) {
  return String(value ?? '').replace(/\{\{([^{}]*)\}\}/g, (match, inner) => {
    if (preserveUser && inner.trim().toLowerCase() === 'user') return match;
    return `{ {${inner} } }`;
  });
}

export function softTruncate(value, maxChars) {
  const text = String(value ?? '');
  if (!maxChars || maxChars <= 0 || text.length <= maxChars) return { value: text, truncated: false };
  const sliced = text.slice(0, maxChars);
  const lastSpace = sliced.search(/\s[^\s]*$/);
  const end = lastSpace >= Math.floor(maxChars * 0.65) ? lastSpace : maxChars;
  return { value: `${sliced.slice(0, end).trimEnd()}…`, truncated: true };
}

export function uniqueStrings(values, { caseInsensitive = true } = {}) {
  const seen = new Set();
  const result = [];
  for (const raw of values || []) {
    const value = String(raw ?? '').trim();
    if (!value) continue;
    const key = caseInsensitive ? normalizeName(value) : value;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result;
}

export function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function readJsonFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try { resolve(JSON.parse(String(reader.result))); } catch (error) { reject(error); }
    };
    reader.onerror = () => reject(reader.error || new Error('Could not read file'));
    reader.readAsText(file);
  });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(String(text));
    return true;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = String(text);
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.append(textarea);
    textarea.focus();
    textarea.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { /* selectable fallback remains briefly */ }
    if (!copied) {
      textarea.style.opacity = '1';
      textarea.style.pointerEvents = 'auto';
      textarea.style.position = 'static';
      window.prompt('Select and copy this text:', textarea.value);
    }
    textarea.remove();
    return copied;
  }
}

export function formatTimestamp(timestamp) {
  try { return new Date(timestamp).toLocaleString(); } catch { return String(timestamp || ''); }
}

export function getMessageElement(mesId) {
  const id = String(mesId);
  for (const element of document.querySelectorAll('[mesid]')) {
    if (element.getAttribute('mesid') === id) return element;
  }
  return null;
}

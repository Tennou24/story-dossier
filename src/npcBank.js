import { extractNameForms, findNpcByName, isMainCharacterOrUser, isValidAutoAlias } from './nameMatcher.js';
import {
  coerceFieldValue,
  deepClone,
  deepEqual,
  genUid,
  isEmptyValue,
  normalizeName,
  slugify,
  uniqueStrings,
} from './utils.js';

function uniqueNpcId(npcs, name) {
  const base = slugify(name, 'npc');
  let id = base;
  let suffix = 2;
  while (npcs[id]) id = `${base}_${suffix++}`;
  return id;
}

function fieldFor(schema, key) {
  return schema.find(field => field.key === key);
}

function identityStorageKey(field) {
  return ['age', 'gender'].includes(field?.storageKey) ? field.storageKey : null;
}

// Age and Gender have stable top-level storage for backward compatibility, but
// use normal schema keys in deltas, locks, prompts, and undo records.
export function getNpcFieldValue(npc, field) {
  const storageKey = identityStorageKey(field);
  return storageKey ? npc?.[storageKey] : npc?.fields?.[field?.key];
}

export function setNpcFieldValue(npc, field, value) {
  const storageKey = identityStorageKey(field);
  if (storageKey) npc[storageKey] = String(value ?? '');
  else {
    npc.fields ||= {};
    npc.fields[field.key] = value;
  }
}

function deleteNpcFieldValue(npc, field) {
  const storageKey = identityStorageKey(field);
  if (storageKey) npc[storageKey] = '';
  else delete npc.fields?.[field?.key];
}

function fieldLogMetadata(field) {
  const storageKey = identityStorageKey(field);
  return storageKey ? { storageKey } : {};
}

function lockReason(npc, field) {
  if (!field) return 'unknown field';
  if (!field.enabled) return 'disabled field';
  if (!field.mutable) return 'locked field';
  if (npc.lockedOverride?.includes(field.key)) return 'NPC field lock';
  return '';
}

function newLogItem(type, npc, extra = {}) {
  return {
    id: genUid('li'),
    type,
    npcId: npc.id,
    npcName: npc.name,
    before: null,
    after: null,
    undone: false,
    ...extra,
  };
}

function addUpdateItem(items, npc, type, key, before, after, extra = {}) {
  if (deepEqual(before, after)) return false;
  items.push(newLogItem(type, npc, { key, before: deepClone(before), after: deepClone(after), ...extra }));
  npc.updatedAt = Date.now();
  return true;
}

function ignored(card, name) {
  const ignoredNames = new Set((card.ignoredNames || []).map(normalizeName));
  const forms = extractNameForms(name);
  return [forms.name, ...forms.aliases].some(form => ignoredNames.has(normalizeName(form)));
}

function summarize(items, notices, truncated) {
  if (truncated) return 'delta incomplete (not applied)';
  const created = items.filter(item => item.type === 'NEW');
  const updates = items.length - created.length;
  const parts = [];
  if (created.length) parts.push(`+${created.length} new (${created.map(item => item.npcName).join(', ')})`);
  if (updates) parts.push(`${updates} update${updates === 1 ? '' : 's'}`);
  if (!parts.length && notices.length) parts.push(`${notices.length} skipped`);
  return parts.join(', ') || 'No NPC changes';
}

export function applyDelta(cardData, parsed, {
  fieldSchema = [],
  context = {},
  blockMainCharAndUser = true,
  maxOpLog = 30,
} = {}) {
  const card = deepClone(cardData);
  const items = [];
  const notices = deepClone(parsed.notices || []);
  const now = Date.now();
  const identityFields = fieldSchema.filter(field => identityStorageKey(field));
  const identityHeaderEnabled = key => !identityFields.length
    || identityFields.some(field => field.storageKey === key && field.enabled);

  if (!parsed.truncated) {
    for (const operation of parsed.operations.filter(operation => operation.type === 'NEW')) {
      const forms = extractNameForms(operation.name);
      if (!forms.name) {
        notices.push({ type: 'SKIP', message: 'Skipped NEW: missing name' });
        continue;
      }
      if (blockMainCharAndUser && isMainCharacterOrUser(forms.name, context)) {
        notices.push({ type: 'SKIP', npcName: forms.name, message: `Skipped: matches main char/user (${forms.name})` });
        continue;
      }
      if (ignored(card, forms.name)) {
        notices.push({ type: 'SKIP', npcName: forms.name, message: `Ignored: ${forms.name}` });
        continue;
      }
      const duplicate = findNpcByName(card.npcs, forms.name);
      if (duplicate) {
        notices.push({ type: 'SKIP', npcId: duplicate.id, npcName: duplicate.name, message: `Skipped duplicate: ${duplicate.name}` });
        continue;
      }
      const id = uniqueNpcId(card.npcs, forms.name);
      const aliases = uniqueStrings([...operation.aliases, ...forms.aliases]
        .filter(isValidAutoAlias)
        .filter(alias => normalizeName(alias) !== normalizeName(forms.name)));
      const npc = {
        id,
        name: forms.name,
        age: identityHeaderEnabled('age') ? String(operation.age || '') : '',
        gender: identityHeaderEnabled('gender') ? String(operation.gender || '') : '',
        aliases,
        pinned: false,
        disabled: false,
        lockedOverride: [],
        createdAt: now,
        updatedAt: now,
        fields: {},
      };
      for (const [key, rawValue] of Object.entries(operation.fields)) {
        const field = fieldFor(fieldSchema, key);
        if (!field?.enabled) {
          notices.push({ type: 'SKIP', npcName: npc.name, key, message: `Skipped disabled field: ${key}` });
          continue;
        }
        setNpcFieldValue(npc, field, coerceFieldValue(rawValue, field.type));
      }
      card.npcs[id] = npc;
      items.push(newLogItem('NEW', npc, { before: null, after: deepClone(npc) }));
    }

    const pending = [];
    for (const operation of parsed.operations.filter(operation => operation.type === 'UPD')) {
      const npc = findNpcByName(card.npcs, operation.name);
      if (!npc) {
        notices.push({ type: 'SKIP', npcName: operation.name, message: `Skipped unknown NPC: ${operation.name}` });
        continue;
      }
      for (const action of operation.actions) pending.push({ npc, action });
    }

    // Numeric removals for each NPC/field execute together, deduplicated and descending,
    // before every remaining operation (including ADD) for that field.
    const numericGroups = new Map();
    const remaining = [];
    for (const entry of pending) {
      const field = fieldFor(fieldSchema, entry.action.key);
      if (entry.action.type === 'REM' && entry.action.index !== null && field?.type === 'list') {
        const key = `${entry.npc.id}\u0000${entry.action.key}`;
        if (!numericGroups.has(key)) numericGroups.set(key, []);
        numericGroups.get(key).push(entry);
      } else {
        remaining.push(entry);
      }
    }

    for (const entries of numericGroups.values()) {
      const { npc } = entries[0];
      const key = entries[0].action.key;
      const field = fieldFor(fieldSchema, key);
      const reason = lockReason(npc, field);
      if (reason) {
        for (const entry of entries) notices.push({ type: 'SKIP', npcId: npc.id, npcName: npc.name, key, message: `Blocked ${reason}: ${key}` });
        continue;
      }
      const byIndex = new Map();
      for (const entry of entries) if (!byIndex.has(entry.action.index)) byIndex.set(entry.action.index, entry);
      const indices = [...byIndex.keys()].sort((a, b) => b - a);
      for (const index of indices) {
        const list = Array.isArray(npc.fields[key]) ? [...npc.fields[key]] : coerceFieldValue(npc.fields[key], 'list');
        if (index > list.length) {
          notices.push({ type: 'SKIP', npcId: npc.id, npcName: npc.name, key, message: `Skipped invalid REM index ${index}: ${key}` });
          continue;
        }
        const before = [...list];
        const [value] = list.splice(index - 1, 1);
        npc.fields[key] = list;
        addUpdateItem(items, npc, 'REM', key, before, list, { value, index });
      }
    }

    for (const { npc, action } of remaining) {
      const field = fieldFor(fieldSchema, action.key);
      const reason = lockReason(npc, field);
      if (reason) {
        notices.push({ type: 'SKIP', npcId: npc.id, npcName: npc.name, key: action.key, message: `Blocked ${reason}: ${action.key}` });
        continue;
      }
      const key = action.key;
      if (action.type === 'SET') {
        const before = getNpcFieldValue(npc, field) ?? (field.type === 'list' ? [] : '');
        const after = coerceFieldValue(action.value, field.type);
        setNpcFieldValue(npc, field, after);
        addUpdateItem(items, npc, 'SET', key, before, after, fieldLogMetadata(field));
        continue;
      }
      if (action.type === 'ADD') {
        if (field.type !== 'list') {
          notices.push({ type: 'SKIP', npcId: npc.id, npcName: npc.name, key, message: `ADD requires a list field: ${key}` });
          continue;
        }
        if (!action.value) {
          notices.push({ type: 'SKIP', npcId: npc.id, npcName: npc.name, key, message: `Skipped empty ADD: ${key}` });
          continue;
        }
        const before = Array.isArray(npc.fields[key]) ? [...npc.fields[key]] : coerceFieldValue(npc.fields[key], 'list');
        const after = [...before, action.value];
        npc.fields[key] = after;
        addUpdateItem(items, npc, 'ADD', key, before, after, { value: action.value, index: after.length });
        continue;
      }
      if (action.type === 'REM') {
        if (field.type === 'text') {
          const before = getNpcFieldValue(npc, field) ?? '';
          setNpcFieldValue(npc, field, '');
          addUpdateItem(items, npc, 'REM', key, before, '', { value: before, ...fieldLogMetadata(field) });
          continue;
        }
        const before = Array.isArray(npc.fields[key]) ? [...npc.fields[key]] : coerceFieldValue(npc.fields[key], 'list');
        if (!action.value) {
          notices.push({ type: 'SKIP', npcId: npc.id, npcName: npc.name, key, message: `Skipped empty REM: ${key}` });
          continue;
        }
        const needle = normalizeName(action.value);
        let index = before.findIndex(value => normalizeName(value) === needle);
        if (index < 0) index = before.findIndex(value => normalizeName(value).includes(needle));
        if (index < 0) {
          notices.push({ type: 'SKIP', npcId: npc.id, npcName: npc.name, key, message: `REM value not found in ${key}: ${action.value}` });
          continue;
        }
        const after = [...before];
        const [value] = after.splice(index, 1);
        npc.fields[key] = after;
        addUpdateItem(items, npc, 'REM', key, before, after, { value, index: index + 1 });
      }
    }
  }

  const op = {
    opId: genUid('op'),
    ts: now,
    applied: items.length > 0,
    summary: summarize(items, notices, parsed.truncated),
    items,
    notices,
    truncated: parsed.truncated === true,
  };
  if (parsed.hadDelta) card.opLog = [...(card.opLog || []), op].slice(-maxOpLog);
  return { card, op, changed: items.length > 0, shouldPersist: parsed.hadDelta };
}

function comparableNpc(npc) {
  if (!npc) return null;
  const clone = deepClone(npc);
  delete clone.createdAt;
  delete clone.updatedAt;
  return clone;
}

export function rollbackItem(card, item) {
  const npc = card.npcs[item.npcId];
  if (item.type === 'NEW') {
    const after = item.after;
    if (npc && !npc.pinned && deepEqual(comparableNpc(npc), comparableNpc(after))) {
      delete card.npcs[item.npcId];
      return { changed: true, undone: true };
    }
    return { changed: false, undone: true, notice: `Kept manually edited NPC: ${item.npcName}` };
  }
  if (!npc) return { changed: false, undone: true, notice: `NPC already absent: ${item.npcName}` };

  if (item.type === 'SET') {
    const current = getNpcFieldValue(npc, item) ?? (Array.isArray(item.after) ? [] : '');
    if (!deepEqual(current, item.after)) {
      return { changed: false, undone: true, notice: `Preserved manual edit: ${item.npcName} / ${item.key}` };
    }
    if (item.before === undefined || item.before === null) deleteNpcFieldValue(npc, item);
    else setNpcFieldValue(npc, item, deepClone(item.before));
  } else if (item.type === 'ADD') {
    const list = Array.isArray(npc.fields[item.key]) ? [...npc.fields[item.key]] : [];
    let index = -1;
    for (let i = list.length - 1; i >= 0; i--) {
      if (deepEqual(list[i], item.value)) { index = i; break; }
    }
    if (index >= 0) {
      list.splice(index, 1);
      npc.fields[item.key] = list;
    }
  } else if (item.type === 'REM') {
    if (Array.isArray(item.before) || Array.isArray(item.after)) {
      const list = Array.isArray(npc.fields[item.key]) ? [...npc.fields[item.key]] : [];
      if (!list.some(value => deepEqual(value, item.value))) {
        const index = Math.min(Math.max((item.index || list.length + 1) - 1, 0), list.length);
        list.splice(index, 0, item.value);
        npc.fields[item.key] = list;
      }
    } else {
      const current = getNpcFieldValue(npc, item) ?? '';
      if (current !== item.after && !isEmptyValue(current)) {
        return { changed: false, undone: true, notice: `Preserved manual edit: ${item.npcName} / ${item.key}` };
      }
      setNpcFieldValue(npc, item, deepClone(item.before));
    }
  }
  npc.updatedAt = Date.now();
  return { changed: true, undone: true };
}

export function rollbackOp(cardData, opId, { itemId = null } = {}) {
  const card = deepClone(cardData);
  const op = card.opLog.find(entry => entry.opId === opId);
  if (!op) return { card, changed: false, notices: ['Undo record not found.'] };
  const notices = [];
  let changed = false;
  const targets = [...op.items].reverse().filter(item => !itemId || item.id === itemId);
  for (const item of targets) {
    if (item.undone) continue;
    const result = rollbackItem(card, item);
    item.undone = result.undone;
    changed ||= result.changed;
    if (result.notice) notices.push(result.notice);
  }
  op.applied = op.items.some(item => !item.undone);
  return { card, changed, notices, op };
}

function reapplyItem(card, item) {
  let npc = card.npcs[item.npcId];
  if (item.type === 'NEW') {
    if (!npc && item.after) {
      card.npcs[item.npcId] = deepClone(item.after);
      return { changed: true, applied: true };
    }
    return { changed: false, applied: Boolean(npc) };
  }
  if (!npc) return { changed: false, applied: false, notice: `Cannot re-apply; NPC absent: ${item.npcName}` };
  if (item.type === 'SET') {
    const current = getNpcFieldValue(npc, item) ?? (Array.isArray(item.before) ? [] : '');
    if (deepEqual(current, item.after)) return { changed: false, applied: true };
    if (!deepEqual(current, item.before)) return { changed: false, applied: false, notice: `Preserved manual edit: ${item.npcName} / ${item.key}` };
    setNpcFieldValue(npc, item, deepClone(item.after));
  } else if (item.type === 'ADD') {
    const list = Array.isArray(npc.fields[item.key]) ? [...npc.fields[item.key]] : [];
    if (!list.some(value => deepEqual(value, item.value))) {
      const index = Math.min(Math.max((item.index || list.length + 1) - 1, 0), list.length);
      list.splice(index, 0, item.value);
      npc.fields[item.key] = list;
    }
  } else if (item.type === 'REM') {
    if (Array.isArray(item.before) || Array.isArray(item.after)) {
      const list = Array.isArray(npc.fields[item.key]) ? [...npc.fields[item.key]] : [];
      const index = list.findIndex(value => deepEqual(value, item.value));
      if (index >= 0) {
        list.splice(index, 1);
        npc.fields[item.key] = list;
      }
    } else {
      const current = getNpcFieldValue(npc, item) ?? '';
      if (!deepEqual(current, item.before) && !deepEqual(current, item.after)) {
        return { changed: false, applied: false, notice: `Preserved manual edit: ${item.npcName} / ${item.key}` };
      }
      setNpcFieldValue(npc, item, deepClone(item.after));
    }
  }
  npc.updatedAt = Date.now();
  return { changed: true, applied: true };
}

export function reapplyOp(cardData, opId, { itemId = null } = {}) {
  const card = deepClone(cardData);
  const op = card.opLog.find(entry => entry.opId === opId);
  if (!op) return { card, changed: false, notices: ['Undo record not found.'] };
  const notices = [];
  let changed = false;
  for (const item of op.items) {
    if (itemId && item.id !== itemId) continue;
    if (!item.undone) continue;
    const result = reapplyItem(card, item);
    item.undone = !result.applied;
    changed ||= result.changed;
    if (result.notice) notices.push(result.notice);
  }
  op.applied = op.items.some(item => !item.undone);
  return { card, changed, notices, op };
}

export function mergeNpcs(cardData, sourceId, targetId) {
  if (sourceId === targetId) throw new Error('Choose a different NPC to merge into.');
  const card = deepClone(cardData);
  const source = card.npcs[sourceId];
  const target = card.npcs[targetId];
  if (!source || !target) throw new Error('Both NPCs must exist.');
  target.aliases = uniqueStrings([...(target.aliases || []), source.name, ...(source.aliases || [])])
    .filter(alias => normalizeName(alias) !== normalizeName(target.name));
  for (const [key, value] of Object.entries(source.fields || {})) {
    if (Array.isArray(value)) {
      const targetList = Array.isArray(target.fields[key]) ? target.fields[key] : [];
      target.fields[key] = uniqueStrings([...targetList, ...value]);
    } else if (isEmptyValue(target.fields[key])) {
      target.fields[key] = value;
    }
  }
  target.age ||= source.age;
  target.gender ||= source.gender;
  target.pinned ||= source.pinned;
  target.lockedOverride = uniqueStrings([...(target.lockedOverride || []), ...(source.lockedOverride || [])]);
  target.updatedAt = Date.now();
  delete card.npcs[sourceId];
  return card;
}

export function convertFieldType(cardData, key, type) {
  const card = deepClone(cardData);
  for (const npc of Object.values(card.npcs)) {
    if (Object.hasOwn(npc.fields, key)) npc.fields[key] = coerceFieldValue(npc.fields[key], type);
  }
  return card;
}

function renameNpcField(npc, oldKey, newKey, moveValue = true) {
  if (!npc || typeof npc !== 'object') return;
  const fields = npc.fields || {};
  if (moveValue && Object.hasOwn(fields, oldKey)) {
    if (Object.hasOwn(fields, newKey)) {
      throw new Error(`Cannot rename ${oldKey} to ${newKey}: ${npc.name || 'an NPC'} already has values for both keys.`);
    }
    // Preserve field order while moving the value to its new key.
    npc.fields = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key === oldKey ? newKey : key, value]));
  }
  if (Array.isArray(npc.lockedOverride)) {
    npc.lockedOverride = uniqueStrings(npc.lockedOverride.map(key => key === oldKey ? newKey : key));
  }
}

export function renameFieldKey(cardData, oldKey, newKey, { storageKey = null } = {}) {
  if (!oldKey || !newKey) throw new Error('Field keys cannot be empty.');
  const card = deepClone(cardData);
  if (oldKey === newKey) return card;
  const moveValue = !identityStorageKey({ storageKey });
  const npcSnapshots = card.opLog.flatMap(op => op.items || []).filter(item => item.type === 'NEW').map(item => item.after);
  // Validate every conflict before mutating the clone, so a failed rename is atomic.
  if (moveValue) {
    for (const npc of [...Object.values(card.npcs), ...npcSnapshots]) {
      if (Object.hasOwn(npc?.fields || {}, oldKey) && Object.hasOwn(npc?.fields || {}, newKey)) {
        throw new Error(`Cannot rename ${oldKey} to ${newKey}: ${npc.name || 'an NPC'} already has values for both keys.`);
      }
    }
  }
  for (const npc of Object.values(card.npcs)) renameNpcField(npc, oldKey, newKey, moveValue);
  for (const op of card.opLog) {
    for (const item of op.items || []) {
      if (item.key === oldKey) item.key = newKey;
      if (item.type === 'NEW') renameNpcField(item.after, oldKey, newKey, moveValue);
    }
  }
  return card;
}

export function makeManualNpc(cardData, name = 'New NPC') {
  const card = deepClone(cardData);
  const id = uniqueNpcId(card.npcs, name);
  const now = Date.now();
  const npc = {
    id, name, age: '', gender: '', aliases: [], pinned: false, disabled: false,
    lockedOverride: [], createdAt: now, updatedAt: now, fields: {},
  };
  card.npcs[id] = npc;
  return { card, npc };
}

import {
  CARD_DATA_VERSION,
  DEFAULT_IDENTITY_SCHEMA,
  DEFAULT_MEGUMIN_SCHEMA,
  DEFAULT_SETTINGS,
  EXTENSION_KEY,
  VALID_ROLES,
  VALID_RULE_PLACEMENTS,
} from './constants.js';
import {
  clampNumber,
  deepClone,
  isPlainObject,
  normalizeName,
  slugify,
  uniqueStrings,
} from './utils.js';

let cachedSettings = null;
let writeQueue = Promise.resolve();

export function createEmptyCardData() {
  return { version: CARD_DATA_VERSION, npcs: {}, ignoredNames: [], opLog: [] };
}

function sanitizeSchema(input) {
  if (!Array.isArray(input)) return deepClone(DEFAULT_MEGUMIN_SCHEMA);
  const used = new Set();
  const usedStorage = new Set();
  const schema = [];
  for (const raw of input) {
    if (!isPlainObject(raw)) continue;
    let key = slugify(raw.key || raw.label, '');
    if (!key || used.has(key)) continue;
    used.add(key);
    let storageKey = ['age', 'gender'].includes(raw.storageKey) ? raw.storageKey : null;
    if (storageKey && usedStorage.has(storageKey)) storageKey = null;
    if (storageKey) usedStorage.add(storageKey);
    schema.push({
      key,
      ...(storageKey ? { storageKey } : {}),
      label: String(raw.label || key).slice(0, 100),
      type: !storageKey && raw.type === 'list' ? 'list' : 'text',
      enabled: raw.enabled !== false,
      mutable: raw.mutable === true,
      blur: raw.blur === true,
      maxHint: String(raw.maxHint || '').slice(0, 100),
      hint: String(raw.hint || '').slice(0, 500),
    });
  }
  return schema;
}

function addIdentityFields(schema) {
  const additions = [];
  for (const defaultField of DEFAULT_IDENTITY_SCHEMA) {
    if (schema.some(field => field.storageKey === defaultField.storageKey)) continue;
    const field = deepClone(defaultField);
    // A pre-v2 custom field may already use "age" or "gender". Preserve it and
    // give the built-in identity field a distinct key rather than orphaning data.
    if ([...schema, ...additions].some(item => item.key === field.key)) field.key = `npc_${field.key}`;
    additions.push(field);
  }
  return [...additions, ...schema];
}

export function normalizeSettings(input = {}) {
  const source = isPlainObject(input) ? input : {};
  const sourceVersion = Number(source.version) || 1;
  const merged = { ...deepClone(DEFAULT_SETTINGS), ...source };
  merged.version = 2;
  merged.enabled = merged.enabled !== false;
  merged.autoUpdate = merged.autoUpdate !== false;
  merged.npcScanWindow = clampNumber(merged.npcScanWindow, 1, 15, 4);
  merged.npcInjectLimit = clampNumber(merged.npcInjectLimit, 1, 20, 5);
  merged.maxFieldChars = Number(merged.maxFieldChars) === 0 ? 0 : clampNumber(merged.maxFieldChars, 100, 2000, 600);
  merged.rulesDepth = clampNumber(merged.rulesDepth, 0, 50, 4);
  merged.stateDepth = clampNumber(merged.stateDepth, 0, 10, 1);
  merged.maxOpLog = clampNumber(merged.maxOpLog, 1, 200, 30);
  merged.tagName = /^[a-zA-Z0-9_]+$/.test(merged.tagName) ? merged.tagName : 'npc_delta';
  merged.knownLegacyTags = uniqueStrings([...(Array.isArray(merged.knownLegacyTags) ? merged.knownLegacyTags : []), 'npc_delta', merged.tagName])
    .filter(tag => /^[a-zA-Z0-9_]+$/.test(tag));
  merged.rulesPlacement = VALID_RULE_PLACEMENTS.includes(merged.rulesPlacement) ? merged.rulesPlacement : 'IN_PROMPT';
  merged.rulesRole = VALID_ROLES.includes(merged.rulesRole) ? merged.rulesRole : 'SYSTEM';
  merged.stateRole = VALID_ROLES.includes(merged.stateRole) ? merged.stateRole : 'SYSTEM';
  merged.rulesPrompt = typeof merged.rulesPrompt === 'string' ? merged.rulesPrompt : DEFAULT_SETTINGS.rulesPrompt;
  merged.knownIndexHeader = String(merged.knownIndexHeader || '[Known NPCs]');
  merged.dossiersHeader = String(merged.dossiersHeader || '[Active NPC Dossiers]');
  merged.fieldSchema = sanitizeSchema(merged.fieldSchema);
  if (sourceVersion < 2) merged.fieldSchema = addIdentityFields(merged.fieldSchema);
  for (const key of ['blockMainCharAndUser', 'stripHistoricalDeltas', 'stripTextCompletion', 'hideRawTagsInChat', 'showDeltaPill', 'blurSecrets', 'includeKnownIndex', 'numberListFields']) {
    merged[key] = merged[key] !== false;
  }
  return merged;
}

export function initializeStorage(context) {
  const extensionSettings = context?.extensionSettings || {};
  cachedSettings = normalizeSettings(extensionSettings[EXTENSION_KEY]);
  extensionSettings[EXTENSION_KEY] = cachedSettings;
  return deepClone(cachedSettings);
}

export function getSettings(context) {
  if (!cachedSettings) return initializeStorage(context);
  return cachedSettings;
}

export function saveGlobalSettings(context) {
  if (!cachedSettings) return;
  if (context?.extensionSettings) context.extensionSettings[EXTENSION_KEY] = cachedSettings;
  context?.saveSettingsDebounced?.();
}

export function updateSettings(context, patch = {}) {
  const previous = getSettings(context);
  const nextPatch = deepClone(patch);
  if (nextPatch.tagName && !/^[a-zA-Z0-9_]+$/.test(nextPatch.tagName)) {
    throw new Error('Tag names may contain only letters, numbers, and underscores.');
  }
  const legacy = [...(previous.knownLegacyTags || [])];
  if (nextPatch.tagName && nextPatch.tagName !== previous.tagName) legacy.push(previous.tagName);
  cachedSettings = normalizeSettings({
    ...previous,
    ...nextPatch,
    knownLegacyTags: [...legacy, ...(nextPatch.knownLegacyTags || []), nextPatch.tagName || previous.tagName],
  });
  saveGlobalSettings(context);
  return cachedSettings;
}

export function resetSettings(context) {
  cachedSettings = normalizeSettings(DEFAULT_SETTINGS);
  saveGlobalSettings(context);
  return cachedSettings;
}

export function resolveCurrentCard(context) {
  if (!context || context.characterId === undefined || context.characterId === null || context.groupId) return null;
  const character = context.characters?.[context.characterId];
  if (!character?.avatar) return null;
  return { index: context.characterId, avatar: character.avatar, character };
}

function sanitizeFieldMap(fields, strict) {
  if (!isPlainObject(fields)) {
    if (strict) throw new Error('NPC fields must be a plain object.');
    return {};
  }
  const result = {};
  for (const [rawKey, rawValue] of Object.entries(fields)) {
    const key = slugify(rawKey, '');
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (Array.isArray(rawValue)) {
      result[key] = rawValue.slice(0, 500).filter(item => typeof item === 'string' || typeof item === 'number').map(item => String(item).slice(0, 10000));
    } else if (typeof rawValue === 'string' || typeof rawValue === 'number') {
      result[key] = String(rawValue).slice(0, 10000);
    } else if (rawValue === null || rawValue === undefined) {
      result[key] = '';
    } else if (strict) {
      throw new Error(`Invalid value for NPC field ${key}.`);
    }
  }
  return result;
}

function sanitizeNpc(raw, fallbackId, strict = false) {
  if (!isPlainObject(raw) || typeof raw.name !== 'string' || !raw.name.trim()) {
    if (strict) throw new Error('Every NPC must be an object with a non-empty name.');
    return null;
  }
  const id = slugify(raw.id || fallbackId, '');
  if (!id) {
    if (strict) throw new Error('Every NPC needs a valid ID.');
    return null;
  }
  return {
    id,
    name: raw.name.trim().slice(0, 300),
    age: String(raw.age ?? '').slice(0, 100),
    gender: String(raw.gender ?? '').slice(0, 100),
    aliases: uniqueStrings(Array.isArray(raw.aliases) ? raw.aliases : []).map(alias => alias.slice(0, 300)),
    pinned: raw.pinned === true,
    disabled: raw.disabled === true,
    lockedOverride: uniqueStrings(Array.isArray(raw.lockedOverride) ? raw.lockedOverride : []).map(key => slugify(key, '')).filter(Boolean),
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Number(raw.createdAt) || Date.now(),
    fields: sanitizeFieldMap(raw.fields || {}, strict),
  };
}

function sanitizeOpLog(input, maxOpLog) {
  if (!Array.isArray(input)) return [];
  return input.filter(isPlainObject).slice(-maxOpLog).map(op => ({
    ...deepClone(op),
    opId: String(op.opId || ''),
    ts: Number(op.ts) || Date.now(),
    applied: op.applied === true,
    summary: String(op.summary || ''),
    items: Array.isArray(op.items) ? deepClone(op.items).slice(0, 500) : [],
    notices: Array.isArray(op.notices) ? deepClone(op.notices).slice(0, 200) : [],
  })).filter(op => op.opId);
}

export function normalizeCardData(input, { strict = false, maxOpLog = 30 } = {}) {
  if (input === undefined || input === null) return createEmptyCardData();
  if (!isPlainObject(input)) {
    if (strict) throw new Error('Card data must be a plain JSON object.');
    return createEmptyCardData();
  }
  if (!isPlainObject(input.npcs)) {
    if (strict) throw new Error('Card data must contain a valid npcs object.');
    return createEmptyCardData();
  }
  const result = { ...deepClone(input), ...createEmptyCardData() };
  // Re-apply future sibling modules after defaults without discarding their namespace.
  for (const [key, value] of Object.entries(input)) {
    if (!['npcs', 'ignoredNames', 'opLog', 'version'].includes(key)) result[key] = deepClone(value);
  }
  result.version = CARD_DATA_VERSION;
  result.npcs = {};
  for (const [key, rawNpc] of Object.entries(input.npcs)) {
    const npc = sanitizeNpc(rawNpc, key, strict);
    if (npc) result.npcs[npc.id] = npc;
  }
  result.ignoredNames = uniqueStrings(Array.isArray(input.ignoredNames) ? input.ignoredNames : []).map(name => name.slice(0, 300));
  result.opLog = sanitizeOpLog(input.opLog, maxOpLog);
  return result;
}

export function getCardDataForAvatar(context, avatar) {
  const index = context?.characters?.findIndex(character => character?.avatar === avatar) ?? -1;
  if (index < 0) return null;
  const raw = context.characters[index]?.data?.extensions?.[EXTENSION_KEY];
  return normalizeCardData(raw, { maxOpLog: getSettings(context).maxOpLog });
}

export function getCurrentCardData(context) {
  const identity = resolveCurrentCard(context);
  if (!identity) return null;
  return getCardDataForAvatar(context, identity.avatar);
}

export function queueCardWrite(contextGetter, expectedAvatar, data) {
  const snapshot = normalizeCardData(deepClone(data), { strict: true, maxOpLog: 200 });
  const execute = async () => {
    const context = contextGetter();
    const freshIndex = context?.characters?.findIndex(character => character?.avatar === expectedAvatar) ?? -1;
    if (freshIndex < 0) {
      console.warn(`[Story Dossier] Aborted card write: avatar ${expectedAvatar} is no longer available.`);
      return false;
    }
    if (context.characters[freshIndex]?.avatar !== expectedAvatar || typeof context.writeExtensionField !== 'function') {
      console.warn('[Story Dossier] Aborted card write: identity/API verification failed.');
      return false;
    }
    const bounded = normalizeCardData(snapshot, { strict: true, maxOpLog: getSettings(context).maxOpLog });
    await context.writeExtensionField(freshIndex, EXTENSION_KEY, deepClone(bounded));
    return true;
  };
  const result = writeQueue.then(execute, execute);
  writeQueue = result.catch(error => console.error('[Story Dossier] Card write failed:', error));
  return result;
}

export function exportSettings(context) {
  return { type: 'story-dossier-settings', version: 1, settings: deepClone(getSettings(context)) };
}

export function importSettings(context, input) {
  const settings = isPlainObject(input?.settings) ? input.settings : input;
  if (!isPlainObject(settings)) throw new Error('Settings import must be a JSON object.');
  cachedSettings = normalizeSettings(settings);
  saveGlobalSettings(context);
  return cachedSettings;
}

export function prepareCardImport(input) {
  const data = isPlainObject(input?.cardData) ? input.cardData : input;
  return normalizeCardData(data, { strict: true, maxOpLog: 200 });
}

export function normalizedIgnoredName(name) {
  return normalizeName(name);
}

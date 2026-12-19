import { EMPTY_PLACEHOLDERS } from './constants.js';
import { escapeRegex, neutralizeMacros, slugify, softTruncate, uniqueStrings } from './utils.js';

const REASONING_RE = /<\s*(?:think|thinking|reasoning)\s*>[\s\S]*?(?:<\s*\/\s*(?:think|thinking|reasoning)\s*>|$)/gi;

export function stripReasoning(text) {
  return String(text ?? '').replace(REASONING_RE, '');
}

function validTags(tags) {
  return uniqueStrings(tags).filter(tag => /^[a-zA-Z0-9_]+$/.test(tag));
}

export function stripDeltaTags(text, tags = ['npc_delta']) {
  let result = String(text ?? '');
  for (const tag of validTags(tags)) {
    const escaped = escapeRegex(tag);
    const complete = new RegExp(`[\\t ]*<\\s*${escaped}\\s*>[\\s\\S]*?<\\s*\\/\\s*${escaped}\\s*>`, 'gi');
    const fencedUnclosed = new RegExp(`^[\\t ]*\`\`\`(?:xml)?[\\t ]*\\r?\\n[\\t ]*<\\s*${escaped}\\s*>[\\s\\S]*$`, 'gim');
    const unclosed = new RegExp(`[\\t ]*<\\s*${escaped}\\s*>[\\s\\S]*$`, 'gi');
    result = result.replace(complete, '').replace(fencedUnclosed, '').replace(unclosed, '');
    // Remove only fences made empty by removing a delta, not unrelated code blocks.
    result = result.replace(/^[ \t]*```(?:xml)?[ \t]*\r?\n[ \t]*(?:\r?\n[ \t]*)*```[ \t]*(?:\r?\n|$)/gim, '');
  }
  return result.replace(/[ \t]+\r?\n/g, '\n').replace(/\n{3,}$/g, '\n\n');
}

export function extractDeltaBlocks(text, tagName = 'npc_delta') {
  const source = stripReasoning(text);
  const result = { hadDelta: false, blocks: [], truncated: false };
  if (!/^[a-zA-Z0-9_]+$/.test(tagName)) return result;
  const escaped = escapeRegex(tagName);
  const complete = new RegExp(`<\\s*${escaped}\\s*>([\\s\\S]*?)<\\s*\\/\\s*${escaped}\\s*>`, 'gi');
  for (const match of source.matchAll(complete)) {
    result.blocks.push({ body: match[1], raw: match[0], index: match.index });
  }
  const withoutComplete = source.replace(complete, '');
  result.truncated = new RegExp(`<\\s*${escaped}\\s*>`, 'i').test(withoutComplete);
  result.hadDelta = result.blocks.length > 0 || result.truncated;
  return result;
}

export function normalizeRemIndex(value) {
  const match = String(value ?? '').trim().match(/^(?:\[(\d+)\]|#(\d+)|(\d+)\.?)$/);
  if (!match) return null;
  const index = Number(match[1] || match[2] || match[3]);
  return Number.isSafeInteger(index) && index > 0 ? index : null;
}

function isEmptyPlaceholder(value) {
  return EMPTY_PLACEHOLDERS.has(String(value ?? '').trim().toLowerCase());
}

function cleanLine(rawLine) {
  let line = String(rawLine ?? '').trim().replace(/^[-*]\s+/, '');
  line = line.replace(/^\*\*(NEW|UPD|SET|ADD|REM)\*\*/i, '$1');
  line = line.replace(/^((?:SET|ADD|REM)\s+)?\*\*([^*]+?)\*\*(\s*:)/i, '$1$2$3');
  line = line.replace(/^((?:SET|ADD|REM)\s+)?\*\*([^*]+?):\*\*/i, '$1$2:');
  const colon = line.indexOf(':');
  if (colon >= 0) line = `${line.slice(0, colon).replaceAll('**', '')}${line.slice(colon)}`;
  else line = line.replace(/^\*\*(NEW|UPD)\*\*/i, '$1');
  return line.trim();
}

function splitFirstColon(line) {
  const index = line.indexOf(':');
  if (index < 0) return null;
  return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
}

function resolveField(rawKey, schema) {
  const key = slugify(String(rawKey || '').replace(/^\*\*|\*\*$/g, ''), '');
  // Prefer an exact key over another field's matching label (important when a
  // legacy custom "age" field coexists with the built-in NPC Age field).
  return schema.find(field => field.key === key)
    || schema.find(field => slugify(field.label, '') === key)
    || null;
}

function cleanValue(rawValue, maxFieldChars, notices, label) {
  let value = String(rawValue ?? '').trim();
  if (isEmptyPlaceholder(value)) return '';
  value = neutralizeMacros(value);
  const capped = softTruncate(value, maxFieldChars);
  if (capped.truncated) notices.push({ type: 'TRUNCATED_FIELD', message: `Trimmed ${label} to ${maxFieldChars} characters` });
  return capped.value;
}

function parseNewHeader(line, notices) {
  const parts = line.split('|').map(part => part.trim());
  const result = { type: 'NEW', name: '', age: '', gender: '', aliases: [], fields: {}, actions: [] };
  for (const part of parts.slice(1)) {
    const equals = part.indexOf('=');
    if (equals < 0) continue;
    const key = part.slice(0, equals).trim().toLowerCase();
    const value = part.slice(equals + 1).trim();
    if (isEmptyPlaceholder(value)) continue;
    if (key === 'name') result.name = value;
    else if (key === 'age') result.age = value;
    else if (key === 'gender') result.gender = value;
    else if (key === 'aliases') result.aliases = uniqueStrings(value.split(',').map(alias => alias.trim()).filter(alias => !isEmptyPlaceholder(alias)));
  }
  if (!result.name) notices.push({ type: 'PARSE', message: 'NEW line is missing a name' });
  return result;
}

export function parseDelta(text, {
  tagName = 'npc_delta',
  fieldSchema = [],
  maxFieldChars = 600,
} = {}) {
  const extracted = extractDeltaBlocks(text, tagName);
  const result = {
    ...extracted,
    operations: [],
    notices: [],
  };
  if (extracted.truncated) {
    result.notices.push({ type: 'TRUNCATED', message: 'NPC delta incomplete (truncated) — not applied' });
    result.operations = [];
    return result;
  }

  for (const block of extracted.blocks) {
    let current = null;
    const lines = block.body.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n');
    for (const rawLine of lines) {
      const line = cleanLine(rawLine);
      if (!line) continue;
      if (/^NEW\s*\|/i.test(line)) {
        current = parseNewHeader(line, result.notices);
        result.operations.push(current);
        continue;
      }
      const upd = line.match(/^UPD\s*\|\s*(.+)$/i);
      if (upd) {
        current = { type: 'UPD', name: upd[1].trim(), actions: [] };
        result.operations.push(current);
        continue;
      }
      if (!current) {
        result.notices.push({ type: 'PARSE', message: `Ignored text outside NEW/UPD: ${line.slice(0, 80)}` });
        continue;
      }

      const actionMatch = line.match(/^(SET|ADD|REM)\s+(.+)$/i);
      let command = current.type === 'NEW' ? 'NEW' : '';
      let fieldAndValue = line;
      if (actionMatch) {
        command = actionMatch[1].toUpperCase();
        fieldAndValue = actionMatch[2];
      }
      const pair = splitFirstColon(fieldAndValue);
      if (!pair) {
        result.notices.push({ type: 'PARSE', message: `Ignored line without a field/value colon: ${line.slice(0, 80)}` });
        continue;
      }
      const [rawKey, rawValue] = pair;
      const field = resolveField(rawKey, fieldSchema);
      if (!field) {
        result.notices.push({ type: 'PARSE', message: `Unknown field: ${rawKey}` });
        continue;
      }
      if (current.type === 'NEW') {
        if (command !== 'NEW') {
          result.notices.push({ type: 'PARSE', message: `${command} is only valid inside UPD` });
          continue;
        }
        const value = cleanValue(rawValue, maxFieldChars, result.notices, field.label);
        if (!value) continue;
        current.fields[field.key] = field.type === 'list'
          ? value.split(';').map(item => item.trim()).filter(item => item && !isEmptyPlaceholder(item))
          : value;
        continue;
      }
      if (!actionMatch) {
        result.notices.push({ type: 'PARSE', message: `UPD field needs SET, ADD, or REM: ${line.slice(0, 80)}` });
        continue;
      }
      const value = cleanValue(rawValue, maxFieldChars, result.notices, field.label);
      current.actions.push({
        type: command,
        key: field.key,
        rawKey,
        value,
        index: command === 'REM' ? normalizeRemIndex(rawValue) : null,
      });
    }
  }

  result.operations = result.operations.filter(operation => {
    if (operation.type === 'NEW' && !operation.name) return false;
    if (operation.type === 'UPD' && !operation.name) return false;
    return true;
  });
  return result;
}

export function containsDelta(text, tags = ['npc_delta']) {
  return validTags(tags).some(tag => {
    const escaped = escapeRegex(tag);
    return new RegExp(`<\\s*${escaped}\\s*>`, 'i').test(String(text || ''));
  });
}

import { STOPWORD_ALIASES } from './constants.js';
import { escapeRegex, normalizeName, uniqueStrings } from './utils.js';

const REASONING_RE = /<\s*(?:think|thinking|reasoning)\s*>[\s\S]*?(?:<\s*\/\s*(?:think|thinking|reasoning)\s*>|$)/gi;

export function stripForScanning(text, tags = []) {
  let clean = String(text ?? '').replace(REASONING_RE, '');
  for (const tag of uniqueStrings([...tags, 'npc_delta'])) {
    if (!/^[a-zA-Z0-9_]+$/.test(tag)) continue;
    const escaped = escapeRegex(tag);
    clean = clean
      .replace(new RegExp(`<\\s*${escaped}\\s*>[\\s\\S]*?<\\s*\\/\\s*${escaped}\\s*>`, 'gi'), '')
      .replace(new RegExp(`<\\s*${escaped}\\s*>[\\s\\S]*$`, 'gi'), '');
  }
  return clean;
}

export function extractNameForms(rawName) {
  const name = String(rawName ?? '').trim().replace(/^["“”']+|["“”']+$/g, '').replace(/\s+/g, ' ').trim();
  const aliases = [];
  const bracketed = [];
  for (const match of name.matchAll(/\(([^)]+)\)/g)) {
    const part = match[1].trim();
    if (part) bracketed.push(part);
  }
  if (bracketed.length) {
    aliases.push(...bracketed);
    const outside = name.replace(/\([^)]+\)/g, ' ').replace(/\s+/g, ' ').trim();
    if (outside) aliases.push(outside);
  }
  return {
    name,
    aliases: uniqueStrings(aliases.filter(alias => normalizeName(alias) !== normalizeName(name))),
  };
}

export function isValidAutoAlias(alias) {
  const value = String(alias ?? '').trim();
  const normalized = normalizeName(value);
  if (!normalized || STOPWORD_ALIASES.has(normalized)) return false;
  if (!value.includes(' ') && [...value].length < 3) return false;
  return true;
}

function characterIsWord(character) {
  if (!character) return false;
  if (character === '_') return true;
  try { return /[\p{L}\p{N}]/u.test(character); } catch {
    return /[A-Za-z0-9]/.test(character) || character.toLocaleLowerCase() !== character.toLocaleUpperCase();
  }
}

function fallbackMatch(text, name, caseSensitive) {
  const haystack = caseSensitive ? text : text.toLocaleLowerCase();
  const needle = caseSensitive ? name : name.toLocaleLowerCase();
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const index = haystack.indexOf(needle, from);
    if (index < 0) break;
    const before = index > 0 ? haystack[index - 1] : '';
    const afterIndex = index + needle.length;
    let after = haystack[afterIndex] || '';
    if (!characterIsWord(before) && !characterIsWord(after)) {
      let end = afterIndex;
      if (after === "'" || after === '’') {
        end += 1;
        if (haystack[end]?.toLocaleLowerCase() === 's') end += 1;
      }
      return { index, length: end - index, matched: text.slice(index, end) };
    }
    from = index + 1;
  }
  return null;
}

export function matchName(text, rawName, { caseSensitive = false } = {}) {
  const source = String(text ?? '');
  const name = String(rawName ?? '').trim();
  if (!source || !name) return null;
  const flags = caseSensitive ? 'u' : 'iu';
  try {
    const regex = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegex(name)}(?:['’](?:s)?)?(?![\\p{L}\\p{N}_])`, flags);
    const match = regex.exec(source);
    if (match) return { index: match.index, length: match[0].length, matched: match[0] };
    return null;
  } catch {
    return fallbackMatch(source, name, caseSensitive);
  }
}

function firstWord(name) {
  return String(name || '').trim().split(/\s+/)[0] || '';
}

export function getNpcCandidates(npc, allNpcs = []) {
  const candidates = [{ value: npc.name, explicit: false }];
  for (const alias of npc.aliases || []) {
    const length = [...String(alias).trim()].length;
    candidates.push({ value: alias, explicit: true, caseSensitive: length === 2 });
  }
  const first = firstWord(npc.name);
  if (isValidAutoAlias(first)) {
    const normalizedFirst = normalizeName(first);
    const shared = allNpcs.some(other => other.id !== npc.id && normalizeName(firstWord(other.name)) === normalizedFirst);
    if (!shared) candidates.push({ value: first, explicit: false });
  }
  const seen = new Set();
  return candidates.filter(candidate => {
    const key = `${candidate.caseSensitive ? 'cs' : 'ci'}:${normalizeName(candidate.value)}`;
    if (!candidate.value || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function findNpcMention(text, npc, allNpcs = []) {
  let earliest = null;
  for (const candidate of getNpcCandidates(npc, allNpcs)) {
    const match = matchName(text, candidate.value, { caseSensitive: candidate.caseSensitive });
    if (!match || (earliest && match.index >= earliest.index)) continue;
    earliest = { ...match, alias: candidate.value };
  }
  return earliest;
}

export function scanMessagesForNpcs(messages, npcs, tags = []) {
  const allNpcs = Object.values(npcs || {});
  const mentions = new Map();
  messages.forEach((message, messageIndex) => {
    const clean = stripForScanning(message?.mes || '', tags);
    if (!clean) return;
    for (const npc of allNpcs) {
      const match = findNpcMention(clean, npc, allNpcs);
      if (!match) continue;
      mentions.set(npc.id, {
        npcId: npc.id,
        messageIndex,
        characterIndex: match.index,
        matched: match.matched,
        alias: match.alias,
      });
    }
  });
  return mentions;
}

export function findNpcByName(npcs, rawName) {
  const normalized = normalizeName(rawName);
  if (!normalized) return null;
  const allNpcs = Object.values(npcs || {});
  const exact = allNpcs.find(npc => {
    const forms = extractNameForms(npc.name);
    const names = [npc.name, forms.name, ...forms.aliases, ...(npc.aliases || [])];
    return names.some(name => normalizeName(name) === normalized);
  });
  if (exact) return exact;
  if (!isValidAutoAlias(rawName) || String(rawName).trim().includes(' ')) return null;
  const firstNameMatches = allNpcs.filter(npc => normalizeName(firstWord(npc.name)) === normalized);
  return firstNameMatches.length === 1 ? firstNameMatches[0] : null;
}

export function isMainCharacterOrUser(name, context) {
  const normalized = normalizeName(name);
  return Boolean(normalized) && [context?.name2, context?.name1].some(value => normalizeName(value) === normalized);
}

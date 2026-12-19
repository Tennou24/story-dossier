import { PROMPT_KEYS } from './constants.js';
import { scanMessagesForNpcs } from './nameMatcher.js';
import { stripDeltaTags } from './deltaParser.js';
import { estimateTokens, isEmptyValue, neutralizeMacros, uniqueStrings } from './utils.js';

function replacePlaceholder(template, key, value) {
  return String(template).split(`{{${key}}}`).join(String(value));
}

function describeFields(fields, withHints) {
  return fields.map(field => withHints
    ? `${field.key} (${field.type}, ${field.maxHint || 'concise'}) — ${field.hint || ''}`.trimEnd()
    : `${field.key} (${field.type})`).join('\n');
}

export function buildRulesPrompt(settings) {
  const enabled = settings.fieldSchema.filter(field => field.enabled);
  const replacements = {
    tag: settings.tagName,
    // Age and Gender already have dedicated NEW header parameters. Their keys
    // still participate in mutable/locked UPD lists below.
    new_fields: describeFields(enabled.filter(field => !field.storageKey), true),
    mutable_fields: describeFields(enabled.filter(field => field.mutable), false),
    locked_fields: enabled.filter(field => !field.mutable).map(field => field.key).join(', '),
    field_keys: enabled.map(field => field.key).join(', '),
  };
  let output = String(settings.rulesPrompt || '');
  for (const [key, value] of Object.entries(replacements)) output = replacePlaceholder(output, key, value);
  return output;
}

function alphaCompare(a, b) {
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id);
}

function recentRealMessages(chat, count) {
  const result = [];
  for (let index = (chat?.length || 0) - 1; index >= 0 && result.length < count; index--) {
    const message = chat[index];
    if (!message || message.is_system || typeof message.mes !== 'string') continue;
    result.unshift(message);
  }
  return result;
}

function cleanPromptValue(value) {
  return neutralizeMacros(String(value ?? ''), { preserveUser: true });
}

function formatDossier(npc, settings) {
  const lines = [];
  const identity = ['age', 'gender'].map(storageKey => {
    const field = settings.fieldSchema.find(item => item.storageKey === storageKey && item.enabled);
    return field ? npc[storageKey] : '';
  }).filter(value => String(value || '').trim()).map(cleanPromptValue).join(', ');
  const aliases = (npc.aliases || []).map(cleanPromptValue).join(', ');
  const details = [identity, aliases ? `aliases: ${aliases}` : ''].filter(Boolean).join(' | ');
  lines.push(`# ${cleanPromptValue(npc.name)}${details ? ` (${details})` : ''}`);
  for (const field of settings.fieldSchema) {
    // Enabled identity fields are rendered compactly in the heading above.
    if (!field.enabled || field.storageKey || !Object.hasOwn(npc.fields || {}, field.key)) continue;
    const rawValue = npc.fields[field.key];
    if (isEmptyValue(rawValue)) continue;
    let value;
    if (field.type === 'list') {
      const list = Array.isArray(rawValue) ? rawValue : [rawValue];
      value = list.filter(item => !isEmptyValue(item)).map((item, index) => {
        const clean = cleanPromptValue(item);
        return settings.numberListFields ? `[${index + 1}] ${clean}` : clean;
      }).join(' | ');
    } else {
      value = cleanPromptValue(Array.isArray(rawValue) ? rawValue.join('; ') : rawValue);
    }
    if (value) lines.push(`${field.key}: ${value}`);
  }
  return lines.join('\n');
}

export function buildNpcState(settings, card, chat) {
  const npcs = Object.values(card?.npcs || {});
  const empty = { text: '', injectedIds: [], matches: {}, overLimitIds: [], tokenEstimate: 0 };
  if (!npcs.length) return empty;

  const messages = recentRealMessages(chat, settings.npcScanWindow);
  const tags = uniqueStrings([...(settings.knownLegacyTags || []), settings.tagName]);
  const mentions = scanMessagesForNpcs(messages, card.npcs, tags);
  const enabledNpcs = npcs.filter(npc => !npc.disabled);
  const pinned = enabledNpcs.filter(npc => npc.pinned).sort(alphaCompare);
  const matched = enabledNpcs.filter(npc => !npc.pinned && mentions.has(npc.id)).sort((a, b) => {
    const mentionA = mentions.get(a.id);
    const mentionB = mentions.get(b.id);
    return (mentionB.messageIndex - mentionA.messageIndex)
      || (mentionB.characterIndex - mentionA.characterIndex)
      || alphaCompare(a, b);
  });
  const injected = [...pinned, ...matched.slice(0, settings.npcInjectLimit)];
  const overLimitIds = matched.slice(settings.npcInjectLimit).map(npc => npc.id);
  const sections = [];
  if (settings.includeKnownIndex) {
    const known = [...npcs].sort(alphaCompare).map(npc => {
      const aliases = (npc.aliases || []).map(cleanPromptValue).join(', ');
      return `${cleanPromptValue(npc.name)}${aliases ? ` (${aliases})` : ''}`;
    });
    sections.push(`${settings.knownIndexHeader} ${known.join(', ')}`.trimEnd());
  }
  if (injected.length) {
    sections.push(`${settings.dossiersHeader}\n${injected.map(npc => formatDossier(npc, settings)).join('\n')}`);
  }
  const text = sections.join('\n');
  const matches = {};
  for (const [npcId, mention] of mentions) {
    const npc = card.npcs[npcId];
    matches[npcId] = {
      ...mention,
      messagesAgo: Math.max(1, messages.length - mention.messageIndex),
      label: `Matched ‘${mention.matched}’ ${Math.max(1, messages.length - mention.messageIndex)} message(s) ago`,
      name: npc?.name,
    };
  }
  return { text, injectedIds: injected.map(npc => npc.id), matches, overLimitIds, tokenEstimate: estimateTokens(text) };
}

export function refreshExtensionPrompts(context, settings, card, lastInjected = {}) {
  const types = context?.extension_prompt_types;
  const roles = context?.extension_prompt_roles;
  if (!context?.setExtensionPrompt || !types || !roles) return { rules: '', state: '', meta: buildNpcState(settings, card, context.chat) };

  const rules = settings.enabled ? buildRulesPrompt(settings) : '';
  const stateInfo = settings.enabled ? buildNpcState(settings, card, context.chat) : buildNpcState(settings, null, []);
  const set = (key, value, type, depth, role) => {
    if (type === undefined || role === undefined) return;
    const signature = JSON.stringify([value, type, depth, role]);
    if (lastInjected[key] === signature) return;
    context.setExtensionPrompt(key, value, type, depth, false, role);
    lastInjected[key] = signature;
  };
  set(PROMPT_KEYS.rules, rules, types[settings.rulesPlacement], settings.rulesPlacement === 'IN_CHAT' ? settings.rulesDepth : 0, roles[settings.rulesRole]);
  set(PROMPT_KEYS.state, stateInfo.text, types.IN_CHAT, settings.stateDepth, roles[settings.stateRole]);
  return { rules, state: stateInfo.text, meta: stateInfo };
}

export function clearExtensionPrompts(context, settings, lastInjected = {}) {
  const emptyCard = { npcs: [] };
  return refreshExtensionPrompts(context, { ...settings, enabled: false }, emptyCard, lastInjected);
}

function stripPromptDeltas(text, tags, rules) {
  const source = String(text ?? '');
  if (!rules || !source.includes(rules)) return stripDeltaTags(source, tags);
  // CHAT_COMPLETION_PROMPT_READY includes our injected rules too. Strip only
  // the surrounding history, preserving examples such as <npc_delta>...</npc_delta>
  // that teach the model which literal tags to emit.
  return source.split(rules).map(part => stripDeltaTags(part, tags)).join(rules);
}

function stripContent(content, tags, rules) {
  if (typeof content === 'string') return stripPromptDeltas(content, tags, rules);
  if (Array.isArray(content)) {
    let changed = false;
    for (const part of content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        const stripped = stripPromptDeltas(part.text, tags, rules);
        if (stripped !== part.text) { part.text = stripped; changed = true; }
      }
    }
    return changed;
  }
  return false;
}

export function stripOutgoingChatPrompt(eventData, settings) {
  if (!settings.stripHistoricalDeltas || !Array.isArray(eventData?.chat)) return false;
  const tags = uniqueStrings([...(settings.knownLegacyTags || []), settings.tagName]);
  const rules = buildRulesPrompt(settings);
  let changed = false;
  for (const message of eventData.chat) {
    if (!message || !Object.hasOwn(message, 'content')) continue;
    if (typeof message.content === 'string') {
      const stripped = stripPromptDeltas(message.content, tags, rules);
      if (stripped !== message.content) { message.content = stripped; changed = true; }
    } else if (Array.isArray(message.content)) {
      const contentChanged = stripContent(message.content, tags, rules) === true;
      changed = contentChanged || changed;
    }
  }
  return changed;
}

export function stripOutgoingTextPrompt(eventData, settings) {
  if (!settings.stripTextCompletion || typeof eventData?.prompt !== 'string') return false;
  const tags = uniqueStrings([...(settings.knownLegacyTags || []), settings.tagName]);
  const rules = buildRulesPrompt(settings);
  const stripped = stripPromptDeltas(eventData.prompt, tags, rules);
  if (stripped === eventData.prompt) return false;
  eventData.prompt = stripped;
  return true;
}

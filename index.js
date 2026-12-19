import { PROMPT_KEYS } from './src/constants.js';
import { applyDelta, reapplyOp, rollbackOp } from './src/npcBank.js';
import { parseDelta } from './src/deltaParser.js';
import {
  clearExtensionPrompts,
  refreshExtensionPrompts,
  stripOutgoingChatPrompt,
  stripOutgoingTextPrompt,
} from './src/promptBuilder.js';
import {
  createEmptyCardData,
  exportSettings as makeSettingsExport,
  getCardDataForAvatar,
  importSettings as loadSettingsImport,
  initializeStorage,
  normalizeCardData,
  prepareCardImport,
  queueCardWrite,
  resolveCurrentCard,
  updateSettings as saveSettingsPatch,
} from './src/storage.js';
import { deepClone, genUid } from './src/utils.js';
import { DrawerUI } from './src/ui/drawer.js';
import { ManagerModal } from './src/ui/managerModal.js';
import { MessageCardRenderer } from './src/ui/messageCard.js';

const RUNTIME_KEY = '__story_dossier_runtime_v1__';
let platformFallbacks = {};
const getContext = () => {
  const context = globalThis.SillyTavern?.getContext?.();
  if (context) {
    context.extension_prompt_types ??= platformFallbacks.extension_prompt_types;
    context.extension_prompt_roles ??= platformFallbacks.extension_prompt_roles;
    context.saveSettingsDebounced ??= platformFallbacks.saveSettingsDebounced;
    context.saveChatDebounced ??= platformFallbacks.saveChatDebounced;
  }
  return context;
};
const emptyMeta = () => ({ injectedIds: [], matches: {}, overLimitIds: [], text: '', tokenEstimate: 0 });

let initialized = false;
let settings;
let activeAvatar = null;
let activeCard = createEmptyCardData();
let lastInjected = {};
let lastPrompt = { rules: '', state: '', meta: emptyMeta() };
let lastSeenMsgs = [];
let mutationQueue = Promise.resolve();
let drawer;
let manager;
let messageCards;

function enqueueMutation(task) {
  const result = mutationQueue.then(task, task);
  mutationQueue = result.catch(error => {
    console.error('[Story Dossier] Mutation failed:', error);
    notify(`NPC update failed: ${error.message}`, 'warning');
  });
  return result;
}

function notify(message, type = 'info') {
  const toaster = globalThis.toastr;
  if (toaster?.[type]) {
    toaster[type](message, 'Story Dossier');
    return;
  }
  const toast = document.createElement('div');
  toast.className = 'sd-toast';
  toast.textContent = message;
  document.body.append(toast);
  setTimeout(() => toast.remove(), 3500);
}

async function confirmAction(message) {
  const context = getContext();
  if (context?.callGenericPopup && context?.POPUP_TYPE?.CONFIRM !== undefined) {
    return Boolean(await context.callGenericPopup(message, context.POPUP_TYPE.CONFIRM));
  }
  return window.confirm(message);
}

function getIdentity() {
  return resolveCurrentCard(getContext());
}

function refreshPrompts() {
  const context = getContext();
  if (!context || !settings) return lastPrompt;
  const identity = resolveCurrentCard(context);
  if (!identity || !settings.enabled) {
    lastPrompt = clearExtensionPrompts(context, settings, lastInjected);
    lastPrompt.meta = emptyMeta();
  } else {
    if (identity.avatar !== activeAvatar) {
      activeAvatar = identity.avatar;
      activeCard = getCardDataForAvatar(context, identity.avatar) || createEmptyCardData();
      lastInjected = {};
    }
    lastPrompt = refreshExtensionPrompts(context, settings, activeCard, lastInjected);
  }
  drawer?.update();
  return lastPrompt;
}

function syncLastSeen() {
  const chat = getContext()?.chat || [];
  lastSeenMsgs = chat.filter(message => message?.extra?.story_dossier?.uid).map(message => {
    const swipeId = Number(message.swipe_id ?? 0);
    const metadata = message.extra.story_dossier;
    return { uid: metadata.uid, swipeId, opId: metadata.swipes?.[swipeId] || null };
  });
  return lastSeenMsgs;
}

function syncMetadataToSwipeInfos(message) {
  const metadata = message?.extra?.story_dossier;
  if (!metadata || !Array.isArray(message?.swipe_info)) return;
  // ST clones extra independently for each swipe. Keep the UID and full op map in
  // every slot so switching away and back cannot lose the message's identity.
  for (const info of message.swipe_info) {
    if (!info || typeof info !== 'object') continue;
    info.extra ||= {};
    info.extra.story_dossier = deepClone(metadata);
  }
}

function attachOperation(message, opId) {
  if (!message.extra) message.extra = {};
  if (!message.extra.story_dossier) message.extra.story_dossier = { uid: genUid('sdm'), swipes: {} };
  const metadata = message.extra.story_dossier;
  metadata.uid ||= genUid('sdm');
  metadata.swipes ||= {};
  const swipeId = Number(message.swipe_id ?? 0);
  const changed = !metadata.swipes[swipeId] || metadata.swipes[swipeId] !== opId;
  metadata.swipes[swipeId] = opId;
  if (changed) {
    syncMetadataToSwipeInfos(message);
    getContext()?.saveChatDebounced?.();
  }
  return changed;
}

function detachSwipeOperation(message, swipeId) {
  const metadata = message?.extra?.story_dossier;
  if (!metadata?.swipes?.[swipeId]) return false;
  delete metadata.swipes[swipeId];
  syncMetadataToSwipeInfos(message);
  getContext()?.saveChatDebounced?.();
  return true;
}

async function persistActiveCard(card, expectedAvatar) {
  const bounded = normalizeCardData(card, { strict: true, maxOpLog: settings.maxOpLog });
  if (getIdentity()?.avatar === expectedAvatar) {
    activeCard = bounded;
    refreshPrompts();
  }
  return queueCardWrite(getContext, expectedAvatar, bounded);
}

async function parseAndApplyMessage(mesId, { force = false } = {}) {
  const context = getContext();
  const identity = resolveCurrentCard(context);
  const message = context?.chat?.[mesId];
  if (!identity || !message || message.is_user || message.is_system) return false;
  if (identity.avatar !== activeAvatar) {
    activeAvatar = identity.avatar;
    activeCard = getCardDataForAvatar(context, identity.avatar) || createEmptyCardData();
    lastInjected = {};
  }
  const avatar = identity.avatar;
  const swipeId = Number(message.swipe_id ?? 0);
  const metadata = message.extra?.story_dossier;
  const existingOpId = metadata?.swipes?.[swipeId];
  const existingOp = existingOpId ? activeCard.opLog.find(op => op.opId === existingOpId) : null;

  if (existingOp && !force) {
    if (!existingOp.applied) {
      const restored = reapplyOp(activeCard, existingOpId);
      activeCard = restored.card;
      await persistActiveCard(activeCard, avatar);
      refreshPrompts();
    }
    messageCards.render(mesId);
    syncLastSeen();
    return true;
  }

  if (existingOp && force) {
    const rolledBack = rollbackOp(activeCard, existingOpId);
    activeCard = rolledBack.card;
  }

  const parsed = parseDelta(message.mes, {
    tagName: settings.tagName,
    fieldSchema: settings.fieldSchema,
    maxFieldChars: settings.maxFieldChars,
  });
  if (!parsed.hadDelta) {
    if (force) {
      detachSwipeOperation(message, swipeId);
      if (existingOp) await persistActiveCard(activeCard, avatar);
      refreshPrompts();
      messageCards.render(mesId);
      syncLastSeen();
      notify(`No <${settings.tagName}> block found in that reply.`, 'warning');
    }
    return false;
  }

  const result = applyDelta(activeCard, parsed, {
    fieldSchema: settings.fieldSchema,
    context,
    blockMainCharAndUser: settings.blockMainCharAndUser,
    maxOpLog: settings.maxOpLog,
  });
  activeCard = result.card;
  attachOperation(message, result.op.opId);
  refreshPrompts();
  messageCards.render(mesId);
  syncLastSeen();
  const saved = await persistActiveCard(activeCard, avatar);
  if (!saved) {
    notify('NPC card write failed or was aborted. The active card may have changed.', 'warning');
  } else if (parsed.truncated) {
    notify(`NPC delta is incomplete. Add the closing </${settings.tagName}> tag, then re-parse.`, 'warning');
  } else if (result.op.items.length) {
    notify(`NPC Bank saved: ${result.op.summary}`, 'info');
  } else {
    notify(`NPCs: ${result.op.summary}`, 'warning');
  }
  return saved;
}

async function onMessageReceived(mesId, type) {
  if (!settings.enabled || !settings.autoUpdate || ['quiet', 'impersonate', 'first_message'].includes(type)) return;
  await enqueueMutation(async () => {
    const context = getContext();
    const identity = resolveCurrentCard(context);
    const message = context?.chat?.[mesId];
    if (!identity || !message || message.is_user || message.is_system) return;
    await parseAndApplyMessage(mesId);
  });
}

async function onMessageSwiped(mesId) {
  await enqueueMutation(async () => {
    const context = getContext();
    const identity = resolveCurrentCard(context);
    const message = context?.chat?.[mesId];
    if (!identity || !message) return;
    if (identity.avatar !== activeAvatar) {
      activeAvatar = identity.avatar;
      activeCard = getCardDataForAvatar(context, identity.avatar) || createEmptyCardData();
    }
    const avatar = identity.avatar;
    const uid = message.extra?.story_dossier?.uid;
    if (!uid) {
      if (settings.enabled && settings.autoUpdate) await parseAndApplyMessage(mesId);
      syncLastSeen();
      messageCards.render(mesId);
      return;
    }
    const previous = lastSeenMsgs.find(entry => entry.uid === uid);
    const newSwipeId = Number(message.swipe_id ?? 0);
    const newOpId = message.extra.story_dossier.swipes?.[newSwipeId] || null;
    const isBrandNewSwipe = Array.isArray(message.swipes) && newSwipeId >= message.swipes.length;
    let dirty = false;
    if (previous?.opId && previous.opId !== newOpId) {
      const previousOp = activeCard.opLog.find(op => op.opId === previous.opId);
      if (previousOp?.applied) {
        const rolledBack = rollbackOp(activeCard, previous.opId);
        activeCard = rolledBack.card;
        dirty = true;
        for (const notice of rolledBack.notices) notify(notice, 'warning');
      }
    }
    if (newOpId) {
      const newOp = activeCard.opLog.find(op => op.opId === newOpId);
      if (newOp && !newOp.applied) {
        const restored = reapplyOp(activeCard, newOpId);
        activeCard = restored.card;
        dirty = true;
        for (const notice of restored.notices) notify(notice, 'warning');
      }
      if (dirty) await persistActiveCard(activeCard, avatar);
      refreshPrompts();
    } else if (settings.enabled && settings.autoUpdate && !isBrandNewSwipe) {
      if (dirty) await persistActiveCard(activeCard, avatar);
      await parseAndApplyMessage(mesId);
    } else if (dirty) {
      await persistActiveCard(activeCard, avatar);
    }
    syncLastSeen();
    refreshPrompts();
    messageCards.render(mesId);
  });
}

async function onMessageDeleted() {
  await enqueueMutation(async () => {
    const identity = getIdentity();
    if (!identity || identity.avatar !== activeAvatar) { syncLastSeen(); return; }
    const currentUids = new Set((getContext()?.chat || []).map(message => message?.extra?.story_dossier?.uid).filter(Boolean));
    const deleted = lastSeenMsgs.filter(entry => entry.uid && !currentUids.has(entry.uid) && entry.opId);
    let dirty = false;
    for (const entry of deleted) {
      const op = activeCard.opLog.find(item => item.opId === entry.opId);
      if (!op?.applied) continue;
      const result = rollbackOp(activeCard, entry.opId);
      activeCard = result.card;
      dirty = true;
      for (const notice of result.notices) notify(notice, 'warning');
    }
    if (dirty) await persistActiveCard(activeCard, identity.avatar);
    syncLastSeen();
    refreshPrompts();
    messageCards.renderAll();
  });
}

async function syncChat() {
  const context = getContext();
  const identity = resolveCurrentCard(context);
  activeAvatar = identity?.avatar || null;
  activeCard = identity ? (getCardDataForAvatar(context, identity.avatar) || createEmptyCardData()) : createEmptyCardData();
  lastInjected = {};
  lastSeenMsgs = [];
  syncLastSeen();
  manager?.close();
  refreshPrompts();
  messageCards?.renderAll();
  drawer?.update();
}

async function undoOperation(opId, itemId = null) {
  return enqueueMutation(async () => {
    const identity = getIdentity();
    if (!identity || identity.avatar !== activeAvatar) return false;
    const result = rollbackOp(activeCard, opId, { itemId });
    activeCard = result.card;
    await persistActiveCard(activeCard, identity.avatar);
    for (const notice of result.notices) notify(notice, 'warning');
    refreshPrompts();
    messageCards.renderAll();
    drawer.update();
    return result;
  });
}

async function reapplyOperation(opId, itemId = null) {
  return enqueueMutation(async () => {
    const identity = getIdentity();
    if (!identity || identity.avatar !== activeAvatar) return false;
    const result = reapplyOp(activeCard, opId, { itemId });
    activeCard = result.card;
    await persistActiveCard(activeCard, identity.avatar);
    for (const notice of result.notices) notify(notice, 'warning');
    refreshPrompts();
    messageCards.renderAll();
    drawer.update();
    return result;
  });
}

const controller = {
  getSettings: () => settings,
  getIdentity,
  getCard: () => deepClone(activeCard),
  getMessage: mesId => getContext()?.chat?.[mesId] || null,
  getPromptMeta: () => lastPrompt.meta || emptyMeta(),
  getPromptPreview: () => {
    const result = refreshPrompts();
    return { rules: result.rules, state: result.state };
  },
  notify,
  confirm: confirmAction,
  updateSettings(patch) {
    settings = saveSettingsPatch(getContext(), patch);
    refreshPrompts();
    drawer.update();
    if (['hideRawTagsInChat', 'showDeltaPill', 'blurSecrets', 'tagName', 'knownLegacyTags'].some(key => Object.hasOwn(patch, key))) messageCards.renderAll();
    return settings;
  },
  async commitCard(card, message = '') {
    return enqueueMutation(async () => {
      const identity = getIdentity();
      if (!identity || identity.avatar !== activeAvatar) {
        notify('Card changed before the edit could be saved. No data was written.', 'warning');
        return false;
      }
      const saved = await persistActiveCard(card, identity.avatar);
      if (saved && message) notify(message);
      drawer.update();
      messageCards.renderAll();
      return saved;
    });
  },
  undoOp: undoOperation,
  reapplyOp: reapplyOperation,
  async undoLast() {
    const op = [...activeCard.opLog].reverse().find(entry => entry.applied && entry.items.some(item => !item.undone));
    if (!op) { notify('No active NPC update to undo.'); return null; }
    return undoOperation(op.opId);
  },
  async clearCard() {
    const identity = getIdentity();
    if (!identity || identity.avatar !== activeAvatar) return false;
    const count = Object.keys(activeCard.npcs).length;
    if (!await confirmAction(`Clear all ${count} NPC${count === 1 ? '' : 's'} from ${identity.character?.name || 'this card'}? This also clears its undo log.`)) return false;
    const card = deepClone(activeCard);
    card.npcs = {};
    card.opLog = [];
    return controller.commitCard(card, `Cleared ${count} NPCs.`);
  },
  openManager: () => manager.open(),
  openNpc: npcId => manager.open(npcId),
  reparseMessage: mesId => enqueueMutation(() => parseAndApplyMessage(mesId, { force: true })),
  parseLatest() {
    const chat = getContext()?.chat || [];
    let mesId = -1;
    for (let index = chat.length - 1; index >= 0; index--) {
      if (!chat[index]?.is_user && !chat[index]?.is_system) { mesId = index; break; }
    }
    if (mesId < 0) {
      notify('No character reply is available to parse.', 'warning');
      return Promise.resolve(false);
    }
    return enqueueMutation(() => parseAndApplyMessage(mesId, { force: true }));
  },
  testDelta(text) {
    const parsed = parseDelta(text, {
      tagName: settings.tagName,
      fieldSchema: settings.fieldSchema,
      maxFieldChars: settings.maxFieldChars,
    });
    return {
      parsed,
      ...applyDelta(activeCard, parsed, {
        fieldSchema: settings.fieldSchema,
        context: getContext(),
        blockMainCharAndUser: settings.blockMainCharAndUser,
        maxOpLog: settings.maxOpLog,
      }),
    };
  },
  exportSettings: () => makeSettingsExport(getContext()),
  async importSettings(input) {
    if (!await confirmAction('Import these global settings and prompts? Current global settings will be replaced.')) return false;
    settings = loadSettingsImport(getContext(), input);
    lastInjected = {};
    refreshPrompts();
    drawer.update();
    messageCards.renderAll();
    return true;
  },
  exportCard: () => ({ type: 'story-dossier-card', version: 1, cardData: deepClone(activeCard) }),
  async importCard(input) {
    const card = prepareCardImport(input);
    if (!await confirmAction(`Import ${Object.keys(card.npcs).length} NPCs and replace this card’s current NPC bank and undo log?`)) return false;
    card.opLog = card.opLog.slice(-settings.maxOpLog);
    return controller.commitCard(card);
  },
};

function registerEvents(context) {
  const { eventSource, event_types: events } = context;
  if (!eventSource || !events) return;
  const on = (event, handler) => { if (event) eventSource.on(event, handler); };
  on(events.CHAT_CHANGED, syncChat);
  on(events.CHAT_CREATED, syncChat);
  on(events.CHARACTER_DELETED, syncChat);
  on(events.MORE_MESSAGES_LOADED, () => { syncLastSeen(); refreshPrompts(); });
  on(events.MESSAGE_SENT, () => { refreshPrompts(); syncLastSeen(); });
  on(events.GENERATION_STARTED, () => refreshPrompts());
  on(events.MESSAGE_RECEIVED, (mesId, type) => { void onMessageReceived(mesId, type); });
  on(events.CHARACTER_MESSAGE_RENDERED, mesId => messageCards.render(mesId));
  on(events.MESSAGE_SWIPED, mesId => { void onMessageSwiped(mesId); });
  on(events.MESSAGE_DELETED, () => { void onMessageDeleted(); });
  on(events.MESSAGE_EDITED, mesId => messageCards.render(mesId));
  on(events.CHAT_COMPLETION_PROMPT_READY, eventData => stripOutgoingChatPrompt(eventData, settings));
  on(events.GENERATE_AFTER_COMBINE_PROMPTS, eventData => stripOutgoingTextPrompt(eventData, settings));
  on(events.APP_READY, async () => {
    if (!document.querySelector('#story_dossier_settings')) await drawer.mount(getContext());
    await syncChat();
  });
}

async function initialize() {
  if (initialized || globalThis[RUNTIME_KEY]) {
    // Separate installation folders have separate module-level flags. Use a
    // global lock too, otherwise both copies parse and write every reply.
    const roots = [...document.querySelectorAll('#story_dossier_settings')];
    for (const duplicate of roots.slice(1)) duplicate.remove();
    return;
  }
  const context = getContext();
  if (!context) {
    console.warn('[Story Dossier] SillyTavern.getContext() is not available yet.');
    return;
  }
  initialized = true;
  globalThis[RUNTIME_KEY] = true;
  try {
    // ST 1.19.1 exports these from script.js but does not expose them on getContext().
    // Keep values dynamic; never substitute their numeric enum representations.
    platformFallbacks = await import('../../../../script.js');
  } catch (error) {
    console.warn('[Story Dossier] Could not load ST compatibility exports:', error);
  }
  settings = initializeStorage(getContext());
  drawer = new DrawerUI(controller);
  manager = new ManagerModal(controller);
  messageCards = new MessageCardRenderer(controller);
  registerEvents(context);
  try {
    await drawer.mount(context);
  } catch (error) {
    console.error('[Story Dossier] Failed to load settings UI:', error);
  }
  await syncChat();
  console.info('[Story Dossier] NPC Bank initialized.', { prompts: PROMPT_KEYS, legacyTags: settings.knownLegacyTags });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true });
else void initialize();

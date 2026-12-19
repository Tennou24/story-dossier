import { containsDelta } from '../deltaParser.js';
import { escapeHtml, escapeRegex, getMessageElement, uniqueStrings } from '../utils.js';

function shortValue(value) {
  if (value === undefined) return '∅';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 260 ? `${text.slice(0, 257)}…` : text;
}

function deltaRanges(text, tags) {
  const ranges = [];
  let masked = text;
  for (const tag of tags) {
    const escaped = escapeRegex(tag);
    const complete = new RegExp(`(?:\`\`\`(?:xml)?\\s*)?<\\s*${escaped}\\s*>[\\s\\S]*?<\\s*\\/\\s*${escaped}\\s*>(?:\\s*\`\`\`)?`, 'gi');
    for (const match of masked.matchAll(complete)) {
      ranges.push([match.index, match.index + match[0].length]);
    }
    masked = masked.replace(complete, match => ' '.repeat(match.length));
  }
  for (const tag of tags) {
    const escaped = escapeRegex(tag);
    const unclosed = new RegExp(`(?:\`\`\`(?:xml)?\\s*)?<\\s*${escaped}\\s*>[\\s\\S]*$`, 'i');
    const match = unclosed.exec(masked);
    if (match) ranges.push([match.index, match.index + match[0].length]);
  }
  return ranges.sort((a, b) => b[0] - a[0]);
}

function deleteTextRanges(root, ranges) {
  if (!ranges.length) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let combined = '';
  while (walker.nextNode()) {
    const node = walker.currentNode;
    nodes.push({ node, start: combined.length, end: combined.length + node.nodeValue.length });
    combined += node.nodeValue;
  }
  const locate = offset => {
    const entry = nodes.find(item => offset >= item.start && offset <= item.end);
    if (!entry) return null;
    return { node: entry.node, offset: Math.min(offset - entry.start, entry.node.nodeValue.length) };
  };
  for (const [start, end] of ranges) {
    const from = locate(start);
    const to = locate(end);
    if (!from || !to) continue;
    try {
      const range = document.createRange();
      range.setStart(from.node, from.offset);
      range.setEnd(to.node, to.offset);
      range.deleteContents();
    } catch { /* A virtualization re-render can invalidate the nodes mid-update. */ }
  }
}

export class MessageCardRenderer {
  constructor(controller) {
    this.controller = controller;
  }

  hideRawDeltas(root, tags) {
    if (!root) return;
    // Work across text nodes and <br> boundaries. This handles both encoded tags
    // and unclosed EOF deltas without replacing ST's sanitized message HTML.
    deleteTextRanges(root, deltaRanges(root.textContent || '', tags));
    let removedRawElement = false;
    for (const tag of tags) {
      try {
        root.querySelectorAll(tag).forEach(node => { removedRawElement = true; node.remove(); });
      } catch { /* invalid selectors already filtered by settings */ }
    }
    // If a browser mounted raw XML elements, remove their now-empty fences too.
    if (removedRawElement) {
      const emptyFences = [...(root.textContent || '').matchAll(/```(?:xml)?\s*```/gi)]
        .map(match => [match.index, match.index + match[0].length])
        .sort((a, b) => b[0] - a[0]);
      deleteTextRanges(root, emptyFences);
    }
  }

  currentOp(message, card) {
    const metadata = message?.extra?.story_dossier;
    const swipeId = Number(message?.swipe_id ?? 0);
    const opId = metadata?.swipes?.[swipeId];
    return opId ? card.opLog.find(op => op.opId === opId) : null;
  }

  render(mesId) {
    const element = getMessageElement(mesId);
    if (!element) return; // TauriTavern may virtualize this message out of the DOM.
    const message = this.controller.getMessage(mesId);
    if (!message) return;
    const settings = this.controller.getSettings();
    const tags = uniqueStrings([...(settings.knownLegacyTags || []), settings.tagName]);
    const textRoot = element.querySelector('.mes_text');
    if (settings.hideRawTagsInChat && textRoot) this.hideRawDeltas(textRoot, tags);

    let pill = element.querySelector(':scope > .sd-delta-pill, .mes_block > .sd-delta-pill, .mes_text + .sd-delta-pill');
    const hasDelta = containsDelta(message.mes, [settings.tagName]) || Boolean(message.extra?.story_dossier);
    if (!settings.showDeltaPill || message.is_user || message.is_system || !hasDelta) {
      pill?.remove();
      return;
    }
    if (!pill) {
      pill = document.createElement('div');
      pill.className = 'sd-delta-pill';
      pill.dataset.sdMesid = String(mesId);
      (textRoot?.parentElement || element).append(pill);
      pill.addEventListener('click', event => this.onClick(event, pill));
    }
    const card = this.controller.getCard();
    const op = this.currentOp(message, card);
    const expanded = pill.querySelector('.sd-delta-details')?.hidden === false;
    let summary = op?.summary;
    if (!summary) summary = containsDelta(message.mes, [settings.tagName])
      ? (settings.autoUpdate ? 'NPCs: delta found — expand to re-parse' : 'NPCs: delta not auto-applied')
      : 'NPCs: no active delta for this swipe';
    if (op && !summary.startsWith('NPCs:')) summary = `NPCs: ${summary}`;
    pill.innerHTML = `<button type="button" class="sd-delta-toggle" data-pill-action="toggle" aria-expanded="${expanded}">${escapeHtml(summary)} ${expanded ? '▴' : '▾'}</button>
      <div class="sd-delta-details" ${expanded ? '' : 'hidden'}>${this.detailsTemplate(op)}</div>`;
  }

  detailsTemplate(op) {
    if (!op) return '<div class="sd-muted">No parsed operation is attached to this swipe yet.</div><div class="sd-delta-buttons"><button type="button" class="sd-small" data-pill-action="reparse">Re-parse message</button></div>';
    const items = op.items.map(item => {
      const action = item.type === 'NEW'
        ? `<code>NEW</code> ${escapeHtml(item.npcName)}`
        : `<code>${escapeHtml(item.type)}</code> ${escapeHtml(item.npcName)} · ${escapeHtml(item.key || '')}<br><span class="sd-muted">${escapeHtml(shortValue(item.before))} → ${escapeHtml(shortValue(item.after))}</span>`;
      return `<div class="sd-delta-item" data-item-id="${escapeHtml(item.id)}">${action}<div class="sd-delta-buttons"><button type="button" class="sd-small" data-pill-action="${item.undone ? 'reapply-item' : 'undo-item'}">${item.undone ? 'Re-apply' : 'Undo'}</button></div></div>`;
    }).join('');
    const notices = (op.notices || []).map(notice => `<div class="sd-delta-item sd-warning-text"><code>SKIP</code> ${escapeHtml(notice.message || notice)}${notice.npcId ? ` <button type="button" class="sd-small" data-pill-action="open-npc" data-npc-id="${escapeHtml(notice.npcId)}">Open NPC</button>` : ''}</div>`).join('');
    return `${items}${notices}${!items && !notices ? '<div class="sd-muted">No field mutations.</div>' : ''}<div class="sd-delta-buttons">${op.items.some(item => !item.undone) ? '<button type="button" class="sd-small" data-pill-action="undo-all">Undo All</button>' : ''}<button type="button" class="sd-small" data-pill-action="reparse">Re-parse message</button></div>`;
  }

  async onClick(event, pill) {
    const button = event.target.closest('[data-pill-action]');
    if (!button) return;
    const action = button.dataset.pillAction;
    if (action === 'toggle') {
      const details = pill.querySelector('.sd-delta-details');
      details.hidden = !details.hidden;
      button.setAttribute('aria-expanded', String(!details.hidden));
      button.textContent = `${button.textContent.replace(/[▴▾]\s*$/, '').trim()} ${details.hidden ? '▾' : '▴'}`;
      return;
    }
    const mesId = pill.dataset.sdMesid;
    const message = this.controller.getMessage(mesId);
    const op = this.currentOp(message, this.controller.getCard());
    if (action === 'reparse') await this.controller.reparseMessage(mesId);
    if (!op) { this.render(mesId); return; }
    if (action === 'undo-all') await this.controller.undoOp(op.opId);
    if (action === 'undo-item' || action === 'reapply-item') {
      const itemId = button.closest('[data-item-id]').dataset.itemId;
      if (action === 'undo-item') await this.controller.undoOp(op.opId, itemId);
      else await this.controller.reapplyOp(op.opId, itemId);
    }
    if (action === 'open-npc') this.controller.openNpc(button.dataset.npcId);
    this.render(mesId);
  }

  renderAll() {
    for (const element of document.querySelectorAll('[mesid]')) this.render(element.getAttribute('mesid'));
  }
}

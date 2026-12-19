import { getNpcFieldValue, makeManualNpc, mergeNpcs, setNpcFieldValue } from '../npcBank.js';
import { estimateTokens, copyText, deepClone, downloadJson, escapeHtml, formatTimestamp, normalizeName, readJsonFile, uniqueStrings } from '../utils.js';
import { PromptEditor } from './promptEditor.js';
import { SchemaEditor } from './schemaEditor.js';

const TABS = [
  ['bank', 'NPC Bank'],
  ['fields', 'Fields'],
  ['prompts', 'Prompts'],
  ['preview', 'Preview & Undo'],
];

export class ManagerModal {
  constructor(controller) {
    this.controller = controller;
    this.dialog = null;
    this.activeTab = 'bank';
    this.search = '';
    this.editingId = null;
    this.editDraft = null;
    this.editorIsNew = false;
    this.schemaEditor = new SchemaEditor(controller);
    this.promptEditor = new PromptEditor(controller);
  }

  open(npcId = null) {
    if (!this.controller.getIdentity()) {
      this.controller.notify('Select a single character card to use the NPC Bank.', 'warning');
      return;
    }
    if (this.dialog) {
      if (npcId) this.startEdit(npcId);
      this.renderPanel();
      if (!this.dialog.open) this.dialog.showModal();
      return;
    }
    const dialog = document.createElement('dialog');
    dialog.className = 'sd-dialog';
    dialog.id = 'sd_npc_manager';
    dialog.innerHTML = `<div class="sd-dialog-shell">
      <header class="sd-dialog-header"><h2>Story Dossier — NPC Manager</h2><span class="sd-spacer"></span><button type="button" class="sd-icon-button" data-manager-action="close" aria-label="Close">✕</button></header>
      <nav class="sd-tabs">${TABS.map(([id, label]) => `<button type="button" class="sd-tab ${id === this.activeTab ? 'sd-active' : ''}" data-manager-action="tab" data-tab="${id}">${label}</button>`).join('')}</nav>
      <main class="sd-dialog-body" id="sd_manager_body"></main>
    </div>`;
    document.body.append(dialog);
    this.dialog = dialog;
    dialog.addEventListener('click', event => {
      if (event.target === dialog) dialog.close();
      else this.onClick(event);
    });
    dialog.addEventListener('input', event => this.onInput(event));
    dialog.addEventListener('change', event => this.onInput(event));
    dialog.addEventListener('cancel', event => { event.preventDefault(); dialog.close(); });
    dialog.addEventListener('close', () => {
      if (this.dialog === dialog) this.dialog = null;
      dialog.remove();
    }, { once: true });
    if (npcId) this.startEdit(npcId);
    this.renderPanel();
    dialog.showModal();
  }

  close() {
    if (this.dialog?.open) this.dialog.close();
    else this.dialog?.remove();
    this.dialog = null;
    this.editDraft = null;
    this.editingId = null;
  }

  renderPanel() {
    if (!this.dialog) return;
    for (const tab of this.dialog.querySelectorAll('[data-tab]')) tab.classList.toggle('sd-active', tab.dataset.tab === this.activeTab);
    const body = this.dialog.querySelector('#sd_manager_body');
    if (!body) return;
    if (this.activeTab === 'bank') body.innerHTML = this.editDraft ? this.editorTemplate() : this.bankTemplate();
    else if (this.activeTab === 'preview') body.innerHTML = this.previewTemplate();
    else {
      body.innerHTML = '<div class="sd-tab-panel"></div>';
      const panel = body.firstElementChild;
      if (this.activeTab === 'fields') this.schemaEditor.mount(panel);
      else this.promptEditor.mount(panel);
    }
  }

  bankTemplate() {
    const card = this.controller.getCard();
    const meta = this.controller.getPromptMeta();
    const needle = normalizeName(this.search);
    const npcs = Object.values(card.npcs).filter(npc => {
      if (!needle) return true;
      return normalizeName([npc.name, ...(npc.aliases || []), npc.fields?.role || ''].join(' ')).includes(needle);
    }).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return `<div class="sd-stack">
      <div class="sd-row">
        <input class="sd-search" id="sd_npc_search" type="search" placeholder="Search names, aliases, roles…" value="${escapeHtml(this.search)}">
        <span class="sd-muted">${npcs.length} / ${Object.keys(card.npcs).length} NPCs</span>
        <button type="button" class="sd-primary" data-manager-action="new">+ New NPC</button>
      </div>
      <div class="sd-npc-list">${npcs.length ? npcs.map(npc => this.npcRowTemplate(npc, meta)).join('') : '<div class="sd-empty">No NPCs found. Create one manually or introduce one in chat.</div>'}</div>
      ${this.ignoredTemplate(card)}
    </div>`;
  }

  npcRowTemplate(npc, meta) {
    const injected = meta.injectedIds.includes(npc.id);
    const overLimit = meta.overLimitIds.includes(npc.id);
    const match = meta.matches[npc.id];
    const status = npc.disabled ? 'Disabled' : injected ? 'Injected' : overLimit ? 'Over limit' : match ? match.label : npc.pinned ? 'Pinned — always injected' : 'Not matched in the scan window';
    const badges = [
      npc.pinned ? '<span class="sd-badge sd-pinned">PINNED</span>' : '',
      injected ? '<span class="sd-badge sd-injected">INJECTED</span>' : '',
      npc.disabled ? '<span class="sd-badge sd-disabled">DISABLED</span>' : '',
    ].join('');
    const demographics = [npc.age, npc.gender].filter(Boolean).join(' / ');
    return `<article class="sd-npc-row" data-npc-id="${escapeHtml(npc.id)}">
      <div class="sd-npc-main"><span class="sd-npc-name">${escapeHtml(npc.name)}</span>${demographics ? `<span class="sd-muted">${escapeHtml(demographics)}</span>` : ''}${badges}<button type="button" class="sd-badge" data-manager-action="status" data-status="${escapeHtml(status)}" title="${escapeHtml(status)}">Status</button></div>
      <div class="sd-npc-preview">${escapeHtml(npc.fields?.role || 'No role recorded')}</div>
      <div class="sd-button-row">
        <button type="button" class="sd-small" data-manager-action="pin">${npc.pinned ? 'Unpin' : 'Pin'}</button>
        <button type="button" class="sd-small" data-manager-action="edit">Edit</button>
        <button type="button" class="sd-small sd-danger" data-manager-action="delete">Delete</button>
        <label class="sd-muted" title="Prevent automatic re-creation"><input type="checkbox" data-ignore-check> Also ignore name</label>
      </div>
    </article>`;
  }

  ignoredTemplate(card) {
    return `<details class="sd-section"><summary>Ignored Names (${card.ignoredNames.length})</summary>
      <div class="sd-chips">${card.ignoredNames.map(name => `<span class="sd-chip"><span>${escapeHtml(name)}</span><button type="button" data-manager-action="remove-ignored" data-name="${escapeHtml(name)}" aria-label="Remove ignored name">×</button></span>`).join('')}</div>
      <div class="sd-row"><input id="sd_add_ignored" placeholder="Name to block from auto-creation"><button type="button" class="sd-small" data-manager-action="add-ignored">Ignore Name</button></div>
    </details>`;
  }

  startEdit(npcId) {
    const npc = this.controller.getCard().npcs[npcId];
    if (!npc) return;
    this.activeTab = 'bank';
    this.editingId = npcId;
    this.editDraft = deepClone(npc);
    this.editorIsNew = false;
  }

  editorTemplate() {
    const npc = this.editDraft;
    const card = this.controller.getCard();
    const schema = this.controller.getSettings().fieldSchema;
    const enabledKeys = new Set(schema.filter(field => field.enabled).map(field => field.key));
    const archivedKeys = Object.keys(npc.fields || {}).filter(key => !enabledKeys.has(key));
    const otherNpcs = Object.values(card.npcs).filter(other => other.id !== npc.id);
    return `<div class="sd-stack" data-npc-id="${escapeHtml(npc.id)}">
      <div class="sd-row"><button type="button" data-manager-action="back">← NPC Bank</button><strong>${this.editorIsNew ? 'New NPC' : 'Edit Dossier'}</strong><span class="sd-spacer"></span><button type="button" class="sd-primary" data-manager-action="save">Save Dossier</button></div>
      <label class="sd-field">Name <input data-edit-prop="name" value="${escapeHtml(npc.name)}" required></label>
      <label class="sd-field">Aliases (comma-separated) <input data-edit-prop="aliases" value="${escapeHtml((npc.aliases || []).join(', '))}"></label>
      <div class="sd-schema-controls"><label><input type="checkbox" data-edit-prop="pinned" ${npc.pinned ? 'checked' : ''}> Always inject (pinned)</label><label><input type="checkbox" data-edit-prop="disabled" ${npc.disabled ? 'checked' : ''}> Disabled / archived</label></div>
      ${schema.filter(field => field.enabled).map(field => this.fieldEditorTemplate(field, npc)).join('')}
      <details class="sd-section" ${archivedKeys.length ? '' : 'open'}><summary>Archived / Unmapped Fields (${archivedKeys.length})</summary>
        ${archivedKeys.length ? archivedKeys.map(key => `<div class="sd-field" data-archived-row="${escapeHtml(key)}"><div class="sd-field-head"><label>${escapeHtml(key)}</label><button type="button" class="sd-small sd-danger" data-manager-action="delete-archived" data-key="${escapeHtml(key)}">Delete Value</button></div><textarea rows="2" data-archived-key="${escapeHtml(key)}" data-was-list="${Array.isArray(npc.fields[key])}">${escapeHtml(Array.isArray(npc.fields[key]) ? npc.fields[key].join('\n') : npc.fields[key])}</textarea></div>`).join('') : '<small class="sd-muted">No archived values on this NPC.</small>'}
      </details>
      ${!this.editorIsNew && otherNpcs.length ? `<div class="sd-section"><strong>Merge (“Same person as…”)</strong><div class="sd-row"><select id="sd_merge_target">${otherNpcs.map(other => `<option value="${escapeHtml(other.id)}">${escapeHtml(other.name)}</option>`).join('')}</select><button type="button" data-manager-action="merge">Merge Into Selected</button></div><small class="sd-muted">The selected NPC is kept. This NPC’s aliases and non-conflicting values are merged into it.</small></div>` : ''}
      ${this.ignoredTemplate(card)}
      <div class="sd-button-row"><button type="button" class="sd-primary" data-manager-action="save">Save Dossier</button><button type="button" data-manager-action="back">Cancel</button></div>
    </div>`;
  }

  fieldEditorTemplate(field, npc) {
    const locked = !field.mutable || (npc.lockedOverride || []).includes(field.key);
    const value = getNpcFieldValue(npc, field) ?? (field.type === 'list' ? [] : '');
    const blurred = field.blur && this.controller.getSettings().blurSecrets;
    const control = field.type === 'list'
      ? `<div class="sd-chips">${(Array.isArray(value) ? value : [value]).filter(Boolean).map((item, index) => `<span class="sd-chip"><span>${escapeHtml(item)}</span><button type="button" data-manager-action="remove-list-item" data-key="${escapeHtml(field.key)}" data-index="${index}" aria-label="Remove item">×</button></span>`).join('')}</div><div class="sd-row"><input data-new-list-item="${escapeHtml(field.key)}" placeholder="Add list item"><button type="button" class="sd-small" data-manager-action="add-list-item" data-key="${escapeHtml(field.key)}">Add</button></div>`
      : `<textarea rows="2" data-edit-field="${escapeHtml(field.key)}">${escapeHtml(value)}</textarea>`;
    return `<section class="sd-section ${blurred ? 'sd-secret' : ''}" data-field-section="${escapeHtml(field.key)}">
      <div class="sd-field-head"><label>${escapeHtml(field.label)} <code>${escapeHtml(field.key)}</code></label><span class="sd-badge ${locked ? '' : 'sd-injected'}">${locked ? 'AI IMMUTABLE' : 'AI MUTABLE'}</span>${blurred ? `<button type="button" class="sd-small sd-secret-toggle" data-manager-action="toggle-secret">Reveal</button>` : ''}</div>
      <div class="${blurred ? 'sd-secret-value' : ''}">${control}</div>
      <div class="sd-schema-controls"><label><input type="checkbox" data-lock-key="${escapeHtml(field.key)}" ${locked ? 'checked' : ''} ${!field.mutable ? 'disabled' : ''}> Lock for this NPC</label><small class="sd-muted">${escapeHtml(field.hint)}</small></div>
    </section>`;
  }

  previewTemplate() {
    const card = this.controller.getCard();
    const prompts = this.controller.getPromptPreview();
    return `<div class="sd-stack">
      <section><div class="sd-field-head"><strong>sd_npc_rules</strong><span class="sd-muted">Cached rules · ≈${estimateTokens(prompts.rules)} tokens</span><span class="sd-spacer"></span><button type="button" class="sd-small" data-manager-action="copy" data-copy-target="rules">Copy</button></div><pre class="sd-preview">${escapeHtml(prompts.rules || '(empty)')}</pre></section>
      <section><div class="sd-field-head"><strong>sd_npc_state</strong><span class="sd-muted">IN_CHAT depth ${this.controller.getSettings().stateDepth} · ≈${estimateTokens(prompts.state)} tokens</span><span class="sd-spacer"></span><button type="button" class="sd-small" data-manager-action="copy" data-copy-target="state">Copy</button></div><pre class="sd-preview">${escapeHtml(prompts.state || '(empty)')}</pre></section>
      <hr class="sd-hr">
      <section><strong>Test Delta Sandbox</strong><p><small class="sd-muted">Dry run only. Parses and applies to a clone; no card data or chat metadata is saved.</small></p><textarea id="sd_delta_sandbox" class="sd-mono" rows="8" placeholder="&lt;${escapeHtml(this.controller.getSettings().tagName)}&gt;&#10;UPD | Exact Name&#10;  REM secrets: 1&#10;&lt;/${escapeHtml(this.controller.getSettings().tagName)}&gt;"></textarea><div class="sd-button-row"><button type="button" class="sd-primary" data-manager-action="test-delta">Dry Run</button></div><pre id="sd_sandbox_result" class="sd-preview sd-sandbox-result">No test run yet.</pre></section>
      <hr class="sd-hr">
      <section><strong>Undo Log (${card.opLog.length})</strong>${[...card.opLog].reverse().map(op => `<div class="sd-log ${op.applied ? '' : 'sd-reverted'}" data-op-id="${escapeHtml(op.opId)}"><div>${escapeHtml(op.summary)}</div><small class="sd-muted">${escapeHtml(formatTimestamp(op.ts))} · ${op.applied ? 'ACTIVE' : 'REVERTED'} · ${escapeHtml(op.opId)}</small><div class="sd-button-row"><button type="button" class="sd-small" data-manager-action="${op.applied ? 'undo-op' : 'reapply-op'}" ${op.items.length ? '' : 'disabled'}>${op.applied ? 'Undo' : 'Re-apply'}</button></div></div>`).join('') || '<div class="sd-empty">No delta operations logged yet.</div>'}</section>
      <hr class="sd-hr">
      <section><strong>Card Backups</strong><div class="sd-button-row"><button type="button" data-manager-action="export-card">Export Card NPCs JSON</button><button type="button" data-manager-action="import-card">Import Card NPCs JSON</button><button type="button" class="sd-danger" data-manager-action="clear-card">Clear Card NPCs</button><input class="sd-file-input" type="file" accept=".json,application/json" data-card-file></div></section>
    </div>`;
  }

  rowNpcId(event) {
    return event.target.closest('[data-npc-id]')?.dataset.npcId || this.editingId;
  }

  async onClick(event) {
    const managerButton = event.target.closest('[data-manager-action]');
    if (!managerButton) return;
    const action = managerButton.dataset.managerAction;
    if (action === 'close') { this.dialog.close(); return; }
    if (action === 'tab') {
      this.activeTab = managerButton.dataset.tab;
      this.editDraft = null;
      this.editingId = null;
      this.renderPanel();
      return;
    }
    if (action === 'status') { this.controller.notify(managerButton.dataset.status); return; }
    if (action === 'back') { this.editDraft = null; this.editingId = null; this.renderPanel(); return; }
    if (action === 'new') {
      const created = makeManualNpc(this.controller.getCard());
      this.editDraft = created.npc;
      this.editingId = created.npc.id;
      this.editorIsNew = true;
      this.renderPanel();
      return;
    }
    const npcId = this.rowNpcId(event);
    if (action === 'edit') { this.startEdit(npcId); this.renderPanel(); return; }
    if (action === 'pin') {
      const card = this.controller.getCard();
      card.npcs[npcId].pinned = !card.npcs[npcId].pinned;
      card.npcs[npcId].updatedAt = Date.now();
      await this.controller.commitCard(card);
      this.renderPanel();
      return;
    }
    if (action === 'delete') {
      const card = this.controller.getCard();
      const npc = card.npcs[npcId];
      if (!npc || !await this.controller.confirm(`Delete ${npc.name} from this card? This cannot be undone.`)) return;
      const ignore = event.target.closest('[data-npc-id]').querySelector('[data-ignore-check]')?.checked;
      delete card.npcs[npcId];
      if (ignore) card.ignoredNames = uniqueStrings([...card.ignoredNames, npc.name]);
      await this.controller.commitCard(card, `Deleted ${npc.name}.`);
      this.renderPanel();
      return;
    }
    if (action === 'save') { await this.saveDraft(); return; }
    if (action === 'toggle-secret') {
      const section = managerButton.closest('[data-field-section]');
      const revealed = section.classList.toggle('sd-revealed');
      managerButton.textContent = revealed ? 'Hide' : 'Reveal';
      return;
    }
    if (action === 'add-list-item') {
      const key = managerButton.dataset.key;
      const input = this.dialog.querySelector(`[data-new-list-item="${key}"]`);
      if (!input.value.trim()) return;
      const current = this.editDraft.fields[key];
      this.editDraft.fields[key] = [...(Array.isArray(current) ? current : current ? [current] : []), input.value.trim()];
      this.renderPanel();
      return;
    }
    if (action === 'remove-list-item') {
      const key = managerButton.dataset.key;
      const list = Array.isArray(this.editDraft.fields[key]) ? [...this.editDraft.fields[key]] : [];
      list.splice(Number(managerButton.dataset.index), 1);
      this.editDraft.fields[key] = list;
      this.renderPanel();
      return;
    }
    if (action === 'delete-archived') {
      if (!await this.controller.confirm(`Delete the saved value “${managerButton.dataset.key}” from this NPC?`)) return;
      delete this.editDraft.fields[managerButton.dataset.key];
      this.renderPanel();
      return;
    }
    if (action === 'merge') {
      const targetId = this.dialog.querySelector('#sd_merge_target')?.value;
      if (!targetId || !await this.controller.confirm(`Merge ${this.editDraft.name} into the selected NPC?`)) return;
      try {
        const card = mergeNpcs(this.controller.getCard(), this.editingId, targetId);
        await this.controller.commitCard(card, 'NPCs merged.');
        this.startEdit(targetId);
        this.renderPanel();
      } catch (error) { this.controller.notify(error.message, 'warning'); }
      return;
    }
    if (action === 'add-ignored') {
      const input = this.dialog.querySelector('#sd_add_ignored');
      if (!input?.value.trim()) return;
      const card = this.controller.getCard();
      card.ignoredNames = uniqueStrings([...card.ignoredNames, input.value.trim()]);
      await this.controller.commitCard(card);
      this.renderPanel();
      return;
    }
    if (action === 'remove-ignored') {
      const card = this.controller.getCard();
      card.ignoredNames = card.ignoredNames.filter(name => name !== managerButton.dataset.name);
      await this.controller.commitCard(card);
      this.renderPanel();
      return;
    }
    if (action === 'copy') {
      const prompts = this.controller.getPromptPreview();
      await copyText(prompts[managerButton.dataset.copyTarget]);
      this.controller.notify('Prompt copied.');
      return;
    }
    if (action === 'test-delta') { this.testDelta(); return; }
    if (action === 'undo-op' || action === 'reapply-op') {
      const opId = managerButton.closest('[data-op-id]').dataset.opId;
      if (action === 'undo-op') await this.controller.undoOp(opId);
      else await this.controller.reapplyOp(opId);
      this.renderPanel();
      return;
    }
    if (action === 'export-card') { downloadJson('story-dossier-card-npcs.json', this.controller.exportCard()); return; }
    if (action === 'import-card') { this.dialog.querySelector('[data-card-file]').click(); return; }
    if (action === 'clear-card') { if (await this.controller.clearCard()) this.renderPanel(); }
  }

  async saveDraft() {
    if (!this.editDraft?.name.trim()) { this.controller.notify('NPC name is required.', 'warning'); return; }
    const card = this.controller.getCard();
    const duplicate = Object.values(card.npcs).find(npc => npc.id !== this.editingId && normalizeName(npc.name) === normalizeName(this.editDraft.name));
    if (duplicate) { this.controller.notify(`Another NPC already uses the name ${duplicate.name}.`, 'warning'); return; }
    this.editDraft.name = this.editDraft.name.trim();
    this.editDraft.updatedAt = Date.now();
    card.npcs[this.editingId] = deepClone(this.editDraft);
    await this.controller.commitCard(card, `Saved ${this.editDraft.name}.`);
    this.editorIsNew = false;
    this.editDraft = null;
    this.editingId = null;
    this.renderPanel();
  }

  testDelta() {
    const text = this.dialog.querySelector('#sd_delta_sandbox')?.value || '';
    const output = this.dialog.querySelector('#sd_sandbox_result');
    try {
      const result = this.controller.testDelta(text);
      const details = {
        dryRun: true,
        truncated: result.parsed.truncated,
        parsedOperations: result.parsed.operations,
        summary: result.op.summary,
        appliedItems: result.op.items,
        skippedAndNotices: result.op.notices,
        resultingNpcs: result.card.npcs,
      };
      output.textContent = JSON.stringify(details, null, 2);
    } catch (error) { output.textContent = `Dry run failed: ${error.message}`; }
  }

  async onInput(event) {
    const file = event.target.closest('[data-card-file]');
    if (file && event.type === 'change') {
      const selected = file.files?.[0];
      if (!selected) return;
      try {
        await this.controller.importCard(await readJsonFile(selected));
        this.renderPanel();
        this.controller.notify('Card NPC data imported.');
      } catch (error) { this.controller.notify(`Import failed: ${error.message}`, 'warning'); }
      finally { file.value = ''; }
      return;
    }
    const search = event.target.closest('#sd_npc_search');
    if (search && event.type === 'input') {
      this.search = search.value;
      this.renderPanel();
      const replacement = this.dialog.querySelector('#sd_npc_search');
      replacement.focus();
      replacement.setSelectionRange(this.search.length, this.search.length);
      return;
    }
    if (!this.editDraft) return;
    const prop = event.target.closest('[data-edit-prop]');
    const field = event.target.closest('[data-edit-field]');
    const archived = event.target.closest('[data-archived-key]');
    const lock = event.target.closest('[data-lock-key]');
    const target = prop || field || archived || lock;
    if (!target) return;
    const immediate = target.type === 'checkbox';
    if (event.type === 'input' && immediate) return;
    if (event.type === 'change' && !immediate) return;
    if (prop) {
      const key = prop.dataset.editProp;
      if (key === 'aliases') this.editDraft.aliases = uniqueStrings(prop.value.split(','));
      else this.editDraft[key] = prop.type === 'checkbox' ? prop.checked : prop.value;
    } else if (field) {
      const definition = this.controller.getSettings().fieldSchema.find(item => item.key === field.dataset.editField);
      if (definition) setNpcFieldValue(this.editDraft, definition, field.value);
      else this.editDraft.fields[field.dataset.editField] = field.value;
    } else if (archived) {
      this.editDraft.fields[archived.dataset.archivedKey] = archived.dataset.wasList === 'true'
        ? archived.value.split('\n').map(item => item.trim()).filter(Boolean)
        : archived.value;
    } else if (lock) {
      const key = lock.dataset.lockKey;
      const locks = new Set(this.editDraft.lockedOverride || []);
      if (lock.checked) locks.add(key); else locks.delete(key);
      this.editDraft.lockedOverride = [...locks];
      const section = lock.closest('[data-field-section]');
      const badge = section.querySelector('.sd-field-head .sd-badge');
      badge.textContent = lock.checked ? 'AI IMMUTABLE' : 'AI MUTABLE';
      badge.classList.toggle('sd-injected', !lock.checked);
    }
  }
}

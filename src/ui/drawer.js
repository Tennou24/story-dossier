import { EXTENSION_NAME } from '../constants.js';

export class DrawerUI {
  constructor(controller) {
    this.controller = controller;
    this.root = null;
  }

  attach(root) {
    if (!root) return false;
    // Two installed copies may finish their async template loads together.
    // Keep one bound drawer instead of leaving a second "Loading…" panel.
    for (const candidate of document.querySelectorAll('#story_dossier_settings')) {
      if (candidate !== root) candidate.remove();
    }
    this.root = root;
    this.bind();
    this.update();
    return true;
  }

  async mount(context) {
    const existing = document.querySelector('#story_dossier_settings');
    if (existing) return this.attach(existing);
    const parent = document.querySelector('#extensions_settings') || document.querySelector('#extensions_settings2');
    if (!parent) return false;
    let html;
    if (typeof context?.renderExtensionTemplateAsync === 'function') {
      html = await context.renderExtensionTemplateAsync(EXTENSION_NAME, 'settings');
    } else {
      const response = await fetch(new URL('../../settings.html', import.meta.url));
      if (!response.ok) throw new Error(`Could not load settings template (${response.status})`);
      html = await response.text();
    }
    // Re-check after awaiting: another copy may have mounted while fetching.
    const raced = document.querySelector('#story_dossier_settings');
    if (raced) return this.attach(raced);
    const template = document.createElement('template');
    template.innerHTML = html.trim();
    parent.append(template.content.cloneNode(true));
    return this.attach(document.querySelector('#story_dossier_settings'));
  }

  bind() {
    if (!this.root || this.root.dataset.sdBound === 'true') return;
    this.root.dataset.sdBound = 'true';
    const settingInputs = {
      sd_enabled: 'enabled',
      sd_auto_update: 'autoUpdate',
      sd_scan_window: 'npcScanWindow',
      sd_inject_limit: 'npcInjectLimit',
      sd_state_depth: 'stateDepth',
      sd_blur_secrets: 'blurSecrets',
    };
    for (const [id, key] of Object.entries(settingInputs)) {
      this.root.querySelector(`#${id}`)?.addEventListener('change', event => {
        const value = event.target.type === 'checkbox' ? event.target.checked : Number(event.target.value);
        this.controller.updateSettings({ [key]: value });
        this.update();
      });
    }
    this.root.querySelector('#sd_open_manager')?.addEventListener('click', () => this.controller.openManager());
    this.root.querySelector('#sd_parse_latest')?.addEventListener('click', () => this.controller.parseLatest());
    this.root.querySelector('#sd_undo_last')?.addEventListener('click', () => this.controller.undoLast());
    this.root.querySelector('#sd_clear_card')?.addEventListener('click', () => this.controller.clearCard());
  }

  update() {
    if (!this.root) return;
    const settings = this.controller.getSettings();
    const values = {
      sd_enabled: settings.enabled,
      sd_auto_update: settings.autoUpdate,
      sd_scan_window: settings.npcScanWindow,
      sd_inject_limit: settings.npcInjectLimit,
      sd_state_depth: settings.stateDepth,
      sd_blur_secrets: settings.blurSecrets,
    };
    for (const [id, value] of Object.entries(values)) {
      const input = this.root.querySelector(`#${id}`);
      if (!input || document.activeElement === input) continue;
      if (input.type === 'checkbox') input.checked = value;
      else input.value = value;
    }
    const identity = this.controller.getIdentity();
    const card = this.controller.getCard();
    const meta = this.controller.getPromptMeta();
    const status = this.root.querySelector('#sd_status');
    if (!settings.enabled) status.textContent = 'NPC Dossier is disabled.';
    else if (!identity) status.textContent = 'Disabled in group chats / no character selected.';
    else status.textContent = `${identity.character?.name || 'Active card'} · ${Object.keys(card.npcs).length} NPCs · ${meta.injectedIds.length} injected`;
    status.classList.toggle('sd-warning-text', !identity || !settings.enabled);
    for (const id of ['#sd_open_manager', '#sd_parse_latest', '#sd_undo_last', '#sd_clear_card']) {
      const button = this.root.querySelector(id);
      if (button) button.disabled = !identity;
    }
    const undo = this.root.querySelector('#sd_undo_last');
    if (undo) undo.disabled = !identity || !card.opLog.some(op => op.applied && op.items.some(item => !item.undone));
  }
}

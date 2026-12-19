import { DEFAULT_NPC_RULES_PROMPT } from '../constants.js';
import { buildRulesPrompt } from '../promptBuilder.js';
import { copyText, downloadJson, estimateTokens, escapeHtml, readJsonFile } from '../utils.js';

const PLACEHOLDERS = ['tag', 'new_fields', 'mutable_fields', 'locked_fields', 'field_keys'];

export class PromptEditor {
  constructor(controller) {
    this.controller = controller;
    this.container = null;
  }

  mount(container) {
    if (this.container !== container) {
      this.container = container;
      container.addEventListener('click', event => this.onClick(event));
      container.addEventListener('input', event => this.onInput(event));
      container.addEventListener('change', event => this.onInput(event));
    }
    this.render();
  }

  template() {
    const settings = this.controller.getSettings();
    const modified = settings.rulesPrompt !== DEFAULT_NPC_RULES_PROMPT;
    const roleOptions = role => ['SYSTEM', 'USER', 'ASSISTANT'].map(value => `<option value="${value}" ${role === value ? 'selected' : ''}>${value}</option>`).join('');
    return `<div class="sd-stack">
      <div class="sd-grid sd-grid-2">
        <label>Delta tag <input data-setting="tagName" value="${escapeHtml(settings.tagName)}" pattern="[a-zA-Z0-9_]+" required></label>
        <label>Max AI field chars <input type="number" min="0" max="2000" data-setting="maxFieldChars" value="${settings.maxFieldChars}"></label>
        <label>Rules placement <select data-setting="rulesPlacement">
          ${['IN_PROMPT', 'IN_CHAT', 'BEFORE_PROMPT'].map(value => `<option value="${value}" ${settings.rulesPlacement === value ? 'selected' : ''}>${value}</option>`).join('')}
        </select></label>
        <label>Rules depth (IN_CHAT) <input type="number" min="0" max="50" data-setting="rulesDepth" value="${settings.rulesDepth}"></label>
        <label>Rules role <select data-setting="rulesRole">${roleOptions(settings.rulesRole)}</select></label>
        <label>State role <select data-setting="stateRole">${roleOptions(settings.stateRole)}</select></label>
        <label>State depth <input type="number" min="0" max="10" data-setting="stateDepth" value="${settings.stateDepth}"></label>
        <label>Known NPCs header <input data-setting="knownIndexHeader" value="${escapeHtml(settings.knownIndexHeader)}"></label>
        <label>Active dossiers header <input data-setting="dossiersHeader" value="${escapeHtml(settings.dossiersHeader)}"></label>
      </div>
      <div class="sd-schema-controls">
        <label><input type="checkbox" data-setting="includeKnownIndex" ${settings.includeKnownIndex ? 'checked' : ''}> Known NPC index</label>
        <label><input type="checkbox" data-setting="numberListFields" ${settings.numberListFields ? 'checked' : ''}> Number list items</label>
        <label><input type="checkbox" data-setting="blockMainCharAndUser" ${settings.blockMainCharAndUser ? 'checked' : ''}> Block main char/user NEW</label>
      </div>
      <div class="sd-field-head">
        <label for="sd_rules_prompt">Rules template</label>
        <span id="sd_prompt_modified" class="sd-badge sd-pinned" ${modified ? '' : 'hidden'}>MODIFIED</span>
        <span class="sd-spacer"></span>
        <button type="button" class="sd-small" data-prompt-action="reset">Reset to Default</button>
      </div>
      <textarea id="sd_rules_prompt" class="sd-mono" data-setting="rulesPrompt" rows="18" spellcheck="false">${escapeHtml(settings.rulesPrompt)}</textarea>
      <div class="sd-row">${PLACEHOLDERS.map(name => `<button type="button" class="sd-small sd-placeholder-chip" data-placeholder="${name}">{{${name}}}</button>`).join('')}</div>
      <div id="sd_prompt_warning" class="sd-warning-text"></div>
      <div class="sd-field-head"><strong>Live Rendered Rules Preview</strong><span id="sd_prompt_tokens" class="sd-muted"></span><span class="sd-spacer"></span><button type="button" class="sd-small" data-prompt-action="copy">Copy</button></div>
      <pre id="sd_prompt_live_preview" class="sd-preview"></pre>
      <hr class="sd-hr">
      <div class="sd-button-row">
        <button type="button" data-prompt-action="export">Export Settings &amp; Prompts JSON</button>
        <button type="button" data-prompt-action="import">Import Settings &amp; Prompts JSON</button>
        <input class="sd-file-input" type="file" accept=".json,application/json" data-prompt-file>
      </div>
    </div>`;
  }

  render() {
    if (!this.container) return;
    this.container.innerHTML = this.template();
    this.refreshPreview();
  }

  refreshPreview() {
    if (!this.container) return;
    const settings = this.controller.getSettings();
    const preview = buildRulesPrompt(settings);
    const output = this.container.querySelector('#sd_prompt_live_preview');
    if (output) output.textContent = preview;
    const tokens = this.container.querySelector('#sd_prompt_tokens');
    if (tokens) tokens.textContent = `≈${estimateTokens(preview)} tokens`;
    const warnings = [];
    if (!settings.rulesPrompt.includes('{{tag}}')) warnings.push('{{tag}} was removed; the template will not automatically use the configured tag.');
    if (!settings.rulesPrompt.includes('{{mutable_fields}}')) warnings.push('{{mutable_fields}} was removed; the model will not receive the automatic mutable-field list.');
    const warning = this.container.querySelector('#sd_prompt_warning');
    if (warning) warning.textContent = warnings.join(' ');
    const modified = this.container.querySelector('#sd_prompt_modified');
    if (modified) modified.hidden = settings.rulesPrompt === DEFAULT_NPC_RULES_PROMPT;
  }

  async onClick(event) {
    const placeholder = event.target.closest('[data-placeholder]');
    if (placeholder) {
      const textarea = this.container.querySelector('[data-setting="rulesPrompt"]');
      const insertion = `{{${placeholder.dataset.placeholder}}}`;
      const start = textarea.selectionStart ?? textarea.value.length;
      const end = textarea.selectionEnd ?? start;
      textarea.value = `${textarea.value.slice(0, start)}${insertion}${textarea.value.slice(end)}`;
      textarea.focus();
      textarea.selectionStart = textarea.selectionEnd = start + insertion.length;
      this.controller.updateSettings({ rulesPrompt: textarea.value });
      this.refreshPreview();
      return;
    }
    const button = event.target.closest('[data-prompt-action]');
    if (!button) return;
    const action = button.dataset.promptAction;
    if (action === 'reset') {
      if (!await this.controller.confirm('Reset only the rules prompt to its default text?')) return;
      this.controller.updateSettings({ rulesPrompt: DEFAULT_NPC_RULES_PROMPT });
      this.render();
    } else if (action === 'copy') {
      await copyText(buildRulesPrompt(this.controller.getSettings()));
      this.controller.notify('Rendered rules copied.');
    } else if (action === 'export') {
      downloadJson('story-dossier-settings.json', this.controller.exportSettings());
    } else if (action === 'import') {
      this.container.querySelector('[data-prompt-file]').click();
    }
  }

  async onInput(event) {
    const fileInput = event.target.closest('[data-prompt-file]');
    if (fileInput && event.type === 'change') {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        await this.controller.importSettings(await readJsonFile(file));
        this.render();
        this.controller.notify('Settings and prompts imported.');
      } catch (error) {
        this.controller.notify(`Import failed: ${error.message}`, 'warning');
      } finally {
        fileInput.value = '';
      }
      return;
    }
    const input = event.target.closest('[data-setting]');
    if (!input) return;
    const isImmediate = ['checkbox', 'select-one', 'file'].includes(input.type);
    if (event.type === 'input' && isImmediate) return;
    if (event.type === 'change' && !isImmediate) return;
    const key = input.dataset.setting;
    let value = input.type === 'checkbox' ? input.checked : input.value;
    if (input.type === 'number') value = Number(value);
    if (key === 'tagName' && !/^[a-zA-Z0-9_]+$/.test(value)) {
      input.setCustomValidity('Use only letters, numbers, and underscores.');
      input.reportValidity();
      return;
    }
    input.setCustomValidity('');
    try {
      this.controller.updateSettings({ [key]: value });
      this.refreshPreview();
    } catch (error) {
      this.controller.notify(error.message, 'warning');
    }
  }
}

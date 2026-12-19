import { DEFAULT_MEGUMIN_SCHEMA } from '../constants.js';
import { convertFieldType, renameFieldKey } from '../npcBank.js';
import { deepClone, escapeHtml, slugify } from '../utils.js';

export class SchemaEditor {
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
    const schema = this.controller.getSettings().fieldSchema;
    return `<div class="sd-stack">
      <div class="sd-row">
        <button type="button" class="sd-primary" data-schema-action="add">+ Add Field</button>
        <span class="sd-spacer"></span>
        <button type="button" data-schema-action="reset">Reset Schema to Default</button>
      </div>
      <small class="sd-muted">AI Mutable allows automatic delta updates; AI Immutable blocks them. Enable AI Mutable on Age for aging and time skips. Manual values always remain editable. Renaming a key migrates saved NPC values, locks, and undo entries on the active card. Deleting or disabling a field archives its values instead of deleting them.</small>
      <div>${schema.map((field, index) => this.fieldTemplate(field, index, schema.length)).join('')}</div>
    </div>`;
  }

  fieldTemplate(field, index, total) {
    const key = escapeHtml(field.key);
    const identity = Boolean(field.storageKey);
    return `<section class="sd-schema-row" data-schema-index="${index}">
      <div class="sd-grid sd-grid-2">
        <label>Label <input data-schema-prop="label" value="${escapeHtml(field.label)}" maxlength="100"></label>
        <label>Key <input data-schema-prop="key" value="${key}" maxlength="64" title="${identity ? 'Changes the delta key while preserving the stored identity value and undo history.' : 'Lowercase letters, numbers, and underscores. Saved values on the active card migrate when you rename this.'}"></label>
        <label>Type <select data-schema-prop="type" ${identity ? 'disabled title="Built-in identity fields are always text."' : ''}>
          <option value="text" ${field.type === 'text' ? 'selected' : ''}>Text</option>
          <option value="list" ${field.type === 'list' ? 'selected' : ''}>List</option>
        </select></label>
        <label>Length hint <input data-schema-prop="maxHint" value="${escapeHtml(field.maxHint)}" maxlength="100"></label>
      </div>
      <label class="sd-field">Prompt hint <textarea data-schema-prop="hint" rows="2" maxlength="500">${escapeHtml(field.hint)}</textarea></label>
      <div class="sd-schema-controls">
        ${identity ? '<span class="sd-badge">IDENTITY</span>' : ''}
        <label><input type="checkbox" data-schema-prop="enabled" ${field.enabled ? 'checked' : ''}> Enabled</label>
        <button type="button" class="sd-small sd-mutability ${field.mutable ? 'sd-mutable-on' : 'sd-mutable-off'}" data-schema-action="toggle-mutable" aria-pressed="${field.mutable}" title="Toggle whether AI deltas may update this field">${field.mutable ? 'AI Mutable' : 'AI Immutable'}</button>
        <label><input type="checkbox" data-schema-prop="blur" ${field.blur ? 'checked' : ''}> Blur in UI</label>
        <span class="sd-spacer"></span>
        <button type="button" class="sd-small sd-icon-button" data-schema-action="up" title="Move up" ${index === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="sd-small sd-icon-button" data-schema-action="down" title="Move down" ${index === total - 1 ? 'disabled' : ''}>↓</button>
        <button type="button" class="sd-small sd-danger" data-schema-action="delete" ${identity ? 'disabled title="Built-in identity fields can be disabled, but not deleted."' : ''}>Delete</button>
      </div>
    </section>`;
  }

  render() {
    if (this.container) this.container.innerHTML = this.template();
  }

  rowFromEvent(element) {
    const row = element?.closest?.('[data-schema-index]');
    return row ? { row, index: Number(row.dataset.schemaIndex) } : null;
  }

  async onClick(event) {
    const button = event.target.closest('[data-schema-action]');
    if (!button) return;
    const action = button.dataset.schemaAction;
    const settings = this.controller.getSettings();
    const schema = deepClone(settings.fieldSchema);
    if (action === 'add') {
      const label = window.prompt('New field label:', 'Faction');
      if (!label?.trim()) return;
      const base = slugify(label, 'field');
      let key = base;
      let suffix = 2;
      while (schema.some(field => field.key === key)) key = `${base}_${suffix++}`;
      schema.push({ key, label: label.trim(), type: 'text', enabled: true, mutable: true, blur: false, maxHint: '≤18 words', hint: '' });
    } else if (action === 'reset') {
      if (!await this.controller.confirm('Reset the global field schema to the Megumin preset? Saved NPC field values will be preserved.')) return;
      this.controller.updateSettings({ fieldSchema: deepClone(DEFAULT_MEGUMIN_SCHEMA) });
      this.render();
      return;
    } else {
      const location = this.rowFromEvent(button);
      if (!location) return;
      const index = location.index;
      if (action === 'up' && index > 0) [schema[index - 1], schema[index]] = [schema[index], schema[index - 1]];
      if (action === 'down' && index < schema.length - 1) [schema[index + 1], schema[index]] = [schema[index], schema[index + 1]];
      if (action === 'toggle-mutable') schema[index].mutable = !schema[index].mutable;
      if (action === 'delete') {
        const field = schema[index];
        if (!await this.controller.confirm(`Delete “${field.label}” from the schema? Existing NPC values are NOT deleted and will appear under Archived / Unmapped Fields.`)) return;
        schema.splice(index, 1);
      }
    }
    this.controller.updateSettings({ fieldSchema: schema });
    this.render();
  }

  async onInput(event) {
    const input = event.target.closest('[data-schema-prop]');
    if (!input) return;
    const prop = input.dataset.schemaProp;
    const immediate = ['checkbox', 'select-one'].includes(input.type);
    // Key renames commit once on change, not after every keystroke.
    if (prop === 'key' && event.type !== 'change') return;
    if (prop !== 'key' && event.type === 'input' && immediate) return;
    if (prop !== 'key' && event.type === 'change' && !immediate) return;
    const location = this.rowFromEvent(input);
    if (!location) return;
    const schema = deepClone(this.controller.getSettings().fieldSchema);
    const field = schema[location.index];
    if (!field) return;
    const value = input.type === 'checkbox' ? input.checked : input.value;

    if (prop === 'key') {
      const oldKey = field.key;
      const newKey = slugify(value, '');
      const duplicate = schema.some((item, index) => index !== location.index && item.key === newKey);
      if (!newKey || duplicate) {
        this.controller.notify(newKey ? `The field key “${newKey}” is already in use.` : 'Use letters, numbers, or underscores for the field key.', 'warning');
        input.value = oldKey;
        return;
      }
      if (newKey === oldKey) { input.value = oldKey; return; }
      let card;
      try {
        card = renameFieldKey(this.controller.getCard(), oldKey, newKey, { storageKey: field.storageKey || null });
      } catch (error) {
        this.controller.notify(error.message, 'warning');
        input.value = oldKey;
        return;
      }
      field.key = newKey;
      this.controller.updateSettings({ fieldSchema: schema });
      await this.controller.commitCard(card, `Renamed field ${oldKey} to ${newKey}; saved values migrated.`);
      this.render();
      return;
    }

    const oldType = field.type;
    field[prop] = value;
    this.controller.updateSettings({ fieldSchema: schema });
    if (prop === 'type' && oldType !== value) {
      const card = convertFieldType(this.controller.getCard(), field.key, value);
      await this.controller.commitCard(card, 'Converted field values on this card.');
    }
  }
}

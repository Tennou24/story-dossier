export const EXTENSION_KEY = 'story_dossier';
export const EXTENSION_NAME = 'third-party/story-dossier';
export const PROMPT_KEYS = Object.freeze({ rules: 'sd_npc_rules', state: 'sd_npc_state' });
export const CARD_DATA_VERSION = 1;

export const DEFAULT_IDENTITY_SCHEMA = [
  { key: 'age', storageKey: 'age', label: 'Age', type: 'text', enabled: true, mutable: false, blur: false, maxHint: 'number or short description', hint: 'Current age. Enable AI Mutable for aging, time skips, and long-running stories.' },
  { key: 'gender', storageKey: 'gender', label: 'Gender', type: 'text', enabled: true, mutable: false, blur: false, maxHint: 'concise', hint: 'Current gender or presentation.' },
];

export const DEFAULT_MEGUMIN_SCHEMA = [
  ...DEFAULT_IDENTITY_SCHEMA,
  { key: 'role', label: 'Role', type: 'text', enabled: true, mutable: true, blur: false, maxHint: '≤12 words', hint: 'Current occupation, faction, or story role.' },
  { key: 'read_on_pc', label: 'Read on the PC', type: 'text', enabled: true, mutable: true, blur: false, maxHint: '≤18 words', hint: 'How this NPC currently views, trusts, or reads the PC.' },
  { key: 'agenda', label: 'Agenda', type: 'text', enabled: true, mutable: true, blur: false, maxHint: '≤18 words', hint: 'What they actively want or are trying to do right now.' },
  { key: 'secrets', label: 'Secrets', type: 'list', enabled: true, mutable: true, blur: true, maxHint: '≤15 words/item', hint: 'Hidden truths, leverage, lies, or unrevealed motives.' },
  { key: 'appearance', label: 'Appearance', type: 'text', enabled: true, mutable: false, blur: false, maxHint: '≤22 words', hint: 'Distinct lasting visual traits (build, hair, eyes, scar, signature style).' },
  { key: 'voice', label: 'Voice', type: 'text', enabled: true, mutable: false, blur: false, maxHint: '≤18 words', hint: 'Cadence, accent, speech habits, verbal tics, topics avoided.' },
  { key: 'background', label: 'Background', type: 'text', enabled: true, mutable: false, blur: false, maxHint: '≤22 words', hint: 'Key past history shaping who they are.' },
  { key: 'inner_circle', label: 'Inner Circle', type: 'text', enabled: true, mutable: false, blur: false, maxHint: '≤15 words', hint: 'Key ties, family, allies, rivals, or debts.' },
  { key: 'personality', label: 'Personality', type: 'text', enabled: true, mutable: false, blur: false, maxHint: '≤18 words', hint: 'Core temperament, flaws, values, behavioral baseline.' },
  { key: 'where_to_find', label: 'Where to Find Them', type: 'text', enabled: true, mutable: false, blur: false, maxHint: '≤12 words', hint: 'Usual haunt, residence, or workplace when off-screen.' },
  { key: 'canon_lock', label: 'Canon Lock', type: 'list', enabled: true, mutable: false, blur: false, maxHint: '3–5 brief facts', hint: 'Immutable canon facts that must never be contradicted.' },
];

export const DEFAULT_NPC_RULES_PROMPT = `[NPC Dossier Rules]
At the VERY END of your reply, output <{{tag}}>...</{{tag}}> ONLY when creating a new NPC or updating an existing NPC's mutable fields. Otherwise emit NO tag at all.

Creation gate (create NEW only if ALL 3 apply):
1. Named — given a proper name or distinct recurring moniker.
2. Voiced — speaks or acts with personality beyond transactional filler.
3. Staked — wants something, holds an opinion, or is likely to matter/recur.

Do NOT create duplicates of names in [Known NPCs].
Never change locked fields ({{locked_fields}}) with UPD.
Treat secrets as GM-only knowledge; never reveal them in narration unless earned in-scene.

NEW format (skip unknown optional fields; separate list items with ";"):
NEW | name=Full Name | age= | gender= | aliases=Alt1,Alt2
  <field_key>: <concise value>
Valid fields for NEW:
{{new_fields}}

UPD format (existing NPCs only; delete list items by number, e.g. "REM secrets: 1"):
UPD | Exact Name
  SET <mutable_field>: <new value>
  ADD <mutable_list_field>: <new item>
  REM <mutable_list_field>: <1-based index>
Updatable fields:
{{mutable_fields}}`;

export const DEFAULT_SETTINGS = {
  version: 2,
  enabled: true,
  autoUpdate: true,
  npcScanWindow: 4,
  npcInjectLimit: 5,
  maxFieldChars: 600,
  blockMainCharAndUser: true,
  stripHistoricalDeltas: true,
  stripTextCompletion: true,
  hideRawTagsInChat: true,
  showDeltaPill: true,
  blurSecrets: true,
  tagName: 'npc_delta',
  knownLegacyTags: ['npc_delta'],
  rulesPlacement: 'IN_PROMPT',
  rulesDepth: 4,
  rulesRole: 'SYSTEM',
  stateDepth: 1,
  stateRole: 'SYSTEM',
  includeKnownIndex: true,
  numberListFields: true,
  knownIndexHeader: '[Known NPCs]',
  dossiersHeader: '[Active NPC Dossiers]',
  rulesPrompt: DEFAULT_NPC_RULES_PROMPT,
  fieldSchema: DEFAULT_MEGUMIN_SCHEMA,
  maxOpLog: 30,
};

export const STOPWORD_ALIASES = new Set([
  'the', 'mr', 'mrs', 'ms', 'dr', 'sir', 'lord', 'lady', 'officer', 'captain',
  'guard', 'barkeep', 'waiter', 'man', 'woman', 'boy', 'girl', 'stranger',
  'shopkeeper', 'he', 'she', 'they',
]);

export const EMPTY_PLACEHOLDERS = new Set(['none', 'n/a', 'na', 'unknown', 'null', '-', 'tbd', '""', "''"]);
export const VALID_ROLES = ['SYSTEM', 'USER', 'ASSISTANT'];
export const VALID_RULE_PLACEMENTS = ['IN_PROMPT', 'IN_CHAT', 'BEFORE_PROMPT'];

export type Cleanup = "light" | "standard" | "polished";
export type PasteMethod = "paste" | "type";
export type Theme = "system" | "light" | "dark";
export type PillPosition = "bottom" | "top";
/** Key names, e.g. ["Ctrl", "Win"] or ["RightCtrl"] or ["Mouse4"]. */
export type Combo = string[];

export interface Shortcuts {
  push_to_talk: Combo[];
  hands_free: Combo[];
  double_tap_hands_free: boolean;
  edit_by_voice: Combo[];
  paste_last: Combo[];
  cancel: Combo[];
  note_taking: Combo[];
}
export type ShortcutAction = Exclude<keyof Shortcuts, "double_tap_hands_free">;

export interface DictEntry {
  word: string;
  sounds_like: string[];
}

export interface Snippet {
  trigger: string;
  text: string;
}

export interface AppMode {
  name: string;
  match_apps: string[];
  style: string;
}

export interface TeamConfig {
  account: { name: string; email: string; workspace: string | null } | null;
  usage: { minutes: number; limit_minutes: number } | null;
  dictionary: DictEntry[];
  snippets: Snippet[];
  modes: AppMode[];
}

export interface TeamStatus {
  joined: boolean;
  server: string | null;
  name: string | null;
  team: TeamConfig;
}

export interface Settings {
  shortcuts: Shortcuts;
  theme: Theme;
  accent: string;
  pill_position: PillPosition;
  pill_idle_visible: boolean;
  cleanup: Cleanup;
  raw_mode: boolean;
  paste_method: PasteMethod;
  language: string | null;
  output_english: boolean;
  keep_history: boolean;
  start_at_login: boolean;
  stt_model: string;
  llm_model: string;
  dictionary: DictEntry[];
  snippets: Snippet[];
  modes_enabled: boolean;
  modes: AppMode[];
  team_server: string | null;
  team_user: string | null;
}

export interface Stats {
  words_today: number;
  words_week: number;
  words_all: number;
  dictations_all: number;
  minutes_saved: number;
  wpm: number | null;
  streak_days: number;
  days: { day: string; words: number }[];
  top_apps: { app: string; words: number; share: number }[];
}

export interface HistoryItem {
  text: string;
  raw: string;
  at: string;
  ms: number;
  pasted: boolean;
  app: string;
}

export type PillState =
  | { state: "listening"; command: boolean; mode: string | null }
  | { state: "processing" }
  | { state: "done"; words: number; ms: number; preview: string }
  | { state: "problem"; message: string }
  | { state: "hidden" };

const KEY_LABELS: Record<string, string> = {
  RightCtrl: "Right Ctrl",
  LeftCtrl: "Left Ctrl",
  RightAlt: "Right Alt",
  LeftAlt: "Left Alt",
  Mouse4: "Mouse 4",
  Mouse5: "Mouse 5",
  MiddleClick: "Middle click",
  PageUp: "Page Up",
  PageDown: "Page Down",
  PrintScreen: "Print Screen",
};
export const keyLabel = (k: string) => KEY_LABELS[k] ?? k;
export const comboLabel = (c: Combo) => c.map(keyLabel).join(" + ");

export interface NoteItem {
  id: string;
  started_at: string;
  ended_at: string;
  duration_secs: number;
  transcript: string;
  summary: string | null;
  app: string;
  has_system_audio?: boolean;
}

export interface UpdateInfo {
  current: string;
  latest: string;
  available: boolean;
  notes: string[];
  current_notes: string[];
}

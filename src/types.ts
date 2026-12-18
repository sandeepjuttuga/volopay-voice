export type Cleanup = "light" | "standard" | "polished";
export type PasteMethod = "paste" | "type";
export type Hotkey = "RightCtrl" | "RightAlt" | "F9";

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
  hotkey: Hotkey;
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

export interface HistoryItem {
  text: string;
  raw: string;
  at: string;
  ms: number;
  pasted: boolean;
}

export type PillState =
  | { state: "listening"; command: boolean; mode: string | null }
  | { state: "processing" }
  | { state: "done"; words: number; ms: number }
  | { state: "problem"; message: string }
  | { state: "hidden" };

export const HOTKEY_LABEL: Record<Hotkey, string> = {
  RightCtrl: "Right Ctrl",
  RightAlt: "Right Alt",
  F9: "F9",
};

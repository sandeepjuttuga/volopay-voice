import type { Combo, ShortcutAction, Shortcuts } from "./types";
import { comboLabel } from "./types";

export const ACTIONS: { id: ShortcutAction; label: string; hint: string; max: number }[] = [
  { id: "push_to_talk", label: "Push to talk", hint: "Hold to talk, let go and Yap types it.", max: 3 },
  { id: "hands_free", label: "Hands-free", hint: "Press once to start, press again to stop.", max: 3 },
  { id: "edit_by_voice", label: "Edit by voice", hint: "Select text, hold, and say what to change.", max: 3 },
  { id: "paste_last", label: "Paste last dictation", hint: "Types your last dictation again.", max: 2 },
  { id: "cancel", label: "Cancel", hint: "Throws away the recording in progress.", max: 2 },
  { id: "note_taking", label: "Note-taking", hint: "Start or stop a note-taking session.", max: 2 },
];

export const DEFAULT_SHORTCUTS: Shortcuts = {
  push_to_talk: [["Ctrl", "Shift"]],
  hands_free: [["Ctrl", "Shift", "Space"]],
  double_tap_hands_free: true,
  edit_by_voice: [["Ctrl", "Alt"]],
  paste_last: [["Alt", "Shift", "V"]],
  cancel: [["Esc"]],
  note_taking: [["Ctrl", "Shift", "N"]],
};

/** What Windows or most apps already do with a combo. */
const RESERVED: Record<string, string> = {
  "Win+D": "shows the desktop",
  "Win+E": "opens File Explorer",
  "Win+L": "locks your PC",
  "Win+R": "opens Run",
  "Win+Tab": "opens Task View",
  "Win+V": "opens clipboard history",
  "Win+Shift+S": "takes a screenshot",
  "Win+Space": "switches keyboard language",
  "Win+I": "opens Windows Settings",
  "Win+A": "opens quick settings",
  "Win+H": "starts Windows voice typing",
  "Win+.": "opens the emoji picker",
  "Ctrl+C": "copies",
  "Ctrl+V": "pastes",
  "Ctrl+X": "cuts",
  "Ctrl+Z": "undoes",
  "Ctrl+Y": "redoes",
  "Ctrl+A": "selects all",
  "Ctrl+S": "saves",
  "Ctrl+F": "finds",
  "Ctrl+T": "opens a new tab",
  "Ctrl+W": "closes the tab",
  "Alt+Tab": "switches windows",
  "Alt+F4": "closes the window",
  "Alt+Ctrl+Delete": "opens the security screen",
  "Ctrl+Shift+Esc": "opens Task Manager",
};

const MODS = ["Ctrl", "LeftCtrl", "RightCtrl", "Alt", "LeftAlt", "RightAlt", "Shift", "Win"];
const generic = (k: string) => (k.endsWith("Ctrl") ? "Ctrl" : k.endsWith("Alt") ? "Alt" : k);
const normal = (c: Combo) =>
  [...new Set(c.map(generic))].sort((a, b) => {
    const ia = MODS.indexOf(a), ib = MODS.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
const key = (c: Combo) => normal(c).join("+");
export const sameCombo = (a: Combo, b: Combo) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

function reservedKey(c: Combo): string | undefined {
  const n = normal(c);
  for (const k of Object.keys(RESERVED)) {
    if (normal(k.split("+")).join("+") === n.join("+")) return k;
  }
  return undefined;
}

export type Check = { level: "error" | "warn"; text: string } | null;

/** Is this combo OK for this action? Errors block saving; warnings let you keep it. */
export function checkCombo(c: Combo, action: ShortcutAction, all: Shortcuts, replacing?: Combo): Check {
  if (c.length === 0) return { level: "error", text: "No keys were pressed." };
  const label = comboLabel(c);
  const isMod = (k: string) => MODS.includes(k);
  const onlyOneTypingKey = c.length === 1 && !isMod(c[0]) && !["Mouse4", "Mouse5", "MiddleClick", "Esc", "CapsLock", "Pause", "ScrollLock", "Insert"].includes(c[0]) && !/^F\d+$/.test(c[0]);
  if (onlyOneTypingKey && action !== "cancel") {
    return { level: "error", text: `${label} on its own would go off while you type. Add Ctrl, Alt or Win.` };
  }
  for (const a of ACTIONS) {
    for (const other of all[a.id]) {
      if (replacing && a.id === action && sameCombo(other, replacing)) continue;
      if (key(other) === key(c)) {
        return { level: "error", text: a.id === action ? `${label} is already here.` : `${label} is already used for ${a.label}.` };
      }
    }
  }
  const r = reservedKey(c);
  if (r) return { level: "warn", text: `${label} ${RESERVED[r]} in Windows. Yap will take it over while it runs.` };
  if (c.length === 1 && (c[0] === "LeftCtrl" || c[0] === "LeftAlt" || c[0] === "Ctrl" || c[0] === "Alt" || c[0] === "Shift")) {
    return { level: "warn", text: `${label} alone is part of many shortcuts, so quick presses may start Yap by accident. Right Ctrl works better.` };
  }
  return null;
}

/** Warnings for what is already saved, shown under each action. */
export function savedWarnings(all: Shortcuts, action: ShortcutAction): string[] {
  return all[action]
    .map((c) => {
      const r = reservedKey(c);
      return r ? `${comboLabel(c)} ${RESERVED[r]} in Windows. Yap takes it over while it runs.` : null;
    })
    .filter((x): x is string => !!x);
}

/** One-click choices for push to talk. */
export const PTT_PRESETS: { combo: Combo; note: string }[] = [
  { combo: ["Ctrl", "Shift"], note: "Default" },
  { combo: ["RightCtrl"], note: "One key" },
  { combo: ["Ctrl", "Win"], note: "Like Wispr" },
  { combo: ["RightAlt"], note: "One key" },
  { combo: ["F8"], note: "Function key" },
  { combo: ["Mouse4"], note: "Mouse side button" },
];

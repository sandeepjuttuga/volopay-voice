/** Personal dictation stats: words, time saved, streak, top apps, last 14 days. */
import { Env } from "./util";

const TYPING_WPM = 40; // average typing speed used for "time saved"
const DAY = 86_400_000;

export type Stats = {
  words_today: number;
  words_week: number;
  words_all: number;
  dictations_all: number;
  minutes_saved: number;
  wpm: number | null;
  streak_days: number;
  days: { day: string; words: number }[];
  top_apps: { app: string; words: number; share: number }[];
};

/** tzOffset is JavaScript's getTimezoneOffset(): minutes to add to local time to get UTC (India = -330). */
export async function stats(env: Env, accountId: string, tzOffset: number): Promise<Stats> {
  const tz = Number.isFinite(tzOffset) ? Math.max(-840, Math.min(840, Math.round(tzOffset))) : 0;
  const shift = -tz * 60_000; // add to UTC ms to get local ms
  const today = Math.floor((Date.now() + shift) / DAY);

  const [totals, perDay, apps] = await Promise.all([
    env.DB.prepare(
      `SELECT COALESCE(SUM(words),0) AS words, COUNT(*) AS n, COALESCE(SUM(audio_seconds),0) AS secs
       FROM usage WHERE account_id = ? AND kind = 'stt'`,
    )
      .bind(accountId)
      .first<{ words: number; n: number; secs: number }>(),
    env.DB.prepare(
      `SELECT CAST((at + ?) / ${DAY} AS INTEGER) AS d, SUM(words) AS words
       FROM usage WHERE account_id = ? AND kind = 'stt' AND at >= ?
       GROUP BY d ORDER BY d DESC`,
    )
      .bind(shift, accountId, Date.now() - 400 * DAY)
      .all<{ d: number; words: number }>(),
    env.DB.prepare(
      `SELECT COALESCE(NULLIF(app, ''), 'Not recorded yet') AS app, SUM(words) AS words
       FROM usage WHERE account_id = ? AND kind = 'stt' AND at >= ?
       GROUP BY 1 ORDER BY words DESC LIMIT 6`,
    )
      .bind(accountId, Date.now() - 30 * DAY)
      .all<{ app: string; words: number }>(),
  ]);

  const byDay = new Map(perDay.results.map((r) => [r.d, r.words || 0]));
  let streak = 0;
  // A streak still counts if you haven't dictated yet today.
  for (let d = byDay.has(today) ? today : today - 1; byDay.has(d); d--) streak++;

  const days: Stats["days"] = [];
  for (let d = today - 13; d <= today; d++) {
    days.push({ day: new Date(d * DAY).toISOString().slice(0, 10), words: byDay.get(d) ?? 0 });
  }
  const words_week = days.slice(-7).reduce((a, b) => a + b.words, 0);
  const words = totals?.words ?? 0;
  const secs = totals?.secs ?? 0;
  const appTotal = apps.results.reduce((a, b) => a + (b.words || 0), 0) || 1;

  return {
    words_today: byDay.get(today) ?? 0,
    words_week,
    words_all: words,
    dictations_all: totals?.n ?? 0,
    minutes_saved: Math.max(0, Math.round(words / TYPING_WPM - secs / 60)),
    wpm: secs > 30 ? Math.round(words / (secs / 60)) : null,
    streak_days: streak,
    days,
    top_apps: apps.results.map((a) => ({ app: a.app, words: a.words || 0, share: Math.round(((a.words || 0) / appTotal) * 100) })),
  };
}

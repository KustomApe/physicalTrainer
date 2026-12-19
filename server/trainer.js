// 発話を受け取り、記録を進める中心の処理。

import { parseUtterance } from './parser.js';
import { partOf } from './exercises.js';

const RECENT_MS = 3 * 60 * 60 * 1000; // 終了後もこの時間は結果を画面に残す

export class Trainer {
  constructor(db, { llm = null, now = () => new Date(), setMenuParts = null } = {}) {
    this.db = db;
    this.llm = llm;
    this.setMenuParts = setMenuParts;
    this.now = now;
  }

  iso() {
    return this.now().toISOString();
  }

  activeSession() {
    return this.db.prepare('SELECT * FROM sessions WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1').get() || null;
  }

  customNames() {
    return this.db.prepare('SELECT name FROM custom_exercises').all().map((r) => r.name);
  }

  sessionSets(sessionId) {
    return this.db.prepare('SELECT * FROM sets WHERE session_id = ? ORDER BY id').all(sessionId).map(toSet);
  }

  // 画面に出す状態
  state() {
    let s = this.activeSession();
    if (!s) {
      const last = this.db.prepare('SELECT * FROM sessions ORDER BY id DESC LIMIT 1').get();
      if (last && this.now() - new Date(last.ended_at) < RECENT_MS) s = last;
    }
    if (!s) return { session: null, sets: [] };
    return {
      session: {
        id: s.id,
        startedAt: s.started_at,
        endedAt: s.ended_at,
        currentExercise: s.current_exercise,
        exerciseStartedAt: s.exercise_started_at,
        pendingWeight: s.pending_weight,
        pendingPerHand: !!s.pending_per_hand,
      },
      sets: this.sessionSets(s.id),
    };
  }

  async handleUtterance(text) {
    text = String(text || '').trim();
    if (!text) return { reply: '', actions: [], source: 'none', state: this.state() };

    let actions = parseUtterance(text, { customNames: this.customNames() });
    let source = 'rule';
    let aiReply = null;
    if (actions.every((a) => a.type === 'unknown') && this.llm?.enabled) {
      try {
        const res = await this.llm.parseUtterance(text, this.contextForAi());
        actions = res.actions;
        aiReply = res.reply;
        source = 'ai';
      } catch (err) {
        console.error('[ai] 解釈に失敗:', err.message);
      }
    }

    const replies = [];
    for (const a of actions) {
      replies.push(a.type === 'set_parts' ? await this.applyParts(a.parts)
        : a.type === 'set_full_body' ? await this.applyParts('full')
        : this.apply(a, text));
    }
    const reply = (aiReply && actions.every((a) => a.type === 'none')) ? aiReply : replies.filter(Boolean).join('。');
    this.db.prepare('INSERT INTO utterances (session_id, text, actions, source, reply, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(this.activeSession()?.id ?? null, text, JSON.stringify(actions), source, reply, this.iso());
    return { reply, actions, source, state: this.state() };
  }

  async applyParts(parts) {
    if (!this.setMenuParts) return null;
    const menu = await this.setMenuParts(parts ?? null);
    if (parts === 'full') return `今日のメニューを全身にしました。${menu.items.map((i) => i.exercise).join('、')}です`;
    return parts
      ? `今日のメニューを${menu.parts.join('と')}にしました`
      : `メニューをおまかせに戻しました。${menu.parts.join('と')}です`;
  }

  contextForAi() {
    const s = this.activeSession();
    const recent = s ? this.sessionSets(s.id).slice(-6) : [];
    return { currentExercise: s?.current_exercise ?? null, recentSets: recent, customNames: this.customNames() };
  }

  ensureSession() {
    let s = this.activeSession();
    if (!s) {
      this.db.prepare('INSERT INTO sessions (started_at) VALUES (?)').run(this.iso());
      s = this.activeSession();
    }
    return s;
  }

  apply(a, rawText) {
    switch (a.type) {
      case 'start': {
        if (this.activeSession()) return 'もう始まっています';
        this.ensureSession();
        return '筋トレ開始。タイマーをスタートしました';
      }
      case 'end': {
        const s = this.activeSession();
        if (!s) return 'まだ始まっていません';
        this.db.prepare('UPDATE sessions SET ended_at = ?, current_exercise = NULL WHERE id = ?').run(this.iso(), s.id);
        const sets = this.sessionSets(s.id);
        const min = Math.round((this.now() - new Date(s.started_at)) / 60000);
        return `お疲れ様でした。${min}分、${sets.length}セットでした`;
      }
      case 'begin': {
        if (!a.exercise) return null;
        const s = this.ensureSession();
        if (a.custom) {
          this.db.prepare('INSERT OR IGNORE INTO custom_exercises (name) VALUES (?)').run(a.exercise);
        }
        this.db.prepare(`UPDATE sessions SET current_exercise = ?, exercise_started_at = ?,
          pending_weight = ?, pending_per_hand = ? WHERE id = ?`)
          .run(a.exercise, this.iso(), a.weight ?? null, a.perHand ? 1 : 0, s.id);
        const w = a.weight != null ? `、${a.perHand ? '片手' : ''}${a.weight}キロ` : '';
        return `${a.exercise}${w}、実施中です`;
      }
      case 'finish_exercise': {
        const s = this.activeSession();
        if (!s) return null;
        this.db.prepare('UPDATE sessions SET current_exercise = NULL, pending_weight = NULL WHERE id = ?').run(s.id);
        return `${a.exercise || s.current_exercise || '種目'}、終了`;
      }
      case 'log':
        return this.logSet(a, rawText);
      case 'undo': {
        const s = this.activeSession();
        if (!s) return '取り消す記録がありません';
        const last = this.db.prepare('SELECT * FROM sets WHERE session_id = ? ORDER BY id DESC LIMIT 1').get(s.id);
        if (!last) return '取り消す記録がありません';
        this.db.prepare('DELETE FROM sets WHERE id = ?').run(last.id);
        return `${last.exercise} ${last.set_no}セット目を取り消しました`;
      }
      case 'edit_last': {
        const s = this.activeSession();
        const last = s && this.db.prepare('SELECT * FROM sets WHERE session_id = ? ORDER BY id DESC LIMIT 1').get(s.id);
        if (!last) return '直す記録がありません';
        this.db.prepare(`UPDATE sets SET exercise = ?, part = ?, reps = ?, weight = ?, per_hand = ?, seconds = ? WHERE id = ?`).run(
          a.exercise ?? last.exercise, partOf(a.exercise ?? last.exercise), a.reps ?? last.reps,
          a.weight ?? last.weight, a.perHand == null ? last.per_hand : (a.perHand ? 1 : 0), a.seconds ?? last.seconds, last.id);
        const fixed = toSet(this.db.prepare('SELECT * FROM sets WHERE id = ?').get(last.id));
        return `${describeSet(fixed)}に直しました`;
      }
      case 'none':
        return null;
      default:
        return `聞き取れませんでした「${rawText}」`;
    }
  }

  logSet(a, rawText) {
    const s = this.ensureSession();
    const exercise = a.exercise || s.current_exercise;
    if (!exercise) return '種目がわかりません。「今から懸垂します」のように種目を言ってください';

    const sameEx = this.db.prepare('SELECT * FROM sets WHERE session_id = ? AND exercise = ? ORDER BY id').all(s.id, exercise);
    const prev = sameEx.at(-1);
    const isCurrent = exercise === s.current_exercise;
    // 重量を言わなかったときは、予告した重量 → 同じ種目の前のセット、の順で引き継ぐ
    let weight = a.weight;
    let perHand = a.perHand;
    if (weight == null) {
      if (isCurrent && s.pending_weight != null) { weight = s.pending_weight; perHand ??= !!s.pending_per_hand; }
      else if (prev?.weight != null) { weight = prev.weight; perHand ??= !!prev.per_hand; }
    }
    const setNo = a.setNo ?? sameEx.length + 1;

    this.db.prepare(`INSERT INTO sets (session_id, exercise, part, set_no, reps, weight, per_hand, seconds, raw_text, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      s.id, exercise, partOf(exercise), setNo, a.reps ?? null, weight ?? null, perHand ? 1 : 0, a.seconds ?? null, rawText, this.iso());
    this.db.prepare(`UPDATE sessions SET current_exercise = ?, exercise_started_at = COALESCE(CASE WHEN current_exercise = ? THEN exercise_started_at END, ?),
      pending_weight = ?, pending_per_hand = ? WHERE id = ?`)
      .run(exercise, exercise, this.iso(), weight ?? null, perHand ? 1 : 0, s.id);
    return `${describeSet({ exercise, setNo, reps: a.reps, weight, perHand, seconds: a.seconds })}、記録しました`;
  }

  deleteSet(id) {
    this.db.prepare('DELETE FROM sets WHERE id = ?').run(id);
  }

  history(limit = 30) {
    const sessions = this.db.prepare('SELECT * FROM sessions ORDER BY id DESC LIMIT ?').all(limit);
    return sessions.map((s) => {
      const sets = this.sessionSets(s.id);
      return {
        id: s.id,
        startedAt: s.started_at,
        endedAt: s.ended_at,
        minutes: s.ended_at ? Math.round((new Date(s.ended_at) - new Date(s.started_at)) / 60000) : null,
        parts: [...new Set(sets.map((x) => x.part))],
        sets,
      };
    });
  }
}

export function toSet(r) {
  return {
    id: r.id,
    sessionId: r.session_id,
    exercise: r.exercise,
    part: r.part,
    setNo: r.set_no,
    reps: r.reps,
    weight: r.weight,
    perHand: !!r.per_hand,
    seconds: r.seconds,
    rawText: r.raw_text,
    createdAt: r.created_at,
  };
}

export function describeSet({ exercise, setNo, reps, weight, perHand, seconds }) {
  const parts = [exercise, `${setNo}セット目`];
  if (weight != null) parts.push(`${perHand ? '片手' : ''}${weight}キロ`);
  if (reps != null) parts.push(`${reps}回`);
  if (seconds != null) parts.push(`${seconds}秒`);
  return parts.join(' ');
}

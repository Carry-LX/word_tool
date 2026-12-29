'use strict';

// One storage entry per thread keeps writes (including late replies) local to that thread.
class ChatSessions {
  static PREFIX = 'word-tool-chat-v2:';
  static ACTIVE = 'word-tool-chat-active-v2:';
  static WEEK = 7 * 24 * 60 * 60 * 1000;

  constructor(storage, onError, now = Date.now) {
    this.storage = storage;
    this.onError = onError;
    this.now = now;
    this.threads = new Map();
    this.selection = new Map();
    this.migrate();
    this.sync();
  }
  read(key) {
    try { return this.storage?.getItem(key); }
    catch { this.onError(); }
  }
  write(key, value) {
    try {
      if (!this.storage) return false;
      if (value === null) this.storage.removeItem(key);
      else this.storage.setItem(key, value);
      return true;
    } catch { this.onError(); return false; }
  }
  keys() {
    try { return Array.from({length: this.storage?.length || 0}, (_, i) => this.storage.key(i)).filter(Boolean); }
    catch { this.onError(); return []; }
  }
  migrate() {
    const subject = 'word-tool-subject-chat-v1:';
    for (const key of this.keys()) {
      const scope = key === 'word-tool-overview-chat-v1' ? 'overview' : key.startsWith(subject) ? `subject:${key.slice(subject.length)}` : '';
      if (!scope) continue;
      let raw;
      try { raw = JSON.parse(this.read(key)); } catch { continue; }
      const messages = Array.isArray(raw) ? raw : raw?.messages;
      if (!Array.isArray(messages)) continue;
      const timestamp = Date.parse(raw.updated_at);
      const updated = Number.isFinite(timestamp) ? timestamp : this.now();
      const id = 'legacy-' + scope;
      const target = ChatSessions.PREFIX + id;
      if (messages.length && !this.expired(updated) && !this.read(target)) {
        if (!this.write(target, JSON.stringify({id, scope, updated, messages}))) continue;
      }
      this.write(key, null);
    }
  }
  expired(updated) { return this.now() - updated > ChatSessions.WEEK; }
  // Scan every scope, including subjects and reports that haven't been opened again.
  sync() {
    const seen = new Set();
    let changed = false;
    for (const key of this.keys()) {
      if (!key.startsWith(ChatSessions.PREFIX)) continue;
      const id = key.slice(ChatSessions.PREFIX.length);
      const stored = this.read(key);
      const prior = this.threads.get(id);
      if (prior && prior.snapshot === stored && !this.expired(prior.updated)) { seen.add(id); continue; }
      let row;
      try { row = JSON.parse(stored); } catch { continue; }
      if (!row || row.id !== id || !row.scope || !Number.isFinite(row.updated) || !Array.isArray(row.messages)) continue;
      if (this.expired(row.updated)) { this.write(key, null); continue; }
      seen.add(id);
      if (prior?.unsaved) continue;
      const messages = row.messages.filter(item => item && ['user', 'assistant'].includes(item.role)
        && ['ready', 'error', 'unavailable'].includes(item.status || 'ready') && typeof item.content === 'string');
      const thread = {id, scope: row.scope, title: row.title || '', updated: row.updated, messages, pending: false, snapshot: stored, draft: prior?.draft};
      this.threads.set(id, thread);
      changed = true;
    }
    for (const [id, thread] of this.threads) {
      if (this.expired(thread.updated) || (!seen.has(id) && !thread.unsaved && this.storage)) {
        this.threads.delete(id); changed = true;
      }
    }
    for (const [scope, thread] of this.selection) {
      if (!thread.updated && !thread.messages.length) continue;
      const replacement = this.threads.get(thread.id);
      if (replacement !== thread) this.selection.set(scope, replacement || this.blank(scope));
    }
    for (const key of this.keys()) {
      if (!key.startsWith(ChatSessions.ACTIVE)) continue;
      const id = this.read(key);
      if (id ? !this.threads.has(id) : !this.list(key.slice(ChatSessions.ACTIVE.length)).length) this.write(key, null);
    }
    return changed;
  }
  nextCleanup() {
    let delay = ChatSessions.WEEK;
    for (const row of this.threads.values()) delay = Math.min(delay, row.updated + ChatSessions.WEEK + 1 - this.now());
    return Math.max(1, delay);
  }
  list(scope) {
    return [...this.threads.values()].filter(row => row.scope === scope && !this.expired(row.updated)).sort((a,b) => b.updated - a.updated);
  }
  blank(scope) {
    const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
    return {id, scope, title: '', updated: 0, messages: [], pending: false};
  }
  current(scope) {
    if (!this.selection.has(scope)) {
      const stored = this.read(ChatSessions.ACTIVE + scope);
      const rows = this.list(scope);
      this.selection.set(scope, (stored !== '' && (rows.find(row => row.id === stored) || rows[0])) || this.blank(scope));
    }
    return this.selection.get(scope);
  }
  select(scope, thread = this.blank(scope)) {
    if (thread.scope !== scope || (thread.messages.length && this.threads.get(thread.id) !== thread)) return;
    this.selection.set(scope, thread);
    this.write(ChatSessions.ACTIVE + scope, thread.messages.length ? thread.id : (this.list(scope).length ? '' : null));
  }
  persist(thread) {
    const {id, scope, title, updated} = thread;
    const key = ChatSessions.PREFIX + id;
    if (thread.snapshot && this.read(key) !== thread.snapshot) { this.sync(); return; }
    const messages = thread.messages.filter(item => item.status !== 'pending');
    const snapshot = JSON.stringify({id, scope, title, updated, messages});
    thread.unsaved = !this.write(key, snapshot);
    if (!thread.unsaved) thread.snapshot = snapshot;
  }
  begin(thread, message, pending) {
    thread.messages.push({role: 'user', content: message, status: 'ready'}, pending);
    thread.title ||= message.replace(/\s+/g, ' ').slice(0, 50);
    thread.pending = true;
    thread.updated = this.now();
    this.threads.set(thread.id, thread);
    this.persist(thread);
    if (this.current(thread.scope) === thread) this.write(ChatSessions.ACTIVE + thread.scope, thread.id);
  }
  finish(thread) {
    if (this.threads.get(thread.id) !== thread || this.expired(thread.updated)) return;
    thread.pending = false;
    thread.updated = this.now();
    this.persist(thread);
  }
  rename(thread, title) {
    if (this.threads.get(thread.id) !== thread || !title.trim()) return;
    thread.title = title.trim().slice(0, 60);
    this.persist(thread);
  }
  remove(thread) {
    if (this.threads.get(thread.id) !== thread) return;
    this.write(ChatSessions.PREFIX + thread.id, null);
    this.threads.delete(thread.id);
    if (this.selection.get(thread.scope) === thread) this.select(thread.scope);
  }
}
if (typeof module !== 'undefined') module.exports = ChatSessions;

'use strict';
// Run with `node --test scripts/check_chat_sessions.cjs`. Uses no browser or live chat data.
const test = require('node:test');
const assert = require('node:assert/strict');
const ChatSessions = require('../frontend/demo/chat-sessions.js');
class Storage extends Map {
  get length() { return this.size; }
  key(index) { return [...this.keys()][index]; }
  getItem(key) { return this.get(key) ?? null; }
  setItem(key, value) { this.set(key, value); }
  removeItem(key) { this.delete(key); }
}
function fixture() {
  const storage = new Storage();
  let now = Date.parse('2026-12-29T10:00:00Z');
  const open = () => new ChatSessions(storage, () => assert.fail('storage failed'), () => now);
  return {storage, open, advance(ms) { now += ms; }, get now() { return now; }};
}
function send(db, scope, text = '问题') {
  const row = db.current(scope);
  const reply = {role:'assistant', status:'pending', content:'等待中'};
  db.begin(row, text, reply);
  return {row, finish() { reply.status = 'ready'; reply.content = '回答'; db.finish(row); }};
}
test('last reply renews retention, switching and renaming do not, exact seven days is retained', () => {
  const f = fixture(), db = f.open();
  const first = send(db,'overview'); f.advance(100); first.finish();
  f.advance(ChatSessions.WEEK - 1); db.select('overview',first.row); db.rename(first.row,'标题');
  assert.equal(db.nextCleanup(),2);
  f.advance(1); db.sync(); assert.equal(db.current('overview').title,'标题');
  f.advance(1); db.sync(); assert.equal(db.current('overview').messages.length,0);
  assert.equal(f.storage.size,0);
});
test('all scopes are cleaned at startup, including unopened legacy keys, unrelated keys survive', () => {
  const f = fixture();
  const messages = [{role:'user',content:'旧问题'}];
  const legacy = age => JSON.stringify({messages, updated_at:new Date(f.now-age).toISOString()});
  f.storage.set('word-tool-subject-chat-v1:1234',legacy(ChatSessions.WEEK+1));
  f.storage.set('word-tool-subject-chat-v1:5678',legacy(ChatSessions.WEEK-1));
  f.storage.set('word-tool-overview-chat-v1',JSON.stringify(messages));
  f.storage.set('other','keep');
  const db = f.open();
  assert.equal(db.list('subject:1234').length,0);
  assert.equal(db.current('subject:5678').messages[0].content,'旧问题');
  assert.equal(db.current('overview').updated,f.now);
  assert.equal([...f.storage.keys()].filter(key=>key.includes('v1')).length,0);
  f.advance(2); assert.equal(f.open().list('subject:5678').length,0);
  f.advance(ChatSessions.WEEK); f.open(); assert.deepEqual([...f.storage.keys()],['other']);
});
test('switching during a request keeps replies attached to the original thread and persists selection', () => {
  const f = fixture(), db = f.open(), first = send(db,'subject:0812','第一条');
  db.select('subject:0812'); const second = send(db,'subject:0812','第二条');
  second.finish(); first.finish();
  const restored = f.open();
  assert.equal(restored.current('subject:0812').id,second.row.id);
  assert.equal(restored.list('subject:0812').length,2);
  for (const key of ['overview','subject:0830','word:0812']) assert.equal(restored.current(key).messages.length,0);
  restored.select('subject:0812',restored.threads.get(first.row.id));
  assert.equal(f.open().current('subject:0812').messages[0].content,'第一条');
});
test('late replies cannot recreate manually deleted, expired or cross-tab deleted conversations', () => {
  const f = fixture(), db = f.open();
  const first = send(db,'word:a'); db.remove(first.row); first.finish();
  const second = send(db,'word:b'); const other=f.open(); other.remove(other.current('word:b')); second.finish();
  const third = send(db,'word:c'); f.advance(ChatSessions.WEEK+1); third.finish(); db.sync();
  assert.equal(f.open().threads.size,0);
});
test('storage exhaustion keeps an in-memory conversation and surfaces an error', () => {
  let errors=0; const storage=new Storage(); storage.setItem=()=>{ throw Error('quota'); };
  const db = new ChatSessions(storage,()=>errors++);
  send(db,'overview').finish();db.sync();
  assert.equal(db.current('overview').messages.length,2); assert.ok(errors);
});
test('new conversation stays blank on reload and old history remains accessible until expiry', () => {
  const f = fixture(), db=f.open(); send(db,'overview').finish(); db.select('overview');
  const restored=f.open(); assert.equal(restored.current('overview').messages.length,0);
  assert.equal(restored.list('overview').length,1);
  f.advance(ChatSessions.WEEK+1); restored.sync(); assert.equal(f.storage.size,0);
});

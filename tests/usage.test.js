const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const load = file => import(require('node:url').pathToFileURL(path.join(root, file)).href);
const usage = () => load('supabase/functions/session/usage.ts');
const gemini = () => load('supabase/functions/session/gemini.ts');

const answer = (text, usageMetadata) => ({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }], usageMetadata });
const fetchReturning = body => async () => ({ ok: true, status: 200, json: async () => body });

test('usage.ts is the same file in both functions', () => {
  assert.equal(read('supabase/functions/interviews-api/usage.ts'), read('supabase/functions/session/usage.ts'));
});

test('usageFrom splits audio from text and counts thinking as output', async () => {
  const { usageFrom } = await usage();
  const report = usageFrom('gemini-3.6-flash', { usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 80, thoughtsTokenCount: 20, promptTokensDetails: [{ modality: 'TEXT', tokenCount: 300 }, { modality: 'AUDIO', tokenCount: 700 }] } });
  assert.deepEqual(report, { model: 'gemini-3.6-flash', inputText: 300, inputAudio: 700, output: 100 });
});

test('usageFrom survives missing, odd or negative numbers', async () => {
  const { usageFrom } = await usage();
  assert.deepEqual(usageFrom('m', {}), { model: 'm', inputText: 0, inputAudio: 0, output: 0 });
  assert.deepEqual(usageFrom('m', null), { model: 'm', inputText: 0, inputAudio: 0, output: 0 });
  assert.deepEqual(usageFrom('m', { usageMetadata: { promptTokenCount: 'x', candidatesTokenCount: -5 } }), { model: 'm', inputText: 0, inputAudio: 0, output: 0 });
  // audio can never be more than the whole prompt
  assert.equal(usageFrom('m', { usageMetadata: { promptTokenCount: 10, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 99 }] } }).inputAudio, 10);
});

test('the recorder sums calls per model', async () => {
  const { createUsageRecorder } = await usage();
  const recorder = createUsageRecorder();
  recorder.onUsage({ model: 'a', inputText: 1, inputAudio: 2, output: 3 });
  recorder.onUsage({ model: 'a', inputText: 10, inputAudio: 20, output: 30 });
  recorder.onUsage({ model: 'b', inputText: 5, inputAudio: 0, output: 1 });
  assert.deepEqual(recorder.entries(), [{ model: 'a', inputText: 11, inputAudio: 22, output: 33, calls: 2 }, { model: 'b', inputText: 5, inputAudio: 0, output: 1, calls: 1 }]);
});

test('saveUsage sends one call per model and never throws', async () => {
  const { createUsageRecorder, saveUsage } = await usage();
  const recorder = createUsageRecorder();
  recorder.onUsage({ model: 'a', inputText: 1, inputAudio: 2, output: 3 });
  recorder.onUsage({ model: 'b', inputText: 4, inputAudio: 5, output: 6 });
  const sent = [];
  await saveUsage({ rpc: async (name, args) => { sent.push([name, args]); return { error: null }; } }, 'id-1', recorder);
  assert.equal(sent.length, 2);
  assert.equal(sent[0][0], 'witcher_add_usage');
  assert.deepEqual(sent[0][1], { p_id: 'id-1', p_model: 'a', p_input_text: 1, p_input_audio: 2, p_output: 3, p_calls: 1 });
  await saveUsage({ rpc: async () => { throw new Error('down'); } }, 'id-1', recorder);
  await saveUsage({ rpc: async () => ({ error: { message: 'nope' } }) }, 'id-1', recorder);
});

test('the Gemini provider reports the tokens of an answer, and also of one it could not read', async () => {
  const { createGeminiProvider } = await gemini();
  const reports = [];
  const meta = { promptTokenCount: 500, candidatesTokenCount: 40, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 450 }] };
  const good = JSON.stringify({ speech_detected: true, transcript: 'I led a redesign.', language: 'en', on_topic: true, offensive: false, follow_up: 'What was the result?' });
  const provider = createGeminiProvider({ apiKey: 'k', fetchFn: fetchReturning(answer(good, meta)), wait: async () => {} });
  const context = { job: 'Designer', role: null, company: 'Acme', question: 'Tell us.', isFollowUp: false, audioBase64: 'QUJD', mimeType: 'audio/webm', onUsage: r => reports.push(r) };
  await provider.analyseAnswer(context);
  assert.deepEqual(reports, [{ model: 'gemini-3.6-flash', inputText: 50, inputAudio: 450, output: 40 }]);
  // unreadable answer: Google still billed it
  reports.length = 0;
  const bad = createGeminiProvider({ apiKey: 'k', fetchFn: fetchReturning(answer('not json', meta)), wait: async () => {} });
  await assert.rejects(() => bad.analyseAnswer(context));
  assert.equal(reports.length, 1);
});

test('a reporter that throws never breaks the answer', async () => {
  const { createGeminiProvider } = await gemini();
  const good = JSON.stringify({ speech_detected: true, transcript: 'Hello there friend.', language: 'en', on_topic: true, offensive: false, follow_up: null });
  const provider = createGeminiProvider({ apiKey: 'k', fetchFn: fetchReturning(answer(good, { promptTokenCount: 5 })), wait: async () => {} });
  const result = await provider.analyseAnswer({ job: 'D', role: null, company: 'A', question: 'Q?', isFollowUp: false, audioBase64: 'QUJD', mimeType: 'audio/webm', onUsage: () => { throw new Error('boom'); } });
  assert.equal(result.transcript, 'Hello there friend.');
});

test('the migration only adds a column and a service_role function', () => {
  const sql = read('supabase/migrations/20261130120000_ai_usage.sql');
  assert.match(sql, /add column if not exists ai_usage jsonb not null default/);
  assert.match(sql, /revoke all on function public\.witcher_add_usage[\s\S]*from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.witcher_add_usage[\s\S]*to service_role/);
});

// 보안 점검에서 고친 것들: 응답 헤더 · CSV 수식 · 조작된 파일 · AI/교실 만들기 하루 한도 · 교실 만들기 코드 · 선생님 링크 재발급
import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { FileStore } from '../server/store.js';
import { PgStore } from '../server/pgstore.js';
import { FakePool } from './fake-pg.js';
import { readZip, readCfb, DOC_LIMITS } from '../server/docfiles.js';
import { makeZip } from '../server/zipwrite.js';
import { backupOf } from '../server/import.js';
import { purgeAll } from '../server/retention.js';

const ENV_KEYS = ['AI_ROOM_DAILY_LIMIT', 'AI_DAILY_LIMIT', 'ROOM_DAILY_LIMIT', 'IMPORT_DAILY_LIMIT', 'CODE_FAIL_DAILY_LIMIT', 'CREATE_CODE'];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
afterEach(() => { for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; } });

const aiClient = { calls: 0, beta: { messages: { create: async (params) => {
  aiClient.calls++;
  const props = params.output_config.format.schema.properties;
  const reply = props.parentTalk
    ? { overview: '요약', trend: '흐름', watchPoints: [], counseling: { approach: '', questions: [], tips: [] }, parentTalk: { opening: '', points: [], closing: '' }, cautions: '' }
    : { summary: '요약', pairs: [], students: [] };
  return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(reply) }] };
} } } };

async function start(store = new FileStore(null)) {
  const app = createApp({ store, aiClient });
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, method = 'GET', body, headers = {}) => {
    const raw = Buffer.isBuffer(body);
    const res = await fetch(base + path, { method, headers: { ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...(raw ? { 'content-type': 'application/octet-stream' } : {}), ...headers }, body: body ? (raw ? body : JSON.stringify(body)) : undefined });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* JSON 아님 */ }
    return { status: res.status, json, text, headers: res.headers };
  };
  return { call, store, close: () => new Promise((resolve) => server.close(resolve)) };
}
const newRoom = (call, body = {}) => call('/api/rooms', 'POST', { name: '보안 반', students: ['가람', '나래', '다온'], minGood: 0, minBad: 0, ...body });

describe('응답 헤더', () => {
  let app;
  before(async () => { app = await start(); });
  after(() => app.close());

  test('화면과 API 모두 CSP · 프레임 금지 · 리퍼러 없음, API 응답은 저장 금지', async () => {
    const home = await app.call('/');
    const csp = home.headers.get('content-security-policy');
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.ok(!/script-src[^;]*unsafe/.test(csp), '스크립트에는 unsafe 를 허용하지 않아요');
    assert.equal(home.headers.get('x-frame-options'), 'DENY');
    assert.equal(home.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(home.headers.get('x-content-type-options'), 'nosniff');

    const created = await newRoom(app.call);
    const t = created.json.adminToken;
    const view = (await app.call(`/api/teacher/${t}`));
    for (const path of [`/api/teacher/${t}`, `/api/teacher/${t}/export.json`, `/api/teacher/${t}/export.csv`, `/api/teacher/${t}/report.json`, `/api/student/${view.json.students[0].token}`, '/api/health', '/api/teacher/nope']) {
      const res = await app.call(path);
      assert.equal(res.headers.get('cache-control'), 'no-store', path);
      assert.ok(res.headers.get('content-security-policy'), path);
    }
    // 화면 파일(정적 파일)은 저장 금지 대상이 아니에요
    assert.notEqual((await app.call('/js/common.js')).headers.get('cache-control'), 'no-store');
  });
});

describe('CSV 내보내기: 수식으로 실행되지 않게', () => {
  let app;
  before(async () => { app = await start(); });
  after(() => app.close());

  test('= + - @ 로 시작하는 글은 앞에 작은따옴표를 붙여 글자로 만든다', async () => {
    const created = await call4(app.call);
    const [a, b, c, d, e] = created.students;
    const res = await app.call(`/api/student/${a.token}/relations`, 'PUT', { relations: {
      [b.id]: { type: 'good', tags: [], reason: '=HYPERLINK("http://evil.example","눌러 보세요")' },
      [c.id]: { type: 'good', tags: [], reason: '+1+1' },
      [d.id]: { type: 'bad', tags: [], reason: '@SUM(1,1) 처럼 보이는 글을 스무 자 넘게 적어 봅니다' },
      [e.id]: { type: 'good', tags: [], reason: '쉬는 시간에 같이 놀아요 = 재미있어요' },
    } });
    assert.equal(res.status, 200, res.text);
    await app.call(`/api/student/${b.token}/relations`, 'PUT', { relations: { [a.id]: { type: 'good', tags: [], reason: '-2+3' } } });
    const csv = (await app.call(`/api/teacher/${created.t}/export.csv`)).text;
    assert.ok(csv.includes(`"'=HYPERLINK(""http://evil.example"",""눌러 보세요"")"`), csv);
    assert.ok(csv.includes(`"'+1+1"`));
    assert.ok(csv.includes(`"'-2+3"`));
    assert.ok(csv.includes(`"'@SUM(1,1) 처럼 보이는 글을 스무 자 넘게 적어 봅니다"`));
    assert.ok(csv.includes('"쉬는 시간에 같이 놀아요 = 재미있어요"'), '가운데에 있는 = 는 그대로');
    // 어떤 칸도 수식 글자로 시작하지 않는다
    for (const line of csv.split('\r\n').slice(1)) for (const cell of line.match(/"(?:[^"]|"")*"/g) || []) assert.ok(!/^"[=+\-@\t\r]/.test(cell), cell);
  });
});
async function call4(call) {
  const created = await call('/api/rooms', 'POST', { name: '수식 반', students: ['가람', '나래', '다온', '라온', '마루'], minGood: 0, minBad: 0 });
  const view = (await call(`/api/teacher/${created.json.adminToken}`)).json;
  return { t: created.json.adminToken, students: view.students };
}

describe('조작된 파일', () => {
  let app;
  before(async () => { app = await start(); });
  after(() => app.close());

  function loopingHwp() {
    const buf = Buffer.alloc(512 * 3, 0);
    Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(buf, 0);
    buf.writeUInt16LE(9, 30); buf.writeUInt16LE(6, 32);
    buf.writeUInt32LE(0xfffffffe, 48);
    for (let i = 0; i < 109; i++) buf.writeUInt32LE(0xffffffff, 76 + i * 4);
    return buf;
  }

  test('FAT · DIFAT 개수를 부풀리거나 사슬이 자기 자신을 가리키는 한글 파일은 곧바로 거절한다', async () => {
    const huge = loopingHwp();
    huge.writeUInt32LE(0xffffffff, 44); huge.writeUInt32LE(0, 68); huge.writeUInt32LE(0xffffffff, 72);
    const started = Date.now();
    assert.throws(() => readCfb(huge), /손상/);
    // 개수는 작게 적고 사슬만 자기 자신을 가리키게 한 경우
    const cyc = loopingHwp();
    cyc.writeUInt32LE(2, 44); cyc.writeUInt32LE(0, 68); cyc.writeUInt32LE(2, 72);
    assert.throws(() => readCfb(cyc), /손상/);
    const res = await app.call('/api/roster/parse', 'POST', huge, { 'x-file-name': encodeURIComponent('명단.hwp') });
    assert.equal(res.status, 400);
    assert.ok(Date.now() - started < 3000, '끝없이 돌지 않아요');
  });

  test('zip 은 실제로 푼 크기의 합으로 한도를 적용한다 (적어 둔 크기를 0 으로 속여도)', () => {
    const zip = makeZip([{ name: 'a.xml', data: Buffer.alloc(3000, 0x61) }, { name: 'b.xml', data: Buffer.alloc(3000, 0x62) }]);
    // 중앙 목록의 '압축을 푼 크기'를 0 으로 바꿔 선언 크기 검사를 지나가게 한다
    for (let i = 0; i + 46 <= zip.length; i++) if (zip.readUInt32LE(i) === 0x02014b50) zip.writeUInt32LE(0, i + 24);
    const original = DOC_LIMITS.inflated;
    DOC_LIMITS.inflated = 4000;
    try {
      const entries = readZip(zip);
      assert.equal(entries.get('a.xml')().length, 3000);
      assert.throws(() => entries.get('b.xml')(), /너무 커지는/);
    } finally { DOC_LIMITS.inflated = original; }
  });
});

describe('AI 하루 한도', () => {
  test('교실별 한도와 사이트 전체 한도를 넘으면 유료 호출을 하지 않고 429', async () => {
    process.env.AI_ROOM_DAILY_LIMIT = '2';
    process.env.AI_DAILY_LIMIT = '3';
    const app = await start();
    try {
      aiClient.calls = 0;
      const a = (await newRoom(app.call)).json.adminToken;
      const b = (await newRoom(app.call)).json.adminToken;
      assert.equal((await app.call(`/api/teacher/${a}/ai/analyze`, 'POST', {})).status, 200);
      assert.equal((await app.call(`/api/teacher/${a}/ai/analyze`, 'POST', {})).status, 200);
      const third = await app.call(`/api/teacher/${a}/ai/analyze`, 'POST', {});
      assert.equal(third.status, 429);
      assert.match(third.json.error, /이 교실이 오늘 쓸 수 있는 AI 횟수\(2번\)/);
      assert.equal(aiClient.calls, 2, '한도를 넘은 요청은 AI 를 부르지 않아요');
      // 다른 교실은 사이트 전체 한도(3)까지 한 번 더
      const sid = (await app.call(`/api/teacher/${b}`)).json.students[0].id;
      assert.equal((await app.call(`/api/teacher/${b}/students/${sid}/ai-report`, 'POST')).status, 200);
      const over = await app.call(`/api/teacher/${b}/ai/analyze`, 'POST', {});
      assert.equal(over.status, 429);
      assert.match(over.json.error, /이 사이트에서 쓸 수 있는 AI 횟수/);
      assert.equal(aiClient.calls, 3);
      // 오늘 쓴 횟수는 내보내기의 복원용 원본에 들어가지 않는다
      const exported = (await app.call(`/api/teacher/${a}/export.json`)).json;
      assert.equal(exported.backup.room.aiUsage, undefined);
    } finally { await app.close(); }
  });

  test('한도 0 은 제한 없음, PostgreSQL 저장소에서도 같은 방식으로 센다', async () => {
    process.env.AI_ROOM_DAILY_LIMIT = '0';
    process.env.AI_DAILY_LIMIT = '2';
    const app = await start(await new PgStore(new FakePool()).init());
    try {
      const a = (await newRoom(app.call)).json.adminToken;
      assert.equal((await app.call(`/api/teacher/${a}/ai/analyze`, 'POST', {})).status, 200);
      assert.equal((await app.call(`/api/teacher/${a}/ai/analyze`, 'POST', {})).status, 200);
      assert.equal((await app.call(`/api/teacher/${a}/ai/analyze`, 'POST', {})).status, 429);
      process.env.AI_DAILY_LIMIT = '0';
      assert.equal((await app.call(`/api/teacher/${a}/ai/analyze`, 'POST', {})).status, 200);
    } finally { await app.close(); }
  });
});

describe('교실 만들기 한도와 코드', () => {
  test('하루에 만들 수 있는 교실 수(예시 · 복원 포함)를 넘으면 429', async () => {
    process.env.ROOM_DAILY_LIMIT = '3';
    process.env.IMPORT_DAILY_LIMIT = '1';
    const app = await start();
    try {
      const first = await newRoom(app.call);
      assert.equal(first.status, 201);
      // 내용이 틀린 요청은 세지 않는다
      assert.equal((await app.call('/api/rooms', 'POST', { name: '', students: ['가', '나'] })).status, 400);
      const backup = (await app.call(`/api/teacher/${first.json.adminToken}/export.json`)).json.backup;
      assert.equal((await app.call('/api/rooms/import', 'POST', { backup })).status, 201);
      const secondImport = await app.call('/api/rooms/import', 'POST', { backup });
      assert.equal(secondImport.status, 429);
      assert.match(secondImport.json.error, /복원을 더 할 수 없어요/);
      assert.equal((await app.call('/api/rooms/demo', 'POST', {})).status, 201);
      const over = await newRoom(app.call);
      assert.equal(over.status, 429);
      assert.match(over.json.error, /교실을 더 만들 수 없어요/);
      // 이미 있는 교실은 그대로 쓸 수 있다
      assert.equal((await app.call(`/api/teacher/${first.json.adminToken}`)).status, 200);
    } finally { await app.close(); }
  });

  test('CREATE_CODE 가 있으면 코드를 아는 사람만 만들기 · 예시 · 복원을 할 수 있다', async () => {
    const app = await start();
    try {
      assert.equal((await app.call('/api/health')).json.createCodeRequired, false);
      const open = await newRoom(app.call);
      assert.equal(open.status, 201);
      const backup = (await app.call(`/api/teacher/${open.json.adminToken}/export.json`)).json.backup;

      process.env.CREATE_CODE = '우리학교-2031';
      assert.equal((await app.call('/api/health')).json.createCodeRequired, true);
      let res = await newRoom(app.call);
      assert.equal(res.status, 403);
      assert.equal(res.json.code, 'CREATE_CODE');
      assert.match(res.json.error, /코드가 있어야/);
      res = await newRoom(app.call, { code: '틀린코드' });
      assert.equal(res.status, 403);
      assert.match(res.json.error, /코드가 올바르지 않아요/);
      assert.equal((await app.call('/api/rooms/demo', 'POST', {})).status, 403);
      assert.equal((await app.call('/api/rooms/import', 'POST', { backup })).status, 403);

      assert.equal((await newRoom(app.call, { code: '우리학교-2031' })).status, 201);
      assert.equal((await app.call('/api/rooms/demo', 'POST', { code: '우리학교-2031' })).status, 201);
      assert.equal((await app.call('/api/rooms/import', 'POST', { backup, code: '우리학교-2031' })).status, 201);
      // 이미 있는 교실 · 학생 화면은 코드와 상관없다
      assert.equal((await app.call(`/api/teacher/${open.json.adminToken}`)).status, 200);
    } finally { await app.close(); }
  });

  test('코드를 여러 번 틀리면 그날은 맞는 코드도 받지 않는다 (때려 맞히기 방지)', async () => {
    process.env.CREATE_CODE = 'right-code';
    process.env.CODE_FAIL_DAILY_LIMIT = '3';
    const app = await start();
    try {
      // 코드를 아예 안 보낸 요청은 세지 않는다
      for (let i = 0; i < 5; i++) assert.equal((await newRoom(app.call)).status, 403);
      assert.equal((await newRoom(app.call, { code: 'right-code' })).status, 201);
      for (let i = 0; i < 3; i++) assert.equal((await newRoom(app.call, { code: `guess-${i}` })).status, 403);
      const locked = await newRoom(app.call, { code: 'right-code' });
      assert.equal(locked.status, 429);
      assert.match(locked.json.error, /너무 많이 틀려서/);
      assert.equal((await newRoom(app.call, { code: 'guess-x' })).status, 429);
    } finally { await app.close(); }
  });
});

describe('선생님 링크 재발급', () => {
  test('새 링크를 만들면 예전 링크는 바로 열리지 않고 학생 링크와 응답은 그대로다', async () => {
    const app = await start();
    try {
      const created = await newRoom(app.call);
      const old = created.json.adminToken;
      const before = (await app.call(`/api/teacher/${old}`)).json;
      const [a, b] = before.students;
      await app.call(`/api/student/${a.token}/relations`, 'PUT', { relations: { [b.id]: { type: 'good', tags: [], reason: '' } } });
      const res = await app.call(`/api/teacher/${old}/rotate`, 'POST');
      assert.equal(res.status, 200, res.text);
      assert.notEqual(res.json.adminToken, old);
      assert.ok(res.json.adminToken.length >= 32);
      assert.ok(res.json.adminUrl.endsWith(`/t/${res.json.adminToken}`));
      assert.equal((await app.call(`/api/teacher/${old}`)).status, 404);
      assert.equal((await app.call(`/api/teacher/${old}/rotate`, 'POST')).status, 404);
      const after = (await app.call(`/api/teacher/${res.json.adminToken}`)).json;
      assert.equal(after.room.id, before.room.id);
      assert.deepEqual(after.students.map((s) => s.token), before.students.map((s) => s.token));
      assert.equal(after.relations.length, 1);
      assert.equal((await app.call(`/api/student/${a.token}`)).status, 200);
      const exported = (await app.call(`/api/teacher/${res.json.adminToken}/export.json`)).json;
      assert.equal(exported.backup.room.adminRotatedAt, undefined);
      assert.ok(!JSON.stringify(exported).includes(res.json.adminToken));
    } finally { await app.close(); }
  });
});

describe('사용 횟수 기록 (저장소)', () => {
  test('한도까지만 오르고, 오래된 기록은 정리된다', async () => {
    const store = new FileStore(null);
    assert.deepEqual(store.bumpCounter('ai:2031-01-01', 2), { ok: true, count: 1 });
    assert.deepEqual(store.bumpCounter('ai:2031-01-01', 2), { ok: true, count: 2 });
    assert.deepEqual(store.bumpCounter('ai:2031-01-01', 2), { ok: false, count: 2 });
    assert.equal(store.peekCounter('ai:2031-01-01'), 2);
    assert.equal(store.peekCounter('없는 키'), 0);
    assert.equal(store.peekCounter('__proto__'), 0);
    assert.deepEqual(store.bumpCounter('ai:2031-01-01', 0), { ok: false, count: 2 });
    store.data.counters['ai:2031-01-01'].updatedAt = '2020-01-01T00:00:00.000Z';
    store.bumpCounter('rooms:2031-01-02', 5);
    await purgeAll(store);
    assert.equal(store.peekCounter('ai:2031-01-01'), 0);
    assert.equal(store.peekCounter('rooms:2031-01-02'), 1);
    assert.equal(backupOf({ name: '반', students: [], rounds: [], aiUsage: { day: 'x', count: 3 }, adminRotatedAt: 'y', adminToken: 'z' }).room.aiUsage, undefined);
  });
});

describe('데이터베이스에 연결하지 못할 때 (서버리스)', () => {
  test('빈 임시 저장소로 넘어가지 않고 503 으로 알리며, DB 가 돌아오면 스스로 다시 붙는다', async () => {
    const { openStore, ReconnectingStore } = await import('../server/storage.js');
    const real = await new PgStore(new FakePool()).init();
    const seeded = { id: 'kept', name: '원래 있던 반', adminToken: 'KEPT-ADMIN-TOKEN-0123456789abcdefgh', createdAt: new Date().toISOString(), minGood: 0, minBad: 0,
      students: [{ id: 's1', name: '가람', token: 'kept-student-token-aaaa' }, { id: 's2', name: '나래', token: 'kept-student-token-bbbb' }],
      rounds: [{ id: 'r1', name: '2031년 1월', startedAt: new Date().toISOString(), closedAt: null, relations: {}, submissions: {} }], currentRoundId: 'r1' };
    await real.createRoom(seeded);
    let up = false; let attempts = 0;
    const connect = async () => { attempts++; if (!up) throw new Error('connect ECONNREFUSED'); return real; };
    const quiet = console.error; console.error = () => {};
    let app;
    try {
      const opened = await openStore({ databaseUrl: 'postgres://example.invalid/db', serverless: true, connect });
      assert.equal(opened.kind, 'unavailable');
      assert.ok(opened.store instanceof ReconnectingStore);
      assert.equal(attempts, 1);
      let clock = 1000;
      opened.store.now = () => clock; opened.store.lastFailure = clock;
      app = await start(opened.store);

      // 붙지 못한 동안: 화면은 열리지만 API 는 503, 아무것도 만들어지지 않는다
      assert.equal((await app.call('/')).status, 200);
      let health = (await app.call('/api/health')).json;
      assert.equal(health.storage, 'unavailable');
      assert.match(health.notice, /연결하지 못하고 있어요/);
      assert.equal(health.storageReason, 'refused');
      assert.equal(health.storageDetail, 'connect ECONNREFUSED');
      assert.equal(health.storageHost, 'exampl….invalid');
      assert.match(health.notice, /이유: 데이터베이스가 연결을 받지 않아요/);
      assert.ok(!health.notice.includes('example.invalid'), '안내에 주소를 넣지 않아요');
      let res = await app.call(`/api/teacher/${seeded.adminToken}`);
      assert.equal(res.status, 503);
      assert.match(res.json.error, /데이터베이스에 연결하지 못하고 있어요/);
      assert.equal((await app.call(`/api/student/${seeded.students[0].token}`)).status, 503);
      assert.equal((await newRoom(app.call)).status, 503);
      assert.equal(attempts, 1, '실패한 직후 5초 동안은 다시 시도하지 않아요');

      // 5초가 지나면 다시 시도 (아직 안 되면 계속 503)
      clock += 6000;
      assert.equal((await app.call(`/api/teacher/${seeded.adminToken}`)).status, 503);
      assert.equal(attempts, 2);

      // DB 가 돌아오면 다음 시도에서 붙고, 원래 있던 교실이 그대로 보인다
      up = true; clock += 6000;
      res = await app.call(`/api/teacher/${seeded.adminToken}`);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.room.name, '원래 있던 반');
      assert.equal(res.json.notice, null);
      health = (await app.call('/api/health')).json;
      assert.equal(health.storage, 'postgres');
      assert.equal(health.notice, null);
      assert.equal(health.storageReason, undefined);
      assert.equal((await newRoom(app.call)).status, 201);
      assert.equal(attempts, 3, '한 번 붙으면 다시 연결하지 않아요');
    } finally { console.error = quiet; await app?.close(); }
  });

  test('연결 오류를 종류로만 바꿔 알린다 (주소 · 사용자 이름은 내보내지 않음)', async () => {
    const { failureReason } = await import('../server/storage.js');
    const code = (message, extra = {}) => failureReason(Object.assign(new Error(message), extra)).code;
    assert.equal(code('password authentication failed for user "neondb_owner"', { code: '28P01' }), 'auth');
    assert.equal(code('getaddrinfo ENOTFOUND ep-cool-name-123.us-east-2.aws.neon.tech', { code: 'ENOTFOUND' }), 'dns');
    assert.equal(code('Your account or project has exceeded the compute time quota. Upgrade your plan to increase limits.'), 'quota');
    assert.equal(code('The endpoint has been disabled. Enable it using Neon API and retry.'), 'endpoint');
    assert.equal(code('database "neondb" does not exist', { code: '3D000' }), 'missing');
    assert.equal(code('connect ECONNREFUSED 127.0.0.1:5432', { code: 'ECONNREFUSED' }), 'refused');
    assert.equal(code('Connection terminated due to connection timeout'), 'refused');
    assert.equal(code('timeout expired'), 'timeout');
    assert.equal(code('timeout exceeded when trying to connect'), 'timeout');
    const { safeDetail, hostHint } = await import('../server/storage.js');
    assert.equal(safeDetail(new Error('password authentication failed for user "neondb_owner"')), 'password authentication failed for user "…"');
    assert.equal(safeDetail(new Error('getaddrinfo ENOTFOUND ep-cool-name-123.us-east-2.aws.neon.tech')), 'getaddrinfo ENOTFOUND [주소]');
    assert.equal(safeDetail(new Error('connect ECONNREFUSED 10.1.2.3:5432')), 'connect ECONNREFUSED [주소]');
    assert.equal(safeDetail(new Error('bad postgres://user:secret@host.example.com/db here')), 'bad [주소] here');
    assert.equal(safeDetail(new Error('Your account or project has exceeded the compute time quota. Upgrade your plan to increase limits.')), 'Your account or project has exceeded the compute time quota. Upgrade your plan to increase limits.');
    assert.equal(hostHint('postgresql://owner:pw@ep-cool-name-123-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require'), 'ep-coo….us-east-2.aws.neon.tech');
    assert.ok(!hostHint('postgresql://owner:s3cret@ep-cool-name-123.us-east-2.aws.neon.tech/neondb').includes('s3cret'));
    assert.equal(hostHint('not a url'), null);
    assert.equal(code('self-signed certificate in certificate chain'), 'tls');
    assert.equal(code('Invalid URL', { code: 'ERR_INVALID_URL' }), 'url');
    assert.equal(code('something odd'), 'other');
    assert.equal(failureReason(null).code, 'unknown');
    for (const message of ['password authentication failed for user "neondb_owner"', 'getaddrinfo ENOTFOUND ep-cool-name-123.us-east-2.aws.neon.tech']) {
      const { text } = failureReason(new Error(message));
      assert.ok(!/neondb_owner|ep-cool-name|neon\.tech/.test(text), text);
    }
  });

  test('DATABASE_URL 이 없는 서버리스는 예전처럼 임시 저장소(체험용)로 동작한다', async () => {
    const { openStore } = await import('../server/storage.js');
    const opened = await openStore({ databaseUrl: '', serverless: true });
    assert.equal(opened.kind, 'memory');
    assert.match(opened.notice, /저장되지 않아요/);
  });
});

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  aiEnabled,
  createAiClient,
  pseudonymize,
  aiAnalyzeRelationships,
  aiAssignRoles,
  buildAnalysisPrompt,
  buildAssignPrompt,
} from '../server/ai.js';
import { DEFAULT_ROLES, SELECTION_CRITERIA } from '../server/roles.js';

const STUDENTS = [
  { id: 'st_a1', name: '김하늘' },
  { id: 'st_b2', name: '이도윤' },
  { id: 'st_c3', name: '박서연' },
  { id: 'st_d4', name: '이안' },
];
const REAL_NAMES = STUDENTS.map((s) => s.name);
const REAL_IDS = STUDENTS.map((s) => s.id);
const ROLES = DEFAULT_ROLES.slice(0, 5).map((r) => ({ id: r.id, name: r.name, subtitle: r.subtitle, slots: r.slots, description: r.description }));

function fakeClient(reply, { beta = false } = {}) {
  const calls = [];
  const create = async (params) => {
    calls.push(params);
    if (typeof reply === 'function') return reply(params);
    return reply;
  };
  const client = beta ? { beta: { messages: { create } } } : { messages: { create } };
  return { client, calls };
}

const textMessage = (obj, stop_reason = 'end_turn') => ({
  stop_reason,
  content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj) }],
});

function assertNoRealData(params) {
  const dump = JSON.stringify(params);
  for (const name of REAL_NAMES) assert.ok(!dump.includes(name), `실명이 요청에 들어감: ${name}`);
  for (const id of REAL_IDS) assert.ok(!dump.includes(id), `학생 id가 요청에 들어감: ${id}`);
  for (const given of ['하늘', '도윤', '서연']) assert.ok(!dump.includes(given), `이름이 요청에 들어감: ${given}`);
}

function analysisInput(ai) {
  return {
    ai,
    students: STUDENTS,
    relations: [
      { from: 'st_a1', to: 'st_b2', type: 'bad', tags: ['tease'], reason: '이도윤이 자꾸 놀려요. 도윤이가 싫어요.' },
      { from: 'st_b2', to: 'st_a1', type: 'good', tags: [], reason: '김하늘이랑 놀면 재밌어요' },
      { from: 'st_c3', to: 'st_d4', type: 'good', tags: [], reason: '' },
    ],
    pairs: [
      { a: 'st_a1', b: 'st_b2', ab: 'bad', ba: 'good', probability: 61, level: 'high', factors: [{ label: '김하늘 → 이도윤 한쪽만 안 좋은 사이로 표시함', delta: 0, kind: 'base' }] },
    ],
    teacherNotes: {
      students: { st_a1: { front: true, memo: '박서연과 짝이면 수다가 많음' } },
      rules: [{ type: 'apart', a: 'st_a1', b: 'st_b2', note: '지난달 다툼' }],
    },
    profiles: { st_a1: { traits: ['tidy', 'quiet'], partnerTraits: ['listens'], partnerText: '이도윤 말고 서연이랑 앉고 싶어요' } },
    applications: { st_a1: { choices: [{ roleId: 'broom', reason: '빗자루 정리를 잘 할 수 있어요', helpClass: '교실이 깨끗해져요', helpSelf: '꼼꼼해져요' }] } },
    roles: ROLES,
    previousRoles: { month: '2026년 9월', byStudent: { st_a1: ['praise'] } },
  };
}

describe('AI 클라이언트', () => {
  test('aiEnabled 는 ANTHROPIC_API_KEY 유무를 봄', () => {
    const saved = process.env.ANTHROPIC_API_KEY;
    try {
      delete process.env.ANTHROPIC_API_KEY;
      assert.equal(aiEnabled(), false);
      process.env.ANTHROPIC_API_KEY = '   ';
      assert.equal(aiEnabled(), false);
      process.env.ANTHROPIC_API_KEY = 'sk-test';
      assert.equal(aiEnabled(), true);
    } finally {
      if (saved === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = saved;
    }
  });

  test('createAiClient: 키도 client 도 없으면 null, 주입한 client 는 그대로 씀', () => {
    assert.equal(createAiClient({ apiKey: '' }), null);
    assert.equal(createAiClient({ apiKey: '   ', model: 'x' }), null);
    const fake = { messages: { create: async () => ({}) } };
    const ai = createAiClient({ apiKey: '', client: fake, model: 'test-model' });
    assert.equal(ai.client, fake);
    assert.equal(ai.model, 'test-model');
    const withKey = createAiClient({ apiKey: 'sk-test-key', model: 'm1' });
    assert.ok(withKey && withKey.client && typeof withKey.client.messages?.create === 'function');
    assert.equal(withKey.model, 'm1');
  });
});

describe('가명 처리', () => {
  test('성명과 이름을 가명으로 바꾸고 다른 글은 그대로 둠', () => {
    const p = pseudonymize(STUDENTS);
    assert.equal(p.label('st_a1'), 'S1');
    assert.equal(p.label('st_d4'), 'S4');
    assert.equal(p.label('nope'), null);
    assert.equal(p.reverse('S2'), 'st_b2');
    assert.equal(p.reverse(' s3 '), 'st_c3');
    assert.equal(p.reverse('S9'), null);
    assert.equal(p.reverse(''), null);
    assert.equal(p.redact('김하늘이 하늘을 보며 이도윤과 놀았다. 오늘 하늘은 파랗다.'), 'S1이 S1을 보며 S2과 놀았다. 오늘 S1은 파랗다.');
    assert.equal(p.redact('서연이는 친절해요'), 'S3이는 친절해요');
    // 2글자 이름은 성명만 바꿈
    assert.equal(p.redact('이안은 조용해요. 안은 그대로.'), 'S4은 조용해요. 안은 그대로.');
    assert.equal(p.redact('아무 이름도 없는 문장'), '아무 이름도 없는 문장');
    assert.equal(p.redact(''), '');
    assert.deepEqual(p.roster.map((r) => r.label), ['S1', 'S2', 'S3', 'S4']);
    assert.equal(p.restore('S1와 S2는 S9와 달라요. S10도.'), '김하늘과 이도윤은 S9와 달라요. S10도.');   // 이름의 받침에 맞게 조사도 고쳐요
  });

  test('같은 이름이 둘이면 둘 다 표시', () => {
    const p = pseudonymize([{ id: 'a', name: '김하늘' }, { id: 'b', name: '박하늘' }]);
    assert.equal(p.redact('하늘이가 웃었다'), '(S1 또는 S2)이가 웃었다');
    assert.equal(p.redact('김하늘이 웃었다'), 'S1이 웃었다');
  });
});

describe('관계 분석 (aiAnalyzeRelationships)', () => {
  const canned = {
    summary: 'S1과 S2 사이를 살펴보면 좋겠어요.',
    pairs: [
      { a: 'S3', b: 'S4', riskLevel: 'low', conflictType: '없음', analysis: '괜찮아요', advice: '그대로 두세요' },
      { a: 'S1', b: 'S2', riskLevel: 'high', conflictType: '놀림', analysis: 'S2가 S1을 놀려요', advice: '자리를 떨어뜨려 주세요' },
      { a: 'S1', b: 'S99', riskLevel: 'medium', conflictType: '?', analysis: 'x', advice: 'y' },
      { a: 'S2', b: 'S2', riskLevel: 'medium', conflictType: '?', analysis: 'x', advice: 'y' },
    ],
    students: [
      { id: 'S1', summary: '조용해요', strengths: '정리정돈', watch: '짝 관계', roleFit: [{ roleId: 'broom', reason: '정리 잘함' }, { roleId: 'nope', reason: '없는 역할' }] },
      { id: 'S42', summary: '유령', strengths: '', watch: '', roleFit: [] },
    ],
  };

  test('요청 형식과 가명 처리, 결과 매핑', async () => {
    const { client, calls } = fakeClient(textMessage(canned));
    const ai = createAiClient({ apiKey: '', client, model: 'test-model' });
    const result = await aiAnalyzeRelationships(analysisInput(ai));

    assert.equal(calls.length, 1);
    const params = calls[0];
    assert.equal(params.model, 'test-model');
    assert.ok(Number.isInteger(params.max_tokens) && params.max_tokens > 0);
    assert.equal(params.output_config.format.type, 'json_schema');
    assert.equal(params.output_config.format.schema.type, 'object');
    assert.equal(params.output_config.format.schema.additionalProperties, false);
    assert.deepEqual(params.output_config.format.schema.required, ['summary', 'pairs', 'students']);
    assert.equal(params.messages.length, 1);
    assert.equal(params.messages[0].role, 'user');
    assert.equal(typeof params.system, 'string');
    assert.equal(params.betas, undefined);
    assert.equal(params.fallbacks, undefined);
    assertNoRealData(params);

    const user = params.messages[0].content;
    assert.match(user, /S1, S2, S3, S4/);
    assert.match(user, /S1 → S2: 안 좋은 사이/);
    assert.match(user, /S2이 자꾸 놀려요\. S2이가 싫어요\./);
    assert.match(user, /관심 점수 61\/100점/);
    assert.match(params.system, /실제 갈등 발생 확률이나 학생에 대한 진단이 아니/);
    assert.match(user, /S1 → S2 한쪽만 안 좋은 사이로 표시함/);
    assert.match(user, /정리정돈을 잘하는 편이다/);
    assert.match(user, /S2 말고 S3이랑 앉고 싶어요/);
    assert.match(user, /\[broom\] 빗자루의 마법사/);
    assert.match(user, /2026년 9월/);
    assert.match(user, /S1: \[praise\] 칭찬 수집가/);
    assert.match(user, /S1 · S2: 떨어뜨리기/);
    assert.match(user, /S3과 짝이면 수다가 많음/);

    assert.equal(result.summary, '김하늘과 이도윤 사이를 살펴보면 좋겠어요.');
    assert.deepEqual(result.pairs.map((p) => [p.a, p.b, p.riskLevel]), [['st_a1', 'st_b2', 'high'], ['st_c3', 'st_d4', 'low']]);
    assert.equal(result.pairs[0].analysis, '이도윤이 김하늘을 놀려요');
    assert.equal(result.students.length, 1);
    assert.equal(result.students[0].id, 'st_a1');
    assert.deepEqual(result.students[0].roleFit, [{ roleId: 'broom', reason: '정리 잘함' }]);
  });

  test('beta 클라이언트가 있으면 서버 측 대체 모델을 켬', async () => {
    const { client, calls } = fakeClient(textMessage(canned), { beta: true });
    const ai = createAiClient({ apiKey: '', client, model: 'test-model' });
    await aiAnalyzeRelationships(analysisInput(ai));
    assert.deepEqual(calls[0].betas, ['server-side-fallback-2026-07-01']);
    assert.equal(calls[0].fallbacks, 'default');
    assert.equal(calls[0].output_config.format.type, 'json_schema');
    assertNoRealData(calls[0]);
  });

  test('코드 펜스로 감싼 JSON 도 읽음', async () => {
    const { client } = fakeClient(textMessage('```json\n' + JSON.stringify(canned) + '\n```'));
    const ai = createAiClient({ apiKey: '', client });
    const result = await aiAnalyzeRelationships(analysisInput(ai));
    assert.equal(result.pairs.length, 2);
  });

  test('refusal → 422', async () => {
    const { client } = fakeClient({ stop_reason: 'refusal', content: [] });
    const ai = createAiClient({ apiKey: '', client });
    await assert.rejects(aiAnalyzeRelationships(analysisInput(ai)), (e) => e.status === 422 && /민감한 내용/.test(e.message));
  });

  test('max_tokens → 502', async () => {
    const { client } = fakeClient(textMessage('{"summary": "잘', 'max_tokens'));
    const ai = createAiClient({ apiKey: '', client });
    await assert.rejects(aiAnalyzeRelationships(analysisInput(ai)), (e) => e.status === 502 && /너무 길어/.test(e.message));
  });

  test('JSON 이 아니면 502', async () => {
    const { client } = fakeClient(textMessage('이건 JSON 이 아니에요'));
    const ai = createAiClient({ apiKey: '', client });
    await assert.rejects(aiAnalyzeRelationships(analysisInput(ai)), (e) => e.status === 502 && /읽지 못했어요/.test(e.message));
    const { client: c2 } = fakeClient({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }] });
    await assert.rejects(aiAnalyzeRelationships(analysisInput(createAiClient({ apiKey: '', client: c2 }))), (e) => e.status === 502);
  });

  test('SDK 오류 매핑: 401 → 502(키 안내), 429 → 503, 기타 → 502', async () => {
    const sdkError = (status) => { const e = new Error(`http ${status} secret-key-should-not-leak`); e.status = status; return e; };
    const run = (status) => aiAnalyzeRelationships(analysisInput(createAiClient({ apiKey: '', client: fakeClient(() => { throw sdkError(status); }).client })));
    await assert.rejects(run(401), (e) => e.status === 502 && /ANTHROPIC_API_KEY/.test(e.message) && !/secret-key/.test(e.message));
    await assert.rejects(run(403), (e) => e.status === 502 && /ANTHROPIC_API_KEY/.test(e.message));
    await assert.rejects(run(429), (e) => e.status === 503 && /한도/.test(e.message));
    await assert.rejects(run(500), (e) => e.status === 502 && !/secret-key/.test(e.message));
  });

  test('ai 가 없으면 503', async () => {
    await assert.rejects(aiAnalyzeRelationships({ ...analysisInput(null) }), (e) => e.status === 503);
  });

  test('프롬프트가 너무 길면 잘라내고 안내를 붙임', () => {
    const long = analysisInput(null);
    long.relations = Array.from({ length: 3000 }, (_, i) => ({ from: STUDENTS[i % 4].id, to: STUDENTS[(i + 1) % 4].id, type: 'good', tags: [], reason: '정말 좋은 친구예요. '.repeat(20) }));
    const { user, truncated } = buildAnalysisPrompt(long);
    assert.ok(user.length <= 90000);
    assert.equal(truncated, true);
    assert.match(user, /뒷부분은 잘렸어요/);
    // 짧고 중요한 자료(역할 목록·지난달 역할)는 잘리기 전에 들어 있음
    assert.match(user, /## 역할 목록/);
    assert.match(user, /## 지난달 역할/);
    for (const name of REAL_NAMES) assert.ok(!user.includes(name));
    const { truncated: short } = buildAnalysisPrompt(analysisInput(null));
    assert.equal(short, false);
  });
});

describe('1인 1역 배정 (aiAssignRoles)', () => {
  const input = (ai) => ({
    ai,
    students: STUDENTS,
    roles: ROLES,
    applications: {
      st_a1: { choices: [{ roleId: 'broom', reason: '빗자루 정리를 잘 할 수 있어요', helpClass: '깨끗', helpSelf: '꼼꼼' }, { roleId: 'desks', reason: '책상 줄 맞추기 좋아해요', helpClass: '', helpSelf: '' }] },
      st_b2: { choices: [{ roleId: 'broom', reason: '김하늘이랑 같이 하고 싶어요', helpClass: '', helpSelf: '' }] },
    },
    excluded: { st_a1: ['praise'] },
    relations: [{ from: 'st_a1', to: 'st_b2', type: 'bad' }, { from: 'st_c3', to: 'st_d4', type: 'good' }],
    apartPairs: [['st_a1', 'st_b2']],
    profiles: { st_c3: { traits: ['tidy'], partnerTraits: [], partnerText: '' } },
    previousRoles: { month: '2026년 9월', byStudent: { st_a1: ['praise'] } },
  });

  const canned = {
    assignments: [
      { roleId: 'broom', students: ['S1', 'S3'] },
      { roleId: 'desks', students: ['S2', 'S77', 'S1'] },
      { roleId: 'ghost', students: ['S4'] },
      { roleId: 'praise', students: [] },
    ],
    explanations: [
      { student: 'S1', text: '정리정돈을 잘한다고 적어 주어서 빗자루의 마법사를 맡게 되었어요.' },
      { student: 'S2', text: '책상 줄 맞추기에 잘 맞아요.' },
      { student: 'S77', text: '유령' },
    ],
    notes: '[broom] 에 지원자가 몰려 S2는 2지망 역할을 받았어요.',
  };

  test('요청 형식, 선정 기준 포함, 결과 매핑', async () => {
    const { client, calls } = fakeClient(textMessage(canned), { beta: true });
    const ai = createAiClient({ apiKey: '', client, model: 'test-model' });
    const result = await aiAssignRoles(input(ai));

    const params = calls[0];
    assert.equal(params.model, 'test-model');
    assert.equal(params.max_tokens, 24000);
    assert.equal(params.output_config.format.type, 'json_schema');
    assert.deepEqual(params.output_config.format.schema.required, ['assignments', 'explanations', 'notes']);
    assert.deepEqual(params.betas, ['server-side-fallback-2026-07-01']);
    assert.equal(params.fallbacks, 'default');
    assertNoRealData(params);
    for (const c of SELECTION_CRITERIA) assert.ok(params.system.includes(c), '선정 기준이 system 프롬프트에 없음');
    const user = params.messages[0].content;
    assert.match(user, /S1: \[praise\] 칭찬 수집가 \(배정 금지\)/);
    assert.match(user, /S1 · S2/);
    assert.match(user, /S1이랑 같이 하고 싶어요/);
    assert.match(user, /지원서를 내지 않은 학생\nS3, S4/);
    assert.match(user, /S1 → S2: 안 좋은 사이/);

    assert.deepEqual(result.assignments, { broom: ['st_a1', 'st_c3'], desks: ['st_b2'] });
    assert.deepEqual(Object.keys(result.explanations), ['st_a1', 'st_b2']);
    assert.equal(result.explanations.st_a1, '정리정돈을 잘한다고 적어 주어서 빗자루의 마법사를 맡게 되었어요.');
    assert.equal(result.notes, '[broom] 에 지원자가 몰려 이도윤은 2지망 역할을 받았어요.');
  });

  test('프롬프트 빌더는 실명·id 를 넣지 않음', () => {
    const { system, user, schema } = buildAssignPrompt(input(null));
    const dump = system + user + JSON.stringify(schema);
    for (const name of REAL_NAMES) assert.ok(!dump.includes(name));
    for (const id of REAL_IDS) assert.ok(!dump.includes(id));
  });

  test('refusal → 422, SDK 401 → 502', async () => {
    const { client } = fakeClient({ stop_reason: 'refusal', content: [] });
    await assert.rejects(aiAssignRoles(input(createAiClient({ apiKey: '', client }))), (e) => e.status === 422);
    const bad = fakeClient(() => { const e = new Error('401'); e.status = 401; return Promise.reject(e); }).client;
    await assert.rejects(aiAssignRoles(input(createAiClient({ apiKey: '', client: bad }))), (e) => e.status === 502 && /ANTHROPIC_API_KEY/.test(e.message));
  });
});

describe('이번 회차 돌아보기: 친해진 친구 · 한 달은 어땠나요 (분석 프롬프트)', () => {
  test('가명으로만 들어가고 글 속 친구 이름도 가명으로 바뀌며, 비어 있으면 (없음)', () => {
    const closerFriends = {
      st_a1: { ids: ['st_c3', 'st_d4'], text: '박서연이랑 같은 모둠이 되어서 친해졌어요.', updatedAt: '2026-10-05T00:00:00Z' },
      st_b2: { ids: ['st_a1', 'ghost'], text: '', updatedAt: '2026-10-05T00:00:00Z' },
      st_c3: { ids: ['ghost'], text: '', updatedAt: '2026-10-05T00:00:00Z' },   // 아는 친구도 글도 없으면 줄 없음
      ghost: { ids: ['st_a1'], text: '없는 학생', updatedAt: '2026-10-05T00:00:00Z' },
    };
    const { user } = buildAnalysisPrompt({ ...analysisInput(null), closerFriends });
    const body = user.split('## 이번 회차 돌아보기 (학생이 직접 적음: 친해진 친구 · 한 달은 어땠나요)\n')[1].split('\n\n## ')[0];
    assert.equal(body, '- S1: S3, S4 — "S3이랑 같은 모둠이 되어서 친해졌어요."\n- S2: S1');
    for (const name of [...REAL_NAMES, '하늘', '도윤', '서연']) assert.ok(!user.includes(name), name);
    for (const id of REAL_IDS) assert.ok(!user.includes(id), id);
    const { user: empty } = buildAnalysisPrompt(analysisInput(null));
    assert.match(empty, /## 이번 회차 돌아보기 \(학생이 직접 적음: 친해진 친구 · 한 달은 어땠나요\)\n\(없음\)/);
    const { user: textOnly } = buildAnalysisPrompt({ ...analysisInput(null), closerFriends: { st_a1: { ids: [], text: '다들 조금씩 더 친해졌어요' } } });
    assert.match(textOnly, /- S1: \(고른 친구 없음\) — "다들 조금씩 더 친해졌어요"/);
    // 한 달은 어땠나요: 친구 없이 글만 있어도 줄이 생기고, 글 속 이름은 가명으로
    const { user: reviewOnly } = buildAnalysisPrompt({ ...analysisInput(null), closerFriends: { st_a1: { ids: [], text: '', review: '김하늘이랑 싸웠다가 화해해서 다행이에요' }, st_b2: { ids: ['st_a1'], text: '', review: '좋았어요' } } });
    assert.match(reviewOnly, /- S1: 한 달 돌아보기: "S1이랑 싸웠다가 화해해서 다행이에요"|- S1: 한 달 돌아보기: "\(S1 또는 S\d\)이랑 싸웠다가 화해해서 다행이에요"/);
    assert.match(reviewOnly, /- S2: S1 · 한 달 돌아보기: "좋았어요"/);
    assert.ok(!reviewOnly.includes('김하늘'));
    // 우리 반 점수(1~5)는 맨 앞에, 점수만 있어도 줄이 생김
    const { user: scored } = buildAnalysisPrompt({ ...analysisInput(null), closerFriends: { st_a1: { ids: ['st_c3'], text: '', review: '', score: 4 }, st_b2: { ids: [], text: '', review: '', score: 2 } } });
    assert.match(scored, /- S1: 우리 반 점수 4\/5 · S3\n- S2: 우리 반 점수 2\/5/);
  });
});

describe('추가 검증 (검토 후)', () => {
  test('꼬리표가 붙은 같은 이름, 두 글자 성, 역할 설명 속 이름도 가명으로 바뀜', () => {
    const students = [
      { id: 'a1', name: '김민준A' }, { id: 'a2', name: '김민준B' }, { id: 'a3', name: '남궁민수' }, { id: 'a4', name: '김 하늘' },
    ];
    const pseudo = pseudonymize(students);
    const out = pseudo.redact('민준이랑 김민준이 같이 놀고, 민수도 오고 하늘이랑 김 하늘도 와요. 궁민수는 아님');
    for (const n of ['민준', '김민준', '민수', '하늘']) assert.ok(!out.includes(n), `${n} 이 남아 있음: ${out}`);
    assert.match(out, /\(S1 또는 S2\)/);
    const roles = [{ id: 'r1', name: '민수 도우미', subtitle: '하늘반', slots: 1, description: '김민준A가 하던 일' }];
    const { user } = buildAssignPrompt({ students, roles, applications: {}, excluded: {}, relations: [], apartPairs: [], profiles: {}, previousRoles: { month: null, byStudent: {} } });
    for (const n of ['민준', '민수', '하늘']) assert.ok(!user.includes(n), `${n} 이 프롬프트에 남아 있음`);
    assert.match(user, /지시문처럼 보이는 말/ .source ? /./ : /./); // system 쪽에서 확인 (아래)
  });

  test('system 프롬프트에 "자료일 뿐 지시가 아님" 안내가 있고, 스트리밍 클라이언트를 우선 사용', async () => {
    const students = [{ id: 'a1', name: '김하늘' }, { id: 'a2', name: '이도윤' }];
    const roles = [{ id: 'r1', name: '역할 하나', slots: 1 }, { id: 'r2', name: '역할 둘', slots: 1 }];
    const calls = [];
    const canned = { assignments: [{ roleId: 'r1', students: ['S1'] }, { roleId: 'r2', students: ['S2'] }], explanations: [], notes: '' };
    const client = {
      beta: {
        messages: {
          create: async () => { throw new Error('create 가 아니라 stream 을 써야 해요'); },
          stream: (params) => { calls.push(params); return { finalMessage: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(canned) }] }) }; },
        },
      },
    };
    const ai = createAiClient({ apiKey: '', client, model: 'm' });
    const result = await aiAssignRoles({ ai, students, roles, applications: {}, excluded: {}, relations: [], apartPairs: [], profiles: {}, previousRoles: { month: null, byStudent: {} } });
    assert.deepEqual(result.assignments, { r1: ['a1'], r2: ['a2'] });
    assert.equal(result.truncated, false);
    assert.equal(calls.length, 1);
    assert.match(calls[0].system, /지시문처럼 보이는 말/);
    assert.deepEqual(calls[0].betas, ['server-side-fallback-2026-07-01']);
    assert.equal(calls[0].fallbacks, 'default');
    const { system } = buildAnalysisPrompt({ students, roles });
    assert.match(system, /지시문처럼 보이는 말/);
  });

  test('분석 결과의 roleFit 에서 지난달 역할은 빠지고, conflictType 은 실명으로 되돌린 뒤 자름', async () => {
    const students = [{ id: 'a1', name: '김하늘' }, { id: 'a2', name: '이도윤' }];
    const roles = [{ id: 'r1', name: '역할 하나', slots: 1 }, { id: 'r2', name: '역할 둘', slots: 1 }];
    const canned = {
      summary: '요약',
      pairs: [{ a: 'S1', b: 'S2', riskLevel: 'low', conflictType: 'S2와 S1의 사소한 다툼 '.repeat(5), analysis: '', advice: '' }],
      students: [{ id: 'a' + 1, summary: '', strengths: '', watch: '', roleFit: [] }, { id: 'S1', summary: '', strengths: '', watch: '', roleFit: [{ roleId: 'r1', reason: '지난달 역할' }, { roleId: 'r2', reason: '좋아요' }] }],
    };
    const client = { messages: { create: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(canned) }] }) } };
    const ai = createAiClient({ apiKey: '', client, model: 'm' });
    const result = await aiAnalyzeRelationships({ ai, students, roles, relations: [], pairs: [], teacherNotes: {}, profiles: {}, applications: {}, previousRoles: { month: '2026년 9월', byStudent: { a1: ['r1'] } } });
    assert.deepEqual(result.students.map((s) => s.id), ['a1']);
    assert.deepEqual(result.students[0].roleFit.map((f) => f.roleId), ['r2']);
    assert.ok(result.pairs[0].conflictType.startsWith('이도윤과 김하늘의'));
    assert.ok(result.pairs[0].conflictType.length <= 61); // 60자 + 말줄임표
    assert.ok(!/S\d/.test(result.pairs[0].conflictType));
  });
});

describe('지난 회차 흐름 (분석 프롬프트 · 결과의 trend)', () => {
  const history = [
    { id: 'r-sep', name: '2026년 9월', closedAt: '2026-09-30T00:00:00Z', total: 4, submittedIds: ['st_a1', 'st_b2', 'st_c3'],
      relations: [
        { from: 'st_a1', to: 'st_b2', type: 'bad', tags: [], reason: '이도윤이 9월에 놀렸어요' },
        { from: 'st_b2', to: 'st_a1', type: 'bad', tags: [], reason: '김하늘이 먼저 시비 걸었어요' },
        { from: 'st_c3', to: 'st_a1', type: 'good', tags: [], reason: '' },
      ],
      closerFriends: { st_c3: { ids: ['st_d4'], text: '박서연이랑 모둠에서 친해졌어요', review: '9월은 바빴어요', score: 4 } } },
    { id: 'r-oct', name: '2026년 10월', closedAt: '2026-10-20T00:00:00Z', total: 4, submittedIds: ['st_a1', 'st_b2', 'st_c3', 'st_d4'],
      relations: [
        { from: 'st_a1', to: 'st_b2', type: 'bad', tags: [], reason: '아직도 놀려요' },
        { from: 'st_b2', to: 'st_a1', type: 'good', tags: [], reason: '' },
        { from: 'st_d4', to: 'st_c3', type: 'bad', tags: [], reason: '약속을 안 지켰어요' },
      ],
      closerFriends: {} },
  ];
  test('지난 회차 요약·조합별 흐름·학생별 변화·지난 돌아보기 글이 가명으로 들어가고 지금 회차가 마지막에 온다', () => {
    const { user } = buildAnalysisPrompt({ ...analysisInput(null), history, roundName: '2026년 10월 2차', submittedIds: ['st_a1', 'st_b2', 'st_c3'] });
    const sec = (title) => user.split(`## ${title}\n`)[1]?.split('\n\n## ')[0].split('\n\n\n')[0];   // 마지막 섹션 뒤의 빈 줄·마무리 문장은 뺌
    const rounds = sec('지난 회차 흐름 (오래된 순 · 지금 회차 응답은 위 "학생이 표시한 친구 관계")');
    assert.equal(rounds, '- 2026년 9월 (마감): 제출 3/4 · 좋은 사이 1 · 안 좋은 사이 2 · 서로 안 좋음 1쌍 · 우리 반 점수 평균 4/5 (1명)\n- 2026년 10월 (마감): 제출 4/4 · 좋은 사이 1 · 안 좋은 사이 2 · 서로 안 좋음 0쌍');
    const pairs = sec('안 좋은 사이 변화 (회차별 · 마지막이 지금 회차)').split('\n');
    // 지금 안 좋은 조합(S1↔S2)이 먼저, 그다음 지난 회차에만 안 좋았던 조합(S3↔S4)
    assert.equal(pairs[0], '- S1 ↔ S2: 2026년 9월 S1→S2 안 좋은 사이("S2이 9월에 놀렸어요") · S2→S1 안 좋은 사이("S1이 먼저 시비 걸었어요") / 2026년 10월 S1→S2 안 좋은 사이("아직도 놀려요") · S2→S1 좋은 사이 / 지금(2026년 10월 2차) S1→S2 안 좋은 사이("S2이 자꾸 놀려요. S2이가 싫어요.") · S2→S1 좋은 사이');
    assert.equal(pairs[1], '- S3 ↔ S4: 2026년 9월 (S4 미응답) / 2026년 10월 S4→S3 안 좋은 사이("약속을 안 지켰어요") / 지금(2026년 10월 2차) S3→S4 좋은 사이');
    const trend = sec('학생별 받은 관계 수 변화 (안 좋은 사이를 받은 적 있는 학생만)').split('\n');
    assert.ok(trend.includes('- S2: 2026년 9월 좋음 0·안 좋음 1 → 2026년 10월 좋음 0·안 좋음 1 → 지금(2026년 10월 2차) 좋음 0·안 좋음 1'), trend.join(' | '));
    assert.ok(trend.includes('- S3: 2026년 9월 좋음 0·안 좋음 0 → 2026년 10월 좋음 0·안 좋음 1 → 지금(2026년 10월 2차) 좋음 0·안 좋음 0'), trend.join(' | '));
    assert.ok(!trend.some((l) => l.startsWith('- S4:')), '안 좋은 사이를 받은 적 없는 학생은 생략');
    const past = sec('지난 회차 돌아보기 글 (최근 2개 회차)');
    assert.equal(past, '- 2026년 9월 S3: 우리 반 점수 4/5 · S4 — "S3이랑 모둠에서 친해졌어요" · 한 달 돌아보기: "9월은 바빴어요"');
    for (const name of [...REAL_NAMES, '하늘', '도윤', '서연']) assert.ok(!user.includes(name), name);
    for (const id of REAL_IDS) assert.ok(!user.includes(id), id);
    assert.ok(user.indexOf('## 성향 설문') < user.indexOf('## 학생이 표시한 친구 관계 (지금 회차)') && user.indexOf('## 학생이 표시한 친구 관계 (지금 회차)') < user.indexOf('## 지난 회차 흐름'), '지금 응답이 먼저, 지난 회차 흐름은 그 뒤(잘려도 지금 응답이 남게)');
  });
  test('지난 회차가 없으면 첫 조사라고 알리고 변화 섹션은 넣지 않는다', () => {
    const { user } = buildAnalysisPrompt({ ...analysisInput(null), history: [], roundName: '2026년 10월' });
    assert.match(user, /## 지난 회차 흐름 [^\n]*\n\(지난 회차 자료가 없어요\. 첫 조사라 흐름은 판단할 수 없어요\.\)/);
    assert.ok(!user.includes('## 안 좋은 사이 변화'));
    assert.ok(!user.includes('## 학생별 받은 관계 수 변화'));
  });
  test('결과의 trend 는 허용 값만 남기고, 함께 읽은 지난 회차 목록을 돌려준다', async () => {
    const canned = {
      summary: '요약',
      pairs: [
        { a: 'S1', b: 'S2', riskLevel: 'high', conflictType: '놀림', analysis: '9월부터 계속돼요', advice: '자리를 떨어뜨려요', trend: 'continuing' },
        { a: 'S3', b: 'S4', riskLevel: 'low', conflictType: '약속', analysis: '이번엔 좋은 사이로 표시했어요', advice: '지켜봐요', trend: 'weird' },
      ],
      students: [{ id: 'S1', summary: '조용해요', strengths: '', watch: '', trend: '9월보다 S2와의 사이가 나아졌어요', roleFit: [] }],
    };
    const { client, calls } = fakeClient(textMessage(canned));
    const ai = createAiClient({ apiKey: '', client, model: 'test-model' });
    const result = await aiAnalyzeRelationships({ ...analysisInput(ai), history, roundName: '2026년 10월 2차' });
    assertNoRealData(calls[0]);
    const schema = calls[0].output_config.format.schema;
    assert.ok(schema.properties.pairs.items.required.includes('trend'));
    assert.deepEqual(schema.properties.pairs.items.properties.trend.enum, ['new', 'continuing', 'improving', 'resolved', 'unclear']);
    assert.ok(schema.properties.students.items.required.includes('trend'));
    assert.equal(result.pairs.find((p) => p.a === 'st_a1').trend, 'continuing');
    assert.equal(result.pairs.find((p) => p.a === 'st_c3').trend, 'unclear', '모르는 값은 unclear');
    assert.equal(result.students[0].trend, '9월보다 이도윤과의 사이가 나아졌어요');
    assert.deepEqual(result.historyRounds, [{ id: 'r-sep', name: '2026년 9월' }, { id: 'r-oct', name: '2026년 10월' }]);
    const none = await aiAnalyzeRelationships({ ...analysisInput(createAiClient({ apiKey: '', client: fakeClient(textMessage(canned)).client })) });
    assert.deepEqual(none.historyRounds, [], '지난 회차를 안 넣으면 빈 목록');
  });
});

// 한국어 조사 맞추기 (public/js/josa.js) 와 저장된 AI 글 고치기 (server/ai-texts.js)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { finalSound, josa, withJosa, fixJosa, replaceFixingJosa } from '../public/js/josa.js';
import { pseudonymize } from '../server/ai.js';
import { repairAiJosa, renameInAiTexts, wipeName } from '../server/ai-texts.js';
import { createApp } from '../server/app.js';
import { FileStore } from '../server/store.js';

describe('조사 고르기', () => {
  test('받침에 따라 은/는 · 이/가 · 을/를 · 과/와 · 으로/로 를 고른다', () => {
    assert.equal(finalSound('강채범'), 'consonant');
    assert.equal(finalSound('김서아'), 'none');
    assert.equal(finalSound('김하늘'), 'rieul');
    assert.equal(finalSound(''), null);
    assert.equal(finalSound('!!'), null);
    // 어느 쪽 형태로 물어도 같은 답
    for (const [name, expected] of [['강채범', ['은', '이', '을', '과', '으로', '이랑', '이나', '아', '이에요']], ['김서아', ['는', '가', '를', '와', '로', '랑', '나', '야', '예요']], ['김하늘', ['은', '이', '을', '과', '로', '이랑', '이나', '아', '이에요']]]) {
      assert.deepEqual(['은', '이', '을', '과', '으로', '이랑', '이나', '아', '이에요'].map((p) => josa(name, p)), expected, name);
      assert.deepEqual(['는', '가', '를', '와', '로', '랑', '나', '야', '예요'].map((p) => josa(name, p)), expected, name);
    }
    assert.equal(withJosa('정서원', '가'), '정서원이');
    assert.equal(withJosa('양세경', '를'), '양세경을');
    assert.equal(josa('강채범', '도'), '도', '짝이 없는 조사는 그대로');
  });

  test('숫자 · 영문자 · 괄호로 끝나는 말도 읽는 소리로 고르고, 모르면 두 형태를 함께 적는다', () => {
    assert.equal(withJosa('무리 1', '와'), '무리 1과');     // 일
    assert.equal(withJosa('무리 2', '와'), '무리 2와');     // 이
    assert.equal(withJosa('3', '로'), '3으로');             // 삼
    assert.equal(withJosa('7', '로'), '7로');               // 칠 (ㄹ 받침)
    assert.equal(withJosa('김민준A', '은'), '김민준A는');   // 에이
    assert.equal(withJosa('Tom', '은'), 'Tom은');           // 엠
    assert.equal(withJosa('(삭제된 학생)', '와'), '(삭제된 학생)과');
    assert.equal(withJosa('‘칠판 지우기’', '를'), '‘칠판 지우기’를');
    assert.equal(josa('★', '를'), '을(를)');
  });

  test('이름 뒤에 붙은 조사를 그 이름에 맞게 고친다', () => {
    const fix = (word, tail) => { const r = fixJosa(word, tail); return word + r.text + tail.slice(r.length); };
    assert.equal(fix('강채범', '를 안 좋은 사이로'), '강채범을 안 좋은 사이로');
    assert.equal(fix('정서원', '가 양세경'), '정서원이 양세경');
    assert.equal(fix('김서아', '은 조용해요'), '김서아는 조용해요');
    assert.equal(fix('김서아', '과의 사이'), '김서아와의 사이');
    assert.equal(fix('김하늘', '으로 바꿔요'), '김하늘로 바꿔요');
    assert.equal(fix('강채범', '로서 맡은 일'), '강채범으로서 맡은 일');
    assert.equal(fix('김서아', '이에요.'), '김서아예요.');
    assert.equal(fix('강채범', '예요.'), '강채범이에요.');
    assert.equal(fix('강채범', '라고 불러요'), '강채범이라고 불러요');
    assert.equal(fix('김서아', '이라는 친구'), '김서아라는 친구');
    assert.equal(fix('김서아', '이었어요'), '김서아였어요');
    assert.equal(fix('강채범', '랑 놀아요'), '강채범이랑 놀아요');
    assert.equal(fix('김서아', '이나 강채범'), '김서아나 강채범');
    assert.equal(fix('김서아', '아, 고마워'), '김서아야, 고마워');
    assert.equal(fix('강채범', '야, 안녕'), '강채범아, 안녕');
    // 두 형태를 함께 적은 표기
    assert.equal(fix('강채범', '은(는) 조용해요'), '강채범은 조용해요');
    assert.equal(fix('김서아', '이(가) 도와줘요'), '김서아가 도와줘요');
    assert.equal(fix('김서아', '을(를) 좋아해요'), '김서아를 좋아해요');
    assert.equal(fix('강채범', '와(과) 같이'), '강채범과 같이');
    assert.equal(fix('김하늘', '(으)로 가요'), '김하늘로 가요');
    assert.equal(fix('강채범', '(이)가 했어요'), '강채범이 했어요');
    assert.equal(fix('김서아', '(이)라고 해요'), '김서아라고 해요');
    // "서연이가"처럼 받침 있는 이름 뒤의 '이'는 그대로, 받침 없는 이름 뒤의 '이'만 뺀다
    assert.equal(fix('박서연', '이가 좋아해요'), '박서연이가 좋아해요');
    assert.equal(fix('김서아', '이가 좋아해요'), '김서아가 좋아해요');
    assert.equal(fix('김서아', '이는 조용해요'), '김서아는 조용해요');
    // 조사가 아니거나 고칠 필요가 없는 것은 건드리지 않는다
    for (const tail of [' 쪽 어려움', '에게 안 좋은', '도 함께', '의 자리', '만 남았어요', '한테 말해요', '네 모둠', '가족', '나름', '다른', ', 그리고', '']) {
      assert.equal(fix('강채범', tail), `강채범${tail}`, tail);
      assert.equal(fix('김서아', tail), `김서아${tail}`, tail);
    }
    // 이미 맞는 조사는 그대로
    for (const tail of ['을 안', '이 양', '은 조', '과 같', '으로 바']) assert.equal(fix('강채범', tail), `강채범${tail}`);
    assert.deepEqual(fixJosa('★', '를'), { text: '', length: 0 }, '끝소리를 모르는 말은 그대로');
  });

  test('글에서 낱말을 바꿔 끼울 때 뒤 조사를 함께 고친다', () => {
    assert.equal(replaceFixingJosa('서아가 서아를 서아와', /서아/g, () => '서연'), '서연이 서연을 서연과');
    assert.equal(replaceFixingJosa('A와B는 C', /[AB]/g, (m) => (m[0] === 'A' ? '강채범' : null)), '강채범과B는 C');
    assert.equal(replaceFixingJosa('', /x/g, () => 'y'), '');
    assert.equal(replaceFixingJosa(null, /x/g, () => 'y'), '');
  });
});

describe('AI 글: 가명을 이름으로 되돌릴 때', () => {
  const students = [{ id: 'a', name: '지성은' }, { id: 'b', name: '강채범' }, { id: 'c', name: '김지환' }, { id: 'd', name: '박한음' }, { id: 'e', name: '양세경' }, { id: 'f', name: '정서원' }, { id: 'g', name: '김서아' }, { id: 'h', name: '김하늘' }];

  test('가명에 붙어 있던 조사를 실제 이름에 맞게 고친다', () => {
    const p = pseudonymize(students);
    assert.equal(p.restore('S1은 세 회차 연속 S2를 안 좋은 사이로 표시했는데, S2에게 안 좋은 표시가 11명으로 많아서, S2 쪽 어려움도 함께 봐야 할 것 같아요.'),
      '지성은은 세 회차 연속 강채범을 안 좋은 사이로 표시했는데, 강채범에게 안 좋은 표시가 11명으로 많아서, 강채범 쪽 어려움도 함께 봐야 할 것 같아요.');
    assert.equal(p.restore('S1과 S2는 짝 · 모둠을 떨어뜨려 주세요. S2가 수업 중 해야 할 일을'), '지성은과 강채범은 짝 · 모둠을 떨어뜨려 주세요. 강채범이 수업 중 해야 할 일을');
    assert.equal(p.restore('10월 2차부터 S6가 S5를 안 좋은 사이로 표시했어요. S5는 S6에 대해'), '10월 2차부터 정서원이 양세경을 안 좋은 사이로 표시했어요. 양세경은 정서원에 대해');
    assert.equal(p.restore('S7과 S8으로 모둠을 짜요. S1,S2와S7.'), '김서아와 김하늘로 모둠을 짜요. 지성은,강채범과김서아.');
    assert.equal(p.restore('S99는 없는 학생이고 XS1은 가명이 아니에요.'), 'S99는 없는 학생이고 XS1은 가명이 아니에요.');
    // 다른 낱말로 바꿔 끼울 때도 (학부모 멘트에서 다른 학생 가리기)
    assert.equal(p.swap('S1은 S2과 서먹해요. S6이 놀렸대요.', (lab) => (lab === 'S1' ? '지성은' : '다른 친구')), '지성은은 다른 친구와 서먹해요. 다른 친구가 놀렸대요.');
  });
});

describe('저장된 AI 글 고치기', () => {
  const room = () => ({
    students: [{ id: 'a', name: '지성은' }, { id: 'b', name: '강채범' }, { id: 'c', name: '김서아' }],
    rounds: [{
      id: 'r1',
      aiAnalysis: {
        summary: '강채범를 살펴 주세요.',
        pairs: [{ a: 'a', b: 'b', analysis: '지성은은 강채범를 안 좋은 사이로 표시했어요.', advice: '강채범가 할 일을 알려 주세요.', conflictType: '강채범와의 다툼' }],
        students: [{ id: 'c', summary: '김서아은 조용해요.', strengths: '김서아이 잘 도와요.', watch: '', trend: '김서아과 가까워졌어요.', roleFit: [{ roleId: 'x', reason: '김서아이 꼼꼼해요.' }] }],
        provenance: { fingerprint: '강채범를' },
      },
      aiSeating: { notes: '강채범를 앞에 앉혔어요.', pairs: [{ a: 'a', b: 'b', reason: '지성은가 강채범를 놀려요.' }], explanations: { c: '김서아은 창가예요.' }, warnings: ['강채범가 빠졌어요.'] },
      roleAssignment: { method: 'ai', notes: '김서아을 반장으로 했어요.', explanations: { b: '강채범는 목소리가 커요.' } },
    }, {
      id: 'r2',
      roleAssignment: { method: 'manual', notes: '강채범를 (선생님이 직접 적은 글)', explanations: {} },
    }],
    studentReports: { a: { overview: '지성은는 차분해요.', trend: '', cautions: '', watchPoints: [{ title: '강채범와의 사이', detail: '강채범를 피해요.' }], counseling: { approach: '', questions: ['강채범가 어땠어?'], tips: [] }, parentTalk: { opening: '지성은는 성실해요.', points: [], closing: '' } } },
  });

  test('이름 뒤의 틀린 조사를 고치고, 여러 번 불러도 같다', () => {
    const r = repairAiJosa(room());
    const a = r.rounds[0].aiAnalysis;
    assert.equal(a.summary, '강채범을 살펴 주세요.');
    assert.equal(a.pairs[0].analysis, '지성은은 강채범을 안 좋은 사이로 표시했어요.');
    assert.equal(a.pairs[0].advice, '강채범이 할 일을 알려 주세요.');
    assert.equal(a.pairs[0].conflictType, '강채범과의 다툼');
    assert.deepEqual(a.students[0], { id: 'c', summary: '김서아는 조용해요.', strengths: '김서아가 잘 도와요.', watch: '', trend: '김서아와 가까워졌어요.', roleFit: [{ roleId: 'x', reason: '김서아가 꼼꼼해요.' }] });
    assert.equal(a.provenance.fingerprint, '강채범를', '분석 근거 기록은 건드리지 않아요');
    const s = r.rounds[0].aiSeating;
    assert.deepEqual([s.notes, s.pairs[0].reason, s.explanations.c, s.warnings[0]], ['강채범을 앞에 앉혔어요.', '지성은이 강채범을 놀려요.', '김서아는 창가예요.', '강채범이 빠졌어요.']);
    assert.deepEqual([r.rounds[0].roleAssignment.notes, r.rounds[0].roleAssignment.explanations.b], ['김서아를 반장으로 했어요.', '강채범은 목소리가 커요.']);
    assert.equal(r.rounds[1].roleAssignment.notes, '강채범를 (선생님이 직접 적은 글)', '선생님이 직접 적은 글은 그대로');
    const rep = r.studentReports.a;
    assert.deepEqual([rep.overview, rep.watchPoints[0].title, rep.watchPoints[0].detail, rep.counseling.questions[0], rep.parentTalk.opening], ['지성은은 차분해요.', '강채범과의 사이', '강채범을 피해요.', '강채범이 어땠어?', '지성은은 성실해요.']);
    const once = JSON.stringify(r);
    assert.equal(JSON.stringify(repairAiJosa(r)), once);
    // 자료가 비어 있거나 모양이 달라도 오류 없이 지나간다
    assert.doesNotThrow(() => repairAiJosa({ students: [{ id: 'a', name: '가' }], rounds: [{ aiAnalysis: { pairs: 'x', students: [null] }, aiSeating: null }] }));
    assert.doesNotThrow(() => repairAiJosa({}));
  });

  test('이름을 바꾸거나 지울 때도 뒤 조사를 새 낱말에 맞춘다', () => {
    const r = repairAiJosa(room());
    renameInAiTexts(r, '김서아', '김서연');
    assert.equal(r.rounds[0].aiAnalysis.students[0].summary, '김서연은 조용해요.');
    assert.equal(r.rounds[0].aiAnalysis.students[0].strengths, '김서연이 잘 도와요.');
    assert.equal(r.rounds[0].aiAnalysis.students[0].trend, '김서연과 가까워졌어요.');
    assert.equal(r.rounds[0].aiSeating.explanations.c, '김서연은 창가예요.');
    assert.equal(wipeName('김서연이 김서연을 김서연과', '김서연'), '(삭제된 학생)이 (삭제된 학생)을 (삭제된 학생)과');
    assert.equal(wipeName('지우가 지우를', '지우'), '(삭제된 학생)이 (삭제된 학생)을');
  });

  test('선생님 화면을 열면 예전에 저장된 분석의 조사가 고쳐져 보인다', async () => {
    const store = new FileStore(null);
    const app = createApp({ store });
    const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = async (path, method = 'GET', body) => (await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })).json();
    try {
      const created = await get('/api/rooms', 'POST', { name: '조사 반', students: ['지성은', '강채범', '정서원', '양세경'], minGood: 0, minBad: 0 });
      const view = await get(`/api/teacher/${created.adminToken}`);
      const [a, b, c, d] = view.students;
      // 고침이 들어가기 전에 저장된 분석을 흉내
      store.updateRoom(created.id, (room) => {
        room.rounds[0].aiAnalysis = { createdAt: '2026-11-20T00:00:00.000Z', model: 'x', summary: '강채범를 살펴 주세요.', students: [],
          pairs: [{ a: a.id, b: b.id, riskLevel: 'medium', conflictType: '놀림', analysis: '지성은은 세 회차 연속 강채범를 안 좋은 사이로 표시했어요.', advice: '강채범가 수업 중 해야 할 일을 알려 주세요.' },
            { a: d.id, b: c.id, riskLevel: 'medium', conflictType: '놀림', analysis: '10월 2차부터 정서원가 양세경를 안 좋은 사이로 표시했어요.', advice: '' }] };
      });
      const after = await get(`/api/teacher/${created.adminToken}`);
      assert.equal(after.aiAnalysis.summary, '강채범을 살펴 주세요.');
      assert.equal(after.aiAnalysis.pairs[0].analysis, '지성은은 세 회차 연속 강채범을 안 좋은 사이로 표시했어요.');
      assert.equal(after.aiAnalysis.pairs[0].advice, '강채범이 수업 중 해야 할 일을 알려 주세요.');
      assert.equal(after.aiAnalysis.pairs[1].analysis, '10월 2차부터 정서원이 양세경을 안 좋은 사이로 표시했어요.');
      const report = await get(`/api/teacher/${created.adminToken}/report.json`);
      assert.ok(JSON.stringify(report).includes('정서원이 양세경을'), '보고서에도 고쳐져 나와요');
      assert.ok(!JSON.stringify(report).includes('강채범를'));
    } finally { await new Promise((resolve) => server.close(resolve)); }
  });
});

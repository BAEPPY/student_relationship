import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { balanceScore, topKind, repeatSeverity, KIND_LABEL } from '../public/js/seat-level.js';
import { matchName, searchStudents, choseongOf, isChoseongQuery } from '../public/js/name-search.js';

describe('자리표 균형 점수', () => {
  const seat = (severity, kind = 'relation') => ({ severity, kind });

  test('모든 자리가 초록이면 100점, 모두 빨강이면 0점, 학생이 없으면 점수 없음', () => {
    assert.deepEqual(balanceScore(Array.from({ length: 26 }, () => seat(0))), { score: 100, penalty: 0, parts: [] });
    assert.equal(balanceScore(Array.from({ length: 26 }, () => seat(100))).score, 0);
    assert.equal(balanceScore([]), null);
    assert.equal(balanceScore(undefined), null);
  });

  test('진한 자리가 많을수록, 더 진할수록 점수가 내려감', () => {
    const cls = (values) => balanceScore([...values.map((v) => seat(v)), ...Array.from({ length: 26 - values.length }, () => seat(0))]).score;
    assert.ok(cls([40, 40]) > cls([40, 40, 40, 40]));
    assert.ok(cls([40, 40]) > cls([98, 98]));
    // 빨강 두 자리(서로 안 좋은 짝꿍 한 쌍)가 연한 노랑 여덟 자리보다 더 깎여요
    assert.ok(cls([98, 98]) < cls([34, 34, 34, 34, 34, 34, 34, 34]));
    assert.equal(cls([98, 98]), 73);
  });

  test('자리가 없는 학생은 100 으로 침', () => {
    const full = balanceScore(Array.from({ length: 26 }, () => seat(0)));
    const missing = balanceScore(Array.from({ length: 24 }, () => seat(0)), { unseated: 2 });
    assert.equal(full.score, 100);
    assert.equal(missing.score, 72);
    assert.deepEqual(missing.parts.map((p) => p.kind), ['unseated']);
    assert.equal(missing.parts[0].label, KIND_LABEL.unseated);
  });

  test('감점 내역: 갈래별로 나누고 큰 것부터, 합은 깎인 점수와 같음', () => {
    const result = balanceScore([seat(98), seat(98), seat(75, 'front'), seat(40, 'body'), seat(30, 'repeat'), seat(30, 'repeat'), ...Array.from({ length: 20 }, () => seat(0))]);
    assert.deepEqual(result.parts.map((p) => p.kind), ['relation', 'front', 'repeat', 'body']);
    const sum = result.parts.reduce((t, p) => t + p.points, 0);
    assert.ok(Math.abs(sum - result.penalty) < 0.3, `${sum} vs ${result.penalty}`);
    assert.equal(result.score, Math.round(100 - result.penalty));
  });

  test('자리의 갈래는 가장 큰 까닭의 갈래, 같은 짝꿍은 최근일수록 크게', () => {
    assert.equal(topKind([{ severity: 30, kind: 'repeat' }, { severity: 83, kind: 'relation' }, { severity: 40, kind: 'body' }]), 'relation');
    assert.equal(topKind([{ severity: 0, kind: 'rule' }]), null);
    assert.equal(topKind([]), null);
    assert.deepEqual([0, 1, 2, 5].map(repeatSeverity), [30, 20, 12, 12]);
  });
});

describe('학생 찾기', () => {
  const students = [{ id: 'a', name: '김하늘' }, { id: 'b', name: '이하늘' }, { id: 'c', name: '하지민' }, { id: 'd', name: '강 예린' }, { id: 'e', name: 'Door Master' }];

  test('이름의 어느 부분이든, 띄어쓰기·대소문자 무시', () => {
    assert.equal(matchName('김하늘', '하늘'), true);
    assert.equal(matchName('김하늘', '김 하늘'), true);
    assert.equal(matchName('강 예린', '강예'), true);
    assert.equal(matchName('Door Master', 'door'), true);
    assert.equal(matchName('김하늘', '서연'), false);
  });

  test('초성만 적어도 찾음', () => {
    assert.equal(choseongOf('김하늘'), 'ㄱㅎㄴ');
    assert.equal(isChoseongQuery('ㄱㅎㄴ'), true);
    assert.equal(isChoseongQuery('김ㅎ'), false);
    assert.equal(matchName('김하늘', 'ㄱㅎㄴ'), true);
    assert.equal(matchName('김하늘', 'ㅎㄴ'), true);
    assert.equal(matchName('김하늘', 'ㄱㄴ'), false);
    assert.equal(matchName('쌍둥이', 'ㅆㄷㅇ'), true);
  });

  test('검색어가 비어 있으면 아무도 찾지 않음', () => {
    assert.equal(matchName('김하늘', ''), false);
    assert.equal(matchName('김하늘', '   '), false);
    assert.deepEqual(searchStudents(students, ''), []);
  });

  test('검색어로 시작하는 이름 먼저, 그다음 가나다순', () => {
    assert.deepEqual(searchStudents(students, '하').map((s) => s.name), ['하지민', '김하늘', '이하늘']);
    assert.deepEqual(searchStudents(students, 'ㅎㄴ').map((s) => s.name), ['김하늘', '이하늘']);
    assert.deepEqual(searchStudents(students, '없는이름'), []);
  });
});

// ---------- 자리 모둠 ----------
const { autoGroups, groupCountFor, cleanGroups, groupList, renumberGroups, groupEdges, sameGroupSeatPairs, groupColor, seatOrder, parseSeat, MAX_GROUP_NO } = await import('../public/js/seat-groups.js');
const { CLOSENESS, pairSeverity } = await import('../public/js/seat-level.js');

describe('자리 모둠', () => {
  const CLASSROOM = { blocks: [{ cols: 2, rows: 4 }, { cols: 2, rows: 5 }, { cols: 2, rows: 4 }] };   // 26자리
  const sizes = (groups, layout) => groupList(groups, layout).map((g) => g.seatIds.length);

  test('자리대로 나누기: 2x4 · 2x5 · 2x4 를 4명씩 → 4 · 4 · 5 · 5 · 4 · 4', () => {
    const groups = autoGroups(CLASSROOM, 4);
    assert.deepEqual(sizes(groups, CLASSROOM), [4, 4, 5, 5, 4, 4]);
    // 1분단 앞 두 줄이 1모둠, 뒤 두 줄이 2모둠
    assert.deepEqual(groupList(groups, CLASSROOM)[0].seatIds, ['b0-r0-c0', 'b0-r0-c1', 'b0-r1-c0', 'b0-r1-c1']);
    assert.deepEqual(groupList(groups, CLASSROOM)[1].seatIds, ['b0-r2-c0', 'b0-r2-c1', 'b0-r3-c0', 'b0-r3-c1']);
    // 2분단(다섯 줄)은 셋째 줄에서 왼쪽 자리까지가 앞 모둠, 오른쪽 자리부터 뒤 모둠
    assert.equal(groups['b1-r2-c0'], 3);
    assert.equal(groups['b1-r2-c1'], 4);
    assert.equal(Object.keys(groups).length, 26);
  });

  test('모둠 수: 인원이 고른 값에 가장 가깝게, 딱 중간이면 모둠을 적게', () => {
    assert.equal(groupCountFor(8, 4), 2);
    assert.equal(groupCountFor(10, 4), 2);    // 2.5 → 2모둠(5 · 5)
    assert.equal(groupCountFor(8, 3), 3);     // 3 · 3 · 2
    assert.equal(groupCountFor(12, 4), 3);
    assert.equal(groupCountFor(3, 6), 1);
    assert.deepEqual(sizes(autoGroups({ blocks: [{ cols: 2, rows: 4 }] }, 3), { blocks: [{ cols: 2, rows: 4 }] }), [3, 3, 2]);
    assert.deepEqual(sizes(autoGroups({ blocks: [{ cols: 4, rows: 3 }] }, 4), { blocks: [{ cols: 4, rows: 3 }] }), [4, 4, 4]);
    assert.deepEqual(sizes(autoGroups({ blocks: [{ cols: 1, rows: 1 }] }, 8), { blocks: [{ cols: 1, rows: 1 }] }), [1]);
    assert.deepEqual(autoGroups({ blocks: [] }, 4), {});
    assert.deepEqual(autoGroups(null, 4), {});
  });

  test('모둠 가장자리: 같은 분단의 옆 자리가 같은 모둠이 아닌 쪽', () => {
    const groups = autoGroups(CLASSROOM, 4);
    const edges = groupEdges(groups, CLASSROOM);
    assert.deepEqual(edges['b0-r0-c0'], { top: true, right: false, bottom: false, left: true });
    assert.deepEqual(edges['b0-r1-c1'], { top: false, right: true, bottom: true, left: false });
    // 2분단 셋째 줄: 왼쪽 자리(3모둠)와 오른쪽 자리(4모둠) 사이가 가장자리
    assert.equal(edges['b1-r2-c0'].right, true);
    assert.equal(edges['b1-r2-c1'].left, true);
    assert.equal(edges['b1-r2-c0'].top, false);
    assert.equal(edges['b1-r2-c1'].bottom, false);
    assert.equal(groupEdges({}, CLASSROOM)['b0-r0-c0'], undefined);
  });

  test('저장분 다듬기 · 번호 다시 매기기 · 같은 모둠 쌍', () => {
    const layout = { blocks: [{ cols: 2, rows: 2 }] };
    assert.deepEqual(cleanGroups({ 'b0-r0-c0': 2, 'b0-r0-c1': '2', 'b9-r9-c9': 1, 'b0-r1-c0': 0, 'b0-r1-c1': 41, x: 1 }, layout), { 'b0-r0-c0': 2, 'b0-r0-c1': 2 });
    assert.deepEqual(cleanGroups(null, layout), {});
    assert.deepEqual(cleanGroups('엉뚱한 값', layout), {});
    assert.deepEqual(renumberGroups({ 'b0-r0-c0': 7, 'b0-r0-c1': 3, 'b0-r1-c0': 7, 'b0-r1-c1': 3 }, layout), { 'b0-r0-c0': 1, 'b0-r0-c1': 2, 'b0-r1-c0': 1, 'b0-r1-c1': 2 });
    assert.deepEqual(sameGroupSeatPairs({ 'b0-r0-c0': 1, 'b0-r0-c1': 1, 'b0-r1-c1': 1, 'b0-r1-c0': 2 }, layout), [['b0-r0-c0', 'b0-r0-c1', 1], ['b0-r0-c0', 'b0-r1-c1', 1], ['b0-r0-c1', 'b0-r1-c1', 1]]);
    assert.deepEqual(parseSeat('b1-r2-c0'), { b: 1, r: 2, c: 0 });
    assert.equal(parseSeat('엉뚱'), null);
    assert.equal(seatOrder(layout).length, 4);
    assert.equal(MAX_GROUP_NO, 40);
  });

  test('모둠 색은 번호대로 돌려 쓰고, 이웃한 번호끼리 다름', () => {
    assert.notDeepEqual(groupColor(1), groupColor(2));
    assert.deepEqual(groupColor(1), groupColor(9));
    assert.match(groupColor(3).bg, /^#[0-9a-f]{6}$/);
    assert.deepEqual(groupColor(0), groupColor(1));
  });

  test('같은 모둠(바로 옆이 아닌 자리)은 대각선보다 조금 크게, 앞뒤보다 작게 봄', () => {
    assert.ok(CLOSENESS['같은 모둠'] > CLOSENESS['대각선'] && CLOSENESS['같은 모둠'] < CLOSENESS['앞뒤']);
    assert.equal(pairSeverity({ studentBad: true, score: 97, label: '같은 모둠' }), 59);
    assert.equal(pairSeverity({ teacher: true, label: '같은 모둠' }), 96);
  });
});

// ---------- 자리 모둠: 서버 저장 · 보고서 ----------
describe('자리 모둠 API', async () => {
  const { createApp } = await import('../server/app.js');
  const { FileStore } = await import('../server/store.js');
  let server; let base;
  const call = async (method, path, body) => { const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json() }; };

  test('자리표와 함께 저장하고, 잘못된 번호 · 좌석은 거부', async (t) => {
    server = createApp({ store: new FileStore(null) }).listen(0);
    t.after(() => server.close());
    base = `http://127.0.0.1:${server.address().port}`;
    const room = (await call('POST', '/api/rooms', { name: '모둠 반', students: '가\n나\n다\n라', minGood: 0, minBad: 0 })).json;
    const view = (await call('GET', `/api/teacher/${room.adminToken}`)).json;
    const [a, b, c, d] = view.students.map((s) => s.id);
    const plan = { layout: { blocks: [{ cols: 2, rows: 2 }] }, seats: { 'b0-r0-c0': a, 'b0-r0-c1': b, 'b0-r1-c0': c, 'b0-r1-c1': d } };
    const saved = await call('PUT', `/api/teacher/${room.adminToken}/seating`, { ...plan, groups: { 'b0-r0-c0': 1, 'b0-r0-c1': 1, 'b0-r1-c0': '2', 'b0-r1-c1': 0 } });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json.seating.groups, { 'b0-r0-c0': 1, 'b0-r0-c1': 1, 'b0-r1-c0': 2 });
    assert.deepEqual(saved.json.seatingHistory[0].seating.groups, { 'b0-r0-c0': 1, 'b0-r0-c1': 1, 'b0-r1-c0': 2 });
    // 모둠 없이 저장하면 빈 값
    assert.deepEqual((await call('PUT', `/api/teacher/${room.adminToken}/seating`, plan)).json.seating.groups, {});
    for (const groups of [{ 'b0-r0-c0': 41 }, { 'b0-r0-c0': 1.5 }, { 'b0-r0-c0': -1 }, { 'b0-r0-c0': '일' }, { '엉뚱한 좌석': 1 }]) {
      assert.equal((await call('PUT', `/api/teacher/${room.adminToken}/seating`, { ...plan, groups })).status, 400, JSON.stringify(groups));
    }
    // 종합 보고서에 모둠 표가 들어가요
    await call('PUT', `/api/teacher/${room.adminToken}/seating`, { ...plan, groups: { 'b0-r0-c0': 1, 'b0-r0-c1': 1, 'b0-r1-c0': 2, 'b0-r1-c1': 2 } });
    const report = (await call('GET', `/api/teacher/${room.adminToken}/report.json`)).json;
    const table = (report.blocks || report.document?.blocks || []).find((x) => x.type === 'table' && /자리 모둠 2개/.test(x.caption || ''));
    assert.ok(table, '보고서에 자리 모둠 표');
    assert.deepEqual(table.rows.map((row) => row[2]), ['가 · 나', '다 · 라']);
  });
});

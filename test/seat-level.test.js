import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pairLevel, seatLevel, countLevels, worse, HIGH_SCORE, LEVEL_LABEL, LEVEL_MARK } from '../public/js/seat-level.js';

describe('자리 색 단계 (빨강 · 노랑 · 초록)', () => {
  test('선생님이 떨어뜨리기로 정한 쌍은 어떻게 가까이 앉든 빨강', () => {
    for (const label of ['짝꿍', '앞뒤', '대각선', '통로 건너']) assert.equal(pairLevel({ teacher: true, label }), 'bad', label);
  });

  test('안 좋은 사이가 짝꿍이면 한쪽만 표시했어도(점수가 낮아도) 빨강', () => {
    assert.equal(pairLevel({ studentBad: true, score: 48, label: '짝꿍' }), 'bad');
    assert.equal(pairLevel({ studentBad: true, score: 40, label: '짝꿍' }), 'bad');
    assert.equal(pairLevel({ studentBad: true, score: null, label: '짝꿍' }), 'bad');
  });

  test('앞뒤는 관심 점수가 높을 때(70점 이상)만 빨강, 아니면 노랑', () => {
    assert.equal(HIGH_SCORE, 70);
    assert.equal(pairLevel({ studentBad: true, score: 78, label: '앞뒤' }), 'bad');
    assert.equal(pairLevel({ studentBad: true, score: 70, label: '앞뒤' }), 'bad');
    assert.equal(pairLevel({ studentBad: true, score: 69, label: '앞뒤' }), 'warn');
    assert.equal(pairLevel({ studentBad: true, score: 48, label: '앞뒤' }), 'warn');
    // 학생이 표시한 사이를 AI 점수가 뒷받침하면 높은 쪽으로 봐요
    assert.equal(pairLevel({ studentBad: true, score: 48, aiScore: 82, label: '앞뒤' }), 'bad');
  });

  test('대각선 · 통로 건너는 서로 안 좋은 사이여도 노랑', () => {
    assert.equal(pairLevel({ studentBad: true, score: 97, label: '대각선' }), 'warn');
    assert.equal(pairLevel({ studentBad: true, score: 97, label: '통로 건너' }), 'warn');
  });

  test('학생이 표시하지 않고 AI 만 제안한 쌍은 점수가 높아도 노랑', () => {
    assert.equal(pairLevel({ studentBad: false, aiScore: 95, label: '짝꿍' }), 'warn');
    assert.equal(pairLevel({ studentBad: false, aiScore: 45, label: '앞뒤' }), 'warn');
    assert.equal(pairLevel(), 'warn');
  });

  test('한 자리의 단계는 걸린 까닭 가운데 가장 심한 것', () => {
    assert.equal(seatLevel([]), 'ok');
    assert.equal(seatLevel(undefined), 'ok');
    assert.equal(seatLevel([{ level: 'warn', text: 'a' }]), 'warn');
    assert.equal(seatLevel([{ level: 'warn', text: 'a' }, { level: 'bad', text: 'b' }, { level: 'warn', text: 'c' }]), 'bad');
    assert.equal(worse('ok', 'warn'), 'warn');
    assert.equal(worse('bad', 'warn'), 'bad');
    assert.equal(worse(undefined, undefined), 'ok');
  });

  test('단계별 자리 수: 학생이 앉은 자리만 세고, 까닭이 없는 자리는 초록', () => {
    const issues = { s1: [{ level: 'bad', text: 'x' }], s2: [{ level: 'warn', text: 'y' }, { level: 'warn', text: 'z' }], empty: [{ level: 'bad', text: '빈 자리는 세지 않아요' }] };
    assert.deepEqual(countLevels(issues, ['s1', 's2', 's3', 's4']), { bad: 1, warn: 1, ok: 2 });
    assert.deepEqual(countLevels({}, []), { bad: 0, warn: 0, ok: 0 });
  });

  test('색 말고도 알아볼 수 있게 이름표와 표시가 있음', () => {
    assert.deepEqual(LEVEL_LABEL, { bad: '바꿔 주세요', warn: '주의', ok: '괜찮아요' });
    assert.equal(LEVEL_MARK.bad, '✕');
    assert.equal(LEVEL_MARK.warn, '!');
    assert.equal(LEVEL_MARK.ok, '');
  });
});

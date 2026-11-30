import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pairSeverity, frontSeverity, sightSeverity, seatSeverity, severityWord, severityColor, summarize, SEVERITY, CLOSENESS } from '../public/js/seat-level.js';

const hueOf = (color) => Number(/^hsl\((\d+),/.exec(color)[1]);

describe('자리 색: 살펴볼 정도(0~100)에 따라 초록 → 노랑 → 빨강', () => {
  test('안 좋은 사이는 가까이 앉을수록 정도가 커짐 (짝꿍 > 앞뒤 > 통로 건너 > 대각선)', () => {
    const at = (label, score = 97) => pairSeverity({ studentBad: true, score, label });
    assert.deepEqual([at('짝꿍'), at('앞뒤'), at('통로 건너'), at('대각선')], [98, 83, 54, 49]);
    assert.deepEqual([at('짝꿍', 48), at('앞뒤', 48), at('통로 건너', 48), at('대각선', 48)], [69, 58, 38, 34]);
    assert.ok(CLOSENESS['짝꿍'] > CLOSENESS['앞뒤'] && CLOSENESS['앞뒤'] > CLOSENESS['통로 건너'] && CLOSENESS['통로 건너'] > CLOSENESS['대각선']);
  });

  test('같은 자리 관계면 관심 점수가 높을수록 정도가 커지고, 끊김 없이 이어짐', () => {
    let last = -1;
    for (let score = 2; score <= 97; score++) {
      const value = pairSeverity({ studentBad: true, score, label: '짝꿍' });
      assert.ok(value >= last && value - last <= 2 || last === -1, `${score}점에서 ${last} → ${value}`);
      last = value;
    }
    // 학생이 표시한 사이를 AI 점수가 뒷받침하면 높은 쪽으로 봐요
    assert.equal(pairSeverity({ studentBad: true, score: 48, aiScore: 82, label: '앞뒤' }), pairSeverity({ studentBad: true, score: 82, label: '앞뒤' }));
  });

  test('선생님이 떨어뜨리기로 정한 쌍은 어떻게 가까이 앉든 95 이상', () => {
    assert.equal(pairSeverity({ teacher: true, label: '짝꿍' }), 100);
    for (const label of ['앞뒤', '통로 건너', '대각선']) assert.ok(pairSeverity({ teacher: true, label }) >= 95, label);
  });

  test('학생이 표시하지 않고 AI 만 제안한 쌍은 점수가 높아도 노랑 언저리까지만', () => {
    assert.equal(pairSeverity({ studentBad: false, aiScore: 97, label: '짝꿍' }), SEVERITY.AI_ONLY_MAX);
    assert.ok(pairSeverity({ studentBad: false, aiScore: 45, label: '앞뒤' }) < 40);
    assert.ok(pairSeverity({ studentBad: false, aiScore: 60, label: '짝꿍' }) < pairSeverity({ studentBad: true, score: 60, label: '짝꿍' }));
  });

  test('👓 앞자리 필요(선생님 표시)는 뒤로 갈수록 진해지고, 학생이 고른 눈 나쁨은 노랑 언저리', () => {
    assert.deepEqual([2, 3, 4, 5].map(frontSeverity), [75, 85, 95, 100]);
    assert.deepEqual([2, 3, 4].map(sightSeverity), [40, 45, 50]);
    assert.ok(sightSeverity(9) <= 60);
  });

  test('한 자리의 정도: 가장 큰 까닭 + 나머지의 15%, 100을 넘지 않음', () => {
    assert.equal(seatSeverity([]), 0);
    assert.equal(seatSeverity(undefined), 0);
    assert.equal(seatSeverity([{ severity: 49 }]), 49);
    assert.equal(seatSeverity([{ severity: 34 }, { severity: 49 }, { severity: 38 }]), Math.round(49 + 0.15 * (34 + 38)));
    assert.equal(seatSeverity([{ severity: 98 }, { severity: 83 }, { severity: 69 }]), 100);
    assert.equal(seatSeverity([{ severity: 0 }, { severity: null }]), 0);
  });

  test('색은 초록(0) → 노랑(50) → 빨강(100)으로 끊김 없이 이어짐', () => {
    assert.equal(hueOf(severityColor(0).bg), 135);
    assert.equal(hueOf(severityColor(50).bg), 50);
    assert.equal(hueOf(severityColor(100).bg), 355);
    // 0~98 구간: 색상각이 계속 줄어들고(초록 135° → 빨강 쪽 0°), 한 칸에 2° 넘게 뛰지 않아요
    let last = 136;
    for (let s = 0; s <= 90; s++) {
      const hue = hueOf(severityColor(s).bg);
      assert.ok(hue <= last && last - hue <= 2, `${s}에서 ${last}° → ${hue}°`);
      last = hue;
    }
    // 서로 다른 정도는 서로 다른 색 (세 가지로 끊기지 않음)
    assert.ok(new Set(Array.from({ length: 101 }, (_, s) => severityColor(s).bg)).size > 60);
    for (const key of ['bg', 'border', 'text', 'dot']) assert.match(severityColor(37)[key], /^hsl\(\d+, \d+%, \d+%\)$/);
    // 범위를 벗어난 값도 안전하게
    assert.deepEqual(severityColor(-5), severityColor(0));
    assert.deepEqual(severityColor(250), severityColor(100));
    assert.deepEqual(severityColor(undefined), severityColor(0));
  });

  test('정도를 말로', () => {
    assert.deepEqual([0, 1, 39, 40, 69, 70, 100].map(severityWord), ['괜찮아요', '조금 주의', '조금 주의', '주의', '주의', '바꿔 주세요', '바꿔 주세요']);
  });

  test('요약: 학생이 앉은 자리만 세고, 가장 진한 자리를 알려 줌', () => {
    const issues = { a: [{ severity: 98 }], b: [{ severity: 34 }, { severity: 38 }], empty: [{ severity: 100 }] };
    assert.deepEqual(summarize(issues, ['a', 'b', 'c', 'd']), { total: 4, flagged: 2, clear: 2, top: 98, topSeat: 'a' });
    assert.deepEqual(summarize({}, []), { total: 0, flagged: 0, clear: 0, top: 0, topSeat: null });
  });
});

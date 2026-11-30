import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

// ai-progress.js 는 화면 도구(common.js)를 함께 불러오지만, 여기서는 계산만 봅니다.
const { estimateProgress, remainingLabel, expectedFrom } = await import('../public/js/ai-progress.js');

describe('AI 예상 진행률', () => {
  test('예상 시간까지 고르게 올라 85%, 넘기면 천천히 99% 를 향함 (끝나기 전에는 100% 가 되지 않음)', () => {
    assert.equal(estimateProgress(0, 60000), 0);
    assert.equal(estimateProgress(30000, 60000), 42);
    assert.equal(estimateProgress(60000, 60000), 85);
    assert.ok(estimateProgress(90000, 60000) > 85 && estimateProgress(90000, 60000) < 99);
    assert.equal(estimateProgress(60000 * 20, 60000), 98);
    let last = -1;
    for (let t = 0; t <= 300000; t += 500) { const v = estimateProgress(t, 60000); assert.ok(v >= last && v <= 99, `${t}ms: ${last} → ${v}`); last = v; }
    assert.equal(estimateProgress(-5, 60000), 0);
    assert.equal(estimateProgress(1000, 0), 99);
  });

  test('남은 시간 말', () => {
    assert.equal(remainingLabel(40000, 60000), '약 20초 남음');
    assert.equal(remainingLabel(0, 150000), '약 2분 30초 남음');
    assert.equal(remainingLabel(0, 120000), '약 2분 남음');
    assert.equal(remainingLabel(61000, 60000), '조금 더 걸리고 있어요');
  });

  test('최근 걸린 시간의 가운데 값으로 예상 시간을 정함', () => {
    assert.equal(expectedFrom([], 60000), 60000);
    assert.equal(expectedFrom([30000, 90000, 45000], 60000), 45000);
    assert.equal(expectedFrom([30000, 50000], 60000), 50000);
    assert.equal(expectedFrom('엉뚱한 값', 60000), 60000);
    assert.equal(expectedFrom([200, 9999999], 60000), 60000);   // 말이 안 되는 기록은 빼요
    assert.equal(expectedFrom([2000], 60000), 8000);              // 너무 짧게 잡지 않아요
    assert.equal(expectedFrom([500000], 60000), 240000);          // 너무 길게 잡지도 않아요
  });
});

// 자리표 색 (순수 함수) — 자리 배정 페이지와 테스트가 같은 기준을 씁니다.
//
// 자리마다 "살펴볼 정도"를 0~100 으로 매기고, 그 값에 따라 초록(0) → 노랑(50) → 빨강(100)으로 이어지는 색을 입혀요.
// 딱 세 가지 색으로 끊지 않고, 정도가 조금 다르면 색도 조금 다르게 보이도록 한 것입니다.
//
// 가까이 앉은 두 학생의 정도 = 가까움 × (40 + 관심 점수 × 0.6)
//   가까움: 짝꿍 1.0 · 앞뒤 0.85 · 통로 건너 0.55 · 대각선 0.5
//   예) 서로 안 좋은 사이(97점)가 짝꿍 98 · 앞뒤 83 · 대각선 49 / 한쪽만 표시(48점)가 짝꿍 69 · 앞뒤 58 · 대각선 34
//   선생님이 "떨어뜨리기"로 정한 쌍은 어떻게 가까이 앉든 95~100
//   학생은 표시하지 않았고 AI 만 살펴보라고 한 쌍은 위 값의 0.6배, 많아야 55 (빨강 쪽은 학생·선생님이 직접 알려 준 것만)
// 그 밖의 까닭
//   선생님이 👓 앞자리 필요로 표시했는데 뒷줄: 3번째 줄 75, 한 줄 뒤로 갈 때마다 +10
//   역할 자리 불일치 45 · 가까이 앉히기인데 떨어짐 40 · 바람 자리가 몸 특징과 안 맞음 40 · 눈이 나쁜 편인데 뒷줄 40~
// 한 자리에 까닭이 여럿이면 가장 큰 값에 나머지의 15% 를 더해요 (둘레에 살펴볼 친구가 많을수록 조금 더 진하게).

export const CLOSENESS = Object.freeze({ '짝꿍': 1, '앞뒤': 0.85, '통로 건너': 0.55, '대각선': 0.5 });
export const SEVERITY = Object.freeze({ ROLE_SEAT: 45, TOGETHER_APART: 40, ZONE_MISMATCH: 40, AI_ONLY_SCALE: 0.6, AI_ONLY_MAX: 55, EXTRA_SHARE: 0.15 });

const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, Number(v) || 0));

/**
 * 가까이 앉은 한 쌍의 살펴볼 정도 (0~100).
 * @param {object} pair
 * @param {boolean} [pair.teacher]     선생님이 떨어뜨리기로 정한 쌍
 * @param {boolean} [pair.studentBad]  학생이 (한쪽이라도) 안 좋은 사이로 표시한 쌍
 * @param {number|null} [pair.score]   규칙 기반 관심 점수 (2~97)
 * @param {number|null} [pair.aiScore] AI 자리 배정의 관심 점수
 * @param {string} [pair.label]        '짝꿍' | '앞뒤' | '대각선' | '통로 건너'
 */
export function pairSeverity({ teacher = false, studentBad = false, score = null, aiScore = null, label = '' } = {}) {
  const near = CLOSENESS[label] ?? 0.5;
  if (teacher) return Math.round(90 + 10 * near);
  const top = Math.max(clamp(score), clamp(aiScore));
  const value = near * (40 + 0.6 * top);
  return Math.round(studentBad ? clamp(value) : Math.min(SEVERITY.AI_ONLY_MAX, value * SEVERITY.AI_ONLY_SCALE));
}

/** 선생님이 👓 앞자리 필요로 표시한 학생이 row 번째 줄(0부터, 앞 두 줄 밖)에 앉았을 때 */
export const frontSeverity = (row) => Math.round(clamp(55 + 10 * row));
/** 학생이 눈이 나쁜 편이라고 고른 경우 row 번째 줄(0부터, 앞 두 줄 밖)에 앉았을 때 */
export const sightSeverity = (row) => Math.round(clamp(30 + 5 * row, 0, 60));

/** 한 자리에 걸린 까닭들 [{ severity }] 을 하나의 값으로: 가장 큰 값 + 나머지 합의 15% (0~100, 까닭이 없으면 0) */
export function seatSeverity(issues) {
  const values = (issues || []).map((i) => clamp(i?.severity)).filter((v) => v > 0).sort((a, b) => b - a);
  if (!values.length) return 0;
  const rest = values.slice(1).reduce((sum, v) => sum + v, 0);
  return Math.round(clamp(values[0] + SEVERITY.EXTRA_SHARE * rest));
}

/** 정도를 말로: 색을 구분하기 어려운 분과 자리 설명을 위해 숫자와 함께 보여 줘요 (색은 이 말에 맞춰 끊기지 않아요) */
export function severityWord(severity) {
  const s = clamp(severity);
  if (s <= 0) return '괜찮아요';
  if (s < 40) return '조금 주의';
  if (s < 70) return '주의';
  return '바꿔 주세요';
}

/**
 * 정도(0~100)에 맞는 색. 색상이 초록(135°) → 노랑(50°) → 빨강(355°)으로 끊김 없이 이어져요.
 * @returns {{ bg: string, border: string, text: string, dot: string }} CSS 색 문자열 (hsl)
 */
export function severityColor(severity) {
  const s = clamp(severity);
  const up = Math.min(1, s / 50);                 // 초록 → 노랑 구간에서 0 → 1
  const over = Math.max(0, (s - 50) / 50);        // 노랑 → 빨강 구간에서 0 → 1
  const hue = s <= 50 ? 135 - 85 * up : 50 - 55 * over;
  const h = Math.round((hue + 360) % 360);
  const hsl = (sat, light) => `hsl(${h}, ${Math.round(sat)}%, ${Math.round(light)}%)`;
  return {
    bg: hsl(55 + 40 * up, 93 - 7 * up - 3 * over),          // 연한 초록 → 노랑 → 붉은 분홍
    border: hsl(45 + 30 * up + 10 * over, 63 - 13 * up + 6 * over),
    text: hsl(55 + 30 * up - 10 * over, 27 - 5 * up + 10 * over),
    dot: hsl(55 + 35 * up - 10 * over, 44 + 2 * up + 4 * over),
  };
}

/** 자리별 까닭 목록 { seatId: [{ severity, text }] } 과 학생이 앉은 자리 목록으로 요약을 만듭니다. */
export function summarize(issuesBySeat, occupiedSeatIds) {
  let flagged = 0;
  let top = 0;
  let topSeat = null;
  for (const seatId of occupiedSeatIds || []) {
    const value = seatSeverity(issuesBySeat?.[seatId]);
    if (value > 0) flagged++;
    if (value > top) { top = value; topSeat = seatId; }
  }
  return { total: (occupiedSeatIds || []).length, flagged, clear: (occupiedSeatIds || []).length - flagged, top, topSeat };
}

// 자리표 색 단계 (순수 함수) — 자리 배정 페이지와 테스트가 같은 기준을 씁니다.
//
//   bad  빨강 · 바꿔 주세요   이대로 두면 안 되는 자리
//   warn 노랑 · 주의          한 번 살펴보면 좋은 자리
//   ok   초록 · 괜찮아요      살펴볼 것이 없는 자리
//
// 가까이 앉은 두 학생(짝꿍 · 앞뒤 · 대각선 · 통로 건너)의 단계
//   빨강: 선생님이 "떨어뜨리기"로 정한 쌍 (어떻게 가까이 앉든)
//         학생이 안 좋은 사이로 표시한 쌍이 짝꿍으로 앉음 (한쪽만 표시해도)
//         학생이 안 좋은 사이로 표시했고 관심 점수가 높은(70점 이상) 쌍이 앞뒤로 앉음
//   노랑: 그 밖에 가까이 앉은 안 좋은 사이 (관심 점수가 낮은 앞뒤 · 대각선 · 통로 건너)
//         학생은 표시하지 않았고 AI 만 살펴보라고 한 쌍 (점수가 높아도 노랑 — 빨강은 학생·선생님이 직접 알려 준 것만)

export const HIGH_SCORE = 70;   // 관심 점수 "높음" 기준 (server/analysis.js levelOf 와 같아요)

export const LEVEL_RANK = Object.freeze({ ok: 0, warn: 1, bad: 2 });
export const LEVEL_LABEL = Object.freeze({ bad: '바꿔 주세요', warn: '주의', ok: '괜찮아요' });
export const LEVEL_COLOR_NAME = Object.freeze({ bad: '빨강', warn: '노랑', ok: '초록' });
export const LEVEL_MARK = Object.freeze({ bad: '✕', warn: '!', ok: '' });   // 색을 구분하기 어려운 분도 알아볼 수 있게 함께 쓰는 표시

/** 두 단계 가운데 더 심한 쪽 */
export const worse = (a, b) => ((LEVEL_RANK[a] ?? 0) >= (LEVEL_RANK[b] ?? 0) ? a || 'ok' : b || 'ok');

/**
 * 가까이 앉은 한 쌍의 단계.
 * @param {object} pair
 * @param {boolean} [pair.teacher]     선생님이 떨어뜨리기로 정한 쌍
 * @param {boolean} [pair.studentBad]  학생이 (한쪽이라도) 안 좋은 사이로 표시한 쌍
 * @param {number|null} [pair.score]   규칙 기반 관심 점수 (2~97)
 * @param {number|null} [pair.aiScore] AI 자리 배정의 관심 점수
 * @param {string} [pair.label]        '짝꿍' | '앞뒤' | '대각선' | '통로 건너'
 * @returns {'bad' | 'warn'}
 */
export function pairLevel({ teacher = false, studentBad = false, score = null, aiScore = null, label = '' } = {}) {
  if (teacher) return 'bad';
  if (!studentBad) return 'warn';
  if (label === '짝꿍') return 'bad';
  const top = Math.max(Number(score) || 0, Number(aiScore) || 0);
  return label === '앞뒤' && top >= HIGH_SCORE ? 'bad' : 'warn';
}

/** 한 자리에 걸린 여러 까닭 가운데 가장 심한 단계 (없으면 'ok') */
export function seatLevel(issues) {
  let level = 'ok';
  for (const issue of issues || []) level = worse(level, issue?.level);
  return level;
}

/** 자리별 까닭 목록 { seatId: [{ level, text }] } 과 학생이 앉은 자리 목록으로 단계별 자리 수를 셉니다. */
export function countLevels(issuesBySeat, occupiedSeatIds) {
  const counts = { bad: 0, warn: 0, ok: 0 };
  for (const seatId of occupiedSeatIds || []) counts[seatLevel(issuesBySeat?.[seatId])]++;
  return counts;
}

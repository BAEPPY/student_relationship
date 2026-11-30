// 이름으로 학생 찾기 (순수 함수) — 화면과 테스트가 함께 씁니다.
// 띄어쓰기와 대소문자는 무시하고, 이름의 어느 부분이든 맞으면 찾아요.
// 초성만 적어도 돼요: "ㄱㅎㄴ" → 김하늘, "ㅎㄴ" → 김하늘.

const HANGUL_START = 0xac00;
const HANGUL_END = 0xd7a3;
const CHOSEONG = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
const CHOSEONG_SET = new Set(CHOSEONG);

const tidy = (text) => String(text ?? '').replace(/\s+/g, '').toLowerCase();

/** 글자마다 초성으로 바꿔요 (한글이 아닌 글자는 그대로): "김하늘" → "ㄱㅎㄴ" */
export function choseongOf(text) {
  let out = '';
  for (const ch of tidy(text)) {
    const code = ch.charCodeAt(0);
    out += code >= HANGUL_START && code <= HANGUL_END ? CHOSEONG[Math.floor((code - HANGUL_START) / 588)] : ch;
  }
  return out;
}

/** 검색어가 초성으로만 이루어졌는지 */
export const isChoseongQuery = (query) => { const q = tidy(query); return q.length > 0 && [...q].every((ch) => CHOSEONG_SET.has(ch)); };

/** 이름이 검색어에 맞는지. 검색어가 비어 있으면 false (아무도 강조하지 않아요). */
export function matchName(name, query) {
  const q = tidy(query);
  if (!q) return false;
  const n = tidy(name);
  if (n.includes(q)) return true;
  return isChoseongQuery(q) && choseongOf(n).includes(q);
}

/**
 * 맞는 학생들을 보기 좋은 순서로: 이름이 검색어로 시작하는 학생 먼저, 그다음 가나다순.
 * @param {Array<{ id: string, name: string }>} students
 */
export function searchStudents(students, query) {
  const q = tidy(query);
  if (!q) return [];
  const starts = (name) => { const n = tidy(name); return n.startsWith(q) || (isChoseongQuery(q) && choseongOf(n).startsWith(q)); };
  return (students || []).filter((s) => matchName(s.name, q))
    .sort((a, b) => Number(starts(b.name)) - Number(starts(a.name)) || String(a.name).localeCompare(String(b.name), 'ko'));
}

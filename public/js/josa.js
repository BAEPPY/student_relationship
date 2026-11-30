// 한국어 조사 맞추기 (서버와 화면이 함께 씁니다).
// 이름이 받침으로 끝나는지에 따라 은/는 · 이/가 · 을/를 · 과/와 · 으로/로 같은 조사를 골라요.
// "강채범를", "정서원가", "김하늘은(는)" 같은 어색한 표기를 없애기 위한 도구예요.

const HANGUL_START = 0xac00;
const HANGUL_END = 0xd7a3;
const DIGIT_SOUND = { 0: 'consonant', 1: 'rieul', 2: 'none', 3: 'consonant', 4: 'none', 5: 'none', 6: 'consonant', 7: 'rieul', 8: 'rieul', 9: 'none' };   // 영 일 이 삼 사 오 육 칠 팔 구

/**
 * 낱말의 끝소리: 'none'(받침 없음) · 'rieul'(ㄹ 받침) · 'consonant'(그 밖의 받침) · null(알 수 없음)
 * 끝에 붙은 따옴표 · 괄호 · 공백은 건너뛰고 봅니다. 숫자는 우리말로 읽은 소리, 영문자는 글자 이름(엘 · 엠 · 엔 · 알)으로 봐요.
 */
export function finalSound(word) {
  const text = String(word ?? '').replace(/[\s"'’”)\]」』>]+$/u, '');
  const ch = text.slice(-1);
  if (!ch) return null;
  const code = ch.charCodeAt(0);
  if (code >= HANGUL_START && code <= HANGUL_END) {
    const final = (code - HANGUL_START) % 28;
    return final === 0 ? 'none' : final === 8 ? 'rieul' : 'consonant';
  }
  if (/[0-9]/.test(ch)) return DIGIT_SOUND[ch];
  if (/[A-Za-z]/.test(ch)) return /[lLrR]/.test(ch) ? 'rieul' : /[mMnN]/.test(ch) ? 'consonant' : 'none';
  return null;
}

// 조사 짝: [받침 있을 때, 받침 없을 때]. '으로'만 ㄹ 받침에서 '로'가 돼요 (하늘로).
const PAIRS = [['은', '는'], ['이', '가'], ['을', '를'], ['과', '와'], ['으로', '로'], ['이랑', '랑'], ['이나', '나'], ['아', '야'], ['이에요', '예요'], ['이라', '라'], ['이며', '며'], ['이든', '든'], ['이고', '고']];
const PAIR_OF = new Map(PAIRS.flatMap((pair) => pair.map((form) => [form, pair])));

function choose(sound, withBatchim, without) {
  if (sound === 'none') return without;
  if (sound === 'rieul' && withBatchim === '으로') return '로';
  return withBatchim;
}

/**
 * 낱말에 맞는 조사를 돌려줍니다. particle 은 짝의 어느 쪽으로 적어도 돼요: josa('강채범', '를') → '을', josa('김서아', '은') → '는'
 * 끝소리를 알 수 없는 낱말(기호로 끝남 등)이면 '을(를)'처럼 두 형태를 함께 적어요.
 */
export function josa(word, particle) {
  const pair = PAIR_OF.get(particle);
  if (!pair) return particle;
  const sound = finalSound(word);
  if (sound === null) return `${pair[0]}(${pair[1]})`;
  return choose(sound, pair[0], pair[1]);
}

/** 낱말 + 맞는 조사: withJosa('정서원', '가') → '정서원이' */
export function withJosa(word, particle) {
  return `${word}${josa(word, particle)}`;
}

// ---------- 글 안에서 이름을 바꿔 끼울 때 뒤따르는 조사 고치기 ----------
const END = '(?![가-힣])';   // 조사가 여기서 끝남 (뒤에 한글이 바로 이어지지 않음)
// [찾을 모양, 받침 있을 때, 받침 없을 때]. 긴 것부터 봅니다.
const RULES = [
  [/^(?:은\(는\)|는\(은\))/, '은', '는'],
  [/^(?:이\(가\)|가\(이\))/, '이', '가'],
  [/^(?:을\(를\)|를\(을\))/, '을', '를'],
  [/^(?:과\(와\)|와\(과\))/, '과', '와'],
  [/^(?:\(으\)로|으로\(로\)|로\(으로\))/, '으로', '로'],
  [new RegExp(`^(?:이에요|이예요|예요)${END}`), '이에요', '예요'],
  [/^(?:이었|였)(?=[가-힣])/, '이었', '였'],
  [new RegExp(`^(?:이라|라)(?=고|는|서|면|도|며|든|$|[^가-힣])`), '이라', '라'],
  [new RegExp(`^(?:이랑|랑)(?=은|는|도|$|[^가-힣])`), '이랑', '랑'],
  [new RegExp(`^(?:이나|나)${END}`), '이나', '나'],
  [new RegExp(`^(?:이든|든)(?=지|가|$|[^가-힣])`), '이든', '든'],
  [new RegExp(`^(?:이며|며)${END}`), '이며', '며'],
  [new RegExp(`^(?:이면|면)${END}`), '이면', '면'],
  [new RegExp(`^(?:이고|고)${END}`), '이고', '고'],
  [new RegExp(`^(?:이지만|지만)${END}`), '이지만', '지만'],
  [new RegExp(`^(?:이니까|니까)${END}`), '이니까', '니까'],
  [new RegExp(`^(?:이다|다)${END}`), '이다', '다'],
  [new RegExp(`^이야${END}`), '이야', '야'],
  [/^야(?=[,!~])/, '아', '야'],                         // 부르는 말: "서연아," / "서아야,"
  [new RegExp(`^야${END}`), '이야', '야'],               // "…는 서연이야." / "…는 서아야."
  [/^아(?=[,!~\s]|$)/, '아', '야'],
  [new RegExp(`^(?:으로|로)(?=서|써|부터|는|도|만|의|$|[^가-힣])`), '으로', '로'],
  [new RegExp(`^(?:은|는)${END}`), '은', '는'],
  [new RegExp(`^(?:이|가)${END}`), '이', '가'],
  [new RegExp(`^(?:을|를)${END}`), '을', '를'],
  [new RegExp(`^(?:과|와)(?=의|는|도|만|$|[^가-힣])`), '과', '와'],
];
// "서연이가 · 서연이는"처럼 이름 뒤에 붙는 '이'(또는 "(이)")는 빼고, 그 뒤 조사를 이름에 맞춥니다
const DIMINUTIVE = /^(?:\(이\)|이)(?=[가는를와도만의랑나라든며면고]|에게|한테)/;

/**
 * word 바로 뒤에 올 글(tail)의 앞머리에 조사가 있으면 word 의 받침에 맞는 형태로 바꿉니다.
 * @returns {{ text: string, length: number }} text = 고친 조사(없으면 ''), length = tail 에서 조사가 차지하던 글자 수
 */
export function fixJosa(word, tail) {
  const rest = String(tail ?? '');
  const sound = finalSound(word);
  if (sound === null || !rest) return { text: '', length: 0 };
  const dim = DIMINUTIVE.exec(rest);
  if (dim) {
    // "서연이가"처럼 받침 있는 이름 뒤의 '이'는 자연스러운 말이라 그대로 둡니다. 받침 없는 이름("서아이가")과 "(이)" 표기만 고쳐요
    if (dim[0] === '이' && sound !== 'none') return { text: '', length: 0 };
    const inner = fixJosa(word, rest.slice(dim[0].length));
    return { text: inner.text, length: dim[0].length + inner.length };   // 뒤 조사가 고칠 대상이 아니면(도 · 만 · 의 …) '이'만 빠져요
  }
  for (const [pattern, withBatchim, without] of RULES) {
    const match = pattern.exec(rest);
    if (match) return { text: choose(sound, withBatchim, without), length: match[0].length };
  }
  return { text: '', length: 0 };
}

/**
 * 글에서 pattern(전역 정규식)에 맞는 곳을 pick(match) 이 돌려준 낱말로 바꾸고, 바로 뒤의 조사를 그 낱말에 맞게 고칩니다.
 * pick 이 null/undefined 를 돌려주면 그 자리는 그대로 둬요.
 */
export function replaceFixingJosa(text, pattern, pick) {
  const source = String(text ?? '');
  if (!source) return source;
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  let out = '';
  let last = 0;
  let match;
  while ((match = re.exec(source))) {
    if (match[0] === '') { re.lastIndex++; continue; }
    const replacement = pick(match);
    if (replacement === null || replacement === undefined) continue;
    const end = match.index + match[0].length;
    const fixed = fixJosa(replacement, source.slice(end, end + 12));
    out += source.slice(last, match.index) + replacement + fixed.text;
    last = end + fixed.length;
    re.lastIndex = last;
  }
  return out + source.slice(last);
}

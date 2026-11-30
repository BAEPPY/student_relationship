// 자리 모둠 (순수 함수) — 자리표에서 가까이 앉은 자리끼리 모둠으로 묶습니다. 자리 배정 페이지와 테스트가 함께 써요.
//
// groups: { 좌석 id: 모둠 번호(1부터) }  예) { 'b0-r0-c0': 1, 'b0-r0-c1': 1, 'b0-r1-c0': 1, 'b0-r1-c1': 1, … }
// 자리표와 함께 저장돼요(학생이 아니라 자리에 붙으므로 자리를 바꿔도 모둠 구역은 그대로).

export const MAX_GROUP_NO = 40;
export const GROUP_SIZES = [2, 3, 4, 5, 6, 7, 8];
export const DEFAULT_GROUP_SIZE = 4;

// 모둠 구역 색: 자리 색(초록 → 노랑 → 빨강)과 헷갈리지 않게 파랑 · 보라 · 청록 · 분홍 계열. 번호 순서대로 돌려 써요
export const GROUP_PALETTE = Object.freeze([
  { bg: '#dbe8ff', line: '#5b8def' }, { bg: '#eadcff', line: '#9a6ae6' }, { bg: '#d3f1ee', line: '#2fa59a' }, { bg: '#ffdcee', line: '#e0629f' },
  { bg: '#e2e6ee', line: '#6f7c93' }, { bg: '#f0e2d0', line: '#b0834a' }, { bg: '#d6eefb', line: '#3b9bd1' }, { bg: '#e6e0ff', line: '#6e63d6' },
]);
export const groupColor = (no) => GROUP_PALETTE[(Math.max(1, Number(no) || 1) - 1) % GROUP_PALETTE.length];

const seatId = (b, r, c) => `b${b}-r${r}-c${c}`;
/** 'b0-r1-c0' → { b: 0, r: 1, c: 0 } (모양이 다르면 null) */
export function parseSeat(id) {
  const m = /^b(\d+)-r(\d+)-c(\d+)$/.exec(String(id));
  return m ? { b: Number(m[1]), r: Number(m[2]), c: Number(m[3]) } : null;
}
const blocksOf = (layout) => (Array.isArray(layout?.blocks) ? layout.blocks : []);
/** 배치 안의 좌석 id 를 읽는 순서(분단 → 줄 → 열)로 */
export function seatOrder(layout) {
  const ids = [];
  blocksOf(layout).forEach((block, b) => { for (let r = 0; r < block.rows; r++) for (let c = 0; c < block.cols; c++) ids.push(seatId(b, r, c)); });
  return ids;
}

/**
 * 한 분단을 몇 모둠으로 나눌지: 모둠 인원이 size 에 가장 가까워지는 수. 딱 중간이면 모둠 수를 적게(인원을 넉넉하게) 잡아요.
 * 예) 8자리 · 4명씩 → 2모둠(4 · 4), 10자리 · 4명씩 → 2모둠(5 · 5), 8자리 · 3명씩 → 3모둠(3 · 3 · 2)
 */
export function groupCountFor(seatCount, size = DEFAULT_GROUP_SIZE) {
  const s = Math.max(1, Math.floor(Number(size) || DEFAULT_GROUP_SIZE));
  return Math.max(1, Math.ceil(seatCount / s - 0.5));
}

/**
 * 자리대로 모둠 나누기: 분단마다 앞줄부터 차례로 묶어요.
 * 줄 수가 모둠 수로 나누어떨어지면 줄 단위(네모 모양)로, 아니면 읽는 순서대로 인원이 고르게(앞 모둠부터 한 명씩 더) 나눠요.
 * @returns {{ [seatId: string]: number }}
 */
export function autoGroups(layout, size = DEFAULT_GROUP_SIZE) {
  const out = {};
  let no = 0;
  blocksOf(layout).forEach((block, b) => {
    const total = block.rows * block.cols;
    if (!(total > 0)) return;
    const count = Math.min(groupCountFor(total, size), total);
    const ids = [];
    for (let r = 0; r < block.rows; r++) for (let c = 0; c < block.cols; c++) ids.push(seatId(b, r, c));
    const base = Math.floor(total / count);
    let extra = total % count;
    let i = 0;
    for (let g = 0; g < count; g++) {
      no = Math.min(MAX_GROUP_NO, no + 1);
      const n = base + (extra > 0 ? 1 : 0);
      extra--;
      for (let k = 0; k < n; k++) out[ids[i++]] = no;
    }
  });
  return out;
}

/** 저장해 둔 모둠을 지금 배치에 맞게: 배치 안의 좌석과 1~MAX_GROUP_NO 정수만 남겨요 */
export function cleanGroups(groups, layout) {
  const valid = new Set(seatOrder(layout));
  const out = {};
  for (const [id, value] of Object.entries(groups && typeof groups === 'object' ? groups : {})) {
    const no = Number(value);
    if (valid.has(id) && Number.isInteger(no) && no >= 1 && no <= MAX_GROUP_NO) out[id] = no;
  }
  return out;
}

/** 모둠별 좌석 목록 [{ no, seatIds }] — 번호 순, 좌석은 읽는 순서 */
export function groupList(groups, layout) {
  const byNo = new Map();
  for (const id of seatOrder(layout)) {
    const no = groups?.[id];
    if (!no) continue;
    if (!byNo.has(no)) byNo.set(no, []);
    byNo.get(no).push(id);
  }
  return [...byNo.entries()].sort((a, b) => a[0] - b[0]).map(([no, seatIds]) => ({ no, seatIds }));
}

/** 번호를 읽는 순서대로 1, 2, 3… 으로 다시 매겨요 (직접 고치다가 번호가 건너뛰었을 때) */
export function renumberGroups(groups, layout) {
  const map = new Map();
  const out = {};
  for (const id of seatOrder(layout)) {
    const no = groups?.[id];
    if (!no) continue;
    if (!map.has(no)) map.set(no, map.size + 1);
    out[id] = map.get(no);
  }
  return out;
}

/**
 * 모둠 구역의 가장자리: 같은 분단의 위 · 오른쪽 · 아래 · 왼쪽 자리가 같은 모둠이 아니면 그쪽이 가장자리예요.
 * @returns {{ [seatId: string]: { top: boolean, right: boolean, bottom: boolean, left: boolean } }} 모둠이 있는 좌석만
 */
export function groupEdges(groups, layout) {
  const out = {};
  for (const id of seatOrder(layout)) {
    const no = groups?.[id];
    if (!no) continue;
    const { b, r, c } = parseSeat(id);
    const same = (rr, cc) => groups[seatId(b, rr, cc)] === no;
    out[id] = { top: !same(r - 1, c), right: !same(r, c + 1), bottom: !same(r + 1, c), left: !same(r, c - 1) };
  }
  return out;
}

/** 같은 모둠인 좌석 쌍 [[seatA, seatB, 모둠 번호]] (읽는 순서, 중복 없이) */
export function sameGroupSeatPairs(groups, layout) {
  const pairs = [];
  for (const { no, seatIds } of groupList(groups, layout)) {
    for (let i = 0; i < seatIds.length; i++) for (let j = i + 1; j < seatIds.length; j++) pairs.push([seatIds[i], seatIds[j], no]);
  }
  return pairs;
}

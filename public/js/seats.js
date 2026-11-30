import { api, el, toast, setChildren, setupPageNav, fmtDate, TYPE_ICON, showDialog } from './common.js';
import { parseTeacherNotes } from './notes-parser.js';
import { withJosa } from './josa.js';
import { seatingMetrics, repairSeatAssignment, sameSeatConfig } from './seating-compare.js';
import { deskmatePairs } from './seat-geometry.js';
import { buildPastPenalty, makeCostModel } from './seat-cost.js';
import { pairSeverity, frontSeverity, sightSeverity, seatSeverity, severityWord, severityColor, summarize, SEVERITY, repeatSeverity, topKind, balanceScore } from './seat-level.js';
import { searchStudents } from './name-search.js';
import { startAiProgress } from './ai-progress.js';
import { autoGroups, cleanGroups, groupList, renumberGroups, groupEdges, sameGroupSeatPairs, groupColor, GROUP_SIZES, DEFAULT_GROUP_SIZE, MAX_GROUP_NO } from './seat-groups.js';

const adminToken = decodeURIComponent(location.pathname.split('/')[2] || '');
const base = `/api/teacher/${encodeURIComponent(adminToken)}`;
const roundParam = new URLSearchParams(location.search).get('round');
const dataUrl = roundParam ? `${base}?round=${encodeURIComponent(roundParam)}` : base;
const app = document.getElementById('app');
setupPageNav(adminToken, roundParam);

// ---------- 상태 ----------
let data = null;                 // 교사 API 응답
let layout = { blocks: [{ cols: 2, rows: 4 }, { cols: 2, rows: 5 }, { cols: 2, rows: 4 }] };
let seats = {};                  // seatId -> studentId
let pinned = new Set();
let options = { friends: 'any', variety: 'on' };   // variety: 지난 회차 자리표와 다른 짝을 우선할지 ('on' 기본)
let pastList = [];               // 지난 회차의 저장된 자리표 [{ roundId, roundName, savedAt, layout, seats }] 최신이 앞 (teacherView.pastSeatings)
let pastPenalty = null;          // buildPastPenalty(pastList) 결과 (지난 자리표가 없으면 null)
const PAST_FOR_EVAL = 3;         // 평가(안내·타일)에서 살펴보는 지난 자리표 수
let zones = {};                  // seatId -> 'ac' (냉난방기 바람이 닿는 자리)
let climate = 'off';             // 'cool' 냉방 중 | 'warm' 난방 중 | 'off'
let zoneMode = false;            // 켜면 자리를 눌러 바람 자리를 표시/해제
let bodies = {};                 // studentId -> 학생이 고른 몸 특징 { sight, height, cold, heat }
let notes = {};                  // studentId -> { memo, front }
let rules = [];                  // [{ type: 'apart'|'together', a, b, note }]
let selected = null;             // 선택된 seatId
let dirty = false;
let layoutText = '2x4, 2x5, 2x4';
let notesOpen = true;
let pasteText = '';
let parsed = null;              // { items: [{...item, checked}], unmatched }
let staleNotice = false;        // 저장 뒤에 학생 응답이 바뀌었는지
let roleSeats = {};              // seatId -> roleId (1인 1역 담당 학생이 앉는 "역할 자리")
let roleMode = false;            // 켜면 자리를 눌러 역할 자리를 지정/해제
let roleModeRole = '';           // 역할 자리 지정 모드에서 고른 역할 id
let seatGroups = {};             // seatId -> 모둠 번호 (자리 모둠: 가까이 앉은 자리끼리 묶은 모둠)
let groupMode = false;           // 켜면 자리를 눌러 모둠을 직접 고쳐요
let groupModeNo = 1;             // 모둠 직접 고치기에서 고른 모둠 번호
let groupSize = DEFAULT_GROUP_SIZE;   // "자리대로 모둠 나누기"의 모둠 인원
let aiSeating = null;            // 서버에 저장된 마지막 AI 자리 배정 결과 (teacherView.aiSeating)
let aiBusy = false;              // AI 자리 배정 요청 중
let saving = false;
let skipUnload = false;
let candidatePlans = [];         // 비교하는 후보안 (저장 전). 이 브라우저에 임시 저장돼서 나갔다 와도 남아 있어요
let candidateSequence = 0;
const MAX_CANDIDATES = 6;
let draftReady = false;          // 임시 저장분을 한 번 읽은 뒤부터만 덮어써요 (처음 그릴 때 빈 값으로 지우지 않게)
let draftPersisted = true;       // 마지막 임시 저장이 성공했는지 (실패하면 나갈 때 한 번 물어봐요)
let draftNotice = null;          // 되살린 내용을 알리는 안내 { text }
let searchText = '';             // 학생 찾기 검색어
let compareKey = 'editing';
let saveLabel = '';
let appliedSource = 'manual';
let sourceHistoryId = null;

// 자리표 보는 방향 (화면·인쇄 전용, 좌석 id와 배정 데이터는 그대로)
//  - student: 학생 시점, 칠판(교탁)이 위
//  - teacher: 교탁에서 학생들을 바라본 모습 = 180도 회전 (분단·열·줄 모두 뒤집고 교탁은 아래)
//  - flipV:   줄만 뒤집어 교탁을 아래에 (분단·열 순서는 그대로)
const SEAT_VIEWS = {
  student: { label: '학생 시점 · 칠판이 위', printLabel: '', flipRows: false, flipCols: false },
  teacher: { label: '교사 시점 · 교탁에서 본 모습 (위아래·좌우 뒤집음)', printLabel: '교사 시점(교탁에서 본 모습)', flipRows: true, flipCols: true },
  flipV: { label: '위아래만 뒤집기 (교탁이 아래)', printLabel: '위아래만 뒤집음', flipRows: true, flipCols: false },
};
const SEAT_VIEW_KEY = `relmap.seatView.${adminToken}`;
function loadSeatView() {
  try { const v = localStorage.getItem(SEAT_VIEW_KEY); return SEAT_VIEWS[v] ? v : 'student'; } catch { return 'student'; }
}
function saveSeatView(v) {
  try { localStorage.setItem(SEAT_VIEW_KEY, v); } catch { /* 저장 못 해도 보는 데는 지장 없음 */ }
}
let seatView = loadSeatView();   // 'student' | 'teacher' | 'flipV'

const nameOf = (id) => data.stats[id]?.name || '?';
const RULE_LABEL = { apart: '떨어뜨리기', together: '가까이 앉히기' };
const FRONT_ROWS = 2;            // 앞자리로 인정하는 줄 수
const AI_WARN = 40;              // 학생이 표시하지 않은 쌍이라도 AI 예측 갈등 가능성이 이 값 이상이면 떨어뜨려요
const AI_CONFIRM = 'AI 자리 배정은 30초~1분 걸리고 API 사용량(비용)이 들어요. 지금 화면의 배치·고정·바람 자리·역할 자리와 교사 메모·규칙을 기준으로 배정안을 받아요 (메모·규칙은 먼저 저장돼요). 계속할까요?';

// ---------- 좌석 ----------
function seatList() {
  const list = [];
  layout.blocks.forEach((b, bi) => {
    for (let r = 0; r < b.rows; r++) for (let c = 0; c < b.cols; c++) list.push({ id: `b${bi}-r${r}-c${c}`, b: bi, r, c });
  });
  return list;
}
const rowOf = (seatId) => Number(seatId.split('-')[1].slice(1));

// 인접 관계: [seatA, seatB, weight, label]
function neighborPairs() {
  const pairs = [];
  const id = (b, r, c) => `b${b}-r${r}-c${c}`;
  layout.blocks.forEach((blk, bi) => {
    for (let r = 0; r < blk.rows; r++) {
      for (let c = 0; c < blk.cols; c++) {
        if (c + 1 < blk.cols) pairs.push([id(bi, r, c), id(bi, r, c + 1), 1.0, '짝꿍']);
        if (r + 1 < blk.rows) pairs.push([id(bi, r, c), id(bi, r + 1, c), 0.6, '앞뒤']);
        if (r + 1 < blk.rows && c + 1 < blk.cols) pairs.push([id(bi, r, c), id(bi, r + 1, c + 1), 0.3, '대각선']);
        if (r + 1 < blk.rows && c > 0) pairs.push([id(bi, r, c), id(bi, r + 1, c - 1), 0.3, '대각선']);
      }
    }
    const next = layout.blocks[bi + 1];
    if (next) {
      const rows = Math.min(blk.rows, next.rows);
      for (let r = 0; r < rows; r++) pairs.push([id(bi, r, blk.cols - 1), id(bi + 1, r, 0), 0.35, '통로 건너']);
    }
  });
  return pairs;
}

// ---------- 관계 비용 ----------
let relType = {};   // relType[a][b] = 'good' | 'bad'
let prob = {};      // 'a|b' (정렬) -> 갈등 분석 결과
let aiProb = {};    // 'a|b' (정렬) -> AI 자리 배정이 예측한 갈등 가능성 { a, b, probability, reason }
let isolated = new Set();
const pairKey = (a, b) => [a, b].sort().join('|');
function buildRelations() {
  relType = {};
  for (const r of data.relations) (relType[r.from] ||= {})[r.to] = r.type;
  prob = {};
  for (const p of data.analysis.pairs) prob[pairKey(p.a, p.b)] = p;
  isolated = new Set(Object.values(data.analysis.studentRisk).filter((s) => s.flags.includes('isolated')).map((s) => s.id));
  bodies = Object.fromEntries(data.students.map((s) => [s.id, s.body || {}]));
  // 지난 회차 자리표(다양한 짝): 서버가 지금 회차보다 앞선 회차의 저장 자리표를 최신 순으로 줘요
  pastList = (data.pastSeatings || []).filter((p) => p?.layout?.blocks?.length && Object.keys(p.seats || {}).length).slice(0, 6);
  pastPenalty = pastList.length ? buildPastPenalty(pastList) : null;
  // AI 자리 배정 결과(서버 저장분)와 그 안의 갈등 예측. 없는 학생이 섞여 있으면 뺀다
  aiSeating = data.aiSeating || null;
  aiProb = {};
  const known = new Set(data.students.map((s) => s.id));
  // 오래되었거나 당시 자료를 확인할 수 없는 AI 점수는 자동 배정의 가중치로 쓰지 않아요.
  if (aiSeating?.context?.status === 'fresh' && (!aiSeating.roundId || aiSeating.roundId === data.round.id)) {
    for (const p of aiSeating.pairs || []) if (known.has(p.a) && known.has(p.b) && p.a !== p.b) aiProb[pairKey(p.a, p.b)] = p;
  }
}
const rel = (a, b) => relType[a]?.[b] || 'none';
const ruleOf = (a, b) => rules.find((r) => pairKey(r.a, r.b) === pairKey(a, b)) || null;
const needsFront = (sid) => Boolean(notes[sid]?.front);
const bodyOf = (sid) => bodies[sid] || {};
const blockRowsOf = (seatId) => layout.blocks[Number(seatId.slice(1).split('-')[0])]?.rows || 1;
/** 바람 자리가 지금 어떻게 느껴지는지: 냉방 중이면 '시원함', 난방 중이면 '따뜻함', 꺼져 있으면 null */
const zoneFeel = (seatId) => (zones[seatId] === 'ac' && climate !== 'off' ? (climate === 'cool' ? 'cool' : 'warm') : null);
const CLIMATE_LABEL = { cool: '냉방 중 · 바람 자리가 시원해요', warm: '난방 중 · 바람 자리가 따뜻해요', off: '냉난방기 꺼짐 · 바람 자리 영향 없음' };
const pastRoundLabel = (arr) => arr.roundName || (arr.savedAt ? fmtDate(arr.savedAt) : '지난 회차');

function currentPlan() {
  return structuredClone({ layout, seats, pinned: [...pinned], options, zones, climate, roleSeats, groups: seatGroups });
}
function aiConfig() {
  const fixed = {};
  for (const seatId of pinned) if (seats[seatId]) fixed[seatId] = seats[seatId];
  return { layout, fixedSeats: fixed, zones, climate, roleSeats, options };
}
function aiContextChanged() {
  return !aiSeating?.inputConfig || !sameSeatConfig(aiSeating.inputConfig, aiConfig());
}
function aiFreshForEditor() {
  return aiSeating?.context?.status === 'fresh' && (!aiSeating.roundId || aiSeating.roundId === data.round.id)
    && !aiContextChanged() && sameSeatConfig({ students: notes, rules }, { students: data.teacherNotes?.students || {}, rules: data.teacherNotes?.rules || [] });
}
function refreshAiWeights() {
  aiProb = {};
  if (!aiFreshForEditor()) return;
  const known = new Set(data.students.map((s) => s.id));
  for (const p of aiSeating.pairs || []) if (known.has(p.a) && known.has(p.b) && p.a !== p.b) aiProb[pairKey(p.a, p.b)] = p;
}
function rememberCandidate(plan, label, source = 'manual') {
  const item = { id: `candidate-${++candidateSequence}`, label, source, plan: structuredClone(plan) };
  candidatePlans = [item, ...candidatePlans].slice(0, MAX_CANDIDATES);
  compareKey = item.id;
  return item;
}
function loadPlan(plan) {
  const next = structuredClone(plan);
  layout = next.layout;
  layoutText = layout.blocks.map((b) => `${b.cols}x${b.rows}`).join(', ');
  const valid = new Set(seatList().map((s) => s.id));
  const known = new Set(data.students.map((s) => s.id));
  const used = new Set();
  seats = {};
  for (const [seatId, sid] of Object.entries(next.seats || {})) if (valid.has(seatId) && known.has(sid) && !used.has(sid)) { seats[seatId] = sid; used.add(sid); }
  pinned = new Set((next.pinned || []).filter((seatId) => valid.has(seatId) && seats[seatId]));
  options = { friends: 'any', variety: 'on', ...(next.options || {}) };
  if (options.variety !== 'off') options.variety = 'on';
  zones = Object.fromEntries(Object.entries(next.zones || {}).filter(([seatId]) => valid.has(seatId)));
  climate = ['cool', 'warm'].includes(next.climate) ? next.climate : 'off';
  roleSeats = Object.fromEntries(Object.entries(next.roleSeats || {}).filter(([seatId, roleId]) => valid.has(seatId) && roleOf(roleId)));
  seatGroups = cleanGroups(next.groups, layout);
  selected = null; zoneMode = false; roleMode = false; groupMode = false;
}
/** 후보 · 저장안 · 이력을 편집안으로 열어요 (편집 중이던 안은 후보로 남겨 둬요) */
function applyToEditing(choice) {
  if (dirty) rememberCandidate(currentPlan(), '적용 전 편집안');
  loadPlan(choice.plan);
  appliedSource = choice.source || 'manual'; sourceHistoryId = choice.historyId || null;
  dirty = true; compareKey = 'editing'; render();
}
function selectedComparison() {
  if (compareKey === 'saved' && data.seating) return { label: '현재 저장안', plan: data.seating, source: 'restore', historyId: data.seating.versionId };
  const candidate = candidatePlans.find((item) => item.id === compareKey);
  if (candidate) return candidate;
  const entry = (data.seatingHistory || []).find((item) => `history-${item.id}` === compareKey);
  if (entry) return { label: entry.label || fmtDate(entry.savedAt), plan: entry.seating, source: 'restore', historyId: entry.id };
  return { label: '편집 중인 안', plan: currentPlan(), source: 'manual' };
}

function planPreview(plan, title) {
  return el('div', { class: 'seat-preview' }, [
    el('h3', { text: title }),
    !plan ? el('p', { class: 'muted', text: '이 회차에는 아직 저장한 자리표가 없어요.' }) : el('div', {}, [
      el('div', { class: 'seat-preview-podium', text: '교탁 · 학생 시점' }),
      el('div', { class: 'seat-preview-blocks' }, plan.layout.blocks.map((block, b) => el('div', {
        class: 'seat-preview-block', style: { gridTemplateColumns: `repeat(${block.cols}, minmax(48px, 1fr))` },
      }, Array.from({ length: block.rows * block.cols }, (_, index) => {
        const id = `b${b}-r${Math.floor(index / block.cols)}-c${index % block.cols}`;
        const sid = plan.seats?.[id];
        return el('span', { class: `seat-preview-cell ${sid ? '' : 'empty'}`, text: sid ? nameOf(sid) : '빈 자리' });
      })))),
    ]),
  ]);
}

function comparisonPanel() {
  const choice = selectedComparison();
  const context = { students: data.students, relations: data.relations, rules, notes, roleAssignment: data.roleAssignment?.assignments || {}, baseline: data.seating };
  const plans = [data.seating, currentPlan(), choice.plan];
  const metrics = plans.map((plan) => seatingMetrics(plan, context));
  const balances = plans.map((plan) => evaluatePlan(plan)?.balance || null);
  const pickedCandidate = candidatePlans.find((item) => item.id === compareKey) || null;
  const scoreText = (plan) => { const b = evaluatePlan(plan)?.balance; return b ? ` · ${b.score}점` : ''; };
  const rows = [
    ['저장안 대비 자리 변경', 'moved', '명'], ['안 좋은 사이 응답 인접', 'badAdjacent', '쌍'],
    ['분리·가까이 규칙 위반', 'ruleViolations', '건'], ['앞자리 지정 미충족', 'frontViolations', '명'],
    ['역할 자리 미충족', 'roleViolations', '자리'], ['아직 자리 없음', 'unassigned', '명'],
  ];
  const selector = el('select', { id: 'seat-comparison-select', 'aria-label': '미리 볼 후보 또는 저장 이력' }, [
    el('option', { value: 'editing', text: '편집 중인 안' }),
    data.seating ? el('option', { value: 'saved', text: '현재 저장안으로 되돌리기' }) : null,
    ...candidatePlans.map((item) => el('option', { value: item.id, text: `후보 · ${item.label}${scoreText(item.plan)}` })),
    ...(data.seatingHistory || []).filter((entry) => entry.id !== data.seating?.versionId).map((entry) => el('option', {
      value: `history-${entry.id}`, text: `저장 이력 · ${entry.label || '자리표'} · ${fmtDate(entry.savedAt)}`,
    })),
  ]);
  selector.value = [...selector.options].some((option) => option.value === compareKey) ? compareKey : 'editing';
  selector.addEventListener('change', () => { compareKey = selector.value; render(); });
  const label = el('input', { id: 'seat-save-label', type: 'text', maxlength: 60, placeholder: '예: 창가 조정안', value: saveLabel, 'aria-label': '저장 이력 이름 (선택)' });
  label.addEventListener('input', () => { saveLabel = label.value; });
  return el('section', { class: 'card seating-comparison no-print', id: 'seating-comparison' }, [
    el('div', { class: 'card-title' }, [el('h2', { text: '후보 비교 · 저장 이력' }), el('span', { class: 'muted', text: `${data.round.name} · 최근 ${data.seatingHistory?.length || 0}/10개 저장안` })]),
    el('p', { class: 'muted', text: `후보와 이력을 먼저 비교하고 편집안에 적용하세요. 저장하기를 눌러야 이 회차 자리표가 바뀌어요. 후보(최대 ${MAX_CANDIDATES}개)와 저장하지 않은 편집안은 이 브라우저에 임시 저장돼서 다른 페이지에 다녀오거나 창을 닫았다 열어도 14일 동안 남아 있어요(다른 기기에서는 보이지 않아요). 저장 이력은 서버에 보관돼요.` }),
    draftNotice ? el('div', { class: 'alert info', id: 'seat-draft-notice', style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } }, [
      el('span', { style: { flex: 1 }, text: draftNotice.text }),
      el('button', { type: 'button', class: 'btn small', text: '확인', onClick: () => { draftNotice = null; render(); } }),
    ]) : null,
    !draftPersisted ? el('div', { class: 'alert warn', id: 'seat-draft-failed', text: '이 브라우저에 임시 저장하지 못했어요(저장 공간이 꽉 찼거나 사생활 보호 창일 수 있어요). 페이지를 나가면 후보가 사라지니, 마음에 드는 안은 편집안에 적용하고 저장해 주세요.' }) : null,
    el('div', { class: 'btn-row' }, [selector,
      el('button', { type: 'button', class: 'btn small', text: '편집안을 후보로 보관', onClick: () => { rememberCandidate(currentPlan(), `편집안 ${candidateSequence + 1}`); render(); } }),
      el('button', { type: 'button', class: 'btn small primary', id: 'apply-seat-preview', text: '미리 본 안을 편집안에 적용', disabled: compareKey === 'editing' ? true : null, onClick: () => {
        applyToEditing(selectedComparison());
        toast('편집안에 적용했어요. 확인한 뒤 저장하기를 눌러 주세요.');
      } }),
      pickedCandidate ? el('button', { type: 'button', class: 'btn small', id: 'remove-seat-candidate', text: '이 후보 지우기', onClick: () => {
        candidatePlans = candidatePlans.filter((item) => item.id !== pickedCandidate.id); compareKey = 'editing'; render();
      } }) : null,
      candidatePlans.length ? el('button', { type: 'button', class: 'btn small', id: 'clear-seat-candidates', text: `후보 모두 비우기 (${candidatePlans.length})`, onClick: () => {
        if (!confirm(`임시 저장된 후보 ${candidatePlans.length}개를 모두 지울까요? 저장 이력과 편집 중인 안은 그대로예요.`)) return;
        candidatePlans = []; compareKey = 'editing'; render();
      } }) : null,
    ]),
    el('div', { class: 'seat-compare-table-wrap' }, [el('table', { class: 'seat-compare-table' }, [
      el('thead', {}, [el('tr', {}, ['비교 항목', '현재 저장안', '편집 중인 안', '선택한 미리보기'].map((text) => el('th', { scope: 'col', text })))]),
      el('tbody', {}, [
        el('tr', { class: 'balance-row', id: 'balance-row' }, [el('th', { scope: 'row', text: '균형 점수 (높을수록 좋아요)' }), ...balances.map((b) => el('td', {}, [balanceBadge(b)]))]),
        ...rows.map(([title, key, suffix]) => el('tr', {}, [el('th', { scope: 'row', text: title }), ...metrics.map((metric) => el('td', { text: metric?.[key] == null ? '—' : `${metric[key]}${suffix}` }))])),
      ]),
    ])]),
    el('p', { class: 'muted seat-metric-help', text: '균형 점수는 자리마다의 살펴볼 정도(자리 색)를 한 점수로 모은 값이에요: 모든 자리가 초록이면 100점, 진한 자리가 많을수록 내려가요. 세 안 모두 지금 보는 회차의 응답과 현재 메모·규칙으로 다시 계산해요. 인접은 짝꿍·앞뒤·대각선·통로 건너 자리예요. 자리 변경에는 신규 배정·미배정 전환도 포함해요. 지표만으로 더 좋은 안이라고 단정하지 않아요.' }),
    metrics[2]?.layoutChanged ? el('div', { class: 'alert info', text: '미리보기는 저장안과 교실 배치가 달라요. 자리 변경 수는 자리 번호 기준이므로 아래 배치도도 함께 확인하세요.' }) : null,
    el('div', { class: 'seat-preview-pair' }, [planPreview(data.seating, '현재 저장안'), planPreview(choice.plan, `미리보기 · ${choice.label}`)]),
    el('div', { class: 'seat-save-label' }, [el('label', { for: 'seat-save-label', text: '다음 저장 이력 이름 (선택)' }), label]),
  ]);
}
/** 학생이 고른 몸 특징의 짧은 표시 (예: ['👓 눈 나쁨', '❄️ 추위 잘 탐']) */
function bodyLabels(sid) {
  const body = bodyOf(sid);
  const out = [];
  for (const t of data.bodyTraits || []) {
    const opt = t.options.find((o) => o.id === body[t.id]);
    if (opt?.short) out.push(`${opt.icon ? `${opt.icon} ` : ''}${opt.short}`);
  }
  return out;
}

// ---------- 1인 1역 역할 자리 ----------
const roleList = () => (Array.isArray(data.roles) ? data.roles : []);
const roleOf = (roleId) => roleList().find((r) => r.id === roleId) || null;
const roleNameOf = (roleId) => roleOf(roleId)?.name || '(없는 역할)';
/** 지금 저장된 1인 1역 배정(초안이든 공개든)에서 그 역할을 맡은 학생 id 들 */
function roleHolders(roleId) {
  const known = new Set(data.students.map((s) => s.id));
  return (data.roleAssignment?.assignments?.[roleId] || []).filter((sid) => known.has(sid));
}
const holderNames = (roleId) => { const h = roleHolders(roleId); return h.length ? h.map(nameOf).join(', ') : '아직 없음'; };
/** 좌석 id 를 사람이 읽는 말로: b0-r1-c0 → "1분단 2번째 줄 1번째 자리" */
function seatLabel(seatId) {
  const [b, r, c] = seatId.split('-').map((p) => Number(p.slice(1)));
  return `${b + 1}분단 ${r + 1}번째 줄 ${c + 1}번째 자리`;
}
/** 자동 배정에서 움직이지 않는 자리: 📌 고정 자리 + 🎒 역할 자리(그 역할 담당 학생이 있을 때). seatId -> studentId */
function fixedSeats() {
  const valid = new Set(seatList().map((s) => s.id));
  const fixed = {};
  const taken = new Set();
  for (const id of pinned) if (valid.has(id) && seats[id]) { fixed[id] = seats[id]; taken.add(seats[id]); }
  const roleSeatIds = Object.keys(roleSeats).filter((seatId) => valid.has(seatId) && !fixed[seatId]);
  // 1) 이미 자기 역할 자리에 앉아 있는 담당은 그대로 (역할 자리 순서와 상관없이 먼저 지켜요)
  for (const seatId of roleSeatIds) {
    const sid = seats[seatId];
    if (sid && !taken.has(sid) && roleHolders(roleSeats[seatId]).includes(sid)) { fixed[seatId] = sid; taken.add(sid); }
  }
  // 2) 남은 역할 자리에는 아직 자리가 정해지지 않은 담당을 차례로. 담당이 없으면(또는 모두 앉았으면) 보통 자리처럼 씀
  for (const seatId of roleSeatIds) {
    if (fixed[seatId]) continue;
    const sid = roleHolders(roleSeats[seatId]).find((h) => !taken.has(h));
    if (sid) { fixed[seatId] = sid; taken.add(sid); }
  }
  return fixed;
}

// 비용 모델은 seat-cost.js (순수 함수, 테스트 공유). 화면 상태는 함수로 넘겨 그때그때 읽어요
const usePast = () => options.variety !== 'off' && Boolean(pastPenalty);
const costModel = makeCostModel({
  rule: ruleOf,
  rel,
  prob: (a, b) => prob[pairKey(a, b)]?.probability,
  aiProb: (a, b) => aiProb[pairKey(a, b)]?.probability,
  isolated: (sid) => isolated.has(sid),
  friends: () => options.friends,
  pastPenalty: () => (usePast() ? pastPenalty : null),
  needsFront,
  body: bodyOf,
  zoneFeel,
  blockRows: blockRowsOf,
});
const pairCost = (a, b) => costModel.pairCost(a, b);
/** 분단별 좌석 id 묶음 (같은 분단 반복 페널티용) */
const blockGroups = () => layout.blocks.map((b, bi) => { const ids = []; for (let r = 0; r < b.rows; r++) for (let c = 0; c < b.cols; c++) ids.push(`b${bi}-r${r}-c${c}`); return ids; });
function singleSeatCost(seatId, sid) { return costModel.seatCost(seatId, sid); }
function totalCost(assign, pairs, cache = null, groups = null, teamPairs = null) {
  let sum = 0;
  for (const [x, y, w] of pairs) sum += w * (cache ? cache.pairs[assign[x]]?.[assign[y]] || 0 : pairCost(assign[x], assign[y]));
  // 자리 모둠이 같지만 바로 옆은 아닌 자리 쌍 (갈등 · 규칙 비용만, 다양한 짝 계산에는 넣지 않아요)
  if (teamPairs) for (const [x, y, w] of teamPairs) sum += w * (cache ? cache.pairs[assign[x]]?.[assign[y]] || 0 : pairCost(assign[x], assign[y]));
  sum += costModel.varietyCost(assign, pairs, groups);   // ④ 다양한 짝 (지난 자리표가 없거나 꺼져 있으면 0)
  for (const [seatId, sid] of Object.entries(assign)) {
    if (!sid) continue;
    sum += cache ? cache.seats[seatId][sid] : singleSeatCost(seatId, sid);
  }
  return sum;
}

// ---------- 자동 배정 (담금질 기법) ----------
function autoAssign(message = '후보안을 만들었어요. 저장안과 비교한 뒤 편집안에 적용해 주세요.') {
  refreshAiWeights();
  const all = seatList().map((s) => s.id);
  // 📌 고정 자리와 🎒 역할 자리(담당 학생)는 먼저 앉히고 나머지 자리만 섞어요
  const fixed = fixedSeats();
  const free = all.filter((id) => !(id in fixed));
  const fixedStudents = new Set(Object.values(fixed));
  const students = data.students.map((s) => s.id).filter((id) => !fixedStudents.has(id));
  if (students.length > free.length) toast(`자리가 ${students.length - free.length}개 부족해요. 배치를 늘려 주세요.`, 4000);

  const pairs = neighborPairs();
  // The inputs are constant within this run. Cache costs; retain the full-score objective and search.
  const ids = data.students.map((s) => s.id);
  const cache = {
    pairs: Object.fromEntries(ids.map((a) => [a, Object.fromEntries(ids.map((b) => [b, pairCost(a, b)]))])),
    seats: Object.fromEntries(all.map((seatId) => [seatId, Object.fromEntries(ids.map((sid) => [sid, singleSeatCost(seatId, sid)]))])),
  };
  const groups = usePast() ? blockGroups() : null;
  // 같은 모둠(바로 옆이 아닌 자리)에도 안 좋은 사이 · 떨어뜨리기 쌍이 들어가지 않게 (앞뒤 0.6 보다 조금 약하게)
  const nearKeys = new Set(pairs.map(([x, y]) => pairKey(x, y)));
  const teamPairs = sameGroupSeatPairs(seatGroups, layout).filter(([x, y]) => !nearKeys.has(pairKey(x, y))).map(([x, y]) => [x, y, 0.5]);
  let best = null;
  let bestCost = Infinity;
  for (let restart = 0; restart < 6; restart++) {
    const assign = { ...fixed };
    const shuffled = [...students].sort(() => Math.random() - 0.5);
    free.forEach((id, i) => { assign[id] = shuffled[i] || null; });
    let cost = totalCost(assign, pairs, cache, groups, teamPairs);
    let T = 40;
    for (let it = 0; it < 14000; it++) {
      const i = free[Math.floor(Math.random() * free.length)];
      const j = free[Math.floor(Math.random() * free.length)];
      if (i === j) continue;
      [assign[i], assign[j]] = [assign[j], assign[i]];
      const next = totalCost(assign, pairs, cache, groups, teamPairs);
      const delta = next - cost;
      if (delta <= 0 || Math.random() < Math.exp(-delta / T)) cost = next;
      else [assign[i], assign[j]] = [assign[j], assign[i]];
      T = Math.max(0.2, T * 0.9995);
    }
    if (cost < bestCost) { bestCost = cost; best = assign; }
  }
  const result = {};
  for (const [id, sid] of Object.entries(best)) if (sid) result[id] = sid;
  rememberCandidate({ ...currentPlan(), seats: result }, `자동 배정 ${candidateSequence + 1}`, 'automatic');
  render();
  toast(message);
}

// ---------- 평가 ----------
function evaluate() {
  const pairs = neighborPairs();
  const warnings = [];     // 가까이 앉은 갈등/분리 지정 쌍 (severity: 살펴볼 정도 0~100 — seat-level.js)
  const infos = [];        // 참고 사항 { text, severity } (severity 가 없으면 자리 색에는 반영하지 않는 참고)
  let goodPairs = 0;
  const issues = {};       // 자리별 까닭 { seatId: [{ severity, text }] } → 자리 색(초록 → 노랑 → 빨강)과 자리 설명에 써요
  const flag = (seatId, severity, text, kind = 'relation') => { if (seatId) (issues[seatId] ||= []).push({ severity, text, kind }); };
  const note = (text, severity, seatIds = [], kind = 'body') => { infos.push({ text, severity: severity || null }); if (severity) for (const seatId of seatIds) flag(seatId, severity, text, kind); };
  const seatOf = {};
  for (const [seatId, sid] of Object.entries(seats)) seatOf[sid] = seatId;
  // 가까이 앉은 한 쌍을 살펴볼 관계로 올리고, 두 자리에 까닭을 적어요
  const warn = (x, y, w) => {
    const studentBad = w.ab === 'bad' || w.ba === 'bad';
    w.severity = pairSeverity({ teacher: Boolean(w.teacher), studentBad, score: w.p, aiScore: w.aiP, label: w.label });
    const score = Math.max(w.teacher ? 0 : w.p || 0, w.aiP || 0);
    const why = w.teacher ? `선생님이 떨어뜨리기로 정한 사이${w.note ? ` (${w.note})` : ''}`
      : w.aiOnly ? `AI가 살펴보라고 한 사이 (AI ${w.aiP}점)`
        : `${w.ab === 'bad' && w.ba === 'bad' ? '서로 안 좋은 사이' : `${withJosa(nameOf(w.ab === 'bad' ? w.a : w.b), '이')} 안 좋은 사이로 표시`}${score ? ` (관심 점수 ${score}점)` : ''}`;
    const kind = w.teacher ? 'rule' : 'relation';
    flag(x, w.severity, `${withJosa(nameOf(w.b), '와')} ${w.label} · ${why}`, kind);
    flag(y, w.severity, `${withJosa(nameOf(w.a), '와')} ${w.label} · ${why}`, kind);
    warnings.push(w);
  };

  // 자리 모둠이 같은 쌍 가운데 바로 옆(짝꿍 · 앞뒤 · 대각선 · 통로 건너)이 아닌 쌍도 '같은 모둠'으로 함께 살펴봐요 (모둠 활동을 같이 하니까)
  const nearKeys = new Set(pairs.map(([x, y]) => pairKey(x, y)));
  const teamPairs = sameGroupSeatPairs(seatGroups, layout).filter(([x, y]) => !nearKeys.has(pairKey(x, y))).map(([x, y]) => [x, y, 0, '같은 모둠']);
  for (const [x, y, , label] of [...pairs, ...teamPairs]) {
    const a = seats[x];
    const b = seats[y];
    if (!a || !b) continue;
    const rule = ruleOf(a, b);
    const ab = rel(a, b);
    const ba = rel(b, a);
    const ai = aiProb[pairKey(a, b)] || null;      // AI 자리 배정이 예측한 갈등 가능성 (있으면)
    if (rule?.type === 'apart') {
      warn(x, y, { a, b, label, p: 100, teacher: true, note: rule.note, ab, ba });
    } else if (ab === 'bad' || ba === 'bad') {
      warn(x, y, { a, b, label, p: prob[pairKey(a, b)]?.probability ?? null, aiP: ai?.probability ?? null, aiReason: ai?.reason || '', ab, ba });
    } else if (ai && ai.probability >= AI_WARN) {
      // 학생은 안 좋은 사이로 표시하지 않았지만 AI 가 갈등이 생길 수 있다고 본 쌍
      warn(x, y, { a, b, label, p: null, aiP: ai.probability, aiReason: ai.reason || '', aiOnly: true, ab, ba });
    } else if (ab === 'good' && ba === 'good' && label === '짝꿍') goodPairs++;
  }
  const scoreOf = (w) => Math.max(w.p || 0, w.aiP || 0);
  warnings.sort((p, q) => q.severity - p.severity || scoreOf(q) - scoreOf(p));   // 살펴볼 정도가 큰 쌍부터

  // 🎒 역할 자리: 담당이 아닌 학생이 앉았거나, 역할 자리가 비어 있는데 담당 학생이 다른 자리에 앉은 경우.
  // 담당보다 역할 자리가 많으면 남는 역할 자리는 보통 자리라서(자동 배정·서버 보정과 같은 기준) 경고하지 않아요
  const byRole = {};
  for (const [seatId, roleId] of Object.entries(roleSeats)) (byRole[roleId] ||= []).push(seatId);
  for (const [roleId, seatIds] of Object.entries(byRole)) {
    const holders = roleHolders(roleId);
    if (!holders.length) continue;                          // 담당이 없으면 보통 자리
    const name = roleNameOf(roleId);
    const isHolderSeat = (seatId) => Boolean(seats[seatId]) && holders.includes(seats[seatId]);
    const seatedHolders = seatIds.filter(isHolderSeat).length;   // 자기 역할 자리에 앉은 담당 수
    // 담당이 앉지 않은 역할 자리 가운데 '아직 역할 자리에 앉지 못한 담당 수'만큼만 담당 몫이에요. 빈자리를 먼저 담당 몫으로 쳐요
    const open = seatIds.filter((seatId) => !isHolderSeat(seatId)).sort((x, y) => Number(Boolean(seats[x])) - Number(Boolean(seats[y])));
    let unmet = Math.min(holders.length - seatedHolders, open.length);   // 담당이 들어가야 할 역할 자리 수
    if (unmet <= 0) continue;
    for (const seatId of open.slice(0, unmet)) {
      const sid = seats[seatId];
      if (sid) note(`${seatLabel(seatId)}: ${name} 자리인데 담당이 아닌 ${withJosa(nameOf(sid), '이')} 앉아 있어요.`, SEVERITY.ROLE_SEAT, [seatId], 'role');
    }
    for (const sid of holders) {
      if (unmet <= 0) break;
      const seatId = seatOf[sid];
      if (!seatId || seatIds.includes(seatId)) continue;
      unmet--;
      note(`${nameOf(sid)}: ${name} 담당인데 역할 자리가 아닌 ${seatLabel(seatId)}에 앉아 있어요.`, SEVERITY.ROLE_SEAT, [seatId], 'role');
    }
  }

  // 가까이 앉히기 지정인데 떨어져 있는 쌍
  const adjacent = new Set(pairs.map(([x, y]) => pairKey(x, y)));
  for (const r of rules) {
    if (r.type !== 'together') continue;
    const sa = seatOf[r.a];
    const sb = seatOf[r.b];
    if (sa && sb && !adjacent.has(pairKey(sa, sb))) note(`${nameOf(r.a)} · ${nameOf(r.b)}: 가까이 앉히기로 지정했지만 떨어져 있어요.`, SEVERITY.TOGETHER_APART, [sa, sb], 'rule');
  }
  // 앞자리 필요(선생님 지정) 학생이 뒤에 앉음 → 선생님이 직접 정한 것이라 빨강 쪽 (뒤로 갈수록 진하게)
  for (const [sid, n] of Object.entries(notes)) {
    if (!n.front) continue;
    const seatId = seatOf[sid];
    if (seatId && rowOf(seatId) >= FRONT_ROWS) note(`${nameOf(sid)}: 앞자리가 필요한데 ${rowOf(seatId) + 1}번째 줄이에요.`, frontSeverity(rowOf(seatId)), [seatId], 'front');
  }
  // 학생이 고른 몸 특징과 맞지 않는 자리 → 노랑 언저리. 다양한 짝이 지난 자리표를 보고 있을 때는 의도된 결과일 수 있어 참고로만 적어요(자리 색 없음)
  const soft = usePast();
  const tail = soft ? ' (지난 자리와 다른 짝을 먼저 봐서 그럴 수 있어요)' : '';
  const bodySeverity = (value) => (soft ? null : value);
  for (const [sid, seatId] of Object.entries(seatOf)) {
    const body = bodyOf(sid);
    if (body.sight === 'poor' && !notes[sid]?.front && rowOf(seatId) >= FRONT_ROWS) note(`${nameOf(sid)}: 눈이 나쁜 편이라고 했는데 ${rowOf(seatId) + 1}번째 줄이에요.${tail}`, bodySeverity(sightSeverity(rowOf(seatId))), [seatId]);
    const feel = zoneFeel(seatId);
    if (feel === 'cool' && body.cold === 'yes') note(`${nameOf(sid)}: 추위를 잘 타는데 냉방 바람 자리예요.${tail}`, bodySeverity(SEVERITY.ZONE_MISMATCH), [seatId]);
    if (feel === 'warm' && body.heat === 'yes') note(`${nameOf(sid)}: 더위를 잘 타는데 난방 바람 자리예요.${tail}`, bodySeverity(SEVERITY.ZONE_MISMATCH), [seatId]);
  }
  // 지난 회차 자리표(최근 PAST_FOR_EVAL 개)와 같은 짝꿍 → 연한 색으로 조금 반영 (가장 최근 자리표일수록 더)
  let repeatCount = 0;
  if (options.variety !== 'off' && pastList.length) {
    const now = new Set(deskmatePairs(layout, seats).map(([a, b]) => pairKey(a, b)));
    const seen = new Set();
    pastList.slice(0, PAST_FOR_EVAL).forEach((arr, index) => {
      for (const [a, b] of deskmatePairs(arr.layout, arr.seats)) {
        const key = pairKey(a, b);
        if (!now.has(key) || seen.has(key)) continue;
        seen.add(key);
        note(`지난 자리표(${pastRoundLabel(arr)})와 같은 짝꿍: ${nameOf(a)} · ${nameOf(b)}`, repeatSeverity(index), [seatOf[a], seatOf[b]], 'repeat');
      }
    });
    repeatCount = seen.size;
  }
  const occupied = Object.keys(seats).filter((seatId) => seats[seatId]);
  const summary = summarize(issues, occupied);
  // 자리표 균형 점수: 자리마다의 살펴볼 정도를 한 점수로 (아무도 앉지 않았으면 없음)
  const unseated = data.students.filter((s) => !seatOf[s.id]).length;
  const balance = occupied.length ? balanceScore(occupied.map((seatId) => ({ severity: seatSeverity(issues[seatId]), kind: topKind(issues[seatId]) })), { unseated }) : null;
  return { warnings, infos, goodPairs, issues, summary, repeatCount, balance };
}

/** 저장해 둔 안(후보 · 저장안 · 임시 저장분)을 지금 명단과 맞는 모양으로 다듬어요. 배치가 이상하면 null */
function sanitizePlan(plan) {
  const blocks = Array.isArray(plan?.layout?.blocks) ? plan.layout.blocks.map((b) => ({ cols: Number.parseInt(b?.cols, 10), rows: Number.parseInt(b?.rows, 10) })) : [];
  if (!blocks.length || blocks.length > 6 || blocks.some((b) => !(b.cols >= 1 && b.cols <= 4 && b.rows >= 1 && b.rows <= 10))) return null;
  const valid = new Set();
  blocks.forEach((b, bi) => { for (let r = 0; r < b.rows; r++) for (let c = 0; c < b.cols; c++) valid.add(`b${bi}-r${r}-c${c}`); });
  const known = new Set(data.students.map((st) => st.id));
  const used = new Set();
  const cleanSeats = {};
  for (const [seatId, sid] of Object.entries(plan.seats || {})) if (valid.has(seatId) && known.has(sid) && !used.has(sid)) { cleanSeats[seatId] = sid; used.add(sid); }
  return {
    layout: { blocks },
    seats: cleanSeats,
    pinned: [...new Set((Array.isArray(plan.pinned) ? plan.pinned : []).filter((seatId) => valid.has(seatId) && cleanSeats[seatId]))],
    options: { friends: ['near', 'any', 'apart'].includes(plan.options?.friends) ? plan.options.friends : 'any', variety: plan.options?.variety === 'off' ? 'off' : 'on' },
    zones: Object.fromEntries(Object.entries(plan.zones || {}).filter(([seatId, zone]) => valid.has(seatId) && zone === 'ac')),
    climate: ['cool', 'warm'].includes(plan.climate) ? plan.climate : 'off',
    roleSeats: Object.fromEntries(Object.entries(plan.roleSeats || {}).filter(([seatId, roleId]) => valid.has(seatId) && roleOf(roleId))),
    groups: cleanGroups(plan.groups, { blocks }),
  };
}

/** 다른 안(후보 · 저장안)을 지금 화면의 응답 · 메모 · 규칙으로 평가해요. 화면 상태를 잠깐 그 안으로 바꿨다가 되돌립니다. */
function evaluatePlan(plan) {
  const clean = sanitizePlan(plan);
  if (!clean) return null;
  const keep = { layout, seats, zones, climate, roleSeats, options, groups: seatGroups };
  try {
    ({ layout, seats, zones, climate, roleSeats, options, groups: seatGroups } = clean);
    return evaluate();
  } finally {
    ({ layout, seats, zones, climate, roleSeats, options, groups: seatGroups } = keep);
  }
}

/** 균형 점수 배지: 점수에 맞는 색(100점 초록 → 0점 빨강) */
function balanceBadge(balance, { big = false } = {}) {
  if (!balance) return el('span', { class: 'muted', text: '—' });
  return paint(el('span', { class: `balance-badge${big ? ' big' : ''}`, dataset: { score: balance.score }, title: balanceTitle(balance), text: `${balance.score}점` }), 100 - balance.score);
}
const balanceParts = (balance) => (balance?.parts?.length ? balance.parts.map((part) => `${part.label} −${part.points}`).join(' · ') : '');
const balanceTitle = (balance) => (balance.parts.length ? `100점에서 ${balance.penalty}점 깎임 (${balanceParts(balance)})` : '살펴볼 자리가 없어요');

// ---------- 후보 임시 저장 (이 브라우저) ----------
const DRAFT_PREFIX = 'relmap.seatDraft.';
const DRAFT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const draftKey = () => `${DRAFT_PREFIX}${adminToken}.${data.round.id}`;
/** 저장안과 견줄 때 쓰는 알맹이만 (버전 · 시각 같은 덧붙은 값은 빼고) */
const planCore = (plan) => { const clean = plan ? sanitizePlan(plan) : null; return clean ? { ...clean, pinned: [...clean.pinned].sort() } : null; };
const editingChanged = () => !sameSeatConfig(planCore(currentPlan()), planCore(data.seating));

/** 후보와 저장하지 않은 편집안을 브라우저에 적어 둬요 (화면을 그릴 때마다). 남길 것이 없으면 지웁니다. */
function persistDraft() {
  if (!draftReady || !data) return;
  try {
    const editing = dirty && editingChanged() ? { plan: currentPlan(), baseVersionId: data.seating?.versionId ?? null, appliedSource, sourceHistoryId, saveLabel } : null;
    if (!candidatePlans.length && !editing) localStorage.removeItem(draftKey());
    else localStorage.setItem(draftKey(), JSON.stringify({ v: 1, savedAt: Date.now(), candidateSequence, candidates: candidatePlans, editing }));
    draftPersisted = true;
  } catch { draftPersisted = false; }
}

/** 오래된(14일 지난) 임시 저장분을 치워요 — 다른 회차 · 예전 선생님 링크의 것도 함께 */
function pruneDrafts() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(DRAFT_PREFIX)) continue;
      let savedAt = 0;
      try { savedAt = Number(JSON.parse(localStorage.getItem(key))?.savedAt) || 0; } catch { /* 읽을 수 없는 값은 지워요 */ }
      if (Date.now() - savedAt > DRAFT_TTL_MS) localStorage.removeItem(key);
    }
  } catch { /* 저장소를 쓸 수 없으면 그냥 넘어가요 */ }
}

/** 임시 저장분을 되살려요: 후보는 지금 명단에 맞게 다듬고, 편집안은 저장안이 그대로일 때만 편집 화면에 올려요 */
function restoreDraft() {
  pruneDrafts();
  let draft = null;
  try { draft = JSON.parse(localStorage.getItem(draftKey()) || 'null'); } catch { draft = null; }
  draftReady = true;
  if (!draft || draft.v !== 1) return;
  const restored = [];
  for (const item of Array.isArray(draft.candidates) ? draft.candidates.slice(0, MAX_CANDIDATES) : []) {
    const plan = sanitizePlan(item?.plan);
    if (!plan || typeof item.label !== 'string') continue;
    // 되살린 후보의 id 는 r 을 붙여 새로 만드는 후보(candidate-숫자)와 겹치지 않게 해요
    restored.push({ id: `candidate-r${restored.length + 1}`, label: item.label.slice(0, 60), source: ['automatic', 'ai', 'manual', 'restore'].includes(item.source) ? item.source : 'manual', plan });
  }
  candidatePlans = restored;
  candidateSequence = Math.max(restored.length, Math.min(9999, Number(draft.candidateSequence) || 0));
  let editingNote = '';
  const editingPlan = draft.editing ? sanitizePlan(draft.editing.plan) : null;
  if (editingPlan) {
    if ((draft.editing.baseVersionId ?? null) === (data.seating?.versionId ?? null)) {
      loadPlan(editingPlan);
      appliedSource = ['automatic', 'ai', 'manual', 'restore'].includes(draft.editing.appliedSource) ? draft.editing.appliedSource : 'manual';
      sourceHistoryId = (data.seatingHistory || []).some((entry) => entry.id === draft.editing.sourceHistoryId) ? draft.editing.sourceHistoryId : null;
      saveLabel = typeof draft.editing.saveLabel === 'string' ? draft.editing.saveLabel.slice(0, 60) : '';
      dirty = true;
      editingNote = '저장하지 않은 편집안';
    } else {
      // 그 사이 다른 화면에서 자리표가 저장됐어요 → 편집 화면은 최신 저장안 그대로 두고, 편집하던 안은 후보로 남겨요
      rememberCandidate(editingPlan, '임시 저장된 편집안');
      compareKey = 'editing';
      editingNote = '편집하던 안(그 사이 자리표가 새로 저장되어 후보로 옮겼어요)';
    }
  }
  const bits = [candidatePlans.length ? `후보 ${candidatePlans.length}개` : '', editingNote].filter(Boolean);
  if (bits.length) draftNotice = { text: `임시 저장해 둔 ${withJosa(bits.join(' · '), '을')} 불러왔어요${draft.savedAt ? ` (${fmtDate(new Date(draft.savedAt).toISOString())} 저장)` : ''}.` };
}

// ---------- 화면 ----------
function parseLayout(text) {
  const blocks = text.split(/[,/]+/).map((t) => t.trim()).filter(Boolean).map((t) => {
    const m = t.match(/^(\d+)\s*[x×*]\s*(\d+)$/i);
    if (!m) throw new Error(`"${t}" 를 이해하지 못했어요. 예: 2x4`);
    return { cols: Number(m[1]), rows: Number(m[2]) };
  });
  if (!blocks.length) throw new Error('배치를 입력해 주세요. 예: 2x4, 2x5, 2x4');
  return { blocks };
}

function render() {
  refreshAiWeights();
  const ev = evaluate();
  const assigned = new Set(Object.values(seats));
  const unassigned = data.students.filter((s) => !assigned.has(s.id));
  const seatCount = seatList().length;
  const roundSelect = el('select', { id: 'seating-round-select', 'aria-label': '자리표 회차' }, (data.rounds || []).map((round) => el('option', {
    value: round.id, text: round.name, selected: round.id === data.round.id ? true : null,
  })));
  roundSelect.addEventListener('change', () => {
    persistDraft();
    if ((dirty || candidatePlans.length) && !draftPersisted && !confirm('저장하지 않은 편집안·후보가 있고 임시 저장도 하지 못했어요. 다른 회차로 이동할까요?')) { roundSelect.value = data.round.id; return; }
    skipUnload = true;
    location.href = `/t/${encodeURIComponent(adminToken)}/seats?round=${encodeURIComponent(roundSelect.value)}`;
  });

  const layoutInput = el('input', { type: 'text', value: layoutText, placeholder: '예: 2x4, 2x5, 2x4', style: { minWidth: '200px' } });
  const friendsSelect = el('select', { class: 'select' }, [
    el('option', { value: 'any', text: '친한 친구: 상관없음', selected: options.friends === 'any' ? true : null }),
    el('option', { value: 'near', text: '친한 친구: 가까이 앉히기', selected: options.friends === 'near' ? true : null }),
    el('option', { value: 'apart', text: '친한 친구: 떨어뜨리기', selected: options.friends === 'apart' ? true : null }),
  ]);
  friendsSelect.addEventListener('change', () => { options.friends = friendsSelect.value; dirty = true; render(); });
  // 다양한 짝: 지난 회차 자리표와 같은 짝꿍을 피할지
  const varietySelect = el('select', { class: 'select', id: 'variety-select', title: '지난 회차 자리표와 다른 짝을 우선할지' }, [
    el('option', { value: 'on', text: '지난 자리와 다른 짝: 우선', selected: options.variety !== 'off' ? true : null }),
    el('option', { value: 'off', text: '지난 자리와 다른 짝: 상관없음', selected: options.variety === 'off' ? true : null }),
  ]);
  varietySelect.addEventListener('change', () => { options.variety = varietySelect.value === 'off' ? 'off' : 'on'; dirty = true; render(); });
  // 자리 환경: 냉난방기 바람 자리 표시 모드 + 지금 냉방/난방 중인지
  const zoneCount = Object.values(zones).filter((z) => z === 'ac').length;
  const climateSelect = el('select', { class: 'select', id: 'climate-select', title: '냉난방기 상태', 'aria-label': '냉난방기 상태' },
    Object.entries(CLIMATE_LABEL).map(([value, label]) => el('option', { value, text: `🌀 ${label}`, selected: climate === value ? true : null })));
  climateSelect.addEventListener('change', () => { climate = climateSelect.value; dirty = true; render(); });
  const zoneBtn = el('button', { type: 'button', class: `btn ${zoneMode ? 'primary' : ''}`, id: 'zone-mode', 'aria-pressed': zoneMode ? 'true' : 'false',
    text: zoneMode ? '✓ 바람 자리 표시 끝내기' : `🌀 바람 자리 표시${zoneCount ? ` (${zoneCount}개)` : ''}`,
    onClick: () => { zoneMode = !zoneMode; roleMode = false; groupMode = false; selected = null; render(); if (zoneMode) toast('냉난방기 바람이 닿는 자리를 눌러 표시하거나 해제하세요. 끝나면 버튼을 다시 눌러요.', 4000); } });
  // 🎒 역할 자리 지정: 1인 1역 역할 목록이 있을 때만. 역할을 고르고 자리를 누르면 그 역할 담당 학생의 자리가 돼요
  const roles = roleList();
  if (roles.length && !roles.some((r) => r.id === roleModeRole)) roleModeRole = roles[0].id;
  const roleSeatCount = Object.keys(roleSeats).length;
  const roleRow = roles.length ? [
    el('button', { type: 'button', class: `btn ${roleMode ? 'primary' : ''}`, id: 'role-seat-mode', 'aria-pressed': roleMode ? 'true' : 'false',
      text: roleMode ? '✓ 역할 자리 지정 끝내기' : `🎒 역할 자리 지정${roleSeatCount ? ` (${roleSeatCount}개)` : ''}`,
      onClick: () => { roleMode = !roleMode; zoneMode = false; groupMode = false; selected = null; render(); if (roleMode) toast('역할을 고른 뒤 자리를 누르면 그 역할 담당 학생이 앉는 자리가 돼요. 같은 역할 자리를 다시 누르면 해제돼요.', 4000); } }),
    (() => {
      const sel = el('select', { class: 'select', id: 'role-seat-role', title: '역할 자리로 지정할 역할', 'aria-label': '역할 자리로 지정할 역할' },
        roles.map((r) => el('option', { value: r.id, text: `${r.name} (담당: ${holderNames(r.id)})`, selected: roleModeRole === r.id ? true : null })));
      sel.addEventListener('change', () => { roleModeRole = sel.value; });
      return sel;
    })(),
  ] : [el('span', { class: 'muted', id: 'role-seat-hint', style: { alignSelf: 'center', fontSize: '14px' }, text: '🎒 1인 1역 역할 목록을 만들면 역할 자리를 지정할 수 있어요.' })];
  // 👥 자리 모둠: 가까이 앉은 자리끼리 모둠으로 묶기 (자리대로 자동으로 나누거나, 자리를 눌러 직접 고치기)
  const teams = groupList(seatGroups, layout);
  const nextGroupNo = Math.min(MAX_GROUP_NO, (teams.length ? Math.max(...teams.map((g) => g.no)) : 0) + 1);
  if (!teams.some((g) => g.no === groupModeNo) && groupModeNo !== nextGroupNo) groupModeNo = teams[0]?.no || 1;
  const sizeSelect = el('select', { class: 'select', id: 'group-size', title: '한 모둠 인원', 'aria-label': '한 모둠 인원' },
    GROUP_SIZES.map((n) => el('option', { value: n, text: `${n}명씩`, selected: groupSize === n ? true : null })));
  sizeSelect.addEventListener('change', () => { groupSize = Number(sizeSelect.value) || DEFAULT_GROUP_SIZE; });
  const groupNoSelect = el('select', { class: 'select', id: 'group-no', title: '자리를 눌러 넣을 모둠', 'aria-label': '자리를 눌러 넣을 모둠' }, [
    ...teams.map((g) => el('option', { value: g.no, text: `${g.no}모둠 (${g.seatIds.length}자리)`, selected: groupModeNo === g.no ? true : null })),
    teams.some((g) => g.no === nextGroupNo) ? null : el('option', { value: nextGroupNo, text: `새 모둠 (${nextGroupNo}모둠)`, selected: groupModeNo === nextGroupNo ? true : null }),
  ]);
  groupNoSelect.addEventListener('change', () => { groupModeNo = Number(groupNoSelect.value) || 1; });
  const groupRow = [
    el('span', { style: { fontWeight: 600, alignSelf: 'center' }, text: '👥 모둠' }),
    sizeSelect,
    el('button', { type: 'button', class: 'btn', id: 'auto-groups', text: teams.length ? '자리대로 다시 나누기' : '자리대로 모둠 나누기', title: '분단마다 앞줄부터 가까운 자리끼리 묶어요',
      onClick: () => {
        if (teams.length && !confirm('지금 모둠을 지우고 자리대로 다시 나눌까요?')) return;
        seatGroups = autoGroups(layout, groupSize); groupModeNo = 1; dirty = true; render();
        toast(`${groupList(seatGroups, layout).length}개 모둠으로 나눴어요. "모둠 직접 고치기"로 자리를 눌러 바꿀 수 있어요.`, 4500);
      } }),
    el('button', { type: 'button', class: `btn ${groupMode ? 'primary' : ''}`, id: 'group-mode', 'aria-pressed': groupMode ? 'true' : 'false',
      text: groupMode ? '✓ 모둠 고치기 끝내기' : '✏️ 모둠 직접 고치기',
      onClick: () => {
        groupMode = !groupMode; zoneMode = false; roleMode = false; selected = null;
        if (!groupMode) seatGroups = renumberGroups(seatGroups, layout);   // 끝낼 때 번호를 1, 2, 3… 으로 가지런히
        render();
        if (groupMode) toast('모둠을 고른 뒤 자리를 누르면 그 모둠에 들어가요. 같은 모둠 자리를 다시 누르면 빠져요.', 4500);
      } }),
    groupMode ? groupNoSelect : null,
    teams.length ? el('button', { type: 'button', class: 'btn', id: 'clear-groups', text: '모둠 지우기', onClick: () => { if (!confirm('자리 모둠을 모두 지울까요?')) return; seatGroups = {}; groupMode = false; dirty = true; render(); } }) : null,
  ];
  // 🤖 AI 자리 배정: 서버에 API 키가 있을 때만
  const aiEnabled = Boolean(data.ai?.enabled);
  const aiBtn = el('button', { type: 'button', class: 'btn', id: 'ai-seat-btn', disabled: aiEnabled && !aiBusy ? null : true,
    text: aiBusy ? 'AI가 배정 중…' : '🤖 AI 자리 배정',
    title: aiEnabled ? 'Claude 가 관계·메모·몸 특징·역할을 종합해 배정안을 만들어요 (30초~1분, API 비용)' : 'AI 자리 배정을 쓰려면 서버에 ANTHROPIC_API_KEY 를 설정해 주세요.',
    onClick: aiAssign });
  // 보는 방향: 저장 데이터와 무관한 표시 설정이라 dirty 로 만들지 않고 브라우저에만 기억해요
  const viewSelect = el('select', { class: 'select seat-view-select', title: '자리표 보는 방향', 'aria-label': '자리표 보는 방향' },
    Object.entries(SEAT_VIEWS).map(([value, v]) => el('option', { value, text: v.label, selected: seatView === value ? true : null })));
  viewSelect.addEventListener('change', () => { seatView = SEAT_VIEWS[viewSelect.value] ? viewSelect.value : 'student'; saveSeatView(seatView); render(); });

  const header = el('section', { class: 'card no-print' }, [
    el('div', { class: 'card-title' }, [
      el('div', {}, [el('h1', { text: `${data.room.name} 자리 배정` }), el('div', { class: 'muted', text: `${data.round.name} 응답 기준 (제출 ${data.analysis.submittedCount}/${data.students.length}명) · 자리 ${seatCount}개 · 교사 지정 규칙 ${rules.length}개` })]),
      el('div', { class: 'btn-row' }, [
        el('button', { type: 'button', class: 'btn primary', id: 'generate-seat-candidate', text: '자동 배정 후보 만들기', onClick: () => autoAssign() }),
        el('button', { type: 'button', class: 'btn', text: '다른 후보 만들기', onClick: () => autoAssign() }),
        aiBtn,
        el('button', { type: 'button', class: 'btn', text: '모두 비우기', onClick: () => { if (!confirm('고정한 자리를 포함해 모두 비울까요?')) return; seats = {}; pinned = new Set(); dirty = true; render(); } }),
        el('button', { type: 'button', id: 'save-seating', class: `btn ${dirty ? 'orange' : ''}`, text: saving ? '저장 중…' : dirty ? '저장하기 *' : data.seating ? '저장됨' : '저장하기', disabled: saving ? true : null, onClick: save }),
        viewSelect,
        el('button', { type: 'button', class: 'btn', text: '인쇄', onClick: () => window.print() }),
      ]),
    ]),
    el('div', { class: 'btn-row' }, [el('label', { for: 'seating-round-select', text: '자리표를 볼 회차' }), roundSelect]),
    el('div', { class: 'btn-row', style: { marginTop: '6px' } }, [
      el('form', { class: 'inline-form', onSubmit: (e) => {
        e.preventDefault();
        try { layout = parseLayout(layoutInput.value); layoutText = layoutInput.value; } catch (err) { return toast(err.message, 4000); }
        const valid = new Set(seatList().map((s) => s.id));
        for (const id of Object.keys(seats)) if (!valid.has(id)) delete seats[id];
        for (const id of Object.keys(zones)) if (!valid.has(id)) delete zones[id];
        for (const id of Object.keys(roleSeats)) if (!valid.has(id)) delete roleSeats[id];
        seatGroups = cleanGroups(seatGroups, layout);
        pinned = new Set([...pinned].filter((id) => valid.has(id)));
        dirty = true; render();
      } }, [el('label', { text: '교실 배치', style: { fontWeight: 600, alignSelf: 'center' } }), layoutInput, el('button', { type: 'submit', class: 'btn', text: '적용' })]),
      friendsSelect,
      varietySelect,
    ]),
    el('div', { class: 'btn-row', style: { marginTop: '6px' } }, [zoneBtn, climateSelect]),
    el('div', { class: 'btn-row', style: { marginTop: '6px' } }, roleRow),
    el('div', { class: 'btn-row', id: 'group-row', style: { marginTop: '6px' } }, groupRow),
    el('p', { class: 'muted', style: { marginTop: '8px', marginBottom: 0 }, text: '배치는 "가로x세로" 블록을 쉼표로 나눠 적어요. 예: 2x4, 2x5, 2x4 는 2명씩 앉는 분단 세 개예요. 자리를 누른 뒤 다른 자리를 누르면 서로 바뀌고, 📍 을 누르면 자동 배정에서 그 자리를 고정해요. 👓 앞자리 필요(교사 지정 또는 눈이 나쁜 편), 📝 메모 있음, ❄️ 추위 잘 탐, 🔥 더위 잘 탐, 📏 키 큼, 🌱 키 작음.' }),
    el('p', { class: 'muted', style: { marginTop: '4px', marginBottom: 0 }, text: '🌀 바람 자리: 시스템 에어컨·히터 바람이 바로 닿는 자리를 표시하면, 냉방 중 추위를 잘 타는 학생과 난방 중 더위를 잘 타는 학생이 그 자리를 가능하면 피하도록 참고해요. 학생이 고른 눈·키·추위·더위 특징도 함께 참고하며, 배정 뒤 실제 자리와 참고 사항을 확인해 주세요.' }),
    el('p', { class: 'muted', style: { marginTop: '4px', marginBottom: 0 }, text: '🎒 역할 자리: 1인 1역에서 특정 역할(예: 칠판 지킴이)을 맡은 학생이 앉을 자리를 미리 정해 두면, 자동 배정과 AI 배정이 이번 회차 담당 학생을 그 자리에 앉혀요. 담당이 아직 없으면 보통 자리처럼 써요. 🤖 AI는 관계·메모·몸 특징·성향 설문·1인 1역을 참고해 배정 후보와 먼저 살펴볼 관계를 제안해요. 관심 점수는 사건 발생 확률이 아니에요. 실명 대신 가명을 보내고 API 비용이 들어요. 비교 후 편집안에 적용하고 저장해 주세요.' }),
    el('p', { class: 'muted', style: { marginTop: '4px', marginBottom: 0 }, text: '👥 모둠: 가까이 앉은 자리끼리 모둠으로 묶어요. "자리대로 모둠 나누기"는 분단마다 앞줄부터 고른 인원에 가깝게 나누고(2x5 분단 · 4명씩이면 5명 모둠 둘), "모둠 직접 고치기"로 자리를 눌러 바꿀 수 있어요. 모둠은 학생이 아니라 자리에 붙어서 자리를 바꿔도 구역은 그대로이고, 같은 모둠에 안 좋은 사이가 들어가면 자리 색과 균형 점수에 반영하며 자동 배정도 이를 피해요. 인쇄물에는 모둠 테두리와 이름이 함께 나와요.' }),
    el('p', { class: 'muted', style: { marginTop: '4px', marginBottom: 0 }, text: '자동 배정 우선순위: 📌 고정·🎒 역할 자리·선생님 규칙(떨어뜨리기/가까이) → 안 좋은 사이 떨어뜨리기 → 선생님이 표시한 👓 앞자리 필요 → 지난 회차 자리표와 다른 짝꿍(다양한 짝) → 학생이 고른 몸 특징(시력·추위·더위·키)은 후순위예요. 지난 회차 자리표가 없는 처음 자리표에서는 눈이 나쁜 학생이 자연히 앞줄에 가고, 그 뒤부터는 같은 짝꿍을 피하는 쪽이 먼저예요 (짝꿍 반복은 강하게, 앞뒤 반복은 약하게, 같은 분단 반복은 더 약하게).' }),
    el('p', { class: 'muted seat-view-hint', style: { marginTop: '4px', marginBottom: 0 }, text: '자리표는 "인쇄" 옆에서 보는 방향을 고를 수 있어요. 교사 시점은 교탁에서 학생들을 바라본 모습이라 위아래와 좌우가 모두 뒤집혀요. 방향은 화면과 인쇄에만 적용되고 배정 자체는 바뀌지 않아요. 인쇄하면 학생에게 나눠 줄 수 있도록 갈등·바람 자리·역할 색과 👓📝 같은 표시를 모두 빼고 회색 네모에 이름만 나와요(모둠을 나눴다면 모둠 테두리와 이름은 함께 나와요).' }),
    staleNotice ? el('div', { class: 'alert warn', style: { marginTop: '12px', marginBottom: 0, display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } }, [
      el('span', { style: { flex: 1 }, text: '자리를 저장한 뒤에 학생 응답이 새로 들어왔어요. 아래 경고 목록은 최신 응답 기준이에요. 고정한 자리는 그대로 두고 다시 배정할 수 있어요.' }),
      el('button', { type: 'button', class: 'btn small primary', text: '최신 응답으로 후보 만들기', onClick: () => autoAssign('최신 응답으로 후보를 만들었어요. 비교한 뒤 편집안에 적용하고 저장해 주세요.') }),
      el('button', { type: 'button', class: 'btn small', text: '그대로 두기', onClick: () => { staleNotice = false; render(); } }),
    ]) : null,
  ]);

  // 좌석표 — 보는 방향에 따라 DOM 에 넣는 순서만 바꿔요 (CSS 로 뒤집으면 글자까지 거울상이 되니까)
  const view = SEAT_VIEWS[seatView] || SEAT_VIEWS.student;
  const order = (n, reversed) => { const idx = Array.from({ length: n }, (_, i) => i); return reversed ? idx.reverse() : idx; };
  // 👥 모둠 구역: 자리마다 칸으로 감싸고, 모둠 가장자리에만 선을 그어 한 덩어리로 보이게 해요. 모둠 이름은 화면에서 가장 위 · 왼쪽 자리에 한 번만
  const edges = groupEdges(seatGroups, layout);
  const tagged = new Set();
  const blocksEl = el('div', { class: 'seat-blocks' }, order(layout.blocks.length, view.flipCols).map((bi) => {
    const b = layout.blocks[bi];
    const grid = el('div', { class: 'seat-block', style: { gridTemplateColumns: `repeat(${b.cols}, 1fr)` } });
    for (const r of order(b.rows, view.flipRows)) for (const c of order(b.cols, view.flipCols)) {
      const seatId = `b${bi}-r${r}-c${c}`;
      const no = seatGroups[seatId];
      const showTag = no && !tagged.has(no);
      if (showTag) tagged.add(no);
      grid.append(seatCell(seatId, ev, edges[seatId], view, showTag));
    }
    return grid;
  }));
  // 교탁: 학생 시점은 위, 줄을 뒤집은 시점(교사 시점·위아래만 뒤집기)은 아래
  const podium = el('div', { class: `podium${view.flipRows ? ' below' : ''}`, text: '교탁' });
  const chart = el('section', { class: `card seat-chart${zoneMode ? ' zone-mode' : ''}${roleMode ? ' role-mode' : ''}${groupMode ? ' group-mode' : ''}`, dataset: { view: seatView } }, [
    el('div', { class: 'print-only', style: { fontWeight: 700, fontSize: '18px', marginBottom: '8px' } }, [
      `${data.room.name} 자리표`,
      view.printLabel ? el('span', { class: 'print-view-label', text: ` · ${view.printLabel}` }) : null,
    ]),
    searchBar(),
    view.flipRows ? null : podium,
    blocksEl,
    view.flipRows ? podium : null,
    seatLegend(ev),
  ]);

  // 요약 & 주의
  const memoStudents = data.students.filter((s) => notes[s.id]?.memo || notes[s.id]?.front);
  const side = el('section', { class: 'card no-print' }, [
    el('div', { class: 'balance-card', id: 'balance-card' }, [
      el('div', { class: 'label', text: '자리표 균형 점수' }),
      el('div', { class: 'balance-value' }, [balanceBadge(ev.balance, { big: true }), ev.balance ? el('span', { class: 'muted', text: ' / 100점' }) : el('span', { class: 'muted', text: ' 아직 앉은 학생이 없어요' })]),
      ev.balance ? el('div', { class: 'muted balance-parts', id: 'balance-parts', text: ev.balance.parts.length ? `깎인 점수 ${ev.balance.penalty}점: ${balanceParts(ev.balance)}` : '살펴볼 자리가 없어요. 👍' }) : null,
    ]),
    el('div', { class: 'stat-row' }, [
      el('div', { class: 'stat' }, [el('div', { class: 'label', text: '살펴볼 인접 관계' }), el('div', { class: 'value', text: `${ev.warnings.length}쌍`, style: { color: severityColor(ev.warnings[0]?.severity || 0).text } })]),
      el('div', { class: 'stat' }, [el('div', { class: 'label', text: '서로 좋은 사이 짝꿍' }), el('div', { class: 'value', text: `${ev.goodPairs}쌍` })]),
      el('div', { class: 'stat' }, [el('div', { class: 'label', text: '아직 자리 없음' }), el('div', { class: 'value', text: `${unassigned.length}명` })]),
      el('div', { class: 'stat', id: 'stat-repeat', title: `지난 회차 자리표(최근 ${PAST_FOR_EVAL}개)와 같은 짝꿍` }, [el('div', { class: 'label', text: '지난 자리와 같은 짝꿍' }), el('div', { class: 'value', text: `${ev.repeatCount || 0}쌍`, style: { color: ev.repeatCount ? '#b26a00' : '#1e6b32' } })]),
    ]),
    ev.warnings.length ? el('div', { style: { marginTop: '12px' } }, [
      el('h3', { text: '가까운 자리에서 먼저 살펴볼 관계' }),
      el('ul', { class: 'level-list', id: 'warning-list' }, ev.warnings.map((w) => el('li', { dataset: { severity: w.severity } }, [
        levelDot(w.severity),
        el('b', { text: `${nameOf(w.a)} ↔ ${nameOf(w.b)}` }), ` · ${w.label} `,
        w.teacher
          ? el('span', { class: 'badge high', text: `교사 지정 분리${w.note ? ` · ${w.note}` : ''}` })
          : w.p !== null || w.aiP !== null ? el('span', { class: `badge ${badgeLevel(Math.max(w.p || 0, w.aiP || 0))}`, title: w.aiReason || null,
            text: w.aiOnly ? `AI 관심 점수 ${w.aiP}/100점` : [w.p !== null ? `관심 점수 ${w.p}/100점` : '', w.aiP !== null && w.aiP !== undefined ? `AI ${w.aiP}/100점` : ''].filter(Boolean).join(' · ') }) : null,
        !w.teacher && !w.aiOnly ? el('span', { class: 'muted', text: ` ${w.ab === 'bad' ? `${nameOf(w.a)} ${TYPE_ICON.bad}→ ${nameOf(w.b)}` : ''} ${w.ba === 'bad' ? `${nameOf(w.b)} ${TYPE_ICON.bad}→ ${nameOf(w.a)}` : ''}` }) : null,
        w.aiOnly ? el('span', { class: 'muted', text: ` 학생이 표시한 사이는 아니지만 AI가 먼저 살펴볼 관계로 제안했어요${w.aiReason ? ` · ${w.aiReason}` : ''}` }) : null,
      ]))),
    ]) : el('p', { class: 'muted', style: { marginTop: '10px' }, text: Object.keys(seats).length ? '가까운 자리에 안 좋은 사이나 분리 지정 쌍이 없어요. 👍' : '아직 배정된 자리가 없어요. "자동 배정"을 눌러 보세요.' }),
    ev.infos.length ? el('div', { style: { marginTop: '8px' } }, [
      el('h3', { text: '참고' }),
      el('ul', { class: 'level-list muted', id: 'info-list' }, ev.infos.map((info) => el('li', { dataset: info.severity ? { severity: info.severity } : {} }, [
        levelDot(info.severity),
        info.text,
      ]))),
    ]) : null,
    unassigned.length ? el('div', { style: { marginTop: '12px' } }, [
      el('h3', { text: '자리 없는 학생' }),
      el('p', { class: 'muted', text: '빈 자리를 먼저 누른 뒤 이름을 누르면 그 자리에 앉아요.' }),
      el('div', { class: 'chips', id: 'unassigned-chips' }, unassigned.map((s) => el('button', { type: 'button', class: 'chip', dataset: { sid: s.id }, text: s.name, onClick: () => {
        if (!selected || seats[selected]) return toast('먼저 빈 자리를 눌러 주세요.');
        seats[selected] = s.id; selected = null; dirty = true; render();
      } }))),
    ]) : null,
    memoStudents.length || rules.length ? el('div', { style: { marginTop: '12px' } }, [
      el('h3', { text: '미리 적어 둔 내용' }),
      el('ul', { style: { paddingLeft: '18px', margin: '6px 0', fontSize: '14px' } }, [
        ...rules.map((r) => el('li', {}, [el('b', { text: `${nameOf(r.a)} · ${nameOf(r.b)}` }), ` ${RULE_LABEL[r.type]}`, r.note ? el('span', { class: 'muted', text: ` · ${r.note}` }) : null])),
        ...memoStudents.map((s) => el('li', {}, [el('b', { text: s.name }), notes[s.id].front ? ' 👓 앞자리 필요' : '', notes[s.id].memo ? el('span', { class: 'muted', text: ` · ${notes[s.id].memo}` }) : null])),
      ]),
    ]) : null,
    groupsPanel(ev),
    pastSeatingsPanel(),
    aiSeatingPanel(),
  ]);

  setChildren(app, header, comparisonPanel(), el('div', { class: 'grid-2 seat-layout' }, [chart, side]), notesSection());
  applySearch();
  persistDraft();
}

// ---------- 🔍 학생 찾기 ----------
/** 자리표 위 검색 칸: 이름이나 초성을 적으면 그 학생 자리를 강조하고 나머지는 흐리게 해요. Enter 는 첫 번째 학생 자리 선택, Esc 는 지우기 */
function searchBar() {
  const input = el('input', { type: 'search', id: 'seat-search', class: 'seat-search-input', value: searchText, autocomplete: 'off', spellcheck: 'false',
    placeholder: '학생 찾기 (이름 또는 초성 · 예: 하늘, ㄱㅎㄴ)', 'aria-label': '학생 찾기 (이름 또는 초성)' });
  input.addEventListener('input', () => { searchText = input.value; applySearch(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); pickSearchResult(); }
    if (e.key === 'Escape' && searchText) { e.preventDefault(); searchText = ''; input.value = ''; applySearch(); }
  });
  return el('div', { class: 'seat-search no-print' }, [
    el('span', { class: 'seat-search-icon', 'aria-hidden': 'true', text: '🔍' }),
    input,
    el('span', { class: 'seat-search-result muted', id: 'seat-search-result', 'aria-live': 'polite' }),
  ]);
}

/** 검색어에 맞는 자리와 "자리 없는 학생" 이름표에 표시를 붙여요 (화면을 다시 그리지 않아 입력이 끊기지 않아요) */
function applySearch() {
  const found = searchStudents(data.students, searchText);
  const ids = new Set(found.map((st) => st.id));
  const active = Boolean(searchText.trim());
  document.querySelector('.seat-chart')?.classList.toggle('searching', active);
  for (const node of document.querySelectorAll('.seat-chart .seat')) node.classList.toggle('found', ids.has(seats[node.dataset.seat]));
  for (const chip of document.querySelectorAll('#unassigned-chips .chip')) chip.classList.toggle('found', ids.has(chip.dataset.sid));
  const result = document.getElementById('seat-search-result');
  if (!result) return;
  const seatOf = Object.fromEntries(Object.entries(seats).map(([seatId, sid]) => [sid, seatId]));
  const where = (st) => `${st.name}(${seatOf[st.id] ? seatLabel(seatOf[st.id]) : '자리 없음'})`;
  result.textContent = !active ? '' : !found.length ? '찾는 학생이 없어요' : `${found.length}명 · ${found.slice(0, 3).map(where).join(', ')}${found.length > 3 ? ' …' : ''}${found.some((st) => seatOf[st.id]) ? ' · Enter 로 자리 선택' : ''}`;
}

/** Enter: 찾은 학생 가운데 자리에 앉은 첫 학생의 자리를 선택하고 그 자리로 화면을 옮겨요 */
function pickSearchResult() {
  const seatOf = Object.fromEntries(Object.entries(seats).map(([seatId, sid]) => [sid, seatId]));
  const target = searchStudents(data.students, searchText).find((st) => seatOf[st.id]);
  if (!target) return toast(searchText.trim() ? '자리에 앉은 학생 가운데 찾는 이름이 없어요.' : '찾을 학생 이름을 적어 주세요.');
  zoneMode = false; roleMode = false; groupMode = false;
  selected = seatOf[target.id];
  render();
  document.querySelector(`.seat[data-seat="${selected}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  toast(`${target.name} 자리를 골랐어요. 다른 자리를 누르면 서로 바뀌어요.`, 3000);
}

const badgeLevel = (p) => (p >= 70 ? 'high' : p >= 40 ? 'medium' : 'low');

// ---------- 🤖 AI 자리 배정 ----------
/** 측면 카드의 "AI 자리 배정 메모": 만든 시각·회차·모델, 메모, 예측 갈등 상위 10쌍, 학생별 설명, 다시 적용 버튼 */
/** 🗂️ 지난 회차 자리표: 다양한 짝이 어떤 자리표를 보고 있는지 */
function pastSeatingsPanel() {
  return el('div', { id: 'seat-history', style: { marginTop: '12px' } }, [
    el('h3', { text: `🗂️ 지난 회차 자리표 ${pastList.length}개` }),
    pastList.length ? el('ul', { class: 'seat-history-list', id: 'seat-history-list', style: { paddingLeft: '18px', margin: '6px 0', fontSize: '13.5px' } }, pastList.map((arr) => el('li', {}, [
      el('b', { text: pastRoundLabel(arr) }), arr.savedAt ? el('span', { class: 'muted', text: ` · ${fmtDate(arr.savedAt)} 저장` }) : null,
    ]))) : el('p', { class: 'muted', style: { margin: '4px 0', fontSize: '13.5px' }, text: '아직 지난 회차에 저장한 자리표가 없어요. 처음 자리표라 눈 나쁨 같은 몸 특징을 그대로 반영해요.' }),
    el('p', { class: 'muted', style: { margin: '4px 0 0', fontSize: '13px' }, text: options.variety === 'off' ? '"지난 자리와 다른 짝: 상관없음"이라 지난 자리표를 보지 않아요.' : '회차마다 저장한 자리표를 자동으로 기억해요. 자동 배정과 AI 배정은 지난 회차와 같은 짝꿍을 강하게, 앞뒤·대각선·통로 건너 반복은 약하게, 같은 분단 반복은 더 약하게 피해요 (최근 회차일수록 더 세게).' }),
  ]);
}

function aiSeatingPanel() {
  const a = aiSeating;
  if (!a) return null;
  const known = new Set(data.students.map((s) => s.id));
  const otherRound = a.roundId && a.roundId !== data.round.id;
  const stale = a.context?.status !== 'fresh';
  const configChanged = aiContextChanged();
  const pairs = (a.pairs || []).filter((p) => known.has(p.a) && known.has(p.b)).sort((p, q) => (q.probability || 0) - (p.probability || 0)).slice(0, 10);
  const explanations = Object.entries(a.explanations || {}).filter(([sid, text]) => known.has(sid) && text);
  const when = fmtDate(a.createdAt) || (a.createdAt ? new Date(a.createdAt).toLocaleString() : '');
  return el('div', { id: 'ai-seating-panel', style: { marginTop: '12px' } }, [
    el('h3', { text: '🤖 AI 자리 배정 메모' }),
    el('div', { class: 'muted', style: { fontSize: '13px' }, text: [when, otherRound ? `${a.roundName || '다른'} 회차 기준` : (a.roundName || data.round.name) + ' 회차', a.model ? `모델 ${a.model}` : ''].filter(Boolean).join(' · ') }),
    otherRound ? el('div', { class: 'alert warn', style: { marginTop: '6px', fontSize: '13px' }, text: `이 배정안은 ${a.roundName || '다른'} 회차 응답으로 만든 거예요. 지금 보는 ${data.round.name} 회차와 다를 수 있어요.` }) : null,
    stale ? el('div', { class: 'alert warn', id: 'ai-seat-stale', text: a.context?.status === 'stale' ? 'AI 결과를 만든 뒤 응답·명단·메모 등 자료가 바뀌었어요. 이 점수는 현재 자동 배정에 사용하지 않아요. 새 자료로 AI 후보를 다시 만들 수 있어요.' : 'AI 결과를 만들 당시의 자료를 확인할 수 없어요. 이 점수는 현재 자동 배정에 사용하지 않아요.' }) : null,
    configChanged ? el('div', { class: 'alert info', text: 'AI 생성 당시와 지금의 배치·고정·자리 환경이 달라요. 후보로 불러올 때 지금의 고정·역할 자리를 우선 반영해 보정해요.' }) : null,
    !aiFreshForEditor() && !stale && !configChanged ? el('div', { class: 'alert info', text: '현재 편집 중인 메모·규칙이 AI 생성 당시와 달라요. AI 점수는 자동 배정에 사용하지 않아요.' }) : null,
    a.truncated ? el('div', { class: 'muted', id: 'ai-seat-truncated', style: { marginTop: '4px', fontSize: '13px' }, text: '⚠️ 자료가 길어 AI에 보낸 내용 일부가 생략됐어요.' }) : null,
    (a.warnings || []).length ? el('ul', { class: 'muted', style: { paddingLeft: '18px', margin: '6px 0', fontSize: '13px' } }, a.warnings.map((w) => el('li', { text: `⚠️ ${w}` }))) : null,
    a.notes ? el('p', { id: 'ai-seat-notes', style: { margin: '6px 0', fontSize: '14px' }, text: a.notes }) : null,
    pairs.length ? el('div', { style: { marginTop: '6px' } }, [
      el('div', { style: { fontWeight: 600, fontSize: '14px' }, text: `AI 관심 점수 (상위 ${pairs.length}쌍 · 사건 발생 확률이 아니에요)` }),
      el('ul', { id: 'ai-seat-pairs', style: { paddingLeft: '18px', margin: '4px 0', fontSize: '13.5px' } }, pairs.map((p) => el('li', {}, [
        el('b', { text: `${nameOf(p.a)} ↔ ${nameOf(p.b)}` }), ' ',
        el('span', { class: `badge ${badgeLevel(p.probability || 0)}`, text: `${p.probability}/100점` }),
        p.reason ? el('span', { class: 'muted', text: ` · ${p.reason}` }) : null,
      ]))),
    ]) : null,
    explanations.length ? el('details', { style: { marginTop: '6px', fontSize: '13.5px' } }, [
      el('summary', { style: { cursor: 'pointer', fontWeight: 600 }, text: `학생별 자리 설명 (${explanations.length}명)` }),
      el('ul', { style: { paddingLeft: '18px', margin: '4px 0' } }, explanations.map(([sid, text]) => el('li', {}, [el('b', { text: nameOf(sid) }), el('span', { class: 'muted', text: ` · ${text}` })]))),
    ]) : null,
    el('div', { class: 'btn-row', style: { marginTop: '8px' } }, [
      el('button', { type: 'button', class: 'btn small', id: 'ai-seat-reapply', text: 'AI안을 비교 후보로 불러오기', disabled: otherRound ? true : null, onClick: () => toast(aiApplyMessage('AI안을 비교 후보로 불러왔어요.', applyAiSeating()), 6000) }),
    ]),
  ]);
}

/**
 * aiSeating.assignment 을 지금 배치에 맞게 좌석표에 넣어요 (없는 좌석·없는 학생·중복은 건너뜀).
 * 배정안에 자리가 없는 학생(배치가 달라졌거나 그 뒤에 들어온 학생)은 빈자리에 앞줄부터 앉혀요.
 * → { moved: 그렇게 앉힌 학생 수, short: 자리가 모자라 못 앉은 학생 수 }
 */
function applyAiSeating() {
  if (!aiSeating?.assignment) return { moved: 0, short: 0 };
  const fixed = {};
  for (const seatId of pinned) if (seats[seatId]) fixed[seatId] = seats[seatId];
  const repaired = repairSeatAssignment({ assignment: aiSeating.assignment, students: data.students, layout, fixedSeats: fixed, roleSeats,
    roleAssignment: data.roleAssignment?.assignments || {} });
  const item = rememberCandidate({ ...currentPlan(), seats: repaired.seats }, `AI 후보 ${candidateSequence + 1}`, 'ai');
  render();
  return { moved: repaired.adjusted, short: repaired.unassigned, item };
}

/** AI 배정안을 적용한 뒤 보여 줄 안내: 배정안과 다르게 앉힌 학생이 있으면 알려 줘요 */
function aiApplyMessage(prefix, { moved = 0, short = 0 } = {}) {
  const bits = [prefix];
  if (moved) bits.push(`현재 배치·고정·역할 자리·명단에 맞춰 ${moved}자리의 배정을 보정했어요.`);
  if (short) bits.push(`${short}명은 자리가 모자라 앉히지 못했어요. 배치를 늘리거나 자동 배정을 눌러 주세요.`);
  bits.push('비교한 뒤 편집안에 적용하고 저장해 주세요.');
  return bits.join(' ');
}

/**
 * 🤖 AI 자리 배정 요청: 화면의 교사 메모·규칙을 먼저 저장하고(서버가 저장본을 읽어요), 지금 화면의 배치·고정·바람 자리·역할 자리를 보내
 * 받은 배정안을 좌석표에 적용해요 (자리 저장은 선생님이)
 */
async function aiAssign() {
  if (aiBusy) return;
  if (!data.ai?.enabled) return toast('AI 자리 배정을 쓰려면 서버에 ANTHROPIC_API_KEY 를 설정해 주세요.', 4000);
  if (!data.students.length) return toast('학생이 없어요.');
  if (!confirm(AI_CONFIRM)) return;
  aiBusy = true;
  render();
  // AI 가 답을 만드는 동안 예상 진행률을 숫자와 막대로 보여 줘요 (화면 아래)
  const progress = startAiProgress({ kind: 'seating', label: 'AI가 자리를 배정하고 있어요', fallbackMs: 60000 });
  try {
    await saveNotes();   // 저장하지 않은 떨어뜨리기/가까이 앉히기 규칙·👓 앞자리·메모도 AI 가 보도록
    const body = { roundId: data.round.id, layout, seats, pinned: [...pinned], zones, climate, roleSeats, options };
    data = await api(`${base}/ai/seating`, { method: 'POST', body });
    buildRelations();
    aiBusy = false;
    if (!aiSeating?.assignment) throw new Error('AI 배정 결과를 받지 못했어요.');
    const applied = applyAiSeating();
    progress.done({ ok: true });
    showAiDone(applied);
  } catch (err) {
    aiBusy = false;
    progress.done({ ok: false });
    render();
    showDialog({ id: 'ai-seat-dialog', title: 'AI 자리 배정을 마치지 못했어요', body: [el('p', { text: err.message || '잠시 뒤 다시 시도해 주세요.' }), el('p', { class: 'muted', text: '지금까지의 편집안과 후보는 그대로 있어요.' })] });
  }
}

/** AI 배정이 끝났을 때 뜨는 팝업: 결과 요약을 보여 주고, 그 후보를 바로 편집안으로 열 수 있어요 */
function showAiDone({ moved = 0, short = 0, item } = {}) {
  const candidate = item ? evaluatePlan(item.plan)?.balance : null;
  const current = Object.keys(seats).length ? evaluate().balance : null;
  const summary = (aiSeating?.notes || '').trim();
  const fixes = [
    moved ? `현재 배치·고정·역할 자리·명단에 맞춰 ${moved}자리의 배정을 보정했어요.` : '',
    short ? `${short}명은 자리가 모자라 앉히지 못했어요. 배치를 늘리거나 자동 배정을 눌러 주세요.` : '',
    ...(aiSeating?.warnings || []).slice(0, 3),
  ].filter(Boolean);
  showDialog({
    id: 'ai-seat-dialog',
    title: '🤖 AI 후보안이 완성됐어요',
    body: [
      el('p', { class: 'ai-done-score' }, [
        el('b', { text: item?.label || 'AI 후보' }), ' · 균형 점수 ', balanceBadge(candidate),
        current ? el('span', { class: 'muted' }, [' (지금 편집안 ', balanceBadge(current), ')']) : null,
      ]),
      summary ? el('p', { class: 'ai-done-notes', text: summary.length > 240 ? `${summary.slice(0, 240)}…` : summary }) : null,
      fixes.length ? el('ul', { class: 'muted ai-done-fixes' }, fixes.map((text) => el('li', { text }))) : null,
      el('p', { class: 'muted', text: '바로 수정하기를 누르면 이 후보가 편집안으로 열려서 자리를 눌러 바꿀 수 있어요. 저장하기를 눌러야 자리표가 바뀌고, 편집 중이던 안은 후보로 남겨 둬요.' }),
    ],
    actions: [
      { label: '이 후보 바로 수정하기', primary: true, id: 'ai-seat-edit-now', onClick: () => {
        if (!item || !candidatePlans.includes(item)) return toast('후보를 찾지 못했어요. 후보 목록에서 골라 주세요.', 4000);
        applyToEditing(item);
        document.querySelector('.seat-chart')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        toast('AI 후보를 편집안으로 열었어요. 자리를 눌러 바꾼 뒤 저장하기를 눌러 주세요.', 5000);
      } },
      { label: '먼저 비교하기', id: 'ai-seat-compare', onClick: () => document.getElementById('seating-comparison')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) },
      { label: '닫기', id: 'ai-seat-close' },
    ],
  });
}

/** 자리 한 칸: 모둠이 있으면 모둠 색 바탕과 가장자리 선을 붙여요. 보는 방향이 뒤집히면 위·아래, 왼쪽·오른쪽 가장자리도 바꿔 줍니다 */
function seatCell(seatId, ev, edge, view, showTag) {
  const no = seatGroups[seatId];
  if (!no) return el('div', { class: 'seat-cell' }, [seatCard(seatId, ev)]);
  const top = view.flipRows ? edge.bottom : edge.top;
  const bottom = view.flipRows ? edge.top : edge.bottom;
  const left = view.flipCols ? edge.right : edge.left;
  const right = view.flipCols ? edge.left : edge.right;
  const cls = ['seat-cell', 'grouped', top ? 'edge-t' : '', right ? 'edge-r' : '', bottom ? 'edge-b' : '', left ? 'edge-l' : ''].filter(Boolean).join(' ');
  const cell = el('div', { class: cls, dataset: { group: no } }, [
    showTag ? el('span', { class: 'group-tag', text: `${no}모둠` }) : null,
    seatCard(seatId, ev),
  ]);
  const color = groupColor(no);
  cell.style.setProperty('--group-bg', color.bg);
  cell.style.setProperty('--group-line', color.line);
  return cell;
}

/** 옆 칸의 "👥 자리 모둠": 모둠마다 누가 앉는지와, 같은 모둠 안에 살펴볼 관계가 있는지 */
function groupsPanel(ev) {
  const teams = groupList(seatGroups, layout);
  if (!teams.length) return null;
  const teamOf = (sid) => { const seatId = Object.keys(seats).find((id) => seats[id] === sid); return seatId ? seatGroups[seatId] : null; };
  return el('div', { id: 'groups-panel', style: { marginTop: '12px' } }, [
    el('h3', { text: `👥 자리 모둠 ${teams.length}개` }),
    el('ul', { class: 'group-list', id: 'group-list' }, teams.map((team) => {
      const members = team.seatIds.map((seatId) => seats[seatId]).filter(Boolean);
      const inside = ev.warnings.filter((w) => teamOf(w.a) === team.no && teamOf(w.b) === team.no);
      const color = groupColor(team.no);
      const dot = el('span', { class: 'group-dot', 'aria-hidden': 'true' });
      dot.style.background = color.bg; dot.style.borderColor = color.line;
      return el('li', { dataset: { group: team.no } }, [
        dot, el('b', { text: `${team.no}모둠` }), el('span', { class: 'muted', text: ` ${members.length}명` }),
        team.seatIds.length > members.length ? el('span', { class: 'muted', text: ` · 빈 자리 ${team.seatIds.length - members.length}` }) : null,
        el('div', { class: 'group-members', text: members.length ? members.map(nameOf).join(' · ') : '아직 앉은 학생이 없어요' }),
        inside.length ? el('div', { class: 'group-warn' }, [levelDot(inside[0].severity), `모둠 안에 살펴볼 관계 ${inside.length}쌍: ${inside.slice(0, 3).map((w) => `${nameOf(w.a)} ↔ ${nameOf(w.b)}`).join(', ')}${inside.length > 3 ? ' …' : ''}`]) : null,
      ]);
    })),
    Object.keys(seats).some((seatId) => seats[seatId] && !seatGroups[seatId]) ? el('p', { class: 'muted', style: { margin: '4px 0 0', fontSize: '13px' }, text: `모둠에 들어가지 않은 자리의 학생: ${Object.keys(seats).filter((seatId) => seats[seatId] && !seatGroups[seatId]).map((seatId) => nameOf(seats[seatId])).join(', ')}` }) : null,
  ]);
}

function seatCard(seatId, ev) {
  const sid = seats[seatId];
  const n = sid ? notes[sid] : null;
  const body = sid ? bodyOf(sid) : {};
  const zone = zones[seatId] || '';
  const roleId = roleSeats[seatId] || '';
  const seatIssues = sid ? [...(ev.issues[seatId] || [])].sort((p, q) => q.severity - p.severity) : [];
  const severity = sid ? seatSeverity(seatIssues) : null;   // 빈 자리는 색이 없어요
  const cls = ['seat', sid ? 'graded' : 'empty', selected === seatId ? 'selected' : '', severity ? 'has-level' : '', pinned.has(seatId) ? 'pinned' : '', zone ? `zone-${zone} climate-${climate}` : '', roleId ? 'role-seat' : ''].filter(Boolean).join(' ');
  const marks = `${n?.front || body.sight === 'poor' ? '👓' : ''}${body.cold === 'yes' ? '❄️' : ''}${body.heat === 'yes' ? '🔥' : ''}${body.height === 'tall' ? '📏' : ''}${body.height === 'short' ? '🌱' : ''}${n?.memo ? '📝' : ''}`;
  const about = [sid ? nameOf(sid) : '빈 자리', ...(sid ? bodyLabels(sid) : []), n?.front ? '앞자리 필요(교사 지정)' : '', n?.memo ? `메모: ${n.memo}` : '', zone === 'ac' ? `냉난방기 바람 자리 (${CLIMATE_LABEL[climate]})` : '', roleId ? `역할 자리: ${roleNameOf(roleId)} (담당: ${holderNames(roleId)})` : ''].filter(Boolean).join(' · ');
  // 마우스를 올리면 왜 이 색인지 함께 보여요
  const title = [about, sid ? `살펴볼 정도 ${severity}/100 · ${severityWord(severity)}` : '', ...seatIssues.map((i) => `• ${i.text} (${i.severity})`)].filter(Boolean).join('\n');
  const card = el('button', { type: 'button', class: cls, dataset: sid ? { seat: seatId, severity } : { seat: seatId }, title, onClick: () => onSeatClick(seatId) }, [
    severity ? el('span', { class: 'seat-level', text: String(severity), 'aria-label': `살펴볼 정도 ${severity}점, ${severityWord(severity)}` }) : null,
    el('span', { class: 'seat-name', text: sid ? nameOf(sid) : '빈 자리' }),
    marks ? el('span', { class: 'seat-marks', text: marks }) : null,
    zone ? el('span', { class: 'seat-zone', text: '🌀', 'aria-label': '냉난방기 바람 자리' }) : null,
    roleId ? el('span', { class: 'seat-role', text: `🎒 ${roleNameOf(roleId)}`, 'aria-label': `역할 자리: ${roleNameOf(roleId)}` }) : null,
    sid ? el('span', { class: 'pin no-print', text: pinned.has(seatId) ? '📌' : '📍', title: pinned.has(seatId) ? '고정 해제' : '이 자리 고정', onClick: (e) => { e.stopPropagation(); pinned.has(seatId) ? pinned.delete(seatId) : pinned.add(seatId); dirty = true; render(); } }) : null,
  ]);
  if (sid) paint(card, severity);
  return card;
}

/** 살펴볼 정도(0~100)에 맞는 색을 CSS 변수로 입혀요. 실제 색은 style.css 의 .graded 규칙이 이 변수를 읽어 칠합니다 (바람 자리 · 역할 자리 지정 모드와 인쇄는 스타일시트가 덮어써요) */
function paint(node, severity) {
  const color = severityColor(severity);
  node.style.setProperty('--lv-bg', color.bg);
  node.style.setProperty('--lv-border', color.border);
  node.style.setProperty('--lv-text', color.text);
  node.style.setProperty('--lv-dot', color.dot);
  return node;
}

/** 목록 앞의 색 점: 정도가 없으면 작은 회색 점 (자리 색에는 반영하지 않는 참고) */
function levelDot(severity) {
  if (!severity) return el('span', { class: 'level-dot none', title: '자리 색에는 반영하지 않는 참고', 'aria-label': '참고' });
  return paint(el('span', { class: 'level-dot', title: `살펴볼 정도 ${severity}/100 · ${severityWord(severity)}`, 'aria-label': `살펴볼 정도 ${severity}점` }), severity);
}

/** 자리표 아래 범례: 초록 → 노랑 → 빨강 색 띠와 요약, 선택한 자리가 왜 그 색인지 (인쇄에는 나오지 않아요) */
function seatLegend(ev) {
  const bar = el('div', { class: 'seat-legend-bar', role: 'img', 'aria-label': '살펴볼 정도 색 띠: 0점 초록에서 50점 노랑을 거쳐 100점 빨강까지' });
  bar.style.backgroundImage = `linear-gradient(to right, ${Array.from({ length: 21 }, (_, i) => severityColor(i * 5).bg).join(', ')})`;
  const { flagged, clear, top, topSeat } = ev.summary;
  const picked = selected && seats[selected] ? [...(ev.issues[selected] || [])].sort((p, q) => q.severity - p.severity) : null;
  const pickedSeverity = picked ? seatSeverity(picked) : 0;
  return el('div', { class: 'seat-legend no-print', id: 'seat-legend' }, [
    el('div', { class: 'seat-legend-scale' }, [
      bar,
      el('div', { class: 'seat-legend-ticks' }, [el('span', { text: '0 · 괜찮아요' }), el('span', { text: '50 · 주의' }), el('span', { text: '100 · 바꿔 주세요' })]),
    ]),
    el('p', { class: 'seat-legend-summary', id: 'seat-legend-summary' }, [
      el('b', { text: `살펴볼 자리 ${flagged}곳` }), ` · 괜찮은 자리 ${clear}곳`,
      topSeat ? ` · 가장 진한 자리: ${nameOf(seats[topSeat])} (${top}점)` : '',
    ]),
    el('p', { class: 'muted seat-legend-help', text: '색이 초록에서 노랑, 빨강으로 갈수록 먼저 살펴볼 자리예요(자리 왼쪽 위 숫자가 그 정도, 0~100). 안 좋은 사이는 가까이 앉을수록(짝꿍 > 앞뒤 > 통로 건너 · 대각선), 관심 점수가 높을수록 빨강에 가까워져요. 선생님이 떨어뜨리기로 정한 쌍과 👓 앞자리 필요(선생님 표시)는 빨강 쪽, 역할 자리 · 가까이 앉히기 · 몸 특징 · AI만 살펴보라고 한 쌍은 노랑 언저리예요. 자리에 마우스를 올리거나 자리를 누르면 까닭이 보여요.' }),
    picked ? paint(el('div', { class: 'seat-legend-picked', id: 'seat-picked', dataset: { severity: pickedSeverity } }, [
      el('b', { text: `${nameOf(seats[selected])} 자리 · 살펴볼 정도 ${pickedSeverity}/100 (${severityWord(pickedSeverity)})` }),
      picked.length
        ? el('ul', {}, picked.map((i) => el('li', {}, [levelDot(i.severity), `${i.text} `, el('span', { class: 'muted', text: `(${i.severity})` })])))
        : el('span', { class: 'muted', text: ' · 살펴볼 것이 없어요. 👍' }),
    ]), pickedSeverity) : null,
  ]);
}

// ---------- 교사 메모 · 지정 규칙 ----------
function notesSection() {
  const students = [...data.students].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  const studentSelect = (placeholder) => el('select', { class: 'select' }, [
    el('option', { value: '', text: placeholder }),
    ...students.map((s) => el('option', { value: s.id, text: s.name })),
  ]);
  const selA = studentSelect('학생 A');
  const selType = el('select', { class: 'select' }, [el('option', { value: 'apart', text: '떨어뜨리기' }), el('option', { value: 'together', text: '가까이 앉히기' })]);
  const selB = studentSelect('학생 B');
  const noteInput = el('input', { type: 'text', placeholder: '이유 메모 (선택, 예: 지난달 다툼)', maxlength: 100, style: { minWidth: '200px' } });
  const addRule = () => {
    if (!selA.value || !selB.value) return toast('두 학생을 골라 주세요.');
    if (selA.value === selB.value) return toast('서로 다른 두 학생을 골라 주세요.');
    const existing = ruleOf(selA.value, selB.value);
    if (existing) rules = rules.filter((r) => r !== existing);
    rules.push({ type: selType.value, a: selA.value, b: selB.value, note: noteInput.value.trim() });
    dirty = true;
    render();
    toast(existing ? '기존 규칙을 바꿨어요.' : '규칙을 추가했어요.');
  };

  const rows = students.map((s) => {
    const n = notes[s.id] || { memo: '', front: false };
    const front = el('input', { type: 'checkbox', checked: n.front ? true : null });
    front.addEventListener('change', () => { notes[s.id] = { ...(notes[s.id] || { memo: '' }), front: front.checked }; dirty = true; render(); });
    const memo = el('input', { type: 'text', value: n.memo || '', placeholder: '예: 시력이 나빠요 / 집중이 어려워요 / 도움 잘 줌', maxlength: 300, style: { width: '100%' } });
    memo.addEventListener('input', () => { notes[s.id] = { ...(notes[s.id] || { front: false }), memo: memo.value }; markDirty(); });
    const labels = bodyLabels(s.id);
    return el('tr', {}, [
      el('td', { text: s.name, style: { fontWeight: 600, whiteSpace: 'nowrap' } }),
      el('td', { class: 'num' }, [el('label', { style: { cursor: 'pointer' } }, [front, ' 👓'])]),
      el('td', { class: 'body-cell' }, labels.length ? labels.map((t) => el('span', { class: 'badge gray body-badge', text: t })) : [el('span', { class: 'muted', text: '–' })]),
      el('td', {}, [memo]),
    ]);
  });

  return el('section', { class: 'card no-print', id: 'notes-card' }, [
    el('div', { class: 'card-title' }, [
      el('div', {}, [el('h2', { text: '교사 메모 · 지정 규칙' }), el('div', { class: 'muted', text: '미리 적어 두면 자동 배정에 반영되고, 좌석표에서도 참고할 수 있어요. 학생에게는 보이지 않아요.' })]),
      el('button', { type: 'button', class: 'btn small', text: notesOpen ? '접기' : '펼치기', onClick: () => { notesOpen = !notesOpen; render(); } }),
    ]),
    notesOpen ? pastePanel() : null,
    notesOpen ? el('div', { class: 'grid-2' }, [
      el('div', {}, [
        el('h3', { text: '학생별 메모 · 앞자리 필요(👓) · 학생이 고른 특징' }),
        el('p', { class: 'muted', text: '👓 를 체크한 학생은 자동 배정에서 앞 두 줄에 앉혀요. "특징"은 학생이 설문에서 직접 고른 몸 특징(눈·키·추위·더위)으로, 자동 배정이 함께 참고해요. 메모는 좌석 위에 마우스를 올리면 보여요.' }),
        el('div', { class: 'table-wrap', style: { maxHeight: '420px', overflowY: 'auto' } }, [el('table', { class: 'table' }, [
          el('thead', {}, [el('tr', {}, [el('th', { text: '이름' }), el('th', { text: '앞자리' }), el('th', { text: '특징' }), el('th', { text: '메모' })])]),
          el('tbody', {}, rows),
        ])]),
      ]),
      el('div', {}, [
        el('h3', { text: '두 학생 사이 규칙' }),
        el('p', { class: 'muted', text: '"떨어뜨리기"는 학생 응답보다 훨씬 강하게 적용돼서 자동 배정에서 짝꿍·앞뒤·대각선·통로 건너 자리에 두지 않아요.' }),
        el('div', { class: 'btn-row', style: { marginBottom: '10px' } }, [selA, selType, selB]),
        el('div', { class: 'btn-row', style: { marginBottom: '10px' } }, [noteInput, el('button', { type: 'button', class: 'btn primary', text: '규칙 추가', onClick: addRule })]),
        rules.length ? el('ul', { style: { paddingLeft: '0', listStyle: 'none', margin: 0 } }, rules.map((r) => el('li', { class: 'rule-item' }, [
          el('span', { class: `badge ${r.type === 'apart' ? 'high' : 'green'}`, text: RULE_LABEL[r.type] }),
          el('b', { text: ` ${nameOf(r.a)} · ${nameOf(r.b)}` }),
          r.note ? el('span', { class: 'muted', text: ` · ${r.note}` }) : null,
          el('span', { style: { flex: 1 } }),
          el('button', { type: 'button', class: 'btn small', text: '삭제', onClick: () => { rules = rules.filter((x) => x !== r); dirty = true; render(); } }),
        ]))) : el('p', { class: 'muted', text: '아직 규칙이 없어요.' }),
      ]),
    ]) : null,
  ]);
}

// ---------- 한 번에 붙여넣기 → 자동 분류 ----------
const ITEM_ICON = { front: '👓', memo: '📝', rule: '↔' };
function pastePanel() {
  const ta = el('textarea', {
    rows: 6,
    placeholder: '예시)\n김하늘은 시력이 나빠서 앞자리 필요\n이도윤과 박서연은 자주 싸움\n최지우, 정민준 짝으로 앉히면 좋겠음 (최지우가 잘 도와줌)\n한지민 - 발표를 잘하고 친구를 잘 챙김',
    style: { width: '100%', minHeight: '140px', padding: '10px 12px', border: '1.5px solid var(--gray-300)', borderRadius: '12px', fontSize: '15px' },
  });
  ta.value = pasteText;
  ta.addEventListener('input', () => { pasteText = ta.value; });

  const runParse = () => {
    if (!pasteText.trim()) return toast('먼저 메모를 붙여넣어 주세요.');
    const result = parseTeacherNotes(pasteText, data.students);
    parsed = { items: result.items.map((it) => ({ ...it, checked: true })), unmatched: result.unmatched };
    render();
    if (!parsed.items.length) toast('학생 이름을 찾지 못했어요. 반 명단과 같은 이름으로 적어 주세요.', 4000);
  };
  const applyParsed = () => {
    let n = 0;
    for (const it of parsed.items) {
      if (!it.checked) continue;
      n++;
      if (it.kind === 'front') notes[it.sid] = { ...(notes[it.sid] || { memo: '' }), front: true };
      else if (it.kind === 'memo') {
        const cur = notes[it.sid] || { memo: '', front: false };
        const memo = cur.memo && !cur.memo.includes(it.memo) ? `${cur.memo} / ${it.memo}` : cur.memo || it.memo;
        notes[it.sid] = { ...cur, memo: memo.slice(0, 300) };
      } else if (it.kind === 'rule') {
        rules = rules.filter((r) => !ruleOf(it.a, it.b) || r !== ruleOf(it.a, it.b));
        rules.push({ type: it.type, a: it.a, b: it.b, note: it.source.slice(0, 100) });
      }
    }
    parsed = null;
    pasteText = '';
    dirty = true;
    render();
    toast(`${n}개 항목을 반영했어요. 아래에서 확인하고 저장해 주세요.`);
  };

  const itemLabel = (it) => {
    if (it.kind === 'front') return el('span', {}, [el('b', { text: nameOf(it.sid) }), ' 앞자리 필요']);
    if (it.kind === 'memo') return el('span', {}, [el('b', { text: nameOf(it.sid) }), ` 메모: ${it.memo}`]);
    return el('span', {}, [el('b', { text: `${nameOf(it.a)} · ${nameOf(it.b)}` }), ' ', el('span', { class: `badge ${it.type === 'apart' ? 'high' : 'green'}`, text: RULE_LABEL[it.type] })]);
  };

  return el('div', { class: 'paste-panel' }, [
    el('h3', { text: '한 번에 붙여넣기 → 자동 분류' }),
    el('p', { class: 'muted', text: '메모장이나 수첩에 적어 둔 내용을 통째로 붙여넣으면, 문장마다 학생 이름을 찾아 앞자리 필요 / 떨어뜨리기 / 가까이 앉히기 / 일반 메모로 나눠요. 결과를 확인하고 필요한 것만 체크해서 반영하세요. 이 처리는 이 브라우저 안에서만 이루어져요.' }),
    ta,
    el('div', { class: 'btn-row', style: { marginTop: '8px' } }, [
      el('button', { type: 'button', class: 'btn primary', text: '자동 분류하기', onClick: runParse }),
      pasteText ? el('button', { type: 'button', class: 'btn', text: '지우기', onClick: () => { pasteText = ''; parsed = null; render(); } }) : null,
    ]),
    parsed ? el('div', { class: 'parse-preview' }, [
      el('div', { class: 'card-title' }, [
        el('h3', { text: `분류 결과 ${parsed.items.length}개` }),
        el('div', { class: 'btn-row' }, [
          el('button', { type: 'button', class: 'btn small', text: '모두 선택', onClick: () => { parsed.items.forEach((i) => { i.checked = true; }); render(); } }),
          el('button', { type: 'button', class: 'btn small', text: '모두 해제', onClick: () => { parsed.items.forEach((i) => { i.checked = false; }); render(); } }),
          el('button', { type: 'button', class: 'btn primary small', text: '체크한 항목 반영', disabled: parsed.items.some((i) => i.checked) ? null : true, onClick: applyParsed }),
        ]),
      ]),
      parsed.items.length ? el('ul', { class: 'parse-list' }, parsed.items.map((it) => {
        const cb = el('input', { type: 'checkbox', checked: it.checked ? true : null });
        cb.addEventListener('change', () => { it.checked = cb.checked; });
        return el('li', {}, [el('label', {}, [cb, el('span', { class: 'parse-icon', text: ITEM_ICON[it.kind] }), itemLabel(it), el('div', { class: 'muted parse-source', text: `“${it.source}”` })])]);
      })) : el('p', { class: 'muted', text: '분류된 항목이 없어요.' }),
      parsed.unmatched.length ? el('div', { style: { marginTop: '8px' } }, [
        el('div', { class: 'muted', style: { fontWeight: 600 }, text: `학생 이름을 찾지 못한 문장 ${parsed.unmatched.length}개 (필요하면 아래에서 직접 추가하세요)` }),
        el('ul', { class: 'muted', style: { margin: '4px 0 0', paddingLeft: '18px', fontSize: '13px' } }, parsed.unmatched.map((t) => el('li', { text: t }))),
      ]) : null,
    ]) : null,
  ]);
}

// 메모 입력 중에는 전체를 다시 그리지 않고 저장 버튼만 갱신
function markDirty() {
  if (dirty) return;
  dirty = true;
  const btn = [...document.querySelectorAll('.btn')].find((b) => b.textContent === '저장됨');
  if (btn) { btn.textContent = '저장하기 *'; btn.classList.add('orange'); }
}

function onSeatClick(seatId) {
  if (zoneMode) {
    if (zones[seatId]) delete zones[seatId]; else zones[seatId] = 'ac';
    dirty = true; render();
    return;
  }
  if (groupMode) {
    // 고른 모둠에 넣기, 이미 그 모둠이면 빼기
    if (seatGroups[seatId] === groupModeNo) delete seatGroups[seatId]; else seatGroups[seatId] = groupModeNo;
    dirty = true; render();
    return;
  }
  if (roleMode) {
    // 고른 역할의 자리로 지정, 이미 같은 역할 자리면 해제
    if (!roleModeRole || !roleOf(roleModeRole)) return toast('먼저 역할을 골라 주세요.');
    if (roleSeats[seatId] === roleModeRole) delete roleSeats[seatId]; else roleSeats[seatId] = roleModeRole;
    dirty = true; render();
    return;
  }
  if (selected === null) { selected = seatId; render(); return; }
  if (selected === seatId) { selected = null; render(); return; }
  const a = seats[selected];
  const b = seats[seatId];
  if (a) seats[seatId] = a; else delete seats[seatId];
  if (b) seats[selected] = b; else delete seats[selected];
  selected = null;
  dirty = true;
  render();
}

/** 서버에 보낼 모양의 교사 메모: 내용이 있는 학생만 */
function cleanNotes(source = notes) {
  const out = {};
  for (const [sid, n] of Object.entries(source || {})) if (n?.front || (n?.memo || '').trim()) out[sid] = { memo: (n.memo || '').trim(), front: Boolean(n.front) };
  return out;
}
/** 저장하지 않은 메모·규칙이 있는지 (이건 임시 저장하지 않아서 나갈 때 물어봐요) */
function notesChanged() {
  if (!data) return false;
  const ruleCore = (list) => (list || []).map((r) => ({ type: r.type, a: r.a, b: r.b, note: r.note || '' }));
  return !sameSeatConfig({ students: cleanNotes(notes), rules: ruleCore(rules) }, { students: cleanNotes(data.teacherNotes?.students), rules: ruleCore(data.teacherNotes?.rules) });
}
/** 교사 메모(👓 앞자리·메모)와 지정 규칙을 서버에 저장해요 (저장하기와 AI 자리 배정이 같이 씀) */
async function saveNotes() {
  await api(`${base}/notes`, { method: 'PUT', body: { notes: cleanNotes(), rules } });
}

async function save() {
  if (saving) return;
  const roundId = data.round.id;
  const plan = currentPlan();
  const metadata = { roundId, expectedVersionId: data.seating?.versionId ?? null, label: saveLabel, source: appliedSource, sourceHistoryId };
  saving = true;
  render();
  app.inert = true;
  try {
    await saveNotes();
    data = await api(`${base}/seating?round=${encodeURIComponent(roundId)}`, { method: 'PUT', body: { ...plan, ...metadata } });
    buildRelations();
    loadPlan(data.seating);
    dirty = false;
    staleNotice = false;
    sourceHistoryId = null; appliedSource = 'manual'; saveLabel = ''; compareKey = 'editing';
    render();
    toast(`${data.round.name} 자리표와 메모를 저장했어요. 이전 안은 최근 이력에서 다시 볼 수 있어요.`);
  } catch (err) {
    toast(err.status === 409 ? '다른 화면에서 자리표가 바뀌었어요. 편집안은 그대로 있어요. 저장안을 새로 확인한 뒤 비교해 주세요.' : err.message, 6000);
    if (err.status === 409) {
      try { data = await api(`${base}?round=${encodeURIComponent(roundId)}`); buildRelations(); } catch { /* keep the editor intact */ }
    }
  } finally { saving = false; app.inert = false; render(); }
}

// 나가기 전에 한 번 더 임시 저장. 후보와 편집안은 브라우저에 남으니 묻지 않고, 메모·규칙만 고쳤거나 임시 저장에 실패했을 때만 물어봐요
window.addEventListener('beforeunload', (e) => {
  persistDraft();
  if ((notesChanged() || ((dirty || candidatePlans.length) && !draftPersisted)) && !skipUnload) { e.preventDefault(); e.returnValue = ''; }
});
window.addEventListener('pagehide', persistDraft);

function latestResponseAt() {
  let latest = null;
  for (const r of data.relations) if (r.updatedAt && (!latest || r.updatedAt > latest)) latest = r.updatedAt;
  for (const s of data.students) if (s.submittedAt && (!latest || s.submittedAt > latest)) latest = s.submittedAt;
  return latest;
}

(async () => {
  try {
    data = await api(dataUrl);
    buildRelations();
    if (data.seating) loadPlan(data.seating);
    notes = { ...(data.teacherNotes?.students || {}) };
    rules = [...(data.teacherNotes?.rules || [])];
    setupPageNav(adminToken, data.round.id);
    document.title = `${data.room.name} 자리 배정`;
    restoreDraft();      // 나갔다 와도 후보와 저장하지 않은 편집안이 남아 있게
    render();
    const hasSaved = Object.keys(data.seating?.seats || {}).length > 0;
    if (hasSaved && data.seating?.updatedAt) {
      const latest = latestResponseAt();
      if (latest && latest > data.seating.updatedAt) { staleNotice = true; render(); }
    }
  } catch (err) {
    setChildren(app, el('section', { class: 'card' }, [el('h1', { text: '교실을 열 수 없어요' }), el('p', { text: err.message })]));
  }
})();

import { api, el, toast, copyText, copyRich, fmtDate, savedRooms, setChildren, helpTip, TYPE_LABEL, TYPE_ICON, monthLabelOf } from './common.js';
import { startAiProgress } from './ai-progress.js';
import { matchName } from './name-search.js';
import { RelationGraph, GRAPH_MOTION_KEY, GROUP_COLORS } from './graph.js';
import { withJosa } from './josa.js';

const GROUP_COLOR_KEY = 'relmap.groupColors';   // 관계도 무리 색 켬/끔 (이 브라우저에 기억)

const adminToken = decodeURIComponent(location.pathname.split('/')[2] || '');
const base = `/api/teacher/${encodeURIComponent(adminToken)}`;
const app = document.getElementById('app');
// 대시보드 전용 글자 크기·간격(style.css 의 body.teacher 규칙). 껍데기(pages.js)에도 있지만 빠져도 동작하도록 한 번 더 붙여요.
document.body.classList.add('teacher');

let state = null;
let graph = null;
let ui = {
  filter: 'all', highlight: null, selectedEdge: null, showAllPairs: false, panelStudent: null, roundId: null, showAllHistory: false, aiRunning: false, aiOpen: new Set(),
  // 아래는 화면 상태예요. 몇 초마다 다시 그려도(renderAll) 펼침/접힘이 그대로 남도록 여기에 둡니다.
  openPairs: new Set(),   // 갈등 분석에서 '이유 보기'를 펼친 쌍 (`a|b`)
  folds: new Set(),       // 펼쳐 둔 접이식 영역 이름 (history-trend, retention …)
  openRows: new Set(),    // 학생 목록에서 관리 버튼을 펼친 학생
  studentSearch: '',      // 학생 목록 검색어
  roundMenu: false,       // 회차 '⋯' 메뉴 열림
  groupColors: loadGroupColors(),   // 관계도에 친한 무리 색 입히기 (이 브라우저에 기억)
  activeSection: 'summary-card',
};
let popoverEl = null;
let pollTimer = null;
let lastLoadedAt = null;
const POLL_MS = 20000;                 // 자동 확인 간격
const POLL_IDLE_MS = 15 * 60 * 1000;   // 이만큼 화면을 건드리지 않으면 자동 확인을 쉬어요
let lastStamp = null;                  // 마지막으로 본 교실의 변경 표시
let lastActive = Date.now();           // 마지막으로 화면을 건드린 때
let pollPaused = false;
let pollBusy = false;
const followupBusy = new Set();

const LEVEL_LABEL = { high: '높음', medium: '주의', low: '낮음' };
const TREND_LABEL = { new: '🆕 이번에 새로', continuing: '🔁 계속됨', improving: '📈 나아지는 중', resolved: '✅ 이번엔 사라짐' };   // AI 분석: 지난 회차와 견준 흐름 (unclear 는 표시 안 함)
const RISK_ORDER = { high: 0, medium: 1, low: 2 };
// 구역 이동 줄(sticky nav)에 나오는 카드 순서
const SECTIONS = [
  ['summary-card', '요약'], ['followups-card', '후속 확인'], ['graph-card', '관계도'], ['known-card', '아는 사이'], ['cliques-card', '친한 무리'], ['analysis-card', '갈등 분석'], ['ai-card', 'AI 분석'],
  ['history-card', '회차별 변화'], ['students-card', '학생 목록'], ['memo-card', '메모·규칙'],
];
const nameOf = (id) => state?.stats[id]?.name || '?';
// 🌱 새 학기 첫 조사(반이 바뀌고 처음 하는 조사): 좋은 · 안 좋은 사이는 '예전' 사이이고, '그냥 아는 사이'가 따로 있어요
const isIntroRound = () => state?.round?.kind === 'intro';
const relLabel = (type) => (isIntroRound() && type !== 'know' ? `예전에 ${TYPE_LABEL[type]}` : TYPE_LABEL[type] || type);
const knownOf = (from, to) => (state?.known || []).find((k) => k.from === from && k.to === to) || null;
/** 관계도에 그릴 화살표: 좋은 · 안 좋은 사이 + (새 학기 첫 조사) 그냥 아는 사이 */
function graphRelations() {
  if (!isIntroRound()) return state.relations;
  const know = (state.known || []).filter((k) => k.quality === 'know')
    .map((k) => ({ from: k.from, to: k.to, type: 'know', tags: [], tagLabels: k.howLabels, reason: k.note, updatedAt: k.updatedAt }));
  return [...state.relations, ...know];
}
/** 관계도 상자의 연결 수: 새 학기 첫 조사에서는 '그냥 아는 사이' 화살표도 함께 세요 (그래야 아는 친구가 많은 학생이 가운데로 와요) */
function graphStats() {
  if (!isIntroRound()) return state.stats;
  const extra = {};
  for (const k of state.known || []) {
    if (k.quality !== 'know') continue;
    extra[k.from] = (extra[k.from] || 0) + 1;
    extra[k.to] = (extra[k.to] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(state.stats).map(([id, st]) => [id, extra[id] ? { ...st, degree: st.degree + extra[id] } : st]));
}
const rolesPageUrl = () => `/t/${encodeURIComponent(adminToken)}/roles?round=${encodeURIComponent(state.round.id)}`;
const seatsPageUrl = () => `/t/${encodeURIComponent(adminToken)}/seats?round=${encodeURIComponent(state.round.id)}`;
const printPageUrl = () => `/t/${encodeURIComponent(adminToken)}/print`;
const reportPageUrl = () => `/t/${encodeURIComponent(adminToken)}/report?round=${encodeURIComponent(state.round.id)}`;
const groupsPageUrl = () => `/t/${encodeURIComponent(adminToken)}/groups?round=${encodeURIComponent(state.round.id)}`;
const followupsPageUrl = (query = '') => `/t/${encodeURIComponent(adminToken)}/followups${query ? `?${query}` : ''}`;
const studentReportUrl = (sid = '') => `/t/${encodeURIComponent(adminToken)}/student-report${sid ? `?sid=${encodeURIComponent(sid)}` : ''}`;
// "?" 버튼을 누르면 뜨는 짧은 설명 (common.js helpTip)
const HELP = {
  csv: '엑셀·구글 시트로 바로 열리는 표예요. 학생이 표시한 관계만 들어가요: 회차 · 보낸 학생 · 받은 학생 · 관계 · 선택한 이유 · 직접 쓴 이유 · 수정 시각. 관계를 정렬하거나 필터로 볼 때 좋아요.',
  json: '모든 자료를 한 파일에 통째로 담은 보관용 파일이에요. 모든 회차의 관계와 갈등 분석, 회차별 변화, 선생님 메모·규칙, 자리 배정, 1인 1역(역할·달별 기록·설문·지원서·배정), AI 분석까지 들어가요. 엑셀로 보기엔 불편하지만 14개월 뒤 자동 삭제 전에 보관하거나 다른 프로그램에 넣을 때 써요. 첫 화면의 "JSON 파일로 가져오기"에 이 파일을 올리면 교실을 그대로 복원하거나, 역할 목록·설정만 가져가 새 학년 교실을 시작할 수 있어요. 선생님 링크와 학생 링크(토큰)는 들어 있지 않아요.',
  minCount: '학생이 제출하려면 꼭 표시해야 하는 수예요. 반 인원이 적으면 자동으로 줄어들어요.',
  analysis: '응답 방향, 이유의 심각도, 공통 친구, 지목 횟수, 고립 여부를 더한 관심 점수예요(100점 척도, 현재 계산 범위 2~97점). 실제 갈등 발생 확률이나 진단이 아니에요. 먼저 살펴볼 관계를 정할 때 원래 응답과 함께 확인해요.',
  ai: '학생 이름을 S1, S2 같은 가명으로 바꿔 보내고 결과만 저장해요. 한 번에 30초~1분, 사용량(비용)이 들어요.',
  known: '반이 바뀌고 처음 하는 조사에서 학생은 아는 친구를 고르고, 예전에 좋은 사이였는지 · 그냥 아는 사이인지 · 안 좋은 사이였는지와 어떻게 아는 사이인지를 표시해요. 예전에 좋은 · 안 좋은 사이는 관계도와 관심 점수에 그대로 쓰이고, 그냥 아는 사이는 회색 점선으로 보여요. 표시가 없는 두 학생은 서로 모르는 사이일 수 있어요.',
  cliques: '서로 좋은 사이는 2, 한쪽만 좋은 사이는 1로 치고(둘 중 한 명이라도 안 좋은 사이로 표시하면 연결 없음), 연결이 촘촘한 학생끼리 차례로 묶는 규칙이에요. 실제 무리와 다를 수 있으니 참고용으로 보세요. 같은 응답이면 항상 같은 결과가 나와요.',
  report: '관계도 분석 · AI 분석 · 자리 배정 · 1인 1역 · 회차별 변화를 한 문서로 모아요. 화면에서 바로 인쇄하거나 PDF로 저장하고, 한글(.hwpx)·워드(.docx) 파일로도 내려받을 수 있어요.',
};
/** 내보내기 링크 옆에 "?" 설명 버튼을 붙여요 (줄 바꿈이 생겨도 버튼과 함께 다녀요). */
const withHelp = (node, text) => el('span', { class: 'with-help' }, [node, helpTip(text)]);
// 역할 목록에서 지워진 역할은 roles.js 와 같은 표기로 보여줍니다
const roleNameOf = (roleId) => (state?.roles || []).find((r) => r.id === roleId)?.name || '(지워진 역할)';
const scrollToGraph = () => document.getElementById('graph-container')?.scrollIntoView({ behavior: 'smooth', block: 'center' });

/** 카드 id 로 부드럽게 이동합니다 (구역 이동 줄 높이만큼 scroll-margin 이 잡혀 있어요). */
let jumpUntil = 0;
function jumpTo(id) {
  const target = document.getElementById(id);
  if (!target) return;
  // 메뉴 강조는 먼저 바꾸고, 부드럽게 움직이는 동안은 스크롤 위치로 다시 고르지 않아요
  // (움직이는 중에 이동 줄을 옆으로 밀면 크롬이 창 스크롤을 중간에 멈춰요)
  setActiveNav(id);
  jumpUntil = Date.now() + 1500;
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  try { history.replaceState(null, '', `#${id}`); } catch { /* 무시 */ }
}

// ---------- 데이터 ----------
async function load({ silent = false } = {}) {
  try {
    state = await api(ui.roundId ? `${base}?round=${encodeURIComponent(ui.roundId)}` : base);
    ui.roundId = state.round.id;
    savedRooms.add({ name: state.room.name, adminToken, createdAt: state.room.createdAt });
    lastLoadedAt = new Date().toISOString();
    renderUpdated();
    renderAll();
  } catch (err) {
    if (!silent) {
      setChildren(app, el('section', { class: 'card' }, [el('h1', { text: '교실을 열 수 없어요' }), el('p', { text: err.message }), el('a', { class: 'btn', href: '/', text: '처음으로' })]));
    }
  }
}

function applyUpdate(next) {
  state = next;
  ui.roundId = state.round.id;
  lastLoadedAt = new Date().toISOString();
  renderUpdated();
  renderAll();
}

/** 머리의 "업데이트 …" 글. 자동 확인이 쉬는 중이면 그 사실도 함께 알려요. */
function renderUpdated() {
  const node = document.getElementById('last-updated');
  if (!node) return;
  node.textContent = `${lastLoadedAt ? `업데이트 ${fmtDate(lastLoadedAt)}` : ''}${pollPaused ? ' · 자동 확인 쉬는 중 (화면을 누르면 다시 시작)' : ''}`;
  node.classList.toggle('paused', pollPaused);
}

async function action(promise, okMessage) {
  try {
    const next = await promise;
    if (next && next.room) applyUpdate(next);
    if (okMessage) toast(okMessage);
  } catch (err) {
    toast(err.message, 4000);
  }
}

// ---------- 명단 파일 올리기 (한글·워드·텍스트) ----------
const FILE_ACCEPT = '.hwp,.hwpx,.docx,.txt,.csv';
const FILE_HINT = '한글(.hwp, .hwpx) · 워드(.docx) · 텍스트(.txt)';

/** 파일 선택 창을 열고 고른 파일을 돌려줍니다 (취소하면 null). */
function pickFile(accept = FILE_ACCEPT) {
  return new Promise((resolve) => {
    const inp = el('input', { type: 'file', accept, style: { display: 'none' } });
    inp.addEventListener('change', () => { resolve(inp.files?.[0] || null); inp.remove(); });
    inp.addEventListener('cancel', () => { resolve(null); inp.remove(); });
    document.body.append(inp);
    inp.click();
  });
}

/** 파일을 그대로 올리고 JSON 응답을 돌려줍니다. 파일 내용은 서버 메모리에서만 읽고 저장하지 않아요. */
async function uploadFile(url, file) {
  if (file.size > 6 * 1024 * 1024) throw new Error('파일이 너무 커요. (최대 6MB)');
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) }, body: file });
  let data = null;
  try { data = await res.json(); } catch { /* 본문 없음 */ }
  if (!res.ok) throw new Error(data?.error || `파일을 읽지 못했어요 (${res.status})`);
  return data;
}

/** 명단 파일에서 이름을 읽어, 아직 없는 학생만 확인을 거쳐 한 번에 추가합니다. */
async function importRosterFile(btn) {
  const file = await pickFile();
  if (!file) return;
  if (btn) btn.disabled = true;
  try {
    const result = await uploadFile('/api/roster/parse', file);
    const found = Array.isArray(result.names) ? result.names : [];
    const warn = (result.warnings || []).join('\n');
    if (!found.length) return toast(warn || `"${file.name}"에서 이름을 찾지 못했어요.`, 5000);
    const have = new Set(state.students.map((s) => s.name));
    const fresh = found.filter((n) => !have.has(n));
    const present = found.length - fresh.length;
    if (!fresh.length) return toast(`파일에서 읽은 ${found.length}명이 모두 이미 교실에 있어요.`, 4000);
    const lines = [`파일에서 ${found.length}명을 읽었어요. 새로 추가할 학생 ${fresh.length}명:`, fresh.join(', ')];
    if (present) lines.push(`(이미 있는 ${present}명은 건너뜀)`);
    if (warn) lines.push('', warn);
    lines.push('', '추가할까요?');
    if (!confirm(lines.join('\n'))) return;
    const { added, skipped, ...view } = await api(`${base}/students/bulk`, { method: 'POST', body: { names: fresh } });
    if (view.room) applyUpdate(view);
    const n = Array.isArray(added) ? added.length : fresh.length;
    toast(n ? `학생 ${n}명을 추가했어요. QR 카드를 인쇄해 주세요.` : `읽은 이름이 모두 이미 있어요. (건너뜀 ${skipped?.length ?? 0}명)`, 4500);
  } catch (err) {
    toast(err.message, 4500);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ---------- 전체 렌더 ----------
function renderAll() {
  if (!document.getElementById('graph-container')) buildSkeleton();
  renderHeader();
  renderNav();
  renderSummary();
  renderFollowups();
  graph.setGroups(ui.groupColors ? state.cliques?.groupOf : null);
  if (ui.filter === 'know' && !isIntroRound()) ui.filter = 'all';   // '아는 사이만'은 새 학기 첫 조사에서만
  renderLegend();
  renderToolbar();
  graph.setData({ students: state.students, relations: graphRelations(), stats: graphStats() });
  graph.setFilter(ui.filter);
  graph.setHighlight(ui.highlight);
  graph.setSelectedEdge(ui.selectedEdge);
  renderSidePanel();
  renderGroupLegend();
  renderKnown();
  renderCliques();
  renderAnalysis();
  renderAiPanel();
  renderHistory();
  renderStudents();
  renderMemo();
  renderDataCard();
  measureNav();
  updateActiveNav();
  document.title = `${state.room.name} · ${state.round.name} · 선생님 페이지`;
}

/** 카드 제목 줄: 제목 + 한 줄 설명(왼쪽), 상태 표시(오른쪽). help 를 주면 제목 옆에 "?" 설명 버튼이 붙어요. */
function cardTitle(title, desc, right = null, help = null) {
  return el('div', { class: 'card-title' }, [
    el('div', { class: 'card-heading' }, [el('h2', {}, [title, help ? helpTip(help) : null]), desc ? el('p', { class: 'card-desc', text: desc }) : null]),
    right,
  ]);
}

/** 접이식 영역. 펼침 상태는 ui.folds 에 남겨 다시 그려도 유지돼요. */
function fold(key, title, hint, children) {
  return el('details', {
    class: 'fold', open: ui.folds.has(key) ? true : null,
    onToggle: (e) => { if (e.target.open) ui.folds.add(key); else ui.folds.delete(key); },
  }, [
    el('summary', {}, [el('span', { class: 'fold-title', text: title }), hint ? el('span', { class: 'muted fold-hint', text: hint }) : null]),
    el('div', { class: 'fold-body' }, children),
  ]);
}

function buildSkeleton() {
  setChildren(app,
    el('section', { class: 'card', id: 'header-card' }),
    buildNav(),
    el('section', { class: 'card', id: 'summary-card' }),
    el('section', { class: 'card', id: 'followups-card' }),
    el('section', { class: 'card', id: 'graph-card' }, [
      cardTitle('전체 관계도', '학생들이 표시한 좋은 사이(빨강)와 안 좋은 사이(검정)를 한 장에 모았어요. 상자끼리는 밀어내고 화살표는 당겨서, 연결이 많은 학생일수록 가운데에 모여요.'),
      el('div', { class: 'legend', id: 'graph-legend' }),
      el('div', { class: 'graph-toolbar', id: 'graph-toolbar' }),
      el('div', { class: 'legend group-legend', id: 'group-legend', hidden: true }),
      el('div', { class: 'grid-2 graph-grid' }, [
        el('div', { class: 'graph-wrap', id: 'graph-container' }),
        el('div', { class: 'side-panel', id: 'side-panel' }),
      ]),
      el('p', { class: 'muted graph-help', text: '학생 상자에 마우스를 올리면 연결된 친구만 밝게 보여요. 누르면 그 학생이 가운데로 모이고, 끌어서 놓으면 출렁이며 자리를 잡아요. 화살표를 누르면 이유를 볼 수 있어요. 서로 표시한 사이는 양쪽 화살표 하나로 보여요. 빈 곳을 끌면 이동, 휠로 확대·축소. 상자 오른쪽 위 숫자는 받은·준 관계 수예요(서로 표시한 사이는 2로 세요). 움직임이 없으면 툴바의 🫧 움직임 버튼을 켜 보세요(윈도우 애니메이션 효과를 끈 컴퓨터는 처음에 꺼져 있어요).' }),
    ]),
    el('section', { class: 'card', id: 'known-card', hidden: true }),
    el('section', { class: 'card', id: 'cliques-card' }),
    el('section', { class: 'card', id: 'analysis-card' }),
    el('section', { class: 'card ai-panel', id: 'ai-card' }),
    el('section', { class: 'card', id: 'history-card' }),
    el('section', { class: 'card', id: 'students-card' }),
    el('section', { class: 'card', id: 'memo-card' }),
    el('section', { class: 'card', id: 'danger-card' }),
  );
  const container = document.getElementById('graph-container');
  // 오류 카드로 덮였다가 다시 그릴 때는 이전 그래프의 리스너를 떼어 떼어진 SVG 가 계속 움직이지 않게 해요
  graph?.destroy();
  graph = new RelationGraph(container, {
    onEdgeClick: (edge, pt) => { ui.selectedEdge = `${edge.from}>${edge.to}`; graph.setSelectedEdge(ui.selectedEdge); showEdgePopover(edge, pt); },
    onNodeClick: (id) => { closePopover(); ui.selectedEdge = null; setHighlight(ui.highlight?.length === 1 && ui.highlight[0] === id ? null : [id], id); },
    onBackgroundClick: () => { closePopover(); ui.selectedEdge = null; graph.setSelectedEdge(null); },
    // 운영체제의 "애니메이션 줄이기" 설정이 바뀌어 그래프가 스스로 따라가면 버튼 글도 맞춰요
    onMotionChange: () => renderToolbar(),
  });
  renderToolbar();
  // 그래프 컨테이너가 화면에 보일 때 크기가 잡히므로 한 번 더 맞춤
  requestAnimationFrame(() => graph.fit());
  window.addEventListener('resize', () => { graph.fit(); measureNav(); });
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('scrollend', () => { jumpUntil = 0; updateActiveNav(); });
  // 회차 '⋯' 메뉴는 바깥을 누르면 닫혀요
  document.addEventListener('click', (e) => {
    const menu = document.getElementById('round-menu');
    if (menu?.open && !menu.contains(e.target)) menu.open = false;
  });
  measureNav();
  // 주소에 #카드 id 가 있으면 그 카드로 바로 이동
  const hash = location.hash.slice(1);
  if (SECTIONS.some(([id]) => id === hash)) requestAnimationFrame(() => jumpTo(hash));
}

// ---------- 구역 이동 줄 (sticky nav) ----------
function buildNav() {
  return el('nav', { class: 'section-nav', id: 'section-nav', 'aria-label': '페이지 안 이동' }, [
    ...SECTIONS.map(([id, label]) => el('a', {
      href: `#${id}`, class: `nav-link ${ui.activeSection === id ? 'active' : ''}`, dataset: { target: id }, text: label,
      onClick: (e) => { e.preventDefault(); jumpTo(id); },
    })),
    el('span', { class: 'nav-sep', 'aria-hidden': 'true' }),
    el('a', { class: 'btn small orange', id: 'nav-seats', href: '#', text: '자리 배정' }),
    el('a', { class: 'btn small green', id: 'nav-roles', href: '#', text: '1인 1역' }),
    el('a', { class: 'btn small', id: 'nav-groups', href: '#', text: '모둠 편성' }),
    el('a', { class: 'btn small', href: followupsPageUrl(), text: '상담·관찰' }),
    el('a', { class: 'btn small', href: studentReportUrl(), text: '학생 보고서' }),
    el('a', { class: 'btn small', id: 'nav-print', href: '#', target: '_blank', text: 'QR 인쇄' }),
    el('a', { class: 'btn small', id: 'nav-report', href: '#', text: '📑 보고서' }),
  ]);
}

function renderNav() {
  const set = (id, href) => { const a = document.getElementById(id); if (a) a.href = href; };
  set('nav-seats', seatsPageUrl());
  set('nav-roles', rolesPageUrl());
  set('nav-groups', groupsPageUrl());
  set('nav-print', printPageUrl());
  set('nav-report', reportPageUrl());
  // '아는 사이'는 새 학기 첫 조사 회차를 볼 때만 나와요
  const knownLink = document.querySelector('#section-nav .nav-link[data-target="known-card"]');
  if (knownLink) knownLink.hidden = !isIntroRound();
}

/** 붙어 다니는 줄의 높이를 CSS 변수로 알려 줘요 (카드 scroll-margin, 학생 표 머리글 위치에 사용). */
function measureNav() {
  const nav = document.getElementById('section-nav');
  if (nav) document.documentElement.style.setProperty('--nav-h', `${nav.offsetHeight + 8}px`);
}

let scrollRaf = 0;
function onScroll() {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; updateActiveNav(); });
}

/** 메뉴 항목을 강조하고, 좁은 화면에서는 그 항목이 보이도록 줄을 옆으로 밀어요 (바로 밀어요: 부드럽게 밀면 창 스크롤과 겹쳐요). */
function setActiveNav(id) {
  ui.activeSection = id;
  const nav = document.getElementById('section-nav');
  if (!nav) return;
  let link = null;
  for (const a of nav.querySelectorAll('.nav-link')) {
    const on = a.dataset.target === id;
    a.classList.toggle('active', on);
    if (on) link = a;
  }
  if (link && nav.scrollWidth > nav.clientWidth) nav.scrollTo({ left: Math.max(0, link.offsetLeft - 24), behavior: 'auto' });
}

/** 스크롤 위치로 지금 보고 있는 카드를 골라 강조해요. */
function updateActiveNav() {
  const nav = document.getElementById('section-nav');
  if (!nav || Date.now() < jumpUntil) return;
  const line = nav.getBoundingClientRect().bottom + 24;
  let active = SECTIONS[0][0];
  for (const [id] of SECTIONS) {
    const card = document.getElementById(id);
    if (card && !card.hidden && card.getBoundingClientRect().top <= line) active = id;
  }
  if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) active = SECTIONS[SECTIONS.length - 1][0];
  if (active !== ui.activeSection || !nav.querySelector('.nav-link.active')) setActiveNav(active);
}

function setHighlight(ids, panelStudent = null) {
  ui.highlight = ids;
  ui.panelStudent = panelStudent || (ids && ids.length === 1 ? ids[0] : null);
  graph.setHighlight(ids);
  graph.setSelectedEdge(ui.selectedEdge);
  // 학생 한 명을 강조하면 관계도에서 그 학생이 가운데로 모여요 (두 명 이상·해제는 풀어 줌)
  graph.focusNode(ids && ids.length === 1 ? ids[0] : null);
  renderSidePanel();
  markSelectedRow();
}

/** 학생 목록에서 지금 상세 패널에 열린 학생의 줄을 표시해요 (표를 다시 그리지 않고 class 만 바꿈). */
function markSelectedRow() {
  for (const tr of document.querySelectorAll('#students-card tbody tr[data-student]')) tr.classList.toggle('selected', tr.dataset.student === ui.panelStudent);
}

function renderToolbar() {
  const bar = document.getElementById('graph-toolbar');
  setChildren(bar,
    el('div', { class: 'seg', role: 'group', 'aria-label': '보여 줄 화살표' }, [['all', '전체'], ['good', '좋은 사이만'], ['bad', '안 좋은 사이만'], ...(isIntroRound() ? [['know', '그냥 아는 사이만']] : [])].map(([f, label]) => el('button', {
      type: 'button', class: `btn small ${ui.filter === f ? 'primary' : ''}`, text: label, 'aria-pressed': ui.filter === f ? 'true' : 'false',
      onClick: () => { ui.filter = f; renderToolbar(); graph.setFilter(f); },
    }))),
    el('span', { class: 'spacer' }),
    el('button', { type: 'button', class: 'btn small', text: '－', title: '축소', 'aria-label': '축소', onClick: () => graph.zoom(1.25) }),
    el('button', { type: 'button', class: 'btn small', text: '＋', title: '확대', 'aria-label': '확대', onClick: () => graph.zoom(0.8) }),
    el('button', { type: 'button', class: 'btn small', text: '화면에 맞추기', onClick: () => graph.fit() }),
    el('button', { type: 'button', class: 'btn small', text: '🔀 흔들어 정리', title: '관계도를 한 번 흔들어 다시 정리해요', onClick: () => graph.shake() }),
    el('button', {
      type: 'button', class: 'btn small', id: 'graph-motion', text: graph.isMotion() ? '🫧 움직임 켬' : '🫧 움직임 끔', 'aria-pressed': graph.isMotion() ? 'true' : 'false',
      title: '관계도가 출렁이며 움직이는 효과를 켜거나 꺼요. 브라우저·운영체제의 "애니메이션 줄이기" 설정이 켜져 있으면 처음엔 꺼져 있어요',
      onClick: () => { const on = !graph.isMotion(); graph.setMotion(on); saveGraphMotion(on); renderToolbar(); },
    }),
    el('button', {
      type: 'button', class: `btn small ${ui.groupColors ? 'primary' : ''}`, id: 'graph-groups', text: ui.groupColors ? '🎨 무리 색 켬' : '🎨 무리 색 끔', 'aria-pressed': ui.groupColors ? 'true' : 'false',
      title: '좋은 사이로 뭉친 친한 무리마다 상자에 색과 번호를 입혀요. 무리 구성은 아래 "친한 무리" 카드에서 볼 수 있어요',
      onClick: () => setGroupColors(!ui.groupColors),
    }),
    el('button', { type: 'button', class: 'btn small', text: '배치 다시 계산', onClick: () => graph.resetLayout() }),
    el('button', { type: 'button', class: 'btn small', text: '강조 해제', onClick: () => { closePopover(); ui.selectedEdge = null; setHighlight(null); } }),
  );
}

/** 움직임 켬/끔 선택을 이 브라우저에 남겨요. 저장이 막혀 있어도(시크릿 창 등) 토글 자체는 동작해요. */
function saveGraphMotion(on) {
  try { localStorage.setItem(GRAPH_MOTION_KEY, on ? 'on' : 'off'); } catch { /* 저장 못 해도 보는 데는 지장 없음 */ }
}

// ---------- 관계도 범례 (새 학기 첫 조사면 '예전' 사이와 그냥 아는 사이를 함께 안내) ----------
function renderLegend() {
  const box = document.getElementById('graph-legend');
  if (!box) return;
  const intro = isIntroRound();
  setChildren(box,
    el('span', {}, [el('span', { class: 'line', style: { background: 'var(--red)' } }), relLabel('good')]),
    el('span', {}, [el('span', { class: 'line', style: { background: 'var(--black)' } }), relLabel('bad')]),
    intro ? el('span', { id: 'legend-know' }, [el('span', { class: 'line know' }), '그냥 아는 사이']) : null,
    el('span', {}, [el('span', { class: 'line both' }), '서로 표시한 사이']),
    el('span', {}, [el('span', { class: 'sw', style: { background: 'var(--node-fill)', border: '2px solid var(--orange)' } }), '연결이 가장 많은 학생']),
    el('span', {}, [el('span', { class: 'sw', style: { background: '#f3f3f8', border: '1px dashed #c9c9d8' } }), '미제출']),
  );
}

// ---------- 아는 사이 (새 학기 첫 조사) ----------
function renderKnown() {
  const card = document.getElementById('known-card');
  if (!card) return;
  const ks = state.knownSummary;
  card.hidden = !isIntroRound() || !ks;
  if (card.hidden) return setChildren(card);
  const known = state.known || [];
  const chip = (id) => el('button', {
    type: 'button', class: 'chip clique-member', text: nameOf(id), title: '관계도에서 이 학생 보기',
    onClick: () => { closePopover(); ui.selectedEdge = null; setHighlight([id], id); scrollToGraph(); },
  });
  const pending = state.students.length - ks.submittedCount;
  const QUALITY_ICON = { good: '❤️', bad: '⚡', know: '' };
  const row = (s) => {
    const mine = known.filter((k) => k.from === s.id);
    const per = ks.students[s.id] || { knows: 0, knownBy: 0, mutual: 0 };
    return el('tr', { dataset: { student: s.id } }, [
      el('td', {}, [el('a', { href: '#', text: s.name, onClick: (e) => { e.preventDefault(); setHighlight([s.id], s.id); scrollToGraph(); } })]),
      el('td', { class: 'num', text: s.submitted ? `${per.knows}명` : '–' }),
      el('td', { class: 'num', text: `${per.knownBy}명` }),
      el('td', { class: 'known-list', text: !s.submitted ? '(미제출)' : mine.length ? mine.map((k) => `${nameOf(k.to)}${QUALITY_ICON[k.quality] || ''}`).join(', ') : '아는 친구 없음' }),
    ]);
  };
  setChildren(card,
    cardTitle('아는 사이', '새 학기 첫 조사에서 학생이 "아는 친구"로 고른 표시예요. 새 반에 아는 친구가 없는 학생을 먼저 살펴볼 수 있어요.', el('span', { class: 'badge blue', text: '🌱 새 학기 첫 조사' }), HELP.known),
    el('div', { class: 'stat-row', style: { marginBottom: '12px' } }, [
      stat('아는 사이 표시', `${ks.total}개`, `서로 아는 사이 ${ks.mutualPairs}쌍`),
      stat('아는 친구가 없는 학생', `${ks.knowsNobody.length}명`, '제출한 학생 가운데'),
      stat('아무도 안다고 하지 않은 학생', `${ks.knownByNobody.length}명`, ks.submittedCount >= 2 ? '새로 온 학생일 수 있어요' : '2명 이상 제출하면 계산해요'),
    ]),
    pending > 0 ? el('p', { class: 'muted', text: `아직 ${pending}명이 제출하지 않았어요. 모두 제출하면 달라질 수 있어요.` }) : null,
    ks.knowsNobody.length ? el('div', { class: 'section-label', text: `아는 친구가 없다고 답한 학생 (${ks.knowsNobody.length}명)` }) : null,
    ks.knowsNobody.length ? el('div', { class: 'chips', id: 'knows-nobody' }, ks.knowsNobody.map(chip)) : null,
    ks.knownByNobody.length ? el('div', { class: 'section-label', text: `아무도 안다고 표시하지 않은 학생 (${ks.knownByNobody.length}명)` }) : null,
    ks.knownByNobody.length ? el('div', { class: 'chips', id: 'known-by-nobody' }, ks.knownByNobody.map(chip)) : null,
    ks.how.length ? el('div', { class: 'section-label', text: '어떻게 아는 사이인지' }) : null,
    ks.how.length ? el('div', { class: 'chips' }, ks.how.map((h) => el('span', { class: 'chip', text: `${h.label} ${h.count}` }))) : null,
    el('div', { class: 'section-label', text: '학생별 아는 친구' }),
    el('div', { class: 'table-wrap' }, [el('table', { class: 'table known-table' }, [
      el('thead', {}, [el('tr', {}, [el('th', { text: '이름' }), el('th', { class: 'num', text: '내가 아는' }), el('th', { class: 'num', text: '나를 아는' }), el('th', { text: '아는 친구 (내가 표시)' })])]),
      el('tbody', {}, state.students.map(row)),
    ])]),
    el('p', { class: 'muted', text: '이름 옆 ❤️는 예전에 좋은 사이, ⚡는 예전에 안 좋은 사이로 표시한 친구예요. 표시가 없으면 그냥 아는 사이예요.' }),
  );
}

// ---------- 친한 무리 (관계도 색 · 카드) ----------
function loadGroupColors() {
  try { return localStorage.getItem(GROUP_COLOR_KEY) === 'on'; } catch { return false; }
}

/** 관계도의 무리 색을 켜거나 꺼요. 선택은 이 브라우저에 남겨요(저장이 막혀 있어도 토글은 동작). */
function setGroupColors(on) {
  ui.groupColors = Boolean(on);
  try { localStorage.setItem(GROUP_COLOR_KEY, ui.groupColors ? 'on' : 'off'); } catch { /* 저장 못 해도 보는 데는 지장 없음 */ }
  graph.setGroups(ui.groupColors ? state.cliques?.groupOf : null);
  renderToolbar();
  renderGroupLegend();
  renderCliques();
}

/** 무리 번호표: 관계도 상자와 같은 색(8번까지)과 번호. */
const groupSwatch = (id) => el('span', { class: `grp-swatch ${id <= GROUP_COLORS ? `grp-${id}` : 'grp-more'}`, 'aria-hidden': 'true', text: String(id) });
const showGroupInGraph = (ids) => { closePopover(); ui.selectedEdge = null; setHighlight(ids); scrollToGraph(); };

/** 관계도 아래 범례: 무리 색을 켰을 때만. 누르면 그 무리만 밝게 보여요. */
function renderGroupLegend() {
  const box = document.getElementById('group-legend');
  if (!box) return;
  const groups = state.cliques?.groups || [];
  box.hidden = !ui.groupColors;
  if (!ui.groupColors) return setChildren(box);
  setChildren(box,
    el('b', { text: '친한 무리' }),
    ...(groups.length
      ? groups.map((g) => el('button', {
        type: 'button', class: 'group-key', title: `${g.members.map(nameOf).join(', ')} — 눌러서 이 무리만 보기`,
        onClick: () => { closePopover(); ui.selectedEdge = null; setHighlight(g.members); },
      }, [groupSwatch(g.id), `무리 ${g.id} · ${g.members.length}명`]))
      : [el('span', { class: 'muted', text: '아직 찾은 무리가 없어요.' })]),
    groups.length > GROUP_COLORS ? el('span', { class: 'muted', text: `무리 ${GROUP_COLORS + 1}부터는 색 없이 번호만 붙어요.` }) : null,
  );
}

function renderCliques() {
  const card = document.getElementById('cliques-card');
  if (!card) return;
  const c = state.cliques || { groups: [], ungrouped: [], between: [] };
  const a = state.analysis;
  const chip = (id) => el('button', {
    type: 'button', class: 'chip clique-member', text: nameOf(id), title: '관계도에서 이 학생 보기',
    onClick: () => { closePopover(); ui.selectedEdge = null; setHighlight([id], id); scrollToGraph(); },
  });
  const groupBox = (g) => el('div', { class: 'clique', dataset: { group: String(g.id) } }, [
    el('div', { class: 'clique-head' }, [
      groupSwatch(g.id),
      el('b', { text: `무리 ${g.id}` }),
      el('span', { class: 'muted', text: `${g.members.length}명 · 서로 좋은 사이 ${g.mutual}쌍` }),
      g.internalBad ? el('span', { class: 'badge medium', title: '같은 무리 안에서 안 좋은 사이로 표시한 쌍이에요', text: `무리 안 ⚡ ${g.internalBad}쌍` }) : null,
      el('button', { type: 'button', class: 'btn small clique-show', text: '관계도에서 보기', onClick: () => showGroupInGraph(g.members) }),
    ]),
    el('div', { class: 'chips' }, g.members.map(chip)),
  ]);
  const betweenRow = (b) => {
    const involved = [...new Set(b.pairs.flatMap((p) => [p.from, p.to]))];
    return el('li', { class: 'clique-between' }, [
      el('span', { class: 'between-groups' }, [groupSwatch(b.a), '↔', groupSwatch(b.b), el('b', { text: `무리 ${b.a} ↔ 무리 ${b.b}` })]),
      el('span', { class: 'badge high', text: `⚡ ${b.bad}건` }),
      el('span', { class: 'between-pairs', text: b.pairs.map((p) => `${nameOf(p.from)} → ${nameOf(p.to)}`).join(', ') }),
      el('button', { type: 'button', class: 'btn small', text: '관계도에서 보기', onClick: () => showGroupInGraph(involved) }),
    ]);
  };
  const pending = a.totalStudents - a.submittedCount;
  setChildren(card,
    cardTitle('친한 무리', '좋은 사이 표시를 따라 자연스럽게 뭉친 학생들을 묶어 봤어요. 무리 사이에 안 좋은 사이가 몰려 있는지도 함께 볼 수 있어요.',
      el('button', {
        type: 'button', class: `btn small ${ui.groupColors ? 'primary' : ''}`, id: 'cliques-color', 'aria-pressed': ui.groupColors ? 'true' : 'false',
        text: ui.groupColors ? '🎨 관계도 무리 색 켬' : '🎨 관계도에 무리 색 입히기', onClick: () => setGroupColors(!ui.groupColors),
      }),
      HELP.cliques),
    c.groups.length
      ? el('div', { class: 'clique-grid' }, c.groups.map(groupBox))
      : el('p', { class: 'muted', id: 'cliques-empty', text: '아직 좋은 사이 표시가 모이지 않아 무리를 찾지 못했어요. 학생들이 제출하면 여기에 나타나요.' }),
    c.groups.length && pending > 0 ? el('p', { class: 'muted', text: `아직 ${pending}명이 제출하지 않았어요. 모두 제출하면 무리가 달라질 수 있어요.` }) : null,
    c.groups.length ? el('div', { class: 'section-label', text: '무리 사이의 안 좋은 사이' }) : null,
    c.groups.length
      ? (c.between.length
        ? el('ul', { class: 'clique-between-list' }, c.between.map(betweenRow))
        : el('p', { class: 'muted', text: '서로 다른 무리 사이에 안 좋은 사이 표시가 없어요.' }))
      : null,
    c.groups.length && c.ungrouped.length ? el('div', { class: 'section-label', text: `어느 무리에도 들지 않은 학생 (${c.ungrouped.length}명)` }) : null,
    c.groups.length && c.ungrouped.length ? el('div', { class: 'chips' }, c.ungrouped.map(chip)) : null,
    c.groups.length && c.ungrouped.length ? el('p', { class: 'muted', text: '좋은 사이로 이어진 친구가 없는 학생이에요(준 표시도 받은 표시도 없거나, 안 좋은 사이 표시와 겹쳤어요). 아직 제출하지 않은 학생도 여기에 나올 수 있어요.' }) : null,
  );
}

// ---------- 헤더 ----------
// 새 회차 이름 제안: 지금 달 이름, 같은 달에 이미 조사했으면 "2026년 10월 2차"처럼 (한 달에 여러 번 조사할 수 있어요)
function suggestRoundName() {
  const kst = new Date(Date.now() + 9 * 3600 * 1000);   // 서버(monthName)와 같은 한국 시간 기준
  const base = `${kst.getUTCFullYear()}년 ${kst.getUTCMonth() + 1}월`;
  const taken = new Set(state.rounds.map((r) => r.name));
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) if (!taken.has(`${base} ${n}차`)) return `${base} ${n}차`;
  return base;
}

/**
 * 새 회차 시작. kind 를 주지 않으면 3월(한국 시간)에만 "새 학기 첫 조사로 시작할까요?"를 한 번 물어봐요.
 * 새 학기 첫 조사 = 반이 바뀌고 처음 하는 조사 (아는 친구 · 예전 사이 표시)
 */
function startRound(kind = null) {
  const name = prompt(`${kind === 'intro' ? '🌱 새 학기 첫 조사로 시작해요. ' : ''}새 회차 이름을 입력하세요. 지금 회차는 자동으로 마감되고, 학생들은 빈 화면에서 새로 표시해요. 학생 QR은 그대로 쓸 수 있어요. 같은 달에 다시 조사하면 "2026년 10월 2차"처럼 제안돼요.`, suggestRoundName());
  if (name === null || !name.trim()) return;
  let chosen = kind;
  if (!chosen) {
    const march = new Date(Date.now() + 9 * 3600 * 1000).getUTCMonth() === 2;
    chosen = march && confirm('3월이에요. 반이 바뀌고 처음 하는 조사라면 "새 학기 첫 조사"로 시작할 수 있어요.\n(학생이 아는 친구를 고르고, 예전에 어떤 사이였는지 표시해요)\n\n[확인] 새 학기 첫 조사로 시작\n[취소] 평소 조사(좋은 사이 · 안 좋은 사이)로 시작') ? 'intro' : 'regular';
  }
  action(api(`${base}/rounds`, { method: 'POST', body: { name: name.trim(), kind: chosen } }), `${name.trim()} ${chosen === 'intro' ? '새 학기 첫 조사' : '조사'}를 시작했어요.`);
}

function closeRoundMenu() {
  ui.roundMenu = false;
  const menu = document.getElementById('round-menu');
  if (menu) menu.open = false;
}

function renderHeader() {
  const { room, students, round, rounds } = state;
  const card = document.getElementById('header-card');
  const isCurrent = round.id === state.currentRoundId;
  const soon = new Set((state.retention?.expiring || []).map((x) => x.id));
  const hasRoles = (state.roles || []).length > 0;
  const appCount = students.filter((s) => (state.applications?.[s.id]?.choices || []).length > 0).length;
  const assignment = state.roleAssignment;
  const roundSelect = el('select', { class: 'select', 'aria-label': '보고 있는 회차' }, rounds.map((r) => el('option', {
    value: r.id, selected: r.id === round.id ? true : null,
    text: `${r.kind === 'intro' ? '🌱 ' : ''}${r.name} · ${r.open ? '진행 중' : '마감'} · 제출 ${r.submitted}/${r.total}${soon.has(r.id) ? ` · ⚠️ ${fmtDay(r.expiresAt)} 삭제 예정` : ''}`,
  })));
  roundSelect.addEventListener('change', () => { ui.roundId = roundSelect.value; closePopover(); ui.selectedEdge = null; ui.highlight = null; ui.panelStudent = null; load(); });

  // 자주 쓰지 않는 회차 작업(마감 · 이름 바꾸기 · 삭제)은 '⋯' 메뉴에 모아 회차 선택이 잘 보이게 해요
  const menuItem = (text, onClick, cls = '') => el('button', { type: 'button', class: `menu-item ${cls}`, text, onClick: () => { closeRoundMenu(); onClick(); } });
  const roundMenu = el('details', { class: 'menu', id: 'round-menu', open: ui.roundMenu ? true : null, onToggle: (e) => { ui.roundMenu = e.target.open; } }, [
    el('summary', { class: 'btn small menu-btn', title: '회차 관리: 마감 · 이름 바꾸기 · 회차 삭제' }, [el('span', { text: '회차 관리' }), el('span', { 'aria-hidden': 'true', text: '⋯' })]),
    el('div', { class: 'menu-list' }, [
      isCurrent ? menuItem(round.open ? '이 회차 마감' : '마감 해제', () => {
        if (round.open && !confirm(`${round.name} 조사를 마감하면 학생들이 더 이상 수정할 수 없어요. 마감할까요?`)) return;
        action(api(`${base}/rounds/${encodeURIComponent(round.id)}`, { method: 'PATCH', body: { closed: round.open } }), round.open ? '마감했어요.' : '마감을 해제했어요.');
      }, round.open ? 'danger' : '') : null,
      menuItem('이름 바꾸기', () => {
        // 이름만 바뀌고 응답은 그대로라, 새 달 조사를 시작하려다 누른 경우를 막아요
        const submitted = rounds.find((r) => r.id === round.id)?.submitted || 0;   // 제출 수는 회차 목록 요약에만 있어요
        if (submitted > 0 && !confirm(`${round.name} 회차의 이름만 바뀌고 학생 응답 ${submitted}명분은 그대로 남아요. 새로 조사를 시작하려면 "새 회차 시작"을 누르세요. 그래도 이름을 바꿀까요?`)) return;
        const name = prompt('회차 이름', round.name);
        if (name === null || !name.trim() || name.trim() === round.name) return;
        action(api(`${base}/rounds/${encodeURIComponent(round.id)}`, { method: 'PATCH', body: { name: name.trim() } }), '이름을 바꿨어요.');
      }),
      isCurrent && round.open ? menuItem(isIntroRound() ? '평소 조사로 바꾸기' : '🌱 새 학기 첫 조사로 바꾸기', () => {
        const toIntro = !isIntroRound();
        if (!confirm(toIntro
          ? `${round.name} 회차를 "새 학기 첫 조사"로 바꿀까요?\n\n학생들은 아는 친구를 고르고, 예전에 좋은 사이였는지 · 그냥 아는 사이인지 · 안 좋은 사이였는지를 표시해요. 꼭 표시해야 하는 수는 없어요.\n(응답이 하나도 없을 때만 바꿀 수 있어요.)`
          : `${round.name} 회차를 평소 조사(좋은 사이 · 안 좋은 사이)로 바꿀까요?\n(응답이 하나도 없을 때만 바꿀 수 있어요.)`)) return;
        action(api(`${base}/rounds/${encodeURIComponent(round.id)}`, { method: 'PATCH', body: { kind: toIntro ? 'intro' : 'regular' } }), toIntro ? '새 학기 첫 조사로 바꿨어요.' : '평소 조사로 바꿨어요.');
      }) : null,
      menuItem('🌱 새 학기 첫 조사로 새 회차 시작', () => startRound('intro')),
      rounds.length > 1 ? menuItem('회차 삭제', () => {
        if (!confirm(`${round.name} 회차와 그 응답을 모두 지울까요? 되돌릴 수 없어요.`)) return;
        action(api(`${base}/rounds/${encodeURIComponent(round.id)}`, { method: 'DELETE' }), '회차를 지웠어요.');
      }, 'danger') : null,
    ]),
  ]);

  setChildren(card,
    el('div', { class: 'header-top' }, [
      el('div', { class: 'header-title' }, [
        el('h1', { text: room.name }),
        el('p', { class: 'muted header-meta', text: `만든 날짜 ${fmtDate(room.createdAt)} · 꼭 표시: 좋은 사이 ${room.minGood}명, 안 좋은 사이 ${room.minBad}명${isIntroRound() ? ' (새 학기 첫 조사에는 적용하지 않아요)' : ''} · 회차 ${rounds.length}개` }),
      ]),
      el('div', { class: 'btn-row header-actions' }, [
        el('a', { class: 'btn primary', href: printPageUrl(), target: '_blank', text: '학생 QR 카드 인쇄' }),
        el('a', { class: 'btn orange', href: seatsPageUrl(), text: '자리 배정' }),
        el('span', { class: 'role-link-wrap' }, [
          el('a', { class: 'btn green', id: 'roles-link', href: rolesPageUrl(), text: '1인 1역' }),
          hasRoles ? el('span', {
            class: `badge ${students.length && appCount >= students.length ? 'green' : 'blue'}`, id: 'application-count',
            title: `${round.name} 1인 1역 지원서를 낸 학생 수`, text: `지원서 ${appCount}/${students.length}`,
          }) : null,
        ]),
        el('a', { class: 'btn', href: groupsPageUrl(), text: '모둠 편성' }),
        el('a', { class: 'btn', href: followupsPageUrl(), text: '상담·관찰 기록' }),
        el('a', { class: 'btn', id: 'student-report-link', href: studentReportUrl(), title: '학생 한 명씩 관계 변화와 상담 도움말을 한 장으로 봐요', text: '👤 학생 보고서' }),
        withHelp(el('a', { class: 'btn', href: `${base}/export.csv`, text: 'CSV 내보내기' }), HELP.csv),
        withHelp(el('a', { class: 'btn', href: `${base}/export.json`, text: 'JSON 내보내기' }), HELP.json),
        el('button', { type: 'button', class: 'btn', text: '새로고침', onClick: () => load() }),
      ]),
    ]),
    el('div', { class: 'round-bar' }, [
      el('span', { class: 'round-label', text: '보고 있는 회차' }),
      roundSelect,
      isCurrent
        ? el('span', { class: `badge ${round.open ? 'green' : 'gray'}`, text: round.open ? '학생이 지금 답하는 회차' : '마감됨' })
        : el('span', { class: 'badge warn', text: '지난 회차 (읽기 전용)' }),
      isIntroRound() ? el('span', { class: 'badge blue', id: 'intro-badge', title: '반이 바뀌고 처음 하는 조사: 아는 친구와 예전 사이를 표시해요', text: '🌱 새 학기 첫 조사' }) : null,
      assignment?.published
        ? el('span', { class: 'badge green', id: 'roles-published-badge', title: `${fmtDate(assignment.publishedAt)} 공개 · 학생 페이지에 자기 역할이 보여요`, text: '1인 1역 공개됨' })
        : (assignment ? el('span', { class: 'badge gray', id: 'roles-draft-badge', title: '배정 초안이 있지만 아직 학생에게 공개하지 않았어요', text: '1인 1역 초안' }) : null),
      el('span', { class: 'spacer' }),
      el('button', { type: 'button', class: 'btn small primary', id: 'new-round-btn', text: '새 회차 시작', onClick: () => startRound() }),
      roundMenu,
    ]),
    isIntroRound() ? el('div', { class: 'alert info', id: 'intro-banner', text: '🌱 이 회차는 반이 바뀌고 처음 하는 "새 학기 첫 조사"예요. 학생은 아는 친구를 고르고 예전에 어떤 사이였는지 표시해요. 이 화면의 좋은 사이 · 안 좋은 사이는 작년이나 그 전의 사이를 뜻하고, 표시가 없는 학생끼리는 서로 모르는 사이일 수 있어요. 다음 달부터는 "새 회차 시작"으로 평소 조사를 열면 돼요.' }) : null,
    isCurrent && !round.open ? el('div', { class: 'alert warn', text: `${round.name} 조사가 마감된 상태예요. 학생 페이지는 읽기 전용이에요. 다음 조사를 하려면 "새 회차 시작"을 누르세요.` }) : null,
    retentionAlert(),
    state.notice ? el('div', { class: 'alert error', text: `⚠️ ${state.notice}` }) : null,
  );
}

function fmtDay(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
}

// 보관 정책: 14개월이 지난 회차는 자동 삭제. 곧 지워질 회차가 있으면 머리 카드에서 바로 알리고 내보내기를 권해요
function retentionAlert() {
  const r = state.retention;
  if (!r || !r.expiring.length) return null;
  return el('div', { class: 'alert error' }, [
    el('div', { class: 'alert-title', text: '⚠️ 곧 삭제되는 회차가 있어요. 보관하려면 지금 내보내 두세요.' }),
    el('ul', { class: 'alert-list' }, r.expiring.map((x) => el('li', { text: `${x.name} 회차 → ${fmtDay(x.expiresAt)}에 자동 삭제` }))),
    el('div', { class: 'btn-row', style: { marginTop: '8px' } }, [
      withHelp(el('a', { class: 'btn small primary', href: `${base}/export.csv`, text: 'CSV 내보내기' }), HELP.csv),
      withHelp(el('a', { class: 'btn small', href: `${base}/export.json`, text: 'JSON 내보내기 (전체 회차·분석 포함)' }), HELP.json),
    ]),
  ]);
}

function stat(label, value, sub) {
  return el('div', { class: 'stat' }, [el('div', { class: 'label', text: label }), el('div', { class: 'value', text: value }), sub ? el('div', { class: 'muted stat-sub', text: sub }) : null]);
}

// ---------- 오늘의 요약 ----------
function renderSummary() {
  const card = document.getElementById('summary-card');
  const { analysis: a, students, round } = state;
  const pct = students.length ? Math.round((a.submittedCount / students.length) * 100) : 0;
  const badPairs = a.pairs.filter((p) => p.ab === 'bad' || p.ba === 'bad');
  const high = badPairs.filter((p) => p.level === 'high').length;
  const medium = badPairs.filter((p) => p.level === 'medium').length;
  const tile = ({ cls = '', id = null, label, value, unit = '', sub = null, onClick = null, extra = null }) => el(onClick ? 'button' : 'div', {
    type: onClick ? 'button' : null, class: `tile ${cls}`, id, title: onClick ? '누르면 관계 관심 점수로 이동해요' : null, onClick,
  }, [
    el('div', { class: 'tile-label', text: label }),
    el('div', { class: 'tile-value' }, [String(value), unit ? el('small', { text: unit }) : null]),
    extra,
    sub ? el('div', { class: 'tile-sub', text: sub }) : null,
  ]);
  setChildren(card,
    cardTitle('오늘의 요약', `${round.name} 회차 · ${a.submittedCount}명 응답 기준이에요. 숫자를 누르면 자세한 카드로 이동해요.`,
      lastLoadedAt ? el('span', { class: 'muted', text: `업데이트 ${fmtDate(lastLoadedAt)}` }) : null),
    el('div', { class: 'summary-tiles' }, [
      tile({ cls: 'submit', label: '제출', value: a.submittedCount, unit: ` / ${students.length}명`, sub: `${pct}% 제출했어요`, extra: el('div', { class: 'tile-bar', role: 'img', 'aria-label': `제출률 ${pct}%` }, [el('div', { style: { width: `${pct}%` } })]) }),
      tile({ cls: 'good', label: '좋은 사이', value: a.goodCount, unit: '개', sub: `서로 좋은 사이 ${a.mutualGood}쌍` }),
      tile({ cls: 'bad', label: '안 좋은 사이', value: a.badCount, unit: '개', sub: `서로 안 좋은 사이 ${a.mutualBad}쌍` }),
      tile({ cls: `risk ${high ? 'high' : medium ? 'medium' : 'none'}`, id: 'conflict-tile', label: '주의가 필요한 관계', value: high + medium, unit: '쌍', sub: `높음 ${high} · 주의 ${medium}`, onClick: () => jumpTo('analysis-card') }),
      tile({ cls: `isolated ${a.isolated.length ? 'high' : 'none'}`, id: 'isolated-tile', label: '고립 위험', value: a.isolated.length, unit: '명', sub: a.isolated.length ? a.isolated.join(', ') : (a.submittedCount >= 3 ? '좋은 사이로 지목받지 못한 학생이 없어요' : '응답이 3명 이상 모이면 계산해요'), onClick: () => jumpTo('analysis-card') }),
    ]),
  );
}

// ---------- 교실 전체 상담·관찰 후속 확인 (조사 회차와 별개) ----------
function renderFollowups() {
  const summary = state.followupSummary || { overdue: [], dueToday: [], upcoming: [], unscheduled: [], openCount: 0 };
  const group = (label, key, filter) => {
    const entries = summary[key] || [];
    if (!entries.length) return null;
    return el('div', { style: { marginTop: '14px' } }, [
      el('h3', { text: `${label} (${entries.length})` }),
      el('ul', { class: 'memo-list' }, entries.slice(0, 5).map((entry) => el('li', {}, [
        el('a', { href: followupsPageUrl(`edit=${encodeURIComponent(entry.id)}&status=all`), text: entry.studentIds.map(nameOf).join(', ') }),
        el('span', { class: `badge ${key === 'overdue' ? 'warn' : 'blue'}`, text: entry.nextCheckDate || '확인일 미정' }),
        el('span', { class: 'memo-text', text: entry.observation }),
        el('button', { class: 'btn small', type: 'button', disabled: followupBusy.has(entry.id), text: followupBusy.has(entry.id) ? '저장 중…' : '확인 완료', onClick: async () => {
          if (followupBusy.has(entry.id)) return;
          followupBusy.add(entry.id); renderFollowups();
          try {
            await api(`${base}/followups/${encodeURIComponent(entry.id)}`, { method: 'PUT', body: { expectedVersion: entry.version, status: 'completed' } });
            await load(); toast('확인 완료로 표시했어요.');
          } catch (error) { toast(error.message, 5000); }
          finally { followupBusy.delete(entry.id); renderFollowups(); }
        } }),
      ]))),
      entries.length > 5 ? el('a', { href: followupsPageUrl(`due=${filter}`), text: `${label} 전체 보기` }) : null,
    ]);
  };
  setChildren(document.getElementById('followups-card'),
    cardTitle('다시 확인할 학생', '조사 회차와 관계없이, 선생님이 정한 날짜에 다시 확인할 상담·관찰 기록이에요.', el('a', { class: 'btn small', href: followupsPageUrl(), text: '기록 작성·전체 보기' })),
    summary.openCount ? el('p', { class: 'muted', text: `확인 중 ${summary.openCount}개 · 확인일 지남 ${summary.overdue.length}개 · 오늘 ${summary.dueToday.length}개` }) : el('p', { class: 'muted', text: '다시 확인할 기록이 없어요. 상담이나 관찰 후 다음 확인일을 정해 두면 여기에 나타나요.' }),
    group('확인일이 지난 기록', 'overdue', 'overdue'), group('오늘 확인', 'dueToday', 'today'), group('앞으로 확인', 'upcoming', 'upcoming'),
    summary.unscheduled.length ? el('p', {}, [el('a', { href: followupsPageUrl('due=unscheduled'), text: `확인일 미정 ${summary.unscheduled.length}개 · 날짜 정하기` })]) : null,
  );
}

// ---------- 화살표 팝오버 ----------
function showEdgePopover(edge, pt) {
  closePopover();
  const container = document.getElementById('graph-container');
  const reverse = graphRelations().find((r) => r.from === edge.to && r.to === edge.from);
  // 새 학기 첫 조사: 좋은 · 안 좋은 사이에도 '어떻게 아는 사이'를 함께 보여 줘요
  const how = edge.type === 'know' ? edge.tagLabels : (isIntroRound() ? knownOf(edge.from, edge.to)?.howLabels || [] : []);
  const chipLabels = edge.type === 'know' ? [] : edge.tagLabels;
  const box = el('div', { class: 'popover' }, [
    el('button', { type: 'button', class: 'close', text: '×', 'aria-label': '닫기', onClick: () => { closePopover(); ui.selectedEdge = null; graph.setSelectedEdge(null); } }),
    el('div', { class: 'row' }, [el('b', { text: `${nameOf(edge.from)} → ${nameOf(edge.to)}` }), ' ', el('span', { class: `badge ${edge.type}`, text: `${TYPE_ICON[edge.type]} ${relLabel(edge.type)}` })]),
    chipLabels.length ? el('div', { class: 'chips row' }, chipLabels.map((t) => el('span', { class: `chip selected ${edge.type === 'bad' ? 'bad-theme' : 'good-theme'}`, text: t, style: { padding: '4px 10px', fontSize: '13px' } }))) : null,
    how.length ? el('div', { class: 'chips row popover-how' }, how.map((t) => el('span', { class: 'chip selected know-theme', text: t, style: { padding: '4px 10px', fontSize: '13px' } }))) : null,
    edge.reason ? el('div', { class: 'reason-text', text: edge.reason }) : (!chipLabels.length && !how.length ? el('div', { class: 'muted', text: '적은 이유가 없어요.' }) : null),
    el('div', { class: 'muted', style: { marginTop: '6px', fontSize: '13px' }, text: `수정 ${fmtDate(edge.updatedAt)}` }),
    reverse
      ? el('div', { class: 'row', style: { marginTop: '8px', borderTop: '1px solid var(--gray-200)', paddingTop: '8px' } }, [
        el('span', { class: 'muted', text: '반대 방향: ' }),
        el('b', { text: `${nameOf(reverse.from)} → ${nameOf(reverse.to)}` }), ' ',
        el('span', { class: `badge ${reverse.type}`, text: `${TYPE_ICON[reverse.type]} ${relLabel(reverse.type)}` }),
        el('button', { type: 'button', class: 'btn small', style: { marginLeft: '6px' }, text: '보기', onClick: () => { ui.selectedEdge = `${reverse.from}>${reverse.to}`; graph.setSelectedEdge(ui.selectedEdge); showEdgePopover(reverse, pt); } }),
      ])
      : el('div', { class: 'muted', style: { marginTop: '8px', fontSize: '13px' }, text: `${withJosa(nameOf(edge.to), '은')} ${withJosa(nameOf(edge.from), '을')} 표시하지 않았어요.` }),
  ]);
  container.append(box);
  popoverEl = box;
  const cw = container.clientWidth;
  const ch = container.clientHeight;
  const bw = box.offsetWidth;
  const bh = box.offsetHeight;
  box.style.left = `${Math.max(6, Math.min(cw - bw - 6, pt.x + 10))}px`;
  box.style.top = `${Math.max(6, Math.min(ch - bh - 6, pt.y + 10))}px`;
}

function closePopover() {
  popoverEl?.remove();
  popoverEl = null;
}

// ---------- 학생 상세 패널 ----------
function renderSidePanel() {
  const panel = document.getElementById('side-panel');
  const id = ui.panelStudent;
  if (!id || !state.stats[id]) {
    const degrees = graphStats();
    const top = [...state.students].sort((a, b) => degrees[b.id].degree - degrees[a.id].degree).slice(0, 5);
    setChildren(panel,
      el('h3', { text: '학생을 선택하세요' }),
      el('p', { class: 'muted', text: '관계도에서 학생 상자를 누르거나 아래 이름을 누르면 그 학생의 관계와 이유를 자세히 볼 수 있어요.' }),
      el('div', { class: 'section-label', text: '연결이 많은 학생' }),
      el('ul', {}, top.map((s) => el('li', {}, [el('a', { href: '#', text: `${s.name} (${degrees[s.id].degree})`, onClick: (e) => { e.preventDefault(); setHighlight([s.id], s.id); } })]))),
    );
    return;
  }
  const st = state.stats[id];
  const risk = state.analysis.studentRisk[id];
  const myPairs = state.analysis.pairs.filter((p) => (p.a === id || p.b === id) && (p.ab === 'bad' || p.ba === 'bad'));
  const relOf = (from, to) => state.relations.find((r) => r.from === from && r.to === to);
  const myKnown = (state.known || []).filter((k) => k.from === id);
  const knownMe = (state.known || []).filter((k) => k.to === id);
  const knownLine = (k, other) => {
    const detail = [...k.howLabels, k.note].filter(Boolean).join(', ');
    return el('li', {}, [el('a', { href: '#', text: nameOf(other), onClick: (e) => { e.preventDefault(); setHighlight([other]); } }), detail ? el('span', { class: 'muted', text: ` · ${detail}` }) : null]);
  };
  const line = (from, to) => {
    const r = relOf(from, to);
    const detail = [...r.tagLabels, ...(knownOf(from, to)?.howLabels || []), r.reason].filter(Boolean).join(', ');
    return el('li', {}, [el('a', { href: '#', text: nameOf(from === id ? to : from), onClick: (e) => { e.preventDefault(); setHighlight([from === id ? to : from]); } }), detail ? el('span', { class: 'muted', text: ` · ${detail}` }) : null]);
  };
  setChildren(panel,
    el('h3', {}, [el('span', { text: st.name }), el('button', { type: 'button', class: 'btn small', text: '닫기', onClick: () => setHighlight(null) })]),
    el('div', { class: 'panel-badges' }, [
      el('span', { class: `badge ${st.submitted ? 'green' : 'warn'}`, text: st.submitted ? `제출 ${fmtDate(st.submittedAt)}` : '미제출' }),
      risk.flags.includes('isolated') ? el('span', { class: 'badge high', text: '고립 위험' }) : null,
      risk.flags.includes('targeted') ? el('span', { class: 'badge high', text: '여러 명이 안 좋게 지목' }) : null,
      risk.flags.includes('many-conflicts') ? el('span', { class: 'badge warn', text: '안 좋은 사이 다수 표시' }) : null,
    ]),
    el('div', { class: 'stat-row', style: { marginBottom: '12px' } }, [
      stat('받은 ❤️', st.inGood.length), stat('받은 ⚡', st.inBad.length), stat('보낸 ❤️', st.outGood.length), stat('보낸 ⚡', st.outBad.length),
    ]),
    teacherNoteBox(id),
    el('div', { class: 'btn-row', style: { gap: '6px', marginBottom: '8px' } }, [
      el('a', { class: 'btn small primary', id: 'panel-report-link', href: studentReportUrl(id), text: '👤 상담 보고서 보기' }),
      el('a', { class: 'btn small', href: followupsPageUrl(`student=${encodeURIComponent(id)}&status=all`), text: '이 학생의 상담·관찰 기록' }),
    ]),
    rolesInfoBox(id),
    state.history.trend.length > 1 ? el('div', { class: 'muted trend-line', text: `회차별 받은 ❤️/⚡: ${state.history.students.find((s) => s.id === id).rounds.map((r, i) => `${state.history.trend[i].name.replace(/^\d{4}년 /, '')} ${r.inGood}/${r.inBad}`).join(' · ')}` }) : null,
    ...(isIntroRound() ? [
      el('div', { class: 'alert info', id: 'panel-intro', text: `🌱 새 학기 첫 조사예요. 내가 안다고 한 친구 ${myKnown.length}명 · 나를 안다고 한 친구 ${knownMe.length}명. 아래 좋은 · 안 좋은 사이는 '예전' 사이예요.` }),
      section('내가 그냥 아는 사이로 표시한 친구', myKnown.filter((k) => k.quality === 'know').map((k) => knownLine(k, k.to))),
      section('나를 그냥 아는 사이로 표시한 친구', knownMe.filter((k) => k.quality === 'know').map((k) => knownLine(k, k.from))),
    ] : []),
    section(`나를 ${relLabel('good')}로 표시한 친구`, st.inGood.map((f) => line(f, id))),
    section(`나를 ${relLabel('bad')}로 표시한 친구`, st.inBad.map((f) => line(f, id))),
    section(`내가 ${relLabel('good')}로 표시한 친구`, st.outGood.map((t) => line(id, t))),
    section(`내가 ${relLabel('bad')}로 표시한 친구`, st.outBad.map((t) => line(id, t))),
    myPairs.length ? el('div', {}, [
      el('div', { class: 'section-label', text: '관계 관심 점수' }),
      el('ul', {}, myPairs.map((p) => el('li', {}, [
        el('a', { href: '#', text: `${nameOf(p.a === id ? p.b : p.a)}`, onClick: (e) => { e.preventDefault(); setHighlight([p.a, p.b], id); } }),
        ' ', el('span', { class: `badge ${p.level}`, text: `${p.probability}/100점 · ${LEVEL_LABEL[p.level]}` }),
      ]))),
    ]) : null,
  );
  function teacherNoteBox(sid) {
    const n = state.teacherNotes?.students?.[sid];
    const myRules = (state.teacherNotes?.rules || []).filter((r) => r.a === sid || r.b === sid);
    if (!n && !myRules.length) return null;
    return el('div', { class: 'alert info note-box' }, [
      el('div', { class: 'alert-title', text: '교사 메모' }),
      n?.front ? el('div', { text: '👓 앞자리 필요' }) : null,
      n?.memo ? el('div', { text: `📝 ${n.memo}` }) : null,
      ...myRules.map((r) => el('div', { text: `${r.type === 'apart' ? '↔ 떨어뜨리기' : '⇢ 가까이 앉히기'}: ${nameOf(r.a === sid ? r.b : r.a)}${r.note ? ` · ${r.note}` : ''}` })),
      el('a', { href: seatsPageUrl(), class: 'muted note-link', text: '자리 배정 페이지에서 수정' }),
    ]);
  }
  function section(title, items) {
    return el('div', {}, [el('div', { class: 'section-label', text: `${title} (${items.length})` }), items.length ? el('ul', {}, items) : el('p', { class: 'muted', style: { marginLeft: '4px' }, text: '없음' })]);
  }
}

// 학생 패널: 성향 설문 · 1인 1역 지원서 · 배정 · AI 요약
function rolesInfoBox(sid) {
  const traitLabel = new Map((state.traits || []).map((t) => [t.id, t.label]));
  const hasRoles = (state.roles || []).length > 0;
  const profile = state.profiles?.[sid] || null;
  const application = state.applications?.[sid] || null;
  const choices = application?.choices || [];
  const assignment = state.roleAssignment || null;
  let assignedRoleId = null;
  for (const [roleId, sids] of Object.entries(assignment?.assignments || {})) if ((sids || []).includes(sid)) assignedRoleId = roleId;
  const prevMonth = state.previousRoles?.month || null;
  const prevRoleIds = state.previousRoles?.byStudent?.[sid] || [];
  const aiStudent = (state.aiAnalysis?.students || []).find((s) => s.id === sid) || null;
  // 학생 페이지의 .trait-chip(버튼)과 이름이 겹치지 않도록 선생님 화면 전용 클래스를 씁니다
  const chips = (ids, cls) => el('div', { class: 'chips profile-chips' }, ids.map((t) => el('span', { class: `profile-chip ${cls}`, text: traitLabel.get(t) || t })));
  const label = (text) => el('div', { class: 'label', text });

  const profileBlock = profile
    ? [
      label(`나의 성향 (${(profile.traits || []).length}) · ${fmtDate(profile.updatedAt)}`),
      (profile.traits || []).length ? chips(profile.traits, '') : el('div', { class: 'muted', text: '고른 항목이 없어요.' }),
      ...((profile.partnerTraits || []).length ? [label('짝에게 바라는 점'), chips(profile.partnerTraits, 'partner')] : []),
      profile.partnerText ? el('div', { class: 'quote', text: `“${profile.partnerText}”` }) : null,
    ]
    : [el('div', { class: 'muted', text: '성향 설문을 아직 내지 않았어요.' })];

  // 🌱 이번 달 친해진 친구 (학생 돌아보기, 선택 사항): 낸 학생만 보여 주고 없으면 아무것도 넣지 않아요
  const closer = state.closerFriends?.[sid] || null;
  const closerNames = (closer?.ids || []).filter((id) => state.stats?.[id]).map(nameOf);
  const monthLabel = monthLabelOf(state.round?.name, '한 달');   // "2026년 10월 2차" → "10월"
  const SCORE_FACE = ['', '😢', '😕', '😐', '🙂', '😄'];
  const closerBlock = closer && (closerNames.length || closer.text || closer.review || closer.score)
    ? [
      label(`🌱 ${state.round?.name || '이번 달'} 돌아보기 · ${fmtDate(closer.updatedAt)}`),
      Number.isInteger(closer.score) ? el('div', { class: 'muted', text: `${SCORE_FACE[closer.score] || ''} 우리 반 점수 ${closer.score}/5` }) : null,
      closer.review ? el('div', { class: 'quote', text: `${monthLabel}은 어땠나요? “${closer.review}”` }) : null,
      closerNames.length || closer.text ? el('div', { class: 'muted', style: { marginTop: '4px' }, text: `친해진 친구 (${closerNames.length})` }) : null,
      closerNames.length ? el('div', { class: 'chips profile-chips' }, closerNames.map((name) => el('span', { class: 'profile-chip closer', text: name }))) : (closer.text ? el('div', { class: 'muted', text: '고른 친구는 없고 글만 적었어요.' }) : null),
      closer.text ? el('div', { class: 'quote', text: `“${closer.text}”` }) : null,
    ]
    : [];

  const applicationBlock = choices.length
    ? [
      label(`1인 1역 지원서 · ${fmtDate(application.updatedAt)}`),
      el('ol', { class: 'app-choices' }, choices.map((c, i) => el('li', {}, [
        el('span', { class: `rank r${i + 1}`, text: `${i + 1}지망` }),
        el('b', { text: roleNameOf(c.roleId) }),
        c.reason ? el('div', { class: 'app-reason', text: c.reason }) : null,
        c.helpClass ? el('div', { class: 'muted app-help', text: `우리 반에: ${c.helpClass}` }) : null,
        c.helpSelf ? el('div', { class: 'muted app-help', text: `나에게: ${c.helpSelf}` }) : null,
      ]))),
    ]
    : [label('1인 1역 지원서'), el('div', { class: 'muted', text: hasRoles ? '지원서 없음' : '아직 역할 목록이 없어요. 1인 1역 페이지에서 역할을 만들면 학생이 지원할 수 있어요.' })];

  const assignedBlock = assignedRoleId
    ? el('div', { class: 'assigned-role' }, [
      label('이번 달 배정'),
      el('span', { class: 'role-chip', text: roleNameOf(assignedRoleId) }), ' ',
      el('span', { class: `badge ${assignment.published ? 'green' : 'warn'}`, text: assignment.published ? '공개됨' : '초안 · 학생에게는 아직 안 보여요' }),
      assignment.explanations?.[sid] ? el('div', { class: 'muted', style: { marginTop: '4px' }, text: assignment.explanations[sid] }) : null,
    ])
    : (assignment ? el('div', { class: 'muted', style: { marginTop: '6px' }, text: '이번 달 배정 초안에 아직 들어 있지 않아요.' }) : null);

  return el('div', { class: 'roles-info', id: 'roles-info' }, [
    el('div', { class: 'roles-info-title', text: '📝 성향 · 1인 1역' }),
    ...profileBlock,
    ...closerBlock,
    ...applicationBlock,
    prevRoleIds.length ? el('div', { class: 'muted', style: { marginTop: '6px' }, text: `지난달${prevMonth ? `(${prevMonth})` : ''} 역할: ${prevRoleIds.map(roleNameOf).join(', ')} → 이번 달은 다른 역할을 맡아요.` }) : null,
    assignedBlock,
    aiStudent ? el('div', { class: 'ai-mini' }, [
      el('div', { class: 'ai-mini-title', text: '🤖 AI 요약' }),
      state.aiAnalysis?.context?.status !== 'fresh' ? el('div', { class: 'muted', text: state.aiAnalysis?.context?.status === 'stale' ? '분석 후 자료가 변경됐어요. AI 분석 카드에서 다시 확인해 주세요.' : '이전 분석의 입력 기록이 없어 최신 여부를 확인할 수 없어요.' }) : null,
      aiStudent.summary ? el('div', { text: aiStudent.summary }) : null,
      aiStudent.watch ? el('div', { class: 'muted', style: { marginTop: '2px' }, text: `👀 ${aiStudent.watch}` }) : null,
      (aiStudent.roleFit || []).length ? el('div', { class: 'muted', style: { marginTop: '2px' }, text: `추천 역할: ${aiStudent.roleFit.map((f) => roleNameOf(f.roleId)).join(', ')}` }) : null,
    ]) : null,
    el('div', { style: { marginTop: '10px' } }, [el('a', { class: 'btn small', href: rolesPageUrl(), text: '1인 1역 페이지에서 배정하기' })]),
  ]);
}

function coverageText(coverage) {
  return coverage ? `제출 ${coverage.submitted}/${coverage.total}명 (${coverage.percent}%)` : '제출 자료 확인 불가';
}

function analysisDataNotice(context = state.analysis?.context, { ai = false } = {}) {
  const current = ai ? context?.currentCoverage : context?.coverage;
  const partial = !current?.complete || Boolean(ai && context?.inputCoverage && !context.inputCoverage.complete);
  const status = ai ? context?.status || 'unknown' : 'fresh';
  const freshness = status === 'stale' ? '분석 후 입력 자료가 바뀌었어요. 다시 분석해 주세요.'
    : status === 'unknown' ? '이전 분석의 입력 기록이 없어 최신 여부를 확인할 수 없어요. 다시 분석하면 기록이 남아요.'
      : ai ? '분석 때와 입력 자료가 같아요.' : `${state.round.name} 회차의 현재 제출 자료예요.`;
  return el('div', { class: `alert ${partial || status !== 'fresh' ? 'warn' : 'info'} prose`, 'data-analysis-context': ai ? 'ai' : 'rules' }, [
    el('div', { text: freshness }),
    el('div', { text: `${coverageText(current)}${!current?.complete ? ' · 자료 부족: 미제출을 관계 없음으로 해석하지 마세요.' : ' · 모두 제출했어도 내용 확인은 필요해요.'}` }),
    ai && context?.inputCoverage ? el('div', { class: 'muted', text: `분석 당시 ${coverageText(context.inputCoverage)} · 입력 확인 ${fmtDate(context.capturedAt)}` }) : null,
    ai && context?.inputCoverage && !context.inputCoverage.complete ? el('div', { text: '이 분석은 응답이 모두 모이기 전에 만들어졌어요. 자료가 부족한 부분을 확인해 주세요.' }) : null,
    !ai && context?.sourceUpdatedAt ? el('div', { class: 'muted', text: `최근 응답·메모 기록 ${fmtDate(context.sourceUpdatedAt)}` }) : null,
    current?.missingStudentIds?.length ? el('div', { class: 'muted', text: `미제출: ${current.missingStudentIds.map(nameOf).join(', ')}` }) : null,
  ]);
}

/** References are created by the server. Text below is explicitly the currently saved response. */
function pairEvidence(p, context, { ai = false } = {}) {
  const ids = [p.a, p.b];
  const refs = (context?.evidence || []).filter((entry) => entry.studentIds?.some((id) => ids.includes(id)));
  const relations = (state.relations || []).filter((r) => (r.from === p.a && r.to === p.b) || (r.from === p.b && r.to === p.a));
  const notes = ids.filter((id) => state.teacherNotes?.students?.[id]?.memo);
  const rules = (state.teacherNotes?.rules || []).filter((rule) => ids.includes(rule.a) && ids.includes(rule.b));
  const refKinds = { submission: '관계 제출', relation: '관계 응답', profile: '성향 설문', application: '지원서', 'closer-friends': '친해진 친구', history: '지난 회차 응답', 'teacher-note': '교사 메모', 'teacher-rule': '교사 지정 규칙' };
  return el('div', { class: 'pair-evidence' }, [
    ai ? el('p', { class: 'muted', text: '서버가 연결한 입력 자료의 참조 항목이에요. AI 문장의 정확한 인용을 뜻하지 않으며, 아래 내용은 현재 응답이에요.' }) : null,
    el('div', { class: 'section-label', text: '현재 응답과 교사 기록' }),
    el('div', { class: 'muted', text: ids.map((id) => `${nameOf(id)}: ${state.stats[id]?.submitted ? `제출 ${fmtDate(state.stats[id].submittedAt)}` : '미제출'}`).join(' · ') }),
    relations.length ? el('ul', {}, relations.map((r) => el('li', {}, [
      el('b', { text: `${nameOf(r.from)} → ${nameOf(r.to)} · ${TYPE_LABEL[r.type] || r.type}` }),
      el('div', { text: [...(r.tagLabels || []), r.reason].filter(Boolean).join(' · ') || '이유를 적지 않았어요.' }),
      r.updatedAt ? el('small', { class: 'muted', text: `응답 수정 ${fmtDate(r.updatedAt)}` }) : null,
    ]))) : el('p', { class: 'muted', text: '이 두 학생 사이에 직접 표시한 관계 응답이 없어요. 관계가 없다는 뜻은 아니에요.' }),
    ...notes.map((id) => el('p', { text: `교사 메모 · ${nameOf(id)}: ${state.teacherNotes.students[id].memo}` })),
    ...rules.map((rule) => el('p', { text: `교사 규칙 · ${rule.type === 'apart' ? '떨어뜨리기' : '가까이 앉히기'}${rule.note ? `: ${rule.note}` : ''}` })),
    ai && refs.length ? el('details', {}, [
      el('summary', { text: `분석 당시 입력 참조 ${refs.length}개` }),
      el('ul', {}, refs.map((ref) => el('li', { text: `${refKinds[ref.kind] || '입력 자료'} · ${(ref.studentIds || []).map(nameOf).join(' / ')}${ref.updatedAt ? ` · ${fmtDate(ref.updatedAt)}` : ''}` }))),
    ]) : null,
    el('div', { class: 'btn-row' }, ids.map((id) => el('a', { href: '#', text: `${nameOf(id)} 전체 응답 보기`, onClick: (e) => { e.preventDefault(); setHighlight([id], id); scrollToGraph(); } }))),
  ]);
}

// ---------- 관계 관심 점수 ----------
function renderAnalysis() {
  const card = document.getElementById('analysis-card');
  const a = state.analysis;
  const pairs = a.pairs.filter((p) => p.ab === 'bad' || p.ba === 'bad');
  const shown = ui.showAllPairs ? pairs : pairs.slice(0, 8);
  const high = pairs.filter((p) => p.level === 'high').length;
  const medium = pairs.filter((p) => p.level === 'medium').length;
  const arrowText = (p) => {
    const parts = [];
    if (p.ab !== 'none') parts.push(`${p.aName} ${TYPE_ICON[p.ab]}→ ${p.bName}`);
    if (p.ba !== 'none') parts.push(`${p.bName} ${TYPE_ICON[p.ba]}→ ${p.aName}`);
    return parts.join(' · ');
  };
  // 한 줄 요약: 관계 모양(기본 요인) + 가장 크게 더해진 요인
  const mainReason = (p) => {
    const top = p.factors.filter((f) => f.delta > 0).sort((x, y) => y.delta - x.delta)[0];
    return [p.factors[0]?.label, top && top !== p.factors[0] ? top.label : null].filter(Boolean).join(' · ');
  };
  const pairRow = (p) => {
    const key = `${p.a}|${p.b}`;
    const reason = mainReason(p);
    return el('div', { class: `pair-row ${p.level}` }, [
      el('div', { class: 'pair-main' }, [
        el('a', { href: '#', class: 'pair-names', title: '관계도에서 두 학생만 보기', text: `${p.aName} ↔ ${p.bName}`, onClick: (e) => { e.preventDefault(); setHighlight([p.a, p.b], p.a); scrollToGraph(); } }),
        el('span', { class: `badge ${p.level}`, text: LEVEL_LABEL[p.level] }),
        el('span', { class: 'pair-pct', text: `${p.probability}/100점` }),
      ]),
      el('div', { class: 'pair-bar', role: 'img', 'aria-label': `관심 점수 ${p.probability}/100점` }, [el('div', { style: { width: `${p.probability}%` } })]),
      el('div', { class: 'pair-reason', title: reason, text: reason || '적힌 이유가 없어요.' }),
      el('details', {
        class: 'pair-more', open: ui.openPairs.has(key) ? true : null,
        onToggle: (e) => { if (e.target.open) ui.openPairs.add(key); else ui.openPairs.delete(key); },
      }, [
        el('summary', {}, [el('span', { class: 'when-closed', text: '이유 보기 ▾' }), el('span', { class: 'when-open', text: '이유 접기 ▴' })]),
        el('div', { class: 'pair-arrows', text: arrowText(p) }),
        el('ul', { class: 'pair-factors' }, p.factors.map((f) => el('li', { text: f.delta ? `${f.label} (+${f.delta})` : f.label }))),
        pairEvidence(p, a.context),
      ]),
    ]);
  };
  const glance = (title, items, empty) => [
    el('div', { class: 'section-label', text: title }),
    items.length ? el('ul', {}, items) : el('p', { class: 'muted', text: empty }),
  ];
  setChildren(card,
    cardTitle('관계 관심 점수', '교사가 먼저 살펴볼 관계를 100점 척도로 정리해요. 점수가 높은 순서로 보여 주고, 이름을 누르면 관계도에서 두 학생만 강조돼요.',
      el('span', { class: 'badge gray', text: `${a.submittedCount}명 응답 기준` }), HELP.analysis),
    analysisDataNotice(a.context),
    el('p', { class: 'muted prose', text: '관심 점수는 응답에 정해진 가중치를 더한 참고값이며 실제 갈등 발생 확률이나 진단이 아니에요. 제출률도 분석 정확도를 뜻하지 않아요. 원래 응답을 읽고 교사가 확인해 주세요.' }),
    el('div', { class: 'grid-2 analysis-grid' }, [
      el('div', {}, [
        el('div', { class: 'sub-head' }, [
          el('h3', { text: `주의가 필요한 관계 (${pairs.length})` }),
          pairs.length ? el('span', { class: 'muted', text: `높음 ${high} · 주의 ${medium} · 낮음 ${pairs.length - high - medium}` }) : null,
        ]),
        pairs.length === 0 ? el('p', { class: 'muted', text: '안 좋은 사이로 표시된 관계가 아직 없어요.' }) : null,
        ...shown.map(pairRow),
        pairs.length > 8 ? el('button', { type: 'button', class: 'btn small', text: ui.showAllPairs ? '접기' : `${pairs.length - 8}개 더 보기`, onClick: () => { ui.showAllPairs = !ui.showAllPairs; renderAnalysis(); } }) : null,
      ]),
      el('div', {}, [
        el('h3', { text: '한눈에 보기' }),
        el('div', { class: 'side-panel glance' }, [
          ...glance('좋은 사이로 많이 지목된 학생', a.mostLiked.map((s) => el('li', { text: `${s.name} · ${s.count}명` })), '아직 없어요.'),
          ...glance('안 좋은 사이로 많이 지목된 학생', a.mostDisliked.map((s) => el('li', { text: `${s.name} · ${s.count}명` })), '아직 없어요.'),
          ...glance('고립 위험 (좋은 사이로 지목받지 못함)', a.isolated.map((n) => el('li', { text: n })), a.submittedCount >= 3 ? '없어요.' : '응답이 3명 이상 모이면 계산해요.'),
        ]),
        fold('analysis-method', '계산 방식', null, [
          el('ul', { class: 'method-list' }, [
            el('li', { text: '서로 안 좋은 사이 78점 · 한쪽만 안 좋은 사이 48점 · 한쪽은 좋고 한쪽은 안 좋음 40점에서 시작 (100점 척도)' }),
            el('li', { text: '이유의 심각도(때리거나 괴롭힘, 따돌림, 험담, 싸움 등)에 따라 최대 +25' }),
            el('li', { text: '공통 친구가 많으면 +4/명 (최대 +12), 3명 이상에게 안 좋게 지목된 학생 +6, 고립 위험 학생 +5' }),
            el('li', { text: '70점 이상 높음 · 40점 이상 주의 · 그 미만 낮음: 교사 확인 우선순위예요.' }),
          ]),
        ]),
      ]),
    ]),
  );
}

// ---------- AI 관계·역할 분석 ----------
async function runAiAnalysis() {
  if (ui.aiRunning) return;
  ui.aiRunning = true;
  renderAiPanel();
  const progress = startAiProgress({ kind: 'analysis', label: 'AI가 학급 관계를 분석하고 있어요', fallbackMs: 75000 });
  try {
    const next = await api(`${base}/ai/analyze`, { method: 'POST', body: { roundId: state.round.id } });
    ui.aiRunning = false;
    progress.done({ ok: true });
    if (next && next.room && ui.roundId !== next.round.id) {
      // 기다리는 동안 다른 회차로 옮겨 갔으면 보고 있는 회차를 그대로 두고 조용히 새로 받습니다
      toast(`${next.round.name} 분석을 마쳤어요.`);
      renderAiPanel();
      load({ silent: true });
      return;
    }
    if (next && next.room) applyUpdate(next);
    toast('AI 분석을 마쳤어요.');
  } catch (err) {
    ui.aiRunning = false;
    progress.done({ ok: false });
    toast(err.message, 5000);
    renderAiPanel();
  }
}

function renderAiPanel() {
  const card = document.getElementById('ai-card');
  const enabled = Boolean(state.ai?.enabled);
  const a = state.aiAnalysis || null;
  const levelOf = (lv) => (LEVEL_LABEL[lv] ? lv : 'low');
  // 분석 뒤에 삭제된 학생이 섞여 있을 수 있으므로 지금 있는 학생만 남깁니다
  const exists = (id) => Boolean(state.stats[id]);
  const pairs = (a?.pairs || []).filter((p) => exists(p.a) && exists(p.b)).sort((x, y) => (RISK_ORDER[x.riskLevel] ?? 2) - (RISK_ORDER[y.riskLevel] ?? 2));
  const byId = new Map((a?.students || []).filter((s) => exists(s.id)).map((s) => [s.id, s]));
  const aiStudents = state.students.map((s) => ({ s, info: byId.get(s.id) })).filter((x) => x.info);
  for (const id of [...ui.aiOpen]) if (!exists(id)) ui.aiOpen.delete(id);
  const allOpen = aiStudents.length > 0 && aiStudents.every((x) => ui.aiOpen.has(x.s.id));

  const controls = enabled
    ? el('div', { class: 'ai-controls' }, [
      el('button', { type: 'button', class: 'btn primary', id: 'ai-run-btn', disabled: ui.aiRunning ? true : null, text: a ? '다시 분석' : 'AI 분석 실행', onClick: runAiAnalysis }),
      ui.aiRunning ? el('span', { class: 'ai-running', role: 'status', id: 'ai-running' }, [el('span', { class: 'spin', 'aria-hidden': 'true' }), 'AI가 읽는 중이에요… 30초~1분 정도 걸려요']) : null,
      el('span', { class: 'muted ai-privacy', text: '🔒 학생 이름은 S1, S2 같은 가명으로 바꿔서 보내고, 결과만 저장해요.' }),
    ])
    : el('div', { class: 'alert info prose', id: 'ai-disabled', style: { marginBottom: a ? '12px' : 0 } }, [
      el('div', { class: 'alert-title', text: 'AI 분석은 아직 꺼져 있어요.' }),
      el('div', { text: '서버 환경 변수 ANTHROPIC_API_KEY 를 설정하면 학생들의 관계·성향·지원서를 함께 읽고, 살펴볼 관계와 어울리는 역할을 풀어서 설명해 줘요. 그 전까지는 위의 규칙 기반 관심 점수를 사용해요.' }),
      el('div', { style: { marginTop: '4px', fontSize: '14px' }, text: '설정 방법은 README 참고' }),
    ]);

  const pairEl = (p) => {
    const lv = levelOf(p.riskLevel);
    return el('div', { class: `ai-pair ${lv}` }, [
      el('div', { class: 'ai-pair-head' }, [
        el('a', { href: '#', class: 'names', text: `${nameOf(p.a)} ↔ ${nameOf(p.b)}`, onClick: (e) => { e.preventDefault(); setHighlight([p.a, p.b], p.a); scrollToGraph(); } }),
        el('span', { class: `badge ${lv}`, text: LEVEL_LABEL[lv] }),
        TREND_LABEL[p.trend] ? el('span', { class: 'badge gray ai-trend', title: '지난 회차와 견준 흐름', text: TREND_LABEL[p.trend] }) : null,
        p.conflictType ? el('span', { class: 'conflict-type', text: p.conflictType }) : null,
      ]),
      p.analysis ? el('p', { class: 'ai-text', text: p.analysis }) : el('p', { class: 'ai-text muted', text: '설명이 비어 있어요.' }),
      p.advice ? el('div', { class: 'ai-advice' }, [el('div', { class: 'ai-advice-label', text: '💡 이렇게 해 보세요' }), el('div', { text: p.advice })]) : null,
      el('details', {}, [el('summary', { text: '입력 근거와 현재 응답 확인' }), pairEvidence(p, a.context, { ai: true })]),
    ]);
  };

  const studentEl = ({ s, info }) => {
    const fit = info.roleFit || [];
    const empty = !info.summary && !info.strengths && !info.watch && !fit.length;
    return el('details', {
      class: 'ai-student', open: ui.aiOpen.has(s.id) ? true : null,
      onToggle: (e) => { if (e.target.open) ui.aiOpen.add(s.id); else ui.aiOpen.delete(s.id); },
    }, [
      el('summary', {}, [
        el('b', { text: s.name }),
        fit.length ? el('span', { class: 'muted', text: `추천 역할: ${fit.slice(0, 2).map((f) => roleNameOf(f.roleId)).join(', ')}` }) : null,
      ]),
      el('div', { class: 'ai-student-body' }, [
        info.summary ? el('p', { text: info.summary }) : null,
        info.strengths ? el('div', { class: 'ai-line' }, [el('b', { text: '💪 강점: ' }), info.strengths]) : null,
        info.watch ? el('div', { class: 'ai-line' }, [el('b', { text: '👀 살펴볼 점: ' }), info.watch]) : null,
        info.trend ? el('div', { class: 'ai-line' }, [el('b', { text: '📅 지난 회차와 견주면: ' }), info.trend]) : null,
        fit.length ? el('div', { class: 'chips role-chips' }, fit.map((f) => el('span', { class: 'role-chip', title: f.reason || '' }, [
          el('b', { text: roleNameOf(f.roleId) }),
          f.reason ? el('span', { class: 'reason', text: ` — ${f.reason}` }) : null,
        ]))) : null,
        empty ? el('p', { class: 'muted', text: '이 학생에 대한 내용이 비어 있어요.' }) : null,
        el('a', { href: '#', class: 'muted', style: { fontSize: '13.5px' }, text: '관계도에서 보기', onClick: (e) => { e.preventDefault(); setHighlight([s.id], s.id); scrollToGraph(); } }),
      ]),
    ]);
  };

  const results = a ? [
    analysisDataNotice(a.context, { ai: true }),
    el('div', { class: 'ai-meta muted', id: 'ai-meta' }, [
      `분석 ${fmtDate(a.createdAt)}${a.model ? ` · 모델 ${a.model}` : ''} · ${state.round.name} 회차`,
      a.historyRounds?.length
        ? ` · 지난 회차 ${a.historyRounds.length}개 함께 읽음 (${a.historyRounds.map((r) => r.name).join(', ')})`
        : (state.rounds.length > 1 && !a.historyRounds ? ' · 지난 회차 없이 분석한 결과예요. "다시 분석"하면 지난 회차 흐름도 함께 읽어요.' : ''),
      a.truncated ? el('span', { class: 'ai-truncated', id: 'ai-truncated', text: ' · ⚠️ 자료가 길어 AI에 보낸 내용 일부가 생략됐어요.' }) : null,
    ]),
    el('div', { class: 'ai-summary' }, [
      el('div', { class: 'ai-summary-label', text: '학급 전체 요약' }),
      el('p', { text: a.summary || '요약이 비어 있어요.' }),
    ]),
    el('div', { class: 'grid-2' }, [
      el('div', {}, [
        el('h3', { text: `주의가 필요한 관계 (${pairs.length})` }),
        pairs.length ? el('div', { id: 'ai-pairs' }, pairs.map(pairEl)) : el('p', { class: 'muted', text: 'AI가 특별히 주의할 관계를 찾지 못했어요.' }),
      ]),
      el('div', {}, [
        el('div', { class: 'sub-head' }, [
          el('h3', { text: `학생별 분석 (${aiStudents.length})` }),
          aiStudents.length ? el('button', {
            type: 'button', class: 'btn small', id: 'ai-toggle-all', text: allOpen ? '모두 접기' : '모두 펼치기',
            onClick: () => { ui.aiOpen = allOpen ? new Set() : new Set(aiStudents.map((x) => x.s.id)); renderAiPanel(); },
          }) : null,
        ]),
        aiStudents.length ? el('div', { id: 'ai-students' }, aiStudents.map(studentEl)) : el('p', { class: 'muted', text: '학생별 내용이 없어요.' }),
      ]),
    ]),
    el('p', { class: 'muted', style: { marginTop: '12px', marginBottom: 0 }, text: 'AI 분석은 참고용이에요. 학생을 판단하는 근거가 아니라 먼저 살펴볼 관계와 어울리는 역할을 찾는 도구로 써 주세요. 학생이 답을 고치면 "다시 분석"으로 새로 받을 수 있어요.' }),
  ] : [
    enabled ? el('p', { class: 'muted', style: { marginBottom: 0 }, text: '아직 분석 결과가 없어요. "AI 분석 실행"을 누르면 이번 회차의 관계도, 성향 설문, 1인 1역 지원서, 돌아보기, 교사 메모와 지난 회차들(지난 달들)의 흐름을 함께 읽고 학급 요약·주의할 관계(새로 생김·계속됨·나아지는 중·사라짐)·학생별 역할 추천을 만들어요.' }) : null,
  ];

  setChildren(card,
    cardTitle('🤖 AI 관계·역할 분석', '관계도·성향 설문·1인 1역 지원서·교사 메모를 함께 읽고 학급 요약, 주의할 관계, 학생별 어울리는 역할을 풀어서 설명해요.',
      el('span', { class: 'muted', text: enabled ? (a ? `마지막 분석 ${fmtDate(a.createdAt)}` : '아직 분석 전') : '꺼져 있음' }), HELP.ai),
    controls,
    ...results,
  );
}

// ---------- 회차별 변화 분석 ----------
function renderHistory() {
  const card = document.getElementById('history-card');
  const h = state.history;
  const short = (name) => name.replace(/^\d{4}년 /, '');
  if (!h || h.trend.length < 2) {
    setChildren(card,
      cardTitle('회차별 변화 분석', '회차가 2개 이상 되면 달마다 관계가 어떻게 변했는지 여기에서 비교할 수 있어요.'),
      el('p', { class: 'muted', text: '다음 달 조사는 위의 "새 회차 시작"으로 시작하세요. 회차가 쌓이면 학급 추세, 새로 생긴·계속되는·해소된 갈등, 학생별 변화가 나타나요.' }),
    );
    return;
  }
  const c = h.changes;
  const arrow = (d) => (d > 0 ? `▲${d}` : d < 0 ? `▼${-d}` : '－');
  const trendTable = el('div', { class: 'table-wrap' }, [el('table', { class: 'table' }, [
    el('thead', {}, [el('tr', {}, ['회차', '제출', '좋은 사이', '안 좋은 사이', '서로 안 좋은 쌍', '관심 점수 높음 쌍', '고립 위험', '우리 반 점수'].map((t) => el('th', { text: t })))]),
    el('tbody', {}, h.trend.map((t, i) => {
      const prev = h.trend[i - 1];
      const cell = (v, key) => el('td', { class: 'num' }, [String(v), prev ? el('span', { class: 'muted delta', text: arrow(v - prev[key]) }) : null]);
      return el('tr', { class: t.id === state.round.id ? 'current' : null }, [
        el('td', {}, [el('a', { href: '#', text: t.name, style: { fontWeight: 600 }, onClick: (e) => { e.preventDefault(); ui.roundId = t.id; load(); } }), t.open ? el('span', { class: 'badge green', style: { marginLeft: '6px' }, text: '진행 중' }) : null]),
        el('td', { class: 'num', text: `${t.submitted}/${t.total}` }),
        cell(t.good, 'good'), cell(t.bad, 'bad'), cell(t.mutualBad, 'mutualBad'), cell(t.highRisk, 'highRisk'), cell(t.isolated, 'isolated'),
        el('td', { class: 'num', title: '돌아보기 "우리 반은 몇 점이야?"(1~5) 평균' }, t.scoreAvg == null ? [el('span', { class: 'muted', text: '–' })] : [`${t.scoreAvg}/5`, el('span', { class: 'muted delta', text: ` (${t.scoreCount}명)` })]),
      ]);
    })),
  ])]);

  const pairList = (items, empty) => items.length
    ? el('ul', { class: 'change-list' }, items.map((p) => el('li', {}, [
      el('a', { href: '#', text: `${p.aName} ↔ ${p.bName}`, onClick: (e) => { e.preventDefault(); setHighlight([p.a, p.b], p.a); scrollToGraph(); } }),
      p.probability != null ? el('span', { class: `badge ${p.probability >= 70 ? 'high' : p.probability >= 40 ? 'medium' : 'low'}`, style: { marginLeft: '6px' }, text: `${p.probability}/100점` }) : null,
      p.reason ? el('div', { class: 'muted', text: p.reason }) : null,
    ])))
    : el('p', { class: 'muted', style: { margin: '4px 0 12px' }, text: empty });

  const studentRows = h.students.map((s) => el('tr', {}, [
    el('td', {}, [el('a', { href: '#', text: s.name, style: { fontWeight: 600 }, onClick: (e) => { e.preventDefault(); setHighlight([s.id], s.id); } })]),
    ...s.rounds.map((r) => el('td', { class: 'num' }, [
      r.submitted ? `${r.inGood} / ${r.inBad}` : el('span', { class: 'muted', text: `${r.inGood} / ${r.inBad} (미제출)` }),
      r.flags.includes('isolated') ? el('span', { class: 'badge high', style: { marginLeft: '4px' }, text: '고립' }) : null,
    ])),
  ]));
  const shownRows = ui.showAllHistory ? studentRows : studentRows.slice(0, 12);

  setChildren(card,
    cardTitle('회차별 변화 분석', `${c.prevName} → ${c.lastName} 비교예요. 핵심 숫자는 바로 보이고, 자세한 표와 목록은 펼쳐서 볼 수 있어요.`),
    el('div', { class: 'stat-row headline-stats' }, [
      stat('새로 생긴 갈등', `${c.newConflicts.length}쌍`, '지난 회차에는 없던 안 좋은 사이'),
      stat('계속되는 갈등', `${c.persistent.length}쌍`, '두 회차 모두 있는 안 좋은 사이'),
      stat('해소된 갈등', `${c.resolved.length}쌍`, '이번 회차에 사라진 안 좋은 사이'),
      stat('관계 판단 보류', `${(c.pending || []).length}쌍`, '비교에 필요한 응답이 부족한 관계'),
      stat('관심이 필요한 학생', `${c.worsened.length}명`, '받은 ⚡가 늘거나 ❤️가 줄어든 학생'),
      stat('좋아진 학생', `${c.improved.length}명`, '받은 ❤️가 늘거나 ⚡가 줄어든 학생'),
      stat('학생 변화 판단 보류', `${(c.studentPending || []).length}명`, '응답자가 달라 직접 비교할 수 없는 학생'),
    ]),
    fold('history-trend', '학급 추세 표', `${h.trend.length}개 회차`, [trendTable]),
    fold('history-changes', '갈등·학생 변화 목록', `새로 생김 ${c.newConflicts.length} · 계속 ${c.persistent.length} · 해소 ${c.resolved.length}`, [
      el('div', { class: 'grid-2' }, [
        el('div', {}, [
          el('h3', { text: `새로 생긴 갈등 (${c.newConflicts.length})` }),
          pairList(c.newConflicts, '없어요.'),
          el('h3', { text: `계속되는 갈등 (${c.persistent.length})` }),
          pairList(c.persistent, '없어요.'),
          el('h3', { text: `해소된 갈등 (${c.resolved.length})` }),
          pairList(c.resolved, '없어요.'),
          el('h3', { text: `관계 판단 보류 (${(c.pending || []).length})` }),
          pairList(c.pending || [], '없어요.'),
        ]),
        el('div', {}, [
          el('h3', { text: '관심이 필요한 학생' }),
          c.worsened.length ? el('ul', { class: 'change-list' }, c.worsened.slice(0, 8).map((s) => el('li', {}, [
            el('a', { href: '#', text: s.name, onClick: (e) => { e.preventDefault(); setHighlight([s.id], s.id); } }),
            el('span', { class: 'muted', text: ` · 받은 ⚡ ${arrow(s.inBadDelta)} · 받은 ❤️ ${arrow(s.inGoodDelta)}${s.newlyIsolated ? ' · 새로 고립 위험' : ''}` }),
          ]))) : el('p', { class: 'muted', text: '나빠진 학생이 없어요.' }),
          el('h3', { text: '좋아진 학생' }),
          c.improved.length ? el('ul', { class: 'change-list' }, c.improved.slice(0, 8).map((s) => el('li', {}, [
            el('a', { href: '#', text: s.name, onClick: (e) => { e.preventDefault(); setHighlight([s.id], s.id); } }),
            el('span', { class: 'muted', text: ` · 받은 ❤️ ${arrow(s.inGoodDelta)} · 받은 ⚡ ${arrow(s.inBadDelta)}${s.recovered ? ' · 고립 위험 벗어남' : ''}` }),
          ]))) : el('p', { class: 'muted', text: '아직 없어요.' }),
          el('h3', { text: `학생 변화 판단 보류 (${(c.studentPending || []).length})` }),
          (c.studentPending || []).length ? el('ul', { class: 'change-list' }, c.studentPending.map((s) => el('li', {}, [
            el('a', { href: '#', text: s.name, onClick: (e) => { e.preventDefault(); setHighlight([s.id], s.id); scrollToGraph(); } }),
            el('div', { class: 'muted', text: s.reason }),
          ]))) : el('p', { class: 'muted', text: '없어요.' }),
        ]),
      ]),
      el('p', { class: 'muted prose', style: { marginTop: '12px', marginBottom: 0 }, text: '갈등 해소는 이전에 안 좋은 사이로 표시했던 학생들이 이번에 모두 응답했을 때만 표시해요. 신규 여부를 비교할 이전 응답이 없거나, 학생별 변화의 응답자가 달라지면 판단을 보류해요. 표의 원래 지목 수는 제출 인원과 함께 읽어 주세요.' }),
    ]),
    fold('history-students', '학생별 받은 ❤️ / ⚡ 표', `${h.students.length}명 · ${h.trend.length}개 회차`, [
      el('div', { class: 'table-wrap' }, [el('table', { class: 'table' }, [
        el('thead', {}, [el('tr', {}, [el('th', { text: '이름' }), ...h.trend.map((t) => el('th', { text: short(t.name) }))])]),
        el('tbody', {}, shownRows),
      ])]),
      studentRows.length > 12 ? el('button', { type: 'button', class: 'btn small', style: { marginTop: '10px' }, text: ui.showAllHistory ? '접기' : `${studentRows.length - 12}명 더 보기`, onClick: () => { ui.showAllHistory = !ui.showAllHistory; renderHistory(); } }) : null,
    ]),
  );
}

// ---------- 학생 목록 ----------
/** "이름 - 링크" 를 한 줄씩 복사해요 (글 + HTML 목록). 클래스룸·메신저에 붙여 넣기용. */
function copyStudentLinks(list, label = '') {
  if (!list.length) return toast('복사할 학생이 없어요.');
  const text = list.map((s) => `${s.name} - ${s.url}`).join('\n');
  const escapeHtml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const html = `<meta charset="utf-8">${list.map((s) => `<p>${escapeHtml(s.name)} - <a href="${escapeHtml(s.url)}">${escapeHtml(s.url)}</a></p>`).join('')}`;
  copyRich({ text, html, message: `${label ? `${label} ` : ''}학생 ${list.length}명의 "이름 - 링크"를 복사했어요. 학생별로 따로 보내 주세요.` });
}

// 학생별 성향 설문 · 지원서 제출 표시 (지원서는 역할 목록이 있을 때만)
/** 학생이 "나는 이런 편이에요"에서 고른 몸 특징 (예: ['👓 눈 나쁨', '❄️ 추위 잘 탐']) */
function bodyLabelsOf(sid) {
  const body = state.students.find((s) => s.id === sid)?.body || {};
  const out = [];
  for (const t of state.bodyTraits || []) {
    const opt = t.options.find((o) => o.id === body[t.id]);
    if (opt?.short) out.push(`${opt.icon ? `${opt.icon} ` : ''}${opt.short}`);
  }
  return out;
}

function statusIcons(sid) {
  const profile = state.profiles?.[sid] || null;
  const application = state.applications?.[sid] || null;
  const firstChoice = application?.choices?.[0]?.roleId;
  const bodyLabels = bodyLabelsOf(sid);
  const icons = [
    el('span', {
      class: `status-icon ${profile ? 'done' : 'todo'}`, 'data-kind': 'profile',
      title: profile ? `성향 설문 제출 · ${fmtDate(profile.updatedAt)}` : '성향 설문을 아직 내지 않았어요',
      text: profile ? '성향 ✓' : '성향 –',
    }),
  ];
  if ((state.roles || []).length) {
    icons.push(el('span', {
      class: `status-icon ${application ? 'done' : 'todo'}`, 'data-kind': 'application',
      title: application ? `1인 1역 지원서 제출 · ${fmtDate(application.updatedAt)}${firstChoice ? ` · 1지망 ${roleNameOf(firstChoice)}` : ''}` : '1인 1역 지원서를 아직 내지 않았어요',
      text: application ? '지원서 ✓' : '지원서 –',
    }));
  }
  if (bodyLabels.length) icons.push(el('span', { class: 'status-icon body', 'data-kind': 'body', title: `학생이 고른 몸 특징: ${bodyLabels.join(', ')} (자리 배정에 참고)`, text: bodyLabels.map((t) => t.split(' ')[0]).filter((t) => /\p{Extended_Pictographic}/u.test(t)).join('') || '특징' }));
  return el('div', { class: 'status-icons' }, icons);
}

function renderStudents() {
  const card = document.getElementById('students-card');
  const { students, stats, room } = state;
  const searchHadFocus = document.activeElement?.id === 'student-search';   // 다시 그려도 입력이 끊기지 않게
  const num = (v) => el('td', { class: `num ${v ? '' : 'zero'}`, text: v });
  const rows = students.map((s) => {
    const st = stats[s.id];
    const open = ui.openRows.has(s.id);
    return el('tr', { dataset: { student: s.id }, class: ui.panelStudent === s.id ? 'selected' : null }, [
      el('td', {}, [el('a', { href: '#', class: 'student-name', text: s.name, onClick: (e) => { e.preventDefault(); setHighlight([s.id], s.id); scrollToGraph(); } })]),
      el('td', {}, [el('span', { class: `badge ${s.submitted ? 'green' : 'gray'}`, text: s.submitted ? '제출' : '미제출' }), s.submitted ? el('div', { class: 'submitted-at', text: fmtDate(s.submittedAt) }) : null]),
      el('td', {}, [statusIcons(s.id)]),
      num(st.inGood.length), num(st.inBad.length), num(st.outGood.length), num(st.outBad.length),
      el('td', { class: 'manage-col' }, [el('div', { class: 'btn-row manage' }, [
        el('button', { type: 'button', class: 'btn small', text: '링크 복사', onClick: () => copyText(s.url) }),
        open ? el('button', { type: 'button', class: 'btn small', text: '이름 바꾸기', onClick: () => {
          const name = prompt('새 이름을 입력하세요.', s.name);
          if (name === null || !name.trim() || name.trim() === s.name) return;
          action(api(`${base}/students/${encodeURIComponent(s.id)}`, { method: 'PATCH', body: { name } }), '이름을 바꿨어요.');
        } }) : null,
        open ? el('button', { type: 'button', class: 'btn small', text: '응답 초기화', onClick: () => {
          if (!confirm(`${state.round.name} 회차에서 ${s.name} 학생이 표시한 관계를 모두 지울까요?`)) return;
          action(api(`${base}/students/${encodeURIComponent(s.id)}/reset`, { method: 'POST', body: { roundId: state.round.id } }), '응답을 초기화했어요.');
        } }) : null,
        open ? el('button', { type: 'button', class: 'btn small', text: '링크 재발급', onClick: () => {
          if (!confirm(`${s.name} 학생의 링크(QR)를 새로 만들까요? 기존 QR은 더 이상 열리지 않아요.`)) return;
          action(api(`${base}/students/${encodeURIComponent(s.id)}/rotate`, { method: 'POST' }), '새 링크를 만들었어요. QR 카드를 다시 인쇄해 주세요.');
        } }) : null,
        open ? el('button', { type: 'button', class: 'btn small danger', text: '삭제', onClick: () => {
          if (!confirm(`${s.name} 학생을 교실에서 삭제할까요? 이 학생과 관련된 관계도 함께 지워져요.`)) return;
          action(api(`${base}/students/${encodeURIComponent(s.id)}`, { method: 'DELETE' }), '학생을 삭제했어요.');
        } }) : null,
        el('button', {
          type: 'button', class: 'btn small ghost', text: open ? '접기' : '관리 ▾', 'aria-expanded': open ? 'true' : 'false',
          title: open ? '관리 버튼 접기' : '이름 바꾸기 · 응답 초기화 · 링크 재발급 · 삭제',
          onClick: () => { if (open) ui.openRows.delete(s.id); else ui.openRows.add(s.id); renderStudents(); },
        }),
      ])]),
    ]);
  });
  // 🔍 학생 찾기: 이름이나 초성을 적으면 맞는 학생만 남겨요. Enter 는 첫 번째 학생을 관계도에서 보여 줘요
  const searchInput = el('input', { type: 'search', id: 'student-search', class: 'seat-search-input', value: ui.studentSearch || '', autocomplete: 'off', spellcheck: 'false',
    placeholder: '학생 찾기 (이름 또는 초성 · 예: 하늘, ㄱㅎㄴ)', 'aria-label': '학생 찾기 (이름 또는 초성)' });
  const searchInfo = el('span', { class: 'seat-search-result muted', id: 'student-search-result', 'aria-live': 'polite' });
  const matched = () => students.filter((s) => matchName(s.name, ui.studentSearch || ''));
  const applyStudentSearch = () => {
    const query = (ui.studentSearch || '').trim();
    const ids = new Set(matched().map((s) => s.id));
    rows.forEach((tr) => { tr.hidden = Boolean(query) && !ids.has(tr.dataset.student); });
    searchInfo.textContent = !query ? '' : ids.size ? `${ids.size}명 · Enter 로 관계도에서 보기` : '찾는 학생이 없어요';
  };
  searchInput.addEventListener('input', () => { ui.studentSearch = searchInput.value; applyStudentSearch(); });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ui.studentSearch) { e.preventDefault(); ui.studentSearch = ''; searchInput.value = ''; applyStudentSearch(); }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const first = matched()[0];
    if (!first) return toast((ui.studentSearch || '').trim() ? '찾는 학생이 없어요.' : '찾을 학생 이름을 적어 주세요.');
    setHighlight([first.id], first.id);
    scrollToGraph();
  });
  applyStudentSearch();
  const addInput = el('input', { type: 'text', placeholder: '추가할 학생 이름 (쉼표로 여러 명)', maxlength: 200 });
  const minGoodInput = el('input', { type: 'number', min: 0, max: 10, value: room.minGood, style: { width: '70px' } });
  const minBadInput = el('input', { type: 'number', min: 0, max: 10, value: room.minBad, style: { width: '70px' } });
  const submitted = students.filter((s) => s.submitted).length;
  setChildren(card,
    cardTitle('학생 목록', '이름을 누르면 관계도와 상세 패널에서 그 학생을 볼 수 있어요. "받은"은 친구들이 나를 고른 수, "보낸"은 내가 고른 수예요.',
      el('div', { class: 'btn-row' }, [
        el('span', { class: 'badge gray', text: `${students.length}명 · 제출 ${submitted}명` }),
        el('button', { type: 'button', class: 'btn small', id: 'copy-all-links', text: '📋 이름 - 링크 모두 복사', title: '학생마다 "이름 - 링크" 한 줄씩 복사해요', onClick: () => copyStudentLinks(students) }),
        students.some((s) => !s.submitted) ? el('button', { type: 'button', class: 'btn small', id: 'copy-pending-links', text: '미제출 학생만 복사', onClick: () => copyStudentLinks(students.filter((s) => !s.submitted), '미제출') }) : null,
      ])),
    el('div', { class: 'alert warn links-warning', style: { marginBottom: '12px' } }, [
      el('b', { text: '링크는 학생마다 비밀이에요. ' }),
      '한 글에 모든 링크를 올리면 친구 링크도 열어 볼 수 있으니, 클래스룸에서는 ',
      el('b', { text: '학생별로 "특정 학생에게 게시"하거나 비공개 댓글' }),
      '로 한 줄씩 보내 주세요. 복사한 목록은 선생님이 나눠 보낼 때 쓰기 좋아요.',
    ]),
    el('div', { class: 'seat-search no-print', id: 'student-search-bar' }, [el('span', { class: 'seat-search-icon', 'aria-hidden': 'true', text: '🔍' }), searchInput, searchInfo]),
    el('div', { class: 'students-wrap' }, [el('table', { class: 'table students-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { rowspan: 2, text: '이름' }), el('th', { rowspan: 2, text: '제출' }), el('th', { rowspan: 2, text: '성향 · 지원서' }),
          el('th', { colspan: 2, class: 'group', text: '받은 표시 · 나를 고른 친구 수' }),
          el('th', { colspan: 2, class: 'group', text: '보낸 표시 · 내가 고른 친구 수' }),
          el('th', { rowspan: 2, text: '관리' }),
        ]),
        el('tr', {}, [el('th', { class: 'num', text: '받은 ❤️' }), el('th', { class: 'num', text: '받은 ⚡' }), el('th', { class: 'num', text: '보낸 ❤️' }), el('th', { class: 'num', text: '보낸 ⚡' })]),
      ]),
      el('tbody', {}, rows),
    ])]),
    el('div', { class: 'grid-2 students-tools' }, [
      el('div', {}, [
        el('h3', { text: '학생 추가' }),
        el('form', { class: 'inline-form', onSubmit: (e) => {
          e.preventDefault();
          if (!addInput.value.trim()) return;
          action(api(`${base}/students`, { method: 'POST', body: { name: addInput.value } }), '학생을 추가했어요. QR 카드를 인쇄해 주세요.');
        } }, [
          addInput,
          el('button', { type: 'submit', class: 'btn primary', text: '추가' }),
          el('button', { type: 'button', class: 'btn', id: 'roster-file-btn', text: '📄 명단 파일로 추가', onClick: (e) => importRosterFile(e.currentTarget) }),
        ]),
        el('p', { class: 'muted', style: { marginTop: '8px' }, text: `${FILE_HINT} 명단 파일에서 이름을 읽어 와요. 이미 있는 이름은 건너뛰고, 추가하기 전에 목록을 확인해요.` }),
      ]),
      el('div', {}, [
        el('h3', {}, ['꼭 표시해야 하는 인원', helpTip(HELP.minCount)]),
        el('form', { class: 'min-form', onSubmit: (e) => {
          e.preventDefault();
          action(api(base, { method: 'PATCH', body: { minGood: Number(minGoodInput.value), minBad: Number(minBadInput.value) } }), '저장했어요.');
        } }, [
          el('label', { class: 'min-row' }, [el('span', { class: 'min-label', text: '❤️ 좋은 사이' }), minGoodInput, el('span', { text: '명 이상' })]),
          el('label', { class: 'min-row' }, [el('span', { class: 'min-label', text: '⚡ 안 좋은 사이' }), minBadInput, el('span', { text: '명 이상' })]),
          el('div', {}, [el('button', { type: 'submit', class: 'btn', text: '저장' })]),
        ]),
        el('p', { class: 'muted', style: { marginTop: '8px' }, text: '학생은 둘 다 채워야 제출할 수 있어요. 반 인원이 적으면 자동으로 줄어들어요.' }),
      ]),
    ]),
  );
  if (searchHadFocus) { searchInput.focus(); const end = searchInput.value.length; try { searchInput.setSelectionRange(end, end); } catch { /* search 칸에서 커서를 옮길 수 없는 브라우저 */ } }
}

// ---------- 메모·규칙 (자리 배정 페이지에서 적은 교사 메모) ----------
function renderMemo() {
  const card = document.getElementById('memo-card');
  const notes = state.teacherNotes || { students: {}, rules: [] };
  const memoStudents = state.students.filter((s) => notes.students?.[s.id]?.memo || notes.students?.[s.id]?.front);
  const rules = (notes.rules || []).filter((r) => state.stats[r.a] && state.stats[r.b]);
  const nameLink = (id) => el('a', { href: '#', class: 'memo-name', text: nameOf(id), onClick: (e) => { e.preventDefault(); setHighlight([id], id); scrollToGraph(); } });
  setChildren(card,
    cardTitle('메모·규칙', '자리 배정 페이지에서 적어 둔 교사 메모와 자리 규칙이에요. 학생 상세 패널, 자리 배정, AI 분석에 함께 쓰여요. 고치려면 자리 배정 페이지로 가세요.',
      el('a', { class: 'btn small', href: seatsPageUrl(), text: '자리 배정 페이지에서 수정' })),
    !memoStudents.length && !rules.length
      ? el('p', { class: 'muted', text: '아직 적어 둔 메모나 규칙이 없어요. 자리 배정 페이지에서 학생별 메모(앞자리 필요, 특이 사항)와 자리 규칙(떨어뜨리기 · 가까이 앉히기)을 적을 수 있어요.' })
      : el('div', { class: 'grid-2' }, [
        el('div', {}, [
          el('h3', { text: `학생 메모 (${memoStudents.length})` }),
          memoStudents.length ? el('ul', { class: 'memo-list' }, memoStudents.map((s) => {
            const n = notes.students[s.id];
            return el('li', {}, [
              nameLink(s.id),
              n.front ? el('span', { class: 'badge blue', text: '👓 앞자리 필요' }) : null,
              n.memo ? el('span', { class: 'memo-text', text: `📝 ${n.memo}` }) : null,
            ]);
          })) : el('p', { class: 'muted', text: '없어요.' }),
        ]),
        el('div', {}, [
          el('h3', { text: `자리 규칙 (${rules.length})` }),
          rules.length ? el('ul', { class: 'memo-list' }, rules.map((r) => el('li', {}, [
            el('span', { class: `badge ${r.type === 'apart' ? 'warn' : 'green'}`, text: r.type === 'apart' ? '↔ 떨어뜨리기' : '⇢ 가까이 앉히기' }),
            el('span', { class: 'memo-pair' }, [nameLink(r.a), ' · ', nameLink(r.b)]),
            r.note ? el('span', { class: 'memo-text', text: r.note }) : null,
          ]))) : el('p', { class: 'muted', text: '없어요.' }),
        ]),
      ]),
  );
}

// ---------- 종합 보고서 파일 받기 (한글 · 워드) ----------
const reportFileName = (kind) => `종합보고서_${(state?.round?.name || '보고서').replace(/[\\/:*?"<>|]+/g, ' ').trim()}.${kind}`;

/** 보고서 파일을 받아 정해진 이름으로 저장해요 (roles.js 의 downloadExport 와 같은 방식). */
async function downloadReport(kind, btn) {
  const name = reportFileName(kind);
  if (btn) btn.disabled = true;
  toast(`${kind === 'hwpx' ? '한글' : '워드'} 파일을 만드는 중…`, 1500);
  try {
    const res = await fetch(`${base}/report.${kind}?round=${encodeURIComponent(state.round.id)}`);
    if (!res.ok) {
      let msg = `파일을 만들지 못했어요 (${res.status})`;
      try { msg = (await res.json()).error || msg; } catch { /* 본문 없음 */ }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: name, style: { display: 'none' } });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 2000);
    toast(`${name} 파일을 내려받았어요. ${kind === 'hwpx' ? '한글 2014 이상에서 열어 주세요. 열리지 않으면 워드 파일을 써 주세요.' : '워드와 한글 모두에서 열려요.'}`, 5000);
  } catch (err) {
    toast(err.message, 4500);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ---------- 데이터 관리: 내보내기 · 종합 보고서 · 보관 안내 · 교실 삭제 ----------
function renderDataCard() {
  const card = document.getElementById('danger-card');
  const { room } = state;
  const r = state.retention;
  const recent = (r?.log || []).slice().reverse();
  setChildren(card,
    cardTitle('데이터 관리', '응답을 파일로 내보내 보관하거나, 종합 보고서를 만들고, 자동 삭제 정책을 확인하고, 교실을 삭제할 수 있어요.'),
    el('div', { class: 'btn-row' }, [
      withHelp(el('a', { class: 'btn', href: `${base}/export.csv`, text: 'CSV 내보내기' }), HELP.csv),
      withHelp(el('a', { class: 'btn', href: `${base}/export.json`, text: 'JSON 내보내기 (전체 회차·분석 포함)' }), HELP.json),
    ]),
    el('div', { class: 'report-row', id: 'report-row' }, [
      el('h3', {}, ['종합 보고서', helpTip(HELP.report)]),
      el('p', { class: 'muted', text: `관계도 분석 · AI 분석 · 자리 배정 · 1인 1역 · 회차별 변화를 한 문서로 모아요. (${state.round.name} 회차)` }),
      el('div', { class: 'btn-row' }, [
        el('a', { class: 'btn primary', id: 'report-link', href: reportPageUrl(), text: '📑 보고서 보기 (인쇄·PDF)' }),
        el('button', { type: 'button', class: 'btn', id: 'report-hwpx', title: '한글 2014 이상에서 열려요', text: '📄 한글 파일', onClick: (e) => downloadReport('hwpx', e.currentTarget) }),
        el('button', { type: 'button', class: 'btn', id: 'report-docx', title: '워드·한글 모두 열려요', text: '📄 워드 파일', onClick: (e) => downloadReport('docx', e.currentTarget) }),
      ]),
    ]),
    r ? fold('retention', '🗓️ 데이터 보관 안내', `마감 뒤 ${r.months}개월이 지나면 자동 삭제`, [
      el('p', { class: 'prose', text: `조사 응답은 마감 뒤 ${r.months}개월이 지나면 자동으로 삭제돼요. 교실 전체가 ${r.months}개월 동안 사용되지 않으면 교실도 삭제돼요. 오래 보관하려면 CSV/JSON으로 내보내 두세요. 삭제 60일 전부터 위의 머리 카드와 회차 목록에 미리 알려 드려요.` }),
      el('div', { class: 'section-label', text: `최근 자동 삭제 (${recent.length})` }),
      recent.length
        ? el('ul', { class: 'muted retention-log' }, recent.slice(0, 10).map((x) => el('li', { text: `${x.name} (${fmtDay(x.deletedAt)}, 응답 ${x.submitted}명)` })))
        : el('p', { class: 'muted', text: '아직 자동으로 삭제된 회차가 없어요.' }),
    ]) : null,
    el('div', { class: 'danger-zone', id: 'rotate-zone' }, [
      el('h3', { text: '선생님 링크 재발급' }),
      el('p', { class: 'muted', text: '선생님 관리 링크가 다른 사람에게 알려졌다면 새 링크를 만드세요. 예전 링크는 바로 열리지 않게 돼요. 학생 QR 과 응답은 그대로예요.' }),
      el('button', { type: 'button', class: 'btn', id: 'rotate-admin', text: '🔑 새 선생님 링크 만들기', onClick: async () => {
        if (!confirm('선생님 관리 링크를 새로 만들까요?\n\n· 지금 링크(즐겨찾기 · 다른 기기에 저장한 것 포함)는 더 이상 열리지 않아요.\n· 새 링크로 바로 이동하니, 이동한 뒤 주소를 다시 즐겨찾기에 저장해 주세요.\n· 학생 QR 과 응답은 바뀌지 않아요.')) return;
        try {
          const next = await api(`${base}/rotate`, { method: 'POST' });
          savedRooms.remove(adminToken);
          savedRooms.add({ name: room.name, adminToken: next.adminToken, createdAt: room.createdAt });
          clearInterval(pollTimer);
          location.replace(`/t/${encodeURIComponent(next.adminToken)}`);
        } catch (err) { toast(err.message, 4000); }
      } }),
    ]),
    el('div', { class: 'danger-zone' }, [
      el('h3', { text: '교실 삭제' }),
      el('p', { class: 'muted', text: '교실과 모든 학생 응답이 완전히 삭제돼요. 필요하면 먼저 CSV/JSON으로 내보내 두세요.' }),
      el('button', { type: 'button', class: 'btn danger', text: '이 교실 삭제', onClick: async () => {
        if (!confirm('정말 이 교실을 삭제할까요? 되돌릴 수 없어요.')) return;
        if (prompt(`확인을 위해 교실 이름(${room.name})을 입력하세요.`) !== room.name) return toast('이름이 일치하지 않아요.');
        try {
          await api(base, { method: 'DELETE' });
          savedRooms.remove(adminToken);
          clearInterval(pollTimer);
          location.href = '/';
        } catch (err) { toast(err.message, 4000); }
      } }),
    ]),
  );
}

// ---------- 시작 ----------
// 자동 확인: 20초마다 "바뀐 게 있나"만 가볍게 묻고, 바뀌었을 때만 교실을 다시 불러옵니다.
// (예전에는 20초마다 교실 자료를 통째로 다시 받아서, 화면을 켜 두기만 해도 DB 전송량과 가동 시간을 계속 썼어요)
// 화면을 15분 동안 건드리지 않으면 쉬었다가, 다시 건드리거나 탭으로 돌아오면 바로 확인하고 이어 갑니다.
load();
async function pollTick() {
  const typing = document.activeElement?.matches?.('input, textarea');
  if (document.visibilityState !== 'visible' || popoverEl || typing || !state || pollBusy) return;
  if (Date.now() - lastActive > POLL_IDLE_MS) { if (!pollPaused) { pollPaused = true; renderUpdated(); } return; }
  pollBusy = true;
  try {
    const { stamp } = await api(`${base}/stamp`);
    if (stamp !== lastStamp) { lastStamp = stamp; await load({ silent: true }); }
  } catch { /* 연결이 잠깐 끊겼으면 다음 번에 다시 확인해요 */ } finally { pollBusy = false; }
}
function markActive() {
  lastActive = Date.now();
  if (!pollPaused) return;
  pollPaused = false;
  renderUpdated();
  void pollTick();   // 쉬는 동안 바뀐 것이 있으면 바로 반영
}
for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(type, markActive, { passive: true });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { markActive(); void pollTick(); } });
pollTimer = setInterval(pollTick, POLL_MS);

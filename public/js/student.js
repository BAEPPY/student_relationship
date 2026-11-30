import { api, el, svgEl, toast, TYPE_LABEL, TYPE_ICON, avatarColor, mascotSvg, monthLabelOf } from './common.js';
import { createDraftController } from './student-drafts.js';
import { finalSound } from './josa.js';

const token = decodeURIComponent(location.pathname.split('/')[2] || '');
const app = document.getElementById('app');

let data = null;            // 서버에서 받은 원본
let draft = {};             // 편집 중인 관계 { toId: { type, tags, reason } }
let dirty = false;          // 관계 지도에 제출하지 않은 변경이 있는지 (관계 표시 또는 친해진 친구)
let relationsDirty = false; // 관계 표시 자체를 바꿨는지 (임시 저장에 관계 섹션을 넣을지)
let closerDraft = { ids: new Set(), text: '', review: '', score: null };   // 🌱 돌아보기: 우리 반 점수 · 한 달은 어땠어? · 친해진 친구 (관계 지도와 함께 제출하는 선택 항목)
let closerDirty = false;    // 친해진 친구에 제출하지 않은 변경이 있는지

// ---------- 단계(①성향 → ②1인1역 지원 → ③친구 관계 지도) ----------
let step = 'profile';       // 'profile' | 'application' | 'relations'
let profileDraft = { traits: new Set(), partnerTraits: new Set(), partnerText: '', body: {} };
let profileDirty = false;
let appDraft = [];          // [{ roleId, reason, helpClass, helpSelf }] × 3 (1·2·3지망)
let appDirty = false;
let appErrors = {};         // { [지망 index]: { role?: msg, reason?: msg } }
let stepError = null;       // 저장/검증 오류 (말풍선에 표시)
let draftStore = null;
let draftStatus = null;
let submitting = false;
let refreshPromise = null;
let closeRelationEditor = null;
let closedModal = null;     // 열려 있는 마감 창 { close, focus } (선생님이 조사를 마감했을 때)
let pollTimer = null;       // 화면이 보이는 동안 마감 여부를 주기적으로 확인하는 타이머

const PARTNER_MAX = 3;      // 짝에게 바라는 점은 3개까지
const POLL_MS = 60000;      // 화면을 켜 둔 채로 있어도 1분 안에 마감 창이 뜨게 확인하는 간격
const POLL_IDLE_MS = 10 * 60 * 1000;   // 이만큼 화면을 건드리지 않으면 주기 확인을 쉬어요 (켜 둔 채 잊은 화면이 서버를 계속 부르지 않게)
let lastStamp = null;       // 마지막으로 본 교실의 변경 표시 (같으면 다시 불러오지 않아요)
let lastActive = Date.now();
const CLOSED_TITLE = '이번 달은 마감되었습니다! 🙏';
const REOPENED_TEXT = '선생님이 조사를 다시 열었어. 이어서 할 수 있어.';
const REASON_MIN = 10;      // 하고 싶은 이유 최소 글자 수
const TEXT_MAX = 600;       // 지원서 글 최대 글자 수 (서버와 동일)
const PARTNER_TEXT_MAX = 300;
const CLOSER_TEXT_MAX = 300;   // 어떻게 친해졌는지 최대 글자 수 (서버의 LIMITS.reason 과 동일)
const BAD_REASON_MIN = () => data.room.badReasonMin ?? 20;   // 안 좋은 사이 이유 최소 글자 수 (서버가 알려 줌)
const badReasonLength = (s) => [...String(s ?? '').trim()].length;   // 서버(textLength)와 같은 방식: 앞뒤 공백을 뺀 코드 포인트 수

const STEP_LABEL = { profile: '나는 이런 편이에요', application: '1인 1역 지원', relations: '친구 관계 지도' };
// 🌱 새 학기 첫 조사(반이 바뀌고 처음): 아는 친구를 고르고, 예전에 어떤 사이였는지 · 어떻게 아는 사이인지 표시해요.
// 꼭 골라야 하는 수가 없고(아는 친구가 없을 수도 있어요), 돌아보기 카드는 나오지 않아요.
const isIntro = () => data?.round?.kind === 'intro';
const stepLabel = (id) => (id === 'relations' && isIntro() ? '아는 친구 표시' : STEP_LABEL[id]);
const INTRO_LABEL = { good: '예전에 좋은 사이', know: '그냥 아는 사이', bad: '예전에 안 좋은 사이' };
const INTRO_ICON = { good: '❤️', know: '🙂', bad: '⚡' };
const TYPE_COLOR = { good: '#ff6b6b', bad: '#4a5568', know: '#f0a020' };
const typeLabel = (type) => (isIntro() ? INTRO_LABEL[type] : TYPE_LABEL[type]) || '';
const typeIcon = (type) => (isIntro() ? INTRO_ICON[type] : TYPE_ICON[type]) || '';
const howLabel = (id) => (data.knowCatalog || []).find((h) => h.id === id)?.label || id;
// 선생님의 선정 기준(data.selectionCriteria)을 어린이 말로 바꾼 것. 순서가 같을 때만 쓰고, 아니면 원문을 보여 줍니다.
const KID_CRITERIA = [
  '그 역할이 어떤 일을 하는지 잘 알고 있는지 봐. (역할과 상관없는 이유를 쓰면 안 돼!)',
  '하고 싶은 이유와 나에게 도움 되는 점을 정성껏 썼는지 봐. (1지망에 뽑힌 친구들은 보통 3줄 넘게 써!)',
  '지난 역할을 열심히 했는지 봐.',
  '한 역할에 너무 많은 친구가 몰리지 않았는지 봐. (모든 역할이 소중해. 인기 있어 보이는 역할만 고르면 곤란해!)',
];

// ---------- 자동 임시 저장 / 같은 학생·같은 회차의 이어 쓰기 ----------
function captureDraft() {
  if (!draftStore || submitting) return;
  const sections = {};
  if (relationsDirty) sections.relations = draft;
  if (closerDirty) sections.closerFriends = { ids: [...closerDraft.ids], text: closerDraft.text, review: closerDraft.review, score: closerDraft.score };
  if (profileDirty) sections.profile = { traits: [...profileDraft.traits], partnerTraits: [...profileDraft.partnerTraits], partnerText: profileDraft.partnerText, body: profileDraft.body };
  if (appDirty) sections.application = { choices: appDraft.map(({ roleId, reason, helpClass, helpSelf }) => ({ roleId, reason, helpClass, helpSelf })) };
  draftStore.update({ step, sections });
}

function draftMessage(s = draftStatus) {
  if (submitting) return '제출하는 중이야. 잠깐만 기다려 줘.';
  if (!s) return '임시 저장을 준비하고 있어.';
  if (s.conflict === 'round') return '새 조사가 시작됐어. 최신 내용을 확인해 줘. 이전 초안을 새 조사에 보내지 않았어.';
  if (s.conflict) return '다른 화면에서 저장했거나 선생님이 초기화했어. 덮어쓰지 않도록 저장을 멈췄어. 최신 내용을 확인해 줘.';
  if (s.status === 'saving') return s.localSafe ? '이 기기에 보관했어. 서버에 임시 저장 중…' : '서버에 임시 저장 중… 이 화면을 잠시 유지해 줘.';
  if (s.pending && s.localSafe) return s.error ? '이 기기에만 보관 중이야. 연결되면 다시 저장할게.' : '이 기기에 보관했어. 곧 서버에도 임시 저장할게.';
  if (s.pending) return '아직 저장하지 못했어. 이 화면을 닫지 말고 임시 저장을 다시 눌러 줘.';
  if (s.status === 'saved') return '서버에 임시 저장됐어. 같은 링크에서 이어 쓸 수 있어.';
  return '쓰는 내용은 자동으로 임시 저장돼. 다 쓴 뒤에는 꼭 제출해 줘.';
}

function updateDraftStatus(status = draftStatus) {
  draftStatus = status;
  const node = document.getElementById('draft-status');
  if (node) node.textContent = draftMessage(status);
  const button = document.getElementById('save-draft');
  if (button) button.disabled = submitting || status?.status === 'saving' || Boolean(status?.conflict);
  const refresh = document.getElementById('refresh-student');
  if (refresh) refresh.textContent = status?.conflict ? '최신 내용 확인' : '새로 확인';
  const bar = document.getElementById('draft-bar');
  if (bar) bar.classList.toggle('draft-warning', Boolean(status?.conflict || status?.error || status?.status === 'unsaved'));
}

function draftBar() {
  return el('section', { class: 'draft-bar', id: 'draft-bar', 'aria-label': '임시 저장' }, [
    el('div', { class: 'draft-info' }, [
      el('div', { id: 'draft-status', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', text: draftMessage() }),
      el('small', { text: '임시 저장은 제출이 아니야. 선생님은 제출한 내용만 볼 수 있어.' }),
    ]),
    el('div', { class: 'btn-row' }, [
      el('button', { type: 'button', class: 'btn small', id: 'save-draft', text: '임시 저장', onClick: async () => {
        captureDraft();
        await draftStore.flush();
        toast(draftMessage(), 4500);
      } }),
      el('button', { type: 'button', class: 'btn small', id: 'refresh-student', text: '새로 확인', onClick: () => refreshStudent({ explicit: true }) }),
    ]),
  ]);
}

async function sendDraft(body, { keepalive = false } = {}) {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 12000);
  try {
    const res = await fetch(`/api/student/${encodeURIComponent(token)}/draft`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive, signal: abort.signal,
    });
    const result = await res.json();
    if (!res.ok) throw Object.assign(new Error(result.error || '임시 저장하지 못했어.'), { status: res.status, code: result.code, draft: result.draft });
    return result;
  } finally { clearTimeout(timeout); }
}

function applyDraftSections(saved) {
  const sections = saved.sections || {};
  draft = JSON.parse(JSON.stringify(sections.relations ?? data.relations ?? {}));
  relationsDirty = Object.hasOwn(sections, 'relations');
  initDrafts();
  if (sections.closerFriends) {
    closerDraft = { ids: new Set(sections.closerFriends.ids || []), text: sections.closerFriends.text || '', review: sections.closerFriends.review || '', score: Number.isInteger(sections.closerFriends.score) ? sections.closerFriends.score : null };
    closerDirty = !closerUnchanged();   // 제출한 내용과 같은 초안이면 '다시 제출' 안내를 띄우지 않아요
  }
  dirty = relationsDirty || closerDirty;   // 친해진 친구도 관계 지도와 함께 제출하므로 둘 중 하나만 바뀌어도 다시 제출
  if (sections.profile) {
    const p = sections.profile;
    profileDraft = { traits: new Set(p.traits || []), partnerTraits: new Set(p.partnerTraits || []), partnerText: p.partnerText || '', body: { ...(p.body || {}) } };
    profileDirty = true;
  }
  if (sections.application) {
    const choices = sections.application.choices || [];
    appDraft = [0, 1, 2].map((i) => ({ roleId: choices[i]?.roleId || '', reason: choices[i]?.reason || '', helpClass: choices[i]?.helpClass || '', helpSelf: choices[i]?.helpSelf || '', stale: null }));
    appDirty = true;
    dropStaleChoices(appDraft);
  }
  step = stepList().includes(saved.step) ? saved.step : firstIncompleteStep();
}

function initializeStudent(next) {
  closeRelationEditor?.();
  draftStore?.dispose();
  data = next;
  let storage = null;
  try { storage = window.localStorage; } catch { /* the status explains when device recovery is unavailable */ }
  draftStore = createDraftController({ token, roundId: data.round.id, serverDraft: data.draft, storage, send: sendDraft, onStatus: updateDraftStatus });
  applyDraftSections(draftStore.getState());
}

// Pause writes while checking the current round/reset revision after sleep or reconnection.
async function refreshStudent({ explicit = false } = {}) {
  if (!draftStore || submitting || refreshPromise) return refreshPromise;
  const store = draftStore;
  store.pause();
  refreshPromise = (async () => {
    try {
      await store.settle();
      const next = await api(`/api/student/${encodeURIComponent(token)}`);
      if (store !== draftStore || submitting) return;
      if (next.round.id !== data.round.id) {
        initializeStudent(next);
        stepError = '새 조사가 시작됐어. 이전 조사에서 쓴 내용을 새 조사로 옮기지 않았어.';
        render();
        toast(stepError, 5500);
        syncClosedModal();
        return;
      }
      // 임시 저장 내용을 들여오지 못하는 상태여도 마감·다시 열림만은 화면에 반영합니다.
      if ((next.draft?.revision || 0) < store.getState().revision) { applyLockChange(next); return; }
      const previous = store.getState();
      const changed = store.reconcile(next.draft);
      if (store.getState().conflict) {
        if (!explicit || !confirm('다른 화면에서 저장했거나 선생님이 응답을 초기화했어. 지금 화면의 임시 내용을 바꾸고 최신 내용으로 불러올까?')) { applyLockChange(next); return; }
        store.adopt(next.draft);
      }
      const lockedChanged = Boolean(next.room.locked) !== Boolean(data.room.locked);
      const openerId = lockedChanged ? document.activeElement?.id || null : null;   // 다시 그리기 전에 기억해 두고, 마감 창을 닫으면 그 자리로 포커스 복원
      if (lockedChanged && !next.room.locked) stepError = null;   // 다시 열렸으면 마감 안내 말풍선은 지움
      data = next;
      // Same-revision local edits, including an open relation editor, remain untouched.
      if (changed || previous.conflict || (previous.revision !== store.getState().revision && !store.getState().pending)) {
        closeRelationEditor?.();
        applyDraftSections(store.getState());
        render();
      } else if (lockedChanged) {
        closeRelationEditor?.();
        render();
      }
      if (lockedChanged) syncClosedModal({ announce: true, openerId });
      else if (explicit) toast(data.room.locked ? '조사가 마감됐어. 쓴 내용은 임시 저장해 둘게.' : '최신 상태를 확인했어. 이어서 쓸 수 있어.');
    } catch (err) {
      if (explicit) toast(`상태를 확인하지 못했어. ${err.message}`, 4500);
    } finally {
      if (store === draftStore && !submitting) store.resume();
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

async function submitSection(section, body) {
  if (submitting) throw new Error('제출 중이야. 잠깐만 기다려 줘.');
  const store = draftStore;
  const roundId = data.round.id;
  captureDraft();
  submitting = true;
  app.inert = true;
  store.pause();
  updateDraftStatus();
  try {
    if (!await store.flush()) throw new Error('임시 저장을 완료하지 못했어. 연결과 최신 내용을 확인하고 다시 제출해 줘.');
    const next = await api(`/api/student/${encodeURIComponent(token)}/${section}`, { method: 'PUT', body: { ...body, roundId } });
    data = next;
    store.adopt(next.draft);
    applyDraftSections(store.getState());
    return next;
  } finally {
    submitting = false;
    app.inert = false;
    if (store === draftStore) store.resume();
    updateDraftStatus();
  }
}

// ---------- 한국어 조사 ----------
function josa(word, [a, b]) {
  const sound = finalSound(word);   // 숫자 · 영문자로 끝나는 이름(김민준A · 3모둠)도 읽는 소리로 골라요
  if (sound === null) return `${a}(${b})`;
  return sound === 'none' ? a : b;
}

// ---------- 유효성 ----------
function relationValid(r) {
  if (!r) return true;
  if (r.type === 'bad') return badReasonLength(r.reason) >= BAD_REASON_MIN(); // 안 좋은 사이는 무슨 일이 있었는지 직접 쓴 이유(20자 이상)가 꼭 필요
  return r.type === 'good' || (r.type === 'know' && isIntro());   // '그냥 아는 사이'는 새 학기 첫 조사에서만
}
function selectedCount() { return Object.values(draft).filter((r) => r?.type === 'good' || r?.type === 'bad' || (r?.type === 'know' && isIntro())).length; }
function countOf(type) { return Object.values(draft).filter((r) => r.type === type).length; }
function mins() { return { good: data.room.minGood ?? 0, bad: data.room.minBad ?? 0 }; }
function minsMet() { const m = mins(); return countOf('good') >= m.good && countOf('bad') >= m.bad; }
function invalidNames() {
  return Object.entries(draft).filter(([, r]) => !relationValid(r)).map(([id]) => nameOf(id));
}
function nameOf(id) { return data.classmates.find((c) => c.id === id)?.name || '?'; }
function canSubmit() { return minsMet() && invalidNames().length === 0 && !data.room.locked; }

// ---------- 단계 상태 ----------
function stepList() {
  const list = ['profile'];
  if (data.room.rolesEnabled) list.push('application');
  list.push('relations');
  return list;
}
function stepDone(id) {
  if (id === 'profile') return Boolean(data.profile);
  if (id === 'application') return Boolean(data.application) && !applicationStale();
  return Boolean(data.submittedAt);
}

// ---------- 지원서의 역할이 아직 유효한지 ----------
// 선생님이 역할 목록을 바꾸거나(없어진 역할), 지난달 기록을 올려서(지난달에 했던 역할) 더는 고를 수 없게 된 역할
function staleKind(roleId) {
  if (!roleId) return null;
  if (!(data.roles || []).some((r) => r.id === roleId)) return 'missing';
  if ((data.excludedRoleIds || []).includes(roleId)) return 'excluded';
  return null;
}
function applicationStale() {
  return (data.application?.choices || []).some((c) => staleKind(c?.roleId));
}
// 초안에서 더는 고를 수 없는 역할을 비웁니다(쓴 글은 그대로). 비운 칸이 있으면 true
function dropStaleChoices(list) {
  let changed = false;
  for (const c of list) {
    const kind = staleKind(c.roleId);
    if (kind) { c.roleId = ''; c.stale = kind; changed = true; }
  }
  return changed;
}
function staleText(kind) {
  if (data.room.locked) return kind === 'excluded' ? '지난달에 했던 역할이라 이 지망은 비게 됐어.' : '선생님이 역할 목록을 바꿔서 이 지망은 비게 됐어.';
  return kind === 'excluded' ? '지난달에 했던 역할이라 다시 골라 줘.' : '선생님이 역할 목록을 바꿨어. 다시 골라 줘.';
}
function firstIncompleteStep() {
  const list = stepList();
  return list.find((s) => !stepDone(s)) || list[list.length - 1];
}
function neighborStep(dir) {
  const list = stepList();
  return list[list.indexOf(step) + dir] || null;
}
function goTo(id) {
  step = stepList().includes(id) ? id : stepList()[0];
  stepError = null;
  captureDraft();
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function initDrafts(which = 'all') {
  if (which === 'all' || which === 'profile') {
    const p = data.profile;
    profileDraft = { traits: new Set(p?.traits || []), partnerTraits: new Set((p?.partnerTraits || []).slice(0, PARTNER_MAX)), partnerText: p?.partnerText || '', body: { ...(data.me?.body || {}) } };
    profileDirty = false;
  }
  if (which === 'all' || which === 'application') {
    const ch = data.application?.choices || [];
    appDraft = [0, 1, 2].map((i) => ({ roleId: ch[i]?.roleId || '', reason: ch[i]?.reason || '', helpClass: ch[i]?.helpClass || '', helpSelf: ch[i]?.helpSelf || '', stale: null }));
    // 더는 고를 수 없는 역할이 들어 있으면 그 칸만 비우고(쓴 글은 남김) 다시 내야 하는 상태로
    appDirty = dropStaleChoices(appDraft) && !data.room.locked;
    appErrors = {};
  }
  if (which === 'all' || which === 'relations') {
    const cf = data.closerFriends;
    closerDraft = { ids: new Set(cf?.ids || []), text: cf?.text || '', review: cf?.review || '', score: Number.isInteger(cf?.score) ? cf.score : null };
    closerDirty = false;
  }
}
async function reloadAfterRoundChange(status) {
  // 폴링·visibilitychange 로 먼저 시작된 확인은 마감 '전' 응답일 수 있으니 끝까지 기다린 뒤 지금 상태를 새로 받아 와요
  if (refreshPromise) await refreshPromise.catch(() => {});
  await refreshStudent();
  if (status === 403 && data.room.locked) {
    stepError = '선생님이 조사를 마감했어. 쓴 내용은 임시 저장돼 있고, 다시 열리면 이어서 제출할 수 있어.';
    render();
    openClosedModal();  // 제출하려다 마감을 알게 된 것도 새 사건이라 (닫아 둔 적이 있어도) 다시 띄움
  }
}
// 다시 그릴 때 키보드 포커스가 사라지지 않도록: 포커스된 요소를 data 속성으로 기억했다가 새 요소로 되돌려 줍니다.
function redrawKeepingFocus(box, redraw) {
  const active = document.activeElement;
  let selector = null;
  let fallback = null;
  if (active && box.contains(active)) {
    const parts = Object.entries(active.dataset).map(([k, v]) => `[data-${k.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}="${CSS.escape(v)}"]`);
    if (parts.length) selector = active.tagName.toLowerCase() + parts.join('');
    if (active.dataset.slot !== undefined) fallback = `select[data-slot="${CSS.escape(active.dataset.slot)}"]`; // 예: '빼기' 버튼이 사라지면 그 칸의 선택 상자로
  }
  redraw();
  if (!selector) return;
  const next = box.querySelector(selector) || (fallback ? box.querySelector(fallback) : null);
  if (next && !next.disabled) next.focus({ preventScroll: true });
}
function lockedText() {
  return `${data.round?.name || '이번'} 조사가 끝났어. 내가 표시한 내용을 확인만 할 수 있고, 선생님이 다음 조사를 시작하면 다시 표시할 수 있어.`;
}

// ---------- 화면 ----------
function render() {
  const { me, room } = data;
  app.replaceChildren();
  document.getElementById('room-name').textContent = room.name;
  document.title = `${me.name}의 친구 관계 지도 · ${data.round?.name || ''}`;
  if (!stepList().includes(step)) step = stepList()[0];

  if (data.assignedRole) app.append(roleBanner(data.assignedRole));
  app.append(draftBar());
  app.append(stepper());
  if (step === 'profile') renderProfile();
  else if (step === 'application') renderApplication();
  else renderRelations();
  updateDraftStatus();
}

// 선생님이 발표한 이번 달 내 역할 (모든 단계에서 보임)
function roleBanner(role) {
  return el('section', { class: 'role-banner', role: 'status' }, [
    el('div', { class: 'party', 'aria-hidden': 'true', text: '🎉' }),
    el('div', { class: 'role-banner-body' }, [
      el('div', { class: 'role-kicker', text: `${data.round?.name || '이번 달'} 1인 1역 발표` }),
      el('h2', { text: `🎉 이번 달 내 역할: ${role.name}` }),
      role.subtitle ? el('div', { class: 'role-sub', text: role.subtitle }) : null,
      role.description ? el('p', { text: role.description }) : null,
    ]),
  ]);
}

function stepper() {
  const list = stepList();
  return el('nav', { class: 'stepper', 'aria-label': '진행 단계' }, list.map((id, i) => {
    const done = stepDone(id);
    const active = id === step;
    return el('button', {
      type: 'button',
      class: `step-pill ${active ? 'active' : ''} ${done ? 'done' : ''}`,
      'aria-current': active ? 'step' : null,
      dataset: { step: id },
      onClick: () => { if (!active) goTo(id); },
    }, [
      el('span', { class: 'n', text: done ? '✓' : String(i + 1) }),
      el('span', { class: 'lbl', text: stepLabel(id) }),
    ]);
  }));
}

// 이전 / 다음(저장) 버튼 줄
function stepNav(onSave, saveLabel) {
  const prev = neighborStep(-1);
  const next = neighborStep(1);
  let nextBtn = null;
  if (next) {
    nextBtn = data.room.locked || !onSave
      ? el('button', { type: 'button', class: 'btn primary', text: '다음 ▶', onClick: () => goTo(next) })
      : el('button', { type: 'button', class: 'btn primary', text: saveLabel, onClick: onSave });
  }
  return el('div', { class: 'step-nav' }, [
    prev ? el('button', { type: 'button', class: 'btn', text: '◀ 이전', onClick: () => goTo(prev) }) : el('span'),
    nextBtn,
  ]);
}

// 인사 카드 (①②단계용: 마스코트 + 말풍선)
function helloCard(intro, bubble) {
  const sp = el('div', { class: `speech ${stepError ? 'oops' : ''}`, text: stepError || bubble });
  const card = el('section', { class: 'card hello-card' }, [
    el('div', { class: 'mascot', 'aria-hidden': 'true', html: mascotSvg({ size: 96 }) }),
    el('div', {}, [
      el('div', { class: 'badge blue', style: { marginBottom: '6px' }, text: `${data.round?.name || ''} 조사` }),
      el('h1', { text: `${data.me.name}, 안녕! 👋` }),
      el('p', { style: { marginBottom: '4px' }, text: intro }),
      sp,
    ]),
  ]);
  return {
    card,
    setBubble(text, kind = '') { sp.textContent = text; sp.className = `speech ${kind}`; },
    showError(msg) { stepError = msg; this.setBubble(msg, 'oops'); },
  };
}

function noticeCard(extra) {
  return el('section', { class: 'card', style: { padding: '14px 18px' } }, [
    el('div', { class: 'alert info', style: { margin: 0 } }, ['🔒 여기에 쓴 내용은 나만 볼 수 있어. 친구들은 볼 수 없고, 선생님만 확인해. 솔직하게 써 줘!']),
    data.room.locked ? el('div', { class: 'alert warn', style: { margin: '10px 0 0' }, text: lockedText() }) : null,
    extra || null,
  ]);
}

// ---------- ① 나는 이런 편이에요 ----------
function profileBubble() {
  if (data.room.locked) return '조사가 끝났어요!';
  if (profileDraft.traits.size === 0) return '나는 어떤 편인지 골라 줘!';
  if (profileDraft.partnerTraits.size === 0) return '내 짝은 어떤 친구면 좋을까?';
  if (data.profile && !profileDirty) return '저장 완료! 다음으로 가 볼까?';
  return '좋아! 저장하고 다음으로 가자';
}

function renderProfile() {
  const locked = data.room.locked;
  const pd = profileDraft;
  const traits = data.traits || [];
  const hello = helloCard('먼저 나에 대해 알려 줘. 선생님이 짝과 자리를 정할 때 참고할 거야.', profileBubble());
  app.append(hello.card);
  app.append(noticeCard(data.profile && !locked ? el('div', { class: 'alert success', style: { margin: '10px 0 0' }, text: '저장 완료! 끝나기 전까지는 언제든 바꾸고 다시 저장할 수 있어.' }) : null));

  // ① 나의 성향
  // 칩은 한 번만 만들고, 누르면 그 칩만 제자리에서 바꿉니다 (다시 그리면 키보드 포커스가 사라지므로)
  const traitCount = el('span', { class: 'badge gray', text: `${pd.traits.size}개 골랐어` });
  const traitBox = el('div', { class: 'trait-chips', role: 'group', 'aria-label': '나는 이런 편이에요' }, traits.map((t) => {
    const chip = el('button', {
      type: 'button',
      class: `trait-chip ${pd.traits.has(t.id) ? 'selected' : ''}`,
      'aria-pressed': pd.traits.has(t.id) ? 'true' : 'false',
      disabled: locked ? true : null,
      dataset: { trait: t.id },
      text: t.label,
      onClick: () => {
        const on = !pd.traits.has(t.id);
        if (on) pd.traits.add(t.id); else pd.traits.delete(t.id);
        chip.classList.toggle('selected', on);
        chip.setAttribute('aria-pressed', on ? 'true' : 'false');
        traitCount.textContent = `${pd.traits.size}개 골랐어`;
        profileDirty = true; stepError = null;
        hello.setBubble(profileBubble());
      },
    });
    return chip;
  }));
  app.append(el('section', { class: 'card' }, [
    el('div', { class: 'card-title' }, [el('h2', { text: '① 나는 이런 편이에요' }), traitCount]),
    el('p', { class: 'muted', text: '해당하는 것 모두 체크해 줘. 정답은 없어!' }),
    traitBox,
  ]));

  // ② 몸 특징 (자리 배정 참고): 항목마다 하나만 고르고, 고른 걸 다시 누르면 취소
  const bodyTraits = data.bodyTraits || [];
  const bodyRows = bodyTraits.map((t) => {
    const chips = t.options.map((o) => el('button', {
      type: 'button',
      class: `trait-chip body ${pd.body[t.id] === o.id ? 'selected' : ''}`,
      role: 'radio',
      'aria-checked': pd.body[t.id] === o.id ? 'true' : 'false',
      disabled: locked ? true : null,
      dataset: { body: t.id, option: o.id },
      text: o.label,
      onClick: () => {
        if (pd.body[t.id] === o.id) delete pd.body[t.id]; else pd.body[t.id] = o.id;
        chips.forEach((chip, i) => {
          const on = pd.body[t.id] === t.options[i].id;
          chip.classList.toggle('selected', on);
          chip.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        profileDirty = true; stepError = null;
        hello.setBubble(profileBubble());
      },
    }));
    return el('div', { class: 'body-row', role: 'radiogroup', 'aria-label': t.label }, [
      el('div', { class: 'body-label' }, [el('b', { text: t.label }), t.hint ? el('span', { class: 'muted body-hint', text: t.hint }) : null]),
      el('div', { class: 'trait-chips' }, chips),
    ]);
  });
  if (bodyRows.length) {
    app.append(el('section', { class: 'card', id: 'body-card' }, [
      el('div', { class: 'card-title' }, [el('h2', { text: '② 참고해 주세요' })]),
      el('p', { class: 'muted', text: '선생님이 자리를 정할 때 참고할게. 해당하는 게 없으면 "보통이에요"를 고르거나 비워 둬도 돼.' }),
      ...bodyRows,
    ]));
  }

  // ③ 짝에게 바라는 점 (3개까지)
  const counter = el('span', { class: 'pick-counter', id: 'partner-count' });
  const partnerChips = traits.map((t) => el('button', {
    type: 'button',
    class: 'trait-chip partner',
    dataset: { partner: t.id },
    text: t.label,
    onClick: () => {
      if (pd.partnerTraits.has(t.id)) pd.partnerTraits.delete(t.id);
      else if (pd.partnerTraits.size < PARTNER_MAX) pd.partnerTraits.add(t.id);
      profileDirty = true; stepError = null;
      syncPartner(); hello.setBubble(profileBubble());
    },
  }));
  const partnerBox = el('div', { class: 'trait-chips', role: 'group', 'aria-label': '내 짝은 이런 친구면 좋겠어요' }, partnerChips);
  // 고른 상태·카운터·(3개를 다 골랐을 때) 나머지 잠금을 제자리에서 맞춥니다
  const syncPartner = () => {
    const full = pd.partnerTraits.size >= PARTNER_MAX;
    counter.textContent = `${pd.partnerTraits.size} / ${PARTNER_MAX}`;
    counter.className = `pick-counter ${full ? 'full' : ''}`;
    partnerChips.forEach((chip, i) => {
      const on = pd.partnerTraits.has(traits[i].id);
      chip.classList.toggle('selected', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
      chip.disabled = locked || (!on && full);
    });
  };
  syncPartner();
  app.append(el('section', { class: 'card' }, [
    el('div', { class: 'card-title' }, [el('h2', { text: '③ 내 짝은 이런 친구면 좋겠어요' }), counter]),
    el('p', { class: 'muted', text: `${PARTNER_MAX}개만 골라요. ${PARTNER_MAX}개를 다 고르면 나머지는 잠깐 잠겨.` }),
    partnerBox,
  ]));

  // ④ 어떤 짝이 좋은지 글로
  const ta = el('textarea', { id: 'partner-text', maxlength: PARTNER_TEXT_MAX, placeholder: '예: 조용히 집중하는 짝이면 나도 수업에 더 집중할 수 있을 것 같아요.', disabled: locked ? true : null, style: { minHeight: '110px' } });
  ta.value = pd.partnerText;
  const cnt = el('div', { class: 'ta-counter', text: `${pd.partnerText.length} / ${PARTNER_TEXT_MAX}자` });
  const errBox = el('div', { class: 'alert error hidden', style: { margin: '8px 0 0' } });
  ta.addEventListener('input', () => {
    pd.partnerText = ta.value; profileDirty = true;
    cnt.textContent = `${ta.value.length} / ${PARTNER_TEXT_MAX}자`;
    if (stepError) { stepError = null; hello.setBubble(profileBubble()); errBox.classList.add('hidden'); }
  });
  app.append(el('section', { class: 'card' }, [
    el('h2', { text: '④ 저는 이런 짝과 앉으면 더 잘 지내고 공부도 잘할 것 같아요' }),
    el('p', { class: 'muted', text: '(단, 잘생긴/인기있는/특정인 X)' }),
    el('div', { class: 'field', style: { marginBottom: '0' } }, [
      ta,
      el('div', { class: 'help', text: '친구 이름은 적지 말고, 어떤 성격의 짝이면 좋을지 적어 줘. 이름을 적으면 저장되지 않아!' }),
      cnt,
    ]),
    errBox,
  ]));

  async function save() {
    if (pd.traits.size === 0) {
      hello.showError('나는 어떤 편인지 하나 이상 골라 줘!');
      toast('나는 어떤 편인지 하나 이상 골라 줘!');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    const nextStep = neighborStep(1) || step;
    try {
      await submitSection('profile', { traits: [...pd.traits], partnerTraits: [...pd.partnerTraits], partnerText: pd.partnerText.trim(), body: pd.body });
      toast('저장했어! 🎉');
      goTo(nextStep);
    } catch (err) {
      hello.showError(err.message);
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
      toast(err.message, 5000);
      if (err.status === 403 || err.status === 409) await reloadAfterRoundChange(err.status);
    }
  }
  app.append(stepNav(save, '저장하고 다음으로 ▶'));
}

// ---------- ② 1인 1역 지원서 ----------
function appBubble() {
  if (data.room.locked) return '조사가 끝났어요!';
  const first = appDraft[0];
  if (appDraft.some((c) => c.stale)) return '선생님이 역할 목록을 바꿨어. 비어 있는 지망을 다시 골라 줘!';
  if (!appDraft.some((c) => c.roleId)) return '하고 싶은 역할을 골라 봐!';
  if (!first.roleId) return '1지망은 꼭 골라야 해!';
  if (first.reason.trim().length < REASON_MIN) return '1지망 이유를 정성껏 써 줘!';
  if (data.application && !appDirty) return '지원서 제출 완료! 멋져요';
  return '다 됐으면 지원서를 내 줘!';
}

function validateApplicationDraft() {
  const errors = {};
  const excluded = new Set(data.excludedRoleIds || []);
  const seen = new Set();
  appDraft.forEach((c, i) => {
    const e = {};
    if (!c.roleId) {
      if (i === 0) e.role = '1지망 역할을 골라 줘!';
    } else {
      const role = data.roles.find((r) => r.id === c.roleId);
      if (!role) e.role = '없는 역할이야. 다시 골라 줘.';
      else if (excluded.has(c.roleId)) e.role = `${role.name}${josa(role.name, ['는', '은'])} 지난달에 했던 역할이라 이번 달에는 지원할 수 없어.`;
      else if (seen.has(c.roleId)) e.role = `${role.name}${josa(role.name, ['는', '은'])} 이미 골랐어. 지망마다 다른 역할을 골라 줘.`;
      seen.add(c.roleId);
      const n = (c.reason || '').trim().length;
      if (n < REASON_MIN) e.reason = `${i + 1}지망: 하고 싶은 이유를 ${REASON_MIN}자 이상 적어 줘. (지금 ${n}자)`;
    }
    if (Object.keys(e).length) errors[i] = e;
  });
  return errors;
}

function renderApplication() {
  const locked = data.room.locked;
  const roles = data.roles || [];
  const excluded = new Set(data.excludedRoleIds || []);
  const hello = helloCard('이번 달에 하고 싶은 1인 1역을 골라서 지원서를 써 줘. 1지망은 꼭, 2·3지망은 골라도 돼.', appBubble());
  app.append(hello.card);
  let appNotice = null;
  if (data.application && applicationStale()) appNotice = el('div', { class: 'alert warn', style: { margin: '10px 0 0' }, text: locked ? '내가 냈던 지원서의 역할 중에 이제는 고를 수 없는 역할이 있어.' : '내가 냈던 지원서의 역할 중에 이제는 고를 수 없는 역할이 있어. 비어 있는 지망을 다시 골라서 지원서를 다시 내 줘!' });
  else if (data.application && !locked) appNotice = el('div', { class: 'alert success', style: { margin: '10px 0 0' }, text: '지원서 제출 완료! 끝나기 전까지는 언제든 바꾸고 다시 낼 수 있어.' });
  app.append(noticeCard(appNotice));

  // 선생님은 이렇게 뽑아요 + 규칙
  const criteria = data.selectionCriteria || [];
  const excludedNames = roles.filter((r) => excluded.has(r.id)).map((r) => r.name);
  app.append(el('section', { class: 'card' }, [
    el('h2', { text: '🧑‍🏫 선생님은 이렇게 뽑아요' }),
    el('ol', { class: 'criteria' }, criteria.map((c, i) => el('li', {}, [
      el('span', { class: 'k', text: String(i + 1) }),
      el('span', { text: criteria.length === KID_CRITERIA.length ? KID_CRITERIA[i] : c }),
    ]))),
    el('div', { class: 'alert warn rule', style: { margin: '12px 0 0' } }, [
      el('b', { text: '📌 규칙: 지난달에 맡은 역할은 이번 달에 지원할 수 없어.' }),
      el('div', { style: { marginTop: '4px' } }, excludedNames.length
        ? [`${data.previousRoleMonth ? `${data.previousRoleMonth}에` : '지난달에'} 내가 맡았던 역할: `, el('b', { id: 'excluded-roles', text: excludedNames.join(', ') }), ' → 이번 달엔 다른 역할을 골라 줘!']
        : ['지난달에 맡은 역할 기록이 없어서, 이번 달에는 모든 역할에 지원할 수 있어.']),
    ]),
  ]));

  // 역할 고르기
  const pickerBox = el('div', { class: 'role-grid' });
  const slotsBox = el('div', { id: 'wish-slots' });
  const chosenIndex = (roleId) => appDraft.findIndex((c) => c.roleId === roleId);
  // 카드·지망 칸을 다시 그리되, 누르고 있던 요소로 포커스를 되돌려 줍니다
  const refresh = () => {
    redrawKeepingFocus(pickerBox, drawPicker);
    redrawKeepingFocus(slotsBox, drawSlots);
    hello.setBubble(stepError || appBubble(), stepError ? 'oops' : '');
  };

  function pickRole(roleId) {
    if (locked) return;
    if (excluded.has(roleId)) { showExcludedPopup(roles.find((r) => r.id === roleId)); return; }
    const at = chosenIndex(roleId);
    if (at >= 0) { // 다시 누르면 그 지망에서 뺌 (쓴 글은 남겨 둠)
      appDraft[at].roleId = ''; appDirty = true; delete appErrors[at]; stepError = null; refresh(); return;
    }
    const empty = appDraft.findIndex((c) => !c.roleId);
    if (empty < 0) { toast('지망은 3개까지만 고를 수 있어. 먼저 하나를 빼 줘.'); return; }
    appDraft[empty].roleId = roleId; appDraft[empty].stale = null; appDirty = true;
    if (appErrors[empty]) delete appErrors[empty].role;
    stepError = null;
    refresh();
    toast(`${empty + 1}지망: ${roles.find((r) => r.id === roleId)?.name || ''}`);
  }

  function drawPicker() {
    pickerBox.replaceChildren(...roles.map((r) => {
      const ex = excluded.has(r.id);
      const at = chosenIndex(r.id);
      const exMonth = monthLabelOf(data.previousRoleMonth, '지난달');
      // 고르는 부분은 진짜 <button>, 설명(<details>)은 버튼 밖 형제 요소로. 지난달 역할은 눌리게 두고(팝업 안내) 잠겼을 때만 비활성
      return el('div', { class: `role-card ${ex ? 'excluded' : ''} ${at >= 0 ? `chosen rank-${at + 1}` : ''}` }, [
        ex ? el('span', { class: 'ribbon', 'aria-hidden': 'true', text: `${exMonth}에 했던 역할` }) : null,
        el('button', {
          type: 'button',
          class: 'role-pick',
          disabled: locked ? true : null,
          'aria-disabled': ex ? 'true' : null,
          'aria-pressed': at >= 0 ? 'true' : 'false',
          'aria-label': ex ? `${r.name} (${exMonth}에 했던 역할이라 고를 수 없어)` : null,
          dataset: { roleId: r.id },
          onClick: () => pickRole(r.id),
        }, [
          el('span', { class: 'role-head' }, [
            el('span', { class: 'role-name', text: r.name }),
            at >= 0 ? el('span', { class: 'pick-tag', text: `${at + 1}지망` }) : null,
            el('span', { class: 'badge gray slots', text: `${r.slots}명` }),
          ]),
          r.subtitle ? el('span', { class: 'role-sub', text: r.subtitle }) : null,
        ]),
        r.description ? el('details', {}, [
          el('summary', { text: '어떤 일을 해?' }),
          el('p', { text: r.description }),
        ]) : null,
      ]);
    }));
  }

  function textField(c, i, key, { label, required = false, placeholder, hint }) {
    const error = appErrors[i]?.[key];
    const ta = el('textarea', { maxlength: TEXT_MAX, placeholder, disabled: locked ? true : null, style: { minHeight: required ? '110px' : '80px' }, dataset: { field: key, slot: String(i) } });
    ta.value = c[key] || '';
    const counter = el('div', { class: 'ta-counter' });
    const errEl = el('div', { class: `field-error ${error ? '' : 'hidden'}`, text: error || '' });
    const update = () => {
      const n = ta.value.trim().length;
      if (required) {
        counter.textContent = n < REASON_MIN ? `${n}자 · 최소 ${REASON_MIN}자 (${REASON_MIN - n}자 더!)` : `${n}자 ✓`;
        counter.className = `ta-counter ${n < REASON_MIN ? 'bad' : 'ok'}`;
      } else {
        counter.textContent = `${ta.value.length} / ${TEXT_MAX}자`;
      }
    };
    ta.addEventListener('input', () => {
      c[key] = ta.value; appDirty = true; update();
      if (required && appErrors[i]?.reason && ta.value.trim().length >= REASON_MIN) { delete appErrors[i].reason; errEl.classList.add('hidden'); }
      if (stepError) stepError = null;
      hello.setBubble(appBubble());
    });
    update();
    return el('div', { class: 'field' }, [
      el('label', {}, [label, ' ', required ? el('span', { class: 'req', text: '(꼭 써 줘)' }) : el('span', { class: 'muted', text: '(선택)' })]),
      ta,
      hint ? el('div', { class: 'hint-bubble', text: `💡 ${hint}` }) : null,
      counter,
      errEl,
    ]);
  }

  function wishSlot(c, i) {
    const errs = appErrors[i] || {};
    const role = roles.find((r) => r.id === c.roleId);
    const options = [el('option', { value: '', text: i === 0 ? '— 1지망 역할을 골라 줘 —' : `— ${i + 1}지망 역할 (골라도 돼) —` })];
    for (const r of roles) {
      const ex = excluded.has(r.id);
      if (ex && c.roleId !== r.id) continue; // 지난달 역할은 목록에서 빼되, 이미 들어 있으면 보여 주고 고칠 수 있게
      const at = chosenIndex(r.id);
      const elsewhere = at >= 0 && at !== i;
      options.push(el('option', { value: r.id, disabled: elsewhere || ex ? true : null, text: ex ? `${r.name} (지난달에 했던 역할)` : elsewhere ? `${r.name} (${at + 1}지망에 골랐어)` : r.name }));
    }
    const sel = el('select', { disabled: locked ? true : null, 'aria-label': `${i + 1}지망 역할`, dataset: { slot: String(i) } }, options);
    sel.value = c.roleId || '';
    sel.addEventListener('change', () => {
      c.roleId = sel.value; appDirty = true;
      if (c.roleId) c.stale = null;
      if (appErrors[i]) delete appErrors[i].role;
      stepError = null; refresh();
    });
    const showText = Boolean(c.roleId) || Boolean(c.reason || c.helpClass || c.helpSelf);
    return el('section', { class: `card wish-slot rank-${i + 1} ${i === 0 ? 'first' : ''} ${c.roleId ? 'filled' : ''} ${errs.role || errs.reason ? 'has-error' : ''} ${c.stale ? 'stale' : ''}`, id: `wish-${i}` }, [
      el('div', { class: 'wish-head' }, [
        el('span', { class: 'wish-num', text: `${i + 1}지망` }),
        el('span', { class: 'muted', text: i === 0 ? '꼭 골라야 해' : '골라도 되고 안 골라도 돼' }),
        el('span', { class: 'spacer' }),
        c.roleId && !locked ? el('button', { type: 'button', class: 'btn small', text: '빼기', 'aria-label': `${i + 1}지망 빼기`, dataset: { action: 'remove', slot: String(i) }, onClick: () => { c.roleId = ''; appDirty = true; delete appErrors[i]; stepError = null; refresh(); } }) : null,
      ]),
      c.stale ? el('div', { class: 'slot-notice', role: 'status', text: `⚠️ ${staleText(c.stale)}` }) : null,
      el('div', { class: 'field', style: { marginBottom: '8px' } }, [sel, errs.role ? el('div', { class: 'field-error', text: errs.role }) : null]),
      role ? el('div', { class: 'wish-role' }, [
        el('b', { text: role.name }),
        role.subtitle ? el('span', { class: 'muted', text: ` · ${role.subtitle}` }) : null,
        role.description ? el('div', { class: 'wish-desc', text: role.description }) : null,
      ]) : null,
      ...(showText ? [
        textField(c, i, 'reason', { label: '이 역할을 하고 싶은 이유', required: true, placeholder: '예: 교실이 깨끗하면 기분이 좋아져서 매일 정리하고 싶어요. 지난달에도 청소를 빠뜨리지 않고 열심히 했어요.', hint: '3줄 이상 정성껏 쓰면 뽑힐 확률이 올라가!' }),
        textField(c, i, 'helpClass', { label: '이 역할이 우리 반에 어떤 도움이 될까?', placeholder: '예: 교실이 깨끗해져서 친구들이 기분 좋게 공부할 수 있어요.' }),
        textField(c, i, 'helpSelf', { label: '이 역할이 나에게 어떤 도움이 될까?', placeholder: '예: 정리하는 습관이 생기고 책임감이 커질 것 같아요.' }),
      ] : [el('p', { class: 'muted', style: { margin: '6px 0 0' }, text: '위에서 역할 카드를 누르거나, 여기서 역할을 골라 줘.' })]),
    ]);
  }

  function drawSlots() { slotsBox.replaceChildren(...appDraft.map((c, i) => wishSlot(c, i))); }

  drawPicker();
  drawSlots();
  app.append(el('section', { class: 'card' }, [
    el('div', { class: 'card-title' }, [el('h2', { text: '🧹 어떤 역할이 있을까?' }), el('span', { class: 'muted', text: `${roles.length}개 역할` })]),
    el('p', { class: 'muted' }, ['카드를 누르면 ', el('span', { class: 'rank-dot rank-1', text: '1지망' }), ' → ', el('span', { class: 'rank-dot rank-2', text: '2지망' }), ' → ', el('span', { class: 'rank-dot rank-3', text: '3지망' }), ' 순서로 들어가. 다시 누르면 빠져. "어떤 일을 해?"를 눌러 역할 설명을 꼭 읽어 봐!']),
    pickerBox,
  ]));
  app.append(el('h2', { class: 'wish-title', text: '✍️ 내 지원서' }));
  app.append(slotsBox);

  async function save() {
    appErrors = validateApplicationDraft();
    const firstIdx = Object.keys(appErrors).map(Number).sort((a, b) => a - b)[0];
    if (firstIdx !== undefined) {
      const e = appErrors[firstIdx];
      const msg = e.role || e.reason;
      hello.showError(msg);
      refresh();
      toast(msg, 4000);
      document.getElementById(`wish-${firstIdx}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const choices = appDraft.filter((c) => c.roleId).map((c) => ({ roleId: c.roleId, reason: c.reason.trim(), helpClass: c.helpClass.trim(), helpSelf: c.helpSelf.trim() }));
    const nextStep = neighborStep(1) || step;
    try {
      await submitSection('application', { choices });
      toast('지원서를 냈어! 🎉');
      goTo(nextStep);
    } catch (err) {
      hello.showError(err.message);
      toast(err.message, 5000);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (err.status === 403 || err.status === 409) await reloadAfterRoundChange(err.status);
    }
  }
  app.append(stepNav(save, '지원서 내고 다음으로 ▶'));
}

// ---------- ③ 친구 관계 지도 ----------
function renderRelations() {
  if (isIntro()) return renderIntroRelations();
  const { me, room, classmates } = data;

  const m0 = mins();
  const g0 = Math.min(countOf('good'), m0.good);
  const b0 = Math.min(countOf('bad'), m0.bad);
  const need0 = m0.good + m0.bad;
  const pct0 = need0 ? (g0 + b0) / need0 : 1;
  const bubble = relationsBubble();
  const ring = el('div', { class: 'ring' }, [
    svgEl('svg', { viewBox: '0 0 112 112' }),
    el('div', { class: 'ring-text' }, [el('b', { text: `${g0 + b0}` }), el('span', { text: `/ ${need0}명` })]),
  ]);
  const rsvg = ring.querySelector('svg');
  rsvg.append(svgEl('circle', { cx: 56, cy: 56, r: 48, fill: 'none', stroke: '#f1ebe3', 'stroke-width': 12 }));
  rsvg.append(svgEl('circle', { cx: 56, cy: 56, r: 48, fill: 'none', stroke: pct0 >= 1 ? '#8bc34a' : '#ffd54f', 'stroke-width': 12, 'stroke-linecap': 'round', 'stroke-dasharray': `${(2 * Math.PI * 48 * pct0).toFixed(1)} ${(2 * Math.PI * 48).toFixed(1)}` }));
  const intro = el('section', { class: 'card hello-card' }, [
    ring,
    el('div', {}, [
      el('div', { class: 'badge blue', style: { marginBottom: '6px' }, text: `${data.round?.name || ''} 조사` }),
      el('h1', { text: `${me.name}, 안녕! 👋` }),
      el('p', { style: { marginBottom: '4px' } }, ['친구들과 나의 관계를 표시해 줘. ', el('b', { text: `❤️ 좋은 사이 ${m0.good}명` }), '과 ', el('b', { text: `⚡ 안 좋은 사이 ${m0.bad}명` }), ' 이상 꼭 골라야 해!']),
      el('div', { class: `speech ${pct0 >= 1 && !invalidNames().length ? 'done' : ''}`, id: 'relations-bubble', text: bubble }),
    ]),
  ]);
  app.append(intro);
  app.append(el('section', { class: 'card', style: { padding: '14px 18px' } }, [
    el('div', { class: 'alert info', style: { margin: 0 } }, ['🔒 이 페이지는 나만 볼 수 있어. 친구들은 내가 표시한 걸 볼 수 없고, 선생님만 확인해. 솔직하게 표시해 줘!']),
    room.locked ? el('div', { class: 'alert warn', style: { margin: '10px 0 0' }, text: lockedText() }) : null,
    data.submittedAt && !room.locked ? el('div', { class: 'alert success', style: { margin: '10px 0 0' }, text: '제출 완료! 끝나기 전까지는 언제든 바꾸고 다시 제출할 수 있어.' }) : null,
  ]));
  app.append(closerCard());

  // 진행 상황
  const m = mins();
  const gc = countOf('good');
  const bc = countOf('bad');
  const done = minsMet();
  const progress = el('section', { class: 'card' }, [
    el('div', { class: 'card-title' }, [
      el('h2', { text: '🗺️ 내 관계 지도' }),
      el('div', { class: 'btn-row', style: { gap: '6px' } }, [
        el('span', { class: `badge ${gc >= m.good ? 'green' : 'warn'}`, text: `❤️ ${gc} / ${m.good}명` }),
        el('span', { class: `badge ${bc >= m.bad ? 'green' : 'warn'}`, text: `⚡ ${bc} / ${m.bad}명` }),
      ]),
    ]),
    el('div', { class: 'progress' }, [el('div', { class: done ? 'done' : '', style: { width: `${Math.round(pct0 * 100)}%` } })]),
    el('div', { class: 'student-map', id: 'map', style: { marginTop: '10px' } }),
    el('div', { class: 'legend', style: { marginTop: '6px' } }, [
      el('span', {}, [el('span', { class: 'sw', style: { background: 'var(--kid-coral)', borderRadius: '50%', width: '16px', height: '16px', border: '2px solid #fff' } }), '나']),
      el('span', {}, [el('span', { class: 'sw', style: { background: '#fff', border: '2px solid #e8dfd3', borderRadius: '8px' } }), '친구']),
      el('span', {}, [el('span', { class: 'line', style: { background: 'var(--kid-coral)' } }), '❤️ 좋은 사이']),
      el('span', {}, [el('span', { class: 'line', style: { background: 'var(--kid-slate)' } }), '⚡ 안 좋은 사이']),
    ]),
    el('p', { class: 'muted', style: { marginTop: '8px' }, text: '지도에서 친구 이름을 누르거나, 아래 목록에서 친구를 골라 봐.' }),
  ]);
  app.append(progress);
  drawMap(progress.querySelector('#map'));

  // 친구 목록
  const list = el('section', { class: 'card' }, [
    el('div', { class: 'card-title' }, [el('h2', { text: '🧒 우리 반 친구들' }), el('span', { class: 'muted', text: `${classmates.length}명` })]),
    el('div', { class: 'mate-list' }, classmates.map((c, i) => mateButton(c, i))),
    !room.locked ? stickyBar() : null,
  ]);
  app.append(list);
  app.append(stepNav(null));
}

// 🌱 새 학기 첫 조사: 아는 친구를 고르고 예전 사이를 표시하는 화면 (꼭 골라야 하는 수 · 돌아보기 카드 없음)
function renderIntroRelations() {
  const { me, room, classmates } = data;
  const n = selectedCount();
  const counts = { good: countOf('good'), know: countOf('know'), bad: countOf('bad') };
  const ring = el('div', { class: 'ring' }, [
    svgEl('svg', { viewBox: '0 0 112 112' }),
    el('div', { class: 'ring-text' }, [el('b', { text: `${n}` }), el('span', { text: '명 알아요' })]),
  ]);
  const rsvg = ring.querySelector('svg');
  rsvg.append(svgEl('circle', { cx: 56, cy: 56, r: 48, fill: 'none', stroke: n ? '#8bc34a' : '#f1ebe3', 'stroke-width': 12 }));
  app.append(el('section', { class: 'card hello-card' }, [
    ring,
    el('div', {}, [
      el('div', { class: 'badge blue', style: { marginBottom: '6px' }, text: `${data.round?.name || ''} · 새 학기 첫 조사` }),
      el('h1', { text: `${me.name}, 안녕! 👋` }),
      el('p', { style: { marginBottom: '4px' } }, ['새 반이 됐어! 우리 반에서 ', el('b', { text: '이미 아는 친구' }), '를 골라 줘. 예전에 어떤 사이였는지, 어떻게 아는 사이인지도 알려 줘. ', el('b', { text: '아는 친구가 없으면 그대로 제출해도 괜찮아.' })]),
      el('div', { class: `speech ${data.submittedAt && !dirty && !invalidNames().length ? 'done' : ''}`, id: 'relations-bubble', text: relationsBubble() }),
    ]),
  ]));
  app.append(el('section', { class: 'card', style: { padding: '14px 18px' } }, [
    el('div', { class: 'alert info', style: { margin: 0 } }, ['🔒 이 페이지는 나만 볼 수 있어. 친구들은 내가 표시한 걸 볼 수 없고, 선생님만 확인해. 솔직하게 표시해 줘!']),
    room.locked ? el('div', { class: 'alert warn', style: { margin: '10px 0 0' }, text: lockedText() }) : null,
    data.submittedAt && !room.locked ? el('div', { class: 'alert success', style: { margin: '10px 0 0' }, text: '제출 완료! 끝나기 전까지는 언제든 바꾸고 다시 제출할 수 있어.' }) : null,
  ]));

  const progress = el('section', { class: 'card' }, [
    el('div', { class: 'card-title' }, [
      el('h2', { text: '🗺️ 내가 아는 친구 지도' }),
      el('div', { class: 'btn-row', style: { gap: '6px' } }, [
        el('span', { class: 'badge good', text: `❤️ ${counts.good}명` }),
        el('span', { class: 'badge know', text: `🙂 ${counts.know}명` }),
        el('span', { class: 'badge bad', text: `⚡ ${counts.bad}명` }),
      ]),
    ]),
    el('div', { class: 'student-map', id: 'map', style: { marginTop: '10px' } }),
    el('div', { class: 'legend', style: { marginTop: '6px' } }, [
      el('span', {}, [el('span', { class: 'sw', style: { background: 'var(--kid-coral)', borderRadius: '50%', width: '16px', height: '16px', border: '2px solid #fff' } }), '나']),
      el('span', {}, [el('span', { class: 'line', style: { background: 'var(--kid-coral)' } }), '❤️ 예전에 좋은 사이']),
      el('span', {}, [el('span', { class: 'line dotted', style: { color: TYPE_COLOR.know } }), '🙂 그냥 아는 사이']),
      el('span', {}, [el('span', { class: 'line', style: { background: 'var(--kid-slate)' } }), '⚡ 예전에 안 좋은 사이']),
    ]),
    el('p', { class: 'muted', style: { marginTop: '8px' }, text: '아는 친구의 이름을 지도나 아래 목록에서 눌러 줘. 모르는 친구는 그대로 두면 돼.' }),
  ]);
  app.append(progress);
  drawMap(progress.querySelector('#map'));

  app.append(el('section', { class: 'card' }, [
    el('div', { class: 'card-title' }, [el('h2', { text: '🧒 우리 반 친구들' }), el('span', { class: 'muted', text: `${classmates.length}명 가운데 ${n}명을 알아요` })]),
    el('div', { class: 'mate-list' }, classmates.map((c, i) => mateButton(c, i))),
    !room.locked ? stickyBar() : null,
  ]));
  app.append(stepNav(null));
}

// 관계 지도 말풍선: 마감 · 아직 안 고름 · 더 골라야 함 · 제출 완료 · 제출할 차례
function relationsBubble() {
  if (isIntro()) {
    if (data.room.locked) return '조사가 끝났어요!';
    const invalid = invalidNames();
    if (invalid.length) return `⚠️ ${invalid.join(', ')} 표시를 다시 확인해 줘!`;
    if (data.submittedAt && !dirty) return '제출 완료! 멋져요';
    return selectedCount() ? '다 골랐으면 제출해요!' : '아는 친구를 골라 볼까요?';
  }
  const m = mins();
  const leftGood = Math.max(0, m.good - countOf('good'));
  const leftBad = Math.max(0, m.bad - countOf('bad'));
  const leftText = [leftGood ? `❤️ ${leftGood}명` : '', leftBad ? `⚡ ${leftBad}명` : ''].filter(Boolean).join(', ');
  if (data.room.locked) return '조사가 끝났어요!';
  const invalid = invalidNames();
  if (invalid.length) return `⚠️ ${invalid.join(', ')} 표시를 다시 확인해 줘!`;
  if (selectedCount() === 0) return '친구를 골라 볼까요?';
  if (!minsMet()) return `${leftText} 더 골라 줘!`;
  return data.submittedAt && !dirty ? '제출 완료! 멋져요' : '다 됐어요! 제출해요';
}

// 🌱 이번 달 친해진 친구 (돌아보기): 관계 지도와 함께 제출하는 선택 항목. 고른 친구 칩과 '어떻게 친해졌어?' 글
function closerCard() {
  const { room, classmates } = data;
  const locked = room.locked;
  const cd = closerDraft;
  const summary = el('div', { class: 'closer-summary hidden', id: 'closer-summary', role: 'status' });
  const chips = classmates.map((c) => el('button', {
    type: 'button',
    class: 'chip',
    'aria-pressed': 'false',
    disabled: locked ? true : null,
    dataset: { closer: c.id },
    text: c.name,
    onClick: () => {
      if (cd.ids.has(c.id)) cd.ids.delete(c.id); else cd.ids.add(c.id);
      markCloserDirty();
      syncCloser();
    },
  }));
  // 고른 상태와 요약 줄('🌱 하늘, 도윤 (2명)')을 제자리에서 맞춥니다 (다시 그리면 포커스가 사라지므로)
  const syncCloser = () => {
    chips.forEach((chip, i) => {
      const on = cd.ids.has(classmates[i].id);
      chip.classList.toggle('selected', on);
      chip.classList.toggle('good-theme', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const names = classmates.filter((c) => cd.ids.has(c.id)).map((c) => c.name);
    summary.textContent = names.length ? `🌱 ${names.join(', ')} (${names.length}명)` : '';
    summary.classList.toggle('hidden', !names.length);
  };
  syncCloser();
  const ta = el('textarea', { id: 'closer-text', maxlength: CLOSER_TEXT_MAX, placeholder: '예: 같은 모둠이 되어서 발표 준비를 같이 하다가 친해졌어요.', readonly: locked ? true : null, style: { minHeight: '80px' } });
  ta.value = cd.text;
  const cnt = el('div', { class: 'ta-counter', text: `${cd.text.length} / ${CLOSER_TEXT_MAX}자` });
  ta.addEventListener('input', () => {
    cd.text = ta.value;
    cnt.textContent = `${ta.value.length} / ${CLOSER_TEXT_MAX}자`;
    markCloserDirty();
  });
  // ① 한 달은 어땠어? (돌아보기 글, 선택)
  const month = monthLabelOf(data.round?.name);
  const review = el('textarea', { id: 'closer-review', maxlength: CLOSER_TEXT_MAX, placeholder: '예: 모둠 활동이 재미있었고 친구들이랑 더 친해졌어요. 수학은 조금 어려웠어요.', readonly: locked ? true : null, style: { minHeight: '80px' } });
  review.value = cd.review;
  const reviewCnt = el('div', { class: 'ta-counter', text: `${cd.review.length} / ${CLOSER_TEXT_MAX}자` });
  review.addEventListener('input', () => {
    cd.review = review.value;
    reviewCnt.textContent = `${review.value.length} / ${CLOSER_TEXT_MAX}자`;
    markCloserDirty();
  });
  // 우리 반은 몇 점이야? (1~5, 다시 누르면 취소)
  const SCORE_FACES = [['😢', '힘들었어'], ['😕', '그저 그래'], ['😐', '보통'], ['🙂', '좋았어'], ['😄', '최고야']];
  const scoreBtns = SCORE_FACES.map(([face, label], i) => el('button', {
    type: 'button', class: 'score-btn', 'aria-pressed': 'false', disabled: locked ? true : null, dataset: { score: String(i + 1) },
    'aria-label': `${i + 1}점 ${label}`,
    onClick: () => { cd.score = cd.score === i + 1 ? null : i + 1; markCloserDirty(); syncScore(); },
  }, [el('span', { class: 'face', 'aria-hidden': 'true', text: face }), el('span', { class: 'score-label', text: `${i + 1}점` }), el('span', { class: 'score-sub', text: label })]));
  const scoreNote = el('div', { class: 'closer-summary hidden', id: 'score-summary', role: 'status' });
  const syncScore = () => {
    scoreBtns.forEach((b, i) => { const on = cd.score === i + 1; b.classList.toggle('selected', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    scoreNote.textContent = cd.score ? `${SCORE_FACES[cd.score - 1][0]} ${cd.score}점 · ${SCORE_FACES[cd.score - 1][1]}` : '';
    scoreNote.classList.toggle('hidden', !cd.score);
  };
  syncScore();
  return el('section', { class: 'card closer-card', id: 'closer-card' }, [
    el('div', { class: 'card-title' }, [el('h2', { text: `🌱 ${month} 돌아보기` }), el('span', { class: 'muted', text: '선택' })]),
    el('p', { class: 'muted', text: `${month}을 돌아보며 적어 줘. 모두 선택이라 비워 둬도 괜찮아. 선생님만 볼 수 있어.` }),
    el('div', { class: 'field' }, [
      el('div', { class: 'field-label', id: 'score-label' }, [`😊 ${month} 우리 반은 몇 점이야? `, el('span', { class: 'muted', text: '(선택 · 다시 누르면 취소)' })]),
      el('div', { class: 'score-row', role: 'group', 'aria-labelledby': 'score-label' }, scoreBtns),
      scoreNote,
    ]),
    el('div', { class: 'field' }, [
      el('label', { for: 'closer-review' }, [`📝 ${month} 한 달은 어땠어? `, el('span', { class: 'muted', text: '(선택)' })]),
      review,
      reviewCnt,
    ]),
    el('h3', { class: 'closer-sub', text: '🌱 친해진 친구' }),
    el('p', { class: 'muted', text: `${month}에 새로 친해졌거나 더 친해진 친구가 있어? 있으면 골라 줘. 없으면 안 골라도 괜찮아.` }),
    el('div', { class: 'chips', role: 'group', 'aria-label': `${month} 친해진 친구` }, chips),
    summary,
    el('div', { class: 'field' }, [
      el('label', { for: 'closer-text' }, ['어떻게 친해졌어? ', el('span', { class: 'muted', text: '(선택)' })]),
      ta,
      cnt,
    ]),
  ]);
}

// 🙅 지난달(같은 달 앞 회차 포함)에 했던 역할을 고르려 하면 팝업으로 알려 줘요
function showExcludedPopup(role) {
  const month = monthLabelOf(data.previousRoleMonth, '지난달');
  const opener = document.activeElement;
  const backdrop = el('div', { class: 'modal-backdrop popup-backdrop', id: 'role-popup' });
  const ok = el('button', { type: 'button', class: 'btn primary', id: 'role-popup-ok', text: '알겠어 👍' });
  const name = role?.name || '이 역할';
  const modal = el('div', { class: 'modal role-popup', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'role-popup-title', 'aria-describedby': 'role-popup-desc' }, [
    el('div', { class: 'popup-icon', 'aria-hidden': 'true', text: '🙅' }),
    el('h2', { id: 'role-popup-title', text: `${month}에 했던 직업은 안 돼요!` }),
    el('p', { id: 'role-popup-desc', text: `${name}${josa(name, ['는', '은'])} ${month}에 내가 맡았던 역할이야. 이번에는 다른 역할을 골라 줘!` }),
    ok,
  ]);
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Tab') { e.preventDefault(); ok.focus(); }   // 창 안에 버튼 하나뿐이라 포커스를 그 자리에 둬요
  };
  function close() {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
    if (!closedModal) app.inert = false;   // 마감 창이 떠 있으면 그쪽이 계속 뒤를 막아야 해요
    if (opener?.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true });
  }
  ok.addEventListener('click', close);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  document.addEventListener('keydown', onKey);
  backdrop.append(modal);
  document.body.append(backdrop);
  app.inert = true;   // 뒤의 카드가 눌리거나 포커스를 받지 않게 (마감 창과 같은 방식)
  ok.focus();
}
// 친해진 친구 초안이 서버에 제출된 내용과 같은지 (고른 순서는 무시, 글은 앞뒤 공백 무시)
function closerUnchanged() {
  const saved = data.closerFriends || { ids: [], text: '', review: '', score: null };
  const a = [...closerDraft.ids].sort().join('\n');
  const b = [...new Set(saved.ids || [])].sort().join('\n');
  return a === b && closerDraft.text.trim() === String(saved.text || '').trim() && closerDraft.review.trim() === String(saved.review || '').trim()
    && (closerDraft.score ?? null) === (Number.isInteger(saved.score) ? saved.score : null);
}
// 친해진 친구를 바꾸면 관계 지도와 함께 다시 제출해야 하므로 제출 안내(말풍선·아래 막대)를 제자리에서 갱신합니다
function markCloserDirty() {
  closerDirty = !closerUnchanged();
  dirty = relationsDirty || closerDirty;
  const bubble = document.getElementById('relations-bubble');
  if (bubble) bubble.textContent = relationsBubble();
  const status = document.getElementById('sticky-status');
  if (status) status.textContent = stickyStatus();
}

function mateButton(c, i = 0) {
  const r = draft[c.id];
  const type = r?.type;
  const invalid = r && !relationValid(r);
  const intro = isIntro();
  const sub = r
    ? invalid
      ? (type !== 'bad' ? '⚠️ 어떤 관계인지 골라 줘' : `⚠️ 무슨 일이 있었는지 ${BAD_REASON_MIN()}자 이상 적어 줘`)
      : intro
        ? [...(r.how || []).map(howLabel), r.reason].filter(Boolean).join(', ') || '아는 친구'
        : [...(r.tags || []).map((t) => tagLabel(type, t)), r.reason].filter(Boolean).join(', ') || '이유 없음'
    : intro ? '아는 친구면 눌러 줘' : '눌러서 표시하기';
  const shown = type && typeLabel(type) ? type : null;   // 이 조사에서 쓰는 종류일 때만 색과 배지를 붙여요
  return el('button', {
    type: 'button',
    class: `mate ${shown || ''}`,
    onClick: () => openEditor(c.id),
    disabled: data.room.locked ? true : null,
  }, [
    el('span', { class: 'avatar', style: { background: avatarColor(i) }, text: (c.name.length === 3 ? c.name.slice(1, 2) : c.name.slice(0, 1)) }),
    el('span', { class: 'name' }, [c.name, el('span', { class: 'sub', text: sub })]),
    shown ? el('span', { class: `badge ${shown}`, text: `${typeIcon(shown)} ${typeLabel(shown)}` }) : el('span', { class: 'badge gray', text: intro ? '모르는 친구' : '선택 안 함' }),
  ]);
}

function tagLabel(type, id) {
  return data.catalog[type]?.find((t) => t.id === id)?.label || id;
}

function stickyStatus() {
  if (isIntro()) {
    const invalid = invalidNames();
    if (invalid.length) return `⚠️ ${invalid.join(', ')}${josa(invalid[invalid.length - 1], ['와', '과'])} 예전에 어떤 사이였는지, 이유를 ${BAD_REASON_MIN()}자 이상 적었는지 확인해 줘.`;
    const n = selectedCount();
    if (data.submittedAt && !dirty) return '제출 완료! 바꾼 게 있으면 다시 제출해 줘.';
    return n ? `🙂 아는 친구 ${n}명을 골랐어. 다 골랐으면 제출 버튼을 눌러 줘.` : '아는 친구가 없으면 이대로 제출해도 괜찮아.';
  }
  const m = mins();
  const leftGood = Math.max(0, m.good - countOf('good'));
  const leftBad = Math.max(0, m.bad - countOf('bad'));
  const invalid = invalidNames();
  if (invalid.length) return `⚠️ ${invalid.join(', ')}${josa(invalid[invalid.length - 1], ['와', '과'])} 어떤 관계인지, 이유를 ${BAD_REASON_MIN()}자 이상 적었는지 확인해 줘.`;
  if (leftGood || leftBad) return `${[leftGood ? `❤️ 좋은 사이 ${leftGood}명` : '', leftBad ? `⚡ 안 좋은 사이 ${leftBad}명` : ''].filter(Boolean).join(', ')} 더 골라 줘!`;
  if (dirty) return '🌟 다 됐어! 제출 버튼을 눌러 줘.';
  if (data.submittedAt) return '제출 완료! 바꾼 게 있으면 다시 제출해 줘.';
  return '🌟 다 됐어! 제출 버튼을 눌러 줘.';
}

function stickyBar() {
  return el('div', { class: 'sticky-bar' }, [
    el('div', { class: 'status', id: 'sticky-status', text: stickyStatus() }),
    el('button', { type: 'button', class: 'btn primary', id: 'submit-relations', text: data.submittedAt ? '다시 제출하기 ▶' : isIntro() && !selectedCount() ? '아는 친구 없이 제출하기 ▶' : '제출하기 ▶', disabled: canSubmit() ? null : true, onClick: submit }),
  ]);
}

// ---------- 마인드맵 ----------
function drawMap(container) {
  const mates = data.classmates;
  const n = mates.length;
  const NODE_W = 104, NODE_H = 42, GAP = 16;
  const rings = [];
  let idx = 0, k = 1;
  while (idx < n) {
    const r = 150 + (k - 1) * 120;
    const cap = Math.max(1, Math.floor((2 * Math.PI * r) / (NODE_W + GAP)));
    const count = Math.min(cap, n - idx);
    rings.push({ r, count, start: idx });
    idx += count;
    k++;
  }
  const pos = {};
  for (const ring of rings) {
    for (let j = 0; j < ring.count; j++) {
      const angle = (2 * Math.PI * j) / ring.count - Math.PI / 2;
      pos[mates[ring.start + j].id] = { x: ring.r * 1.15 * Math.cos(angle), y: ring.r * Math.sin(angle) };
    }
  }
  const maxR = rings.length ? rings[rings.length - 1].r : 150;
  const pad = 80;
  const vb = { x: -maxR * 1.15 - pad, y: -maxR - NODE_H, w: maxR * 2.3 + pad * 2, h: maxR * 2 + NODE_H * 2 };
  const svg = svgEl('svg', { viewBox: `${vb.x} ${vb.y} ${vb.w} ${vb.h}`, role: 'img', 'aria-label': '내 친구 관계 지도' });

  const defs = svgEl('defs');
  const sky = svgEl('linearGradient', { id: 'sky', x1: 0, y1: 0, x2: 0, y2: 1 });
  sky.append(svgEl('stop', { offset: '0', 'stop-color': '#8fcdf2' }), svgEl('stop', { offset: '1', 'stop-color': '#e6f5ff' }));
  defs.append(sky);
  const meGrad = svgEl('radialGradient', { id: 'me-grad', cx: '38%', cy: '32%', r: '72%' });
  meGrad.append(svgEl('stop', { offset: '0', 'stop-color': '#ff8585' }), svgEl('stop', { offset: '1', 'stop-color': '#ea5563' }));
  defs.append(meGrad);
  const sunGrad = svgEl('radialGradient', { id: 'sun-grad', cx: '50%', cy: '50%', r: '50%' });
  sunGrad.append(svgEl('stop', { offset: '0', 'stop-color': '#ffe08a' }), svgEl('stop', { offset: '0.55', 'stop-color': '#ffd454', 'stop-opacity': '.9' }), svgEl('stop', { offset: '1', 'stop-color': '#ffd454', 'stop-opacity': '0' }));
  defs.append(sunGrad);
  for (const [id, color] of [['arrow-good', TYPE_COLOR.good], ['arrow-bad', TYPE_COLOR.bad], ['arrow-know', TYPE_COLOR.know]]) {
    const m = svgEl('marker', { id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
    m.append(svgEl('path', { d: 'M0,0 L10,5 L0,10 z', fill: color }));
    defs.append(m);
  }
  svg.append(defs);

  // 배경: 하늘, 해, 구름, 언덕
  const deco = svgEl('g', { 'pointer-events': 'none' });
  deco.append(svgEl('rect', { x: vb.x, y: vb.y, width: vb.w, height: vb.h, fill: 'url(#sky)' }));
  deco.append(svgEl('circle', { cx: vb.x + vb.w - 80, cy: vb.y + 70, r: 60, fill: 'url(#sun-grad)' }));
  const cloud = (cx, cy, k) => {
    const g = svgEl('g', { fill: '#fff', opacity: '.85' });
    g.append(svgEl('circle', { cx: cx - 24 * k, cy: cy + 2 * k, r: 14 * k }), svgEl('circle', { cx: cx - 6 * k, cy: cy - 10 * k, r: 20 * k }), svgEl('circle', { cx: cx + 16 * k, cy: cy - 4 * k, r: 16 * k }), svgEl('circle', { cx: cx + 30 * k, cy: cy + 4 * k, r: 11 * k }), svgEl('rect', { x: cx - 36 * k, y: cy - 2 * k, width: 76 * k, height: 16 * k, rx: 8 * k }));
    return g;
  };
  deco.append(cloud(vb.x + 90, vb.y + 70, 1), cloud(vb.x + vb.w * 0.55, vb.y + 40, 0.8), cloud(vb.x + vb.w - 160, vb.y + vb.h * 0.35, 0.7));
  deco.append(svgEl('ellipse', { cx: vb.x + vb.w * 0.3, cy: vb.y + vb.h + 40, rx: vb.w * 0.55, ry: 120, fill: '#9ad04a' }));
  deco.append(svgEl('ellipse', { cx: vb.x + vb.w * 0.8, cy: vb.y + vb.h + 60, rx: vb.w * 0.5, ry: 130, fill: '#7cb342' }));
  svg.append(deco);

  const me = { x: 0, y: 0 };
  const ME_R = 36; // '나' 동그라미 반지름
  const edges = svgEl('g');
  for (const c of mates) {
    const r = draft[c.id];
    if (!r?.type || !typeLabel(r.type)) continue;
    const p = pos[c.id];
    const start = circleEdge(me, ME_R + 4, p);
    const end = rectEdge(p, NODE_W, NODE_H, me);
    edges.append(svgEl('path', {
      d: `M${start.x},${start.y} L${end.x},${end.y}`,
      stroke: TYPE_COLOR[r.type], 'stroke-width': 3.5, fill: 'none', 'stroke-linecap': 'round',
      // 그냥 아는 사이는 점선으로도 구분해요 (색만으로 구분하지 않게)
      'stroke-dasharray': r.type === 'know' ? '2 9' : null,
      'marker-end': `url(#arrow-${r.type})`,
    }));
  }
  svg.append(edges);

  const nodes = svgEl('g');
  for (const c of mates) {
    const p = pos[c.id];
    const r = draft[c.id];
    const shown = r?.type && typeLabel(r.type) ? r.type : null;
    const g = svgEl('g', { class: `node ${shown || ''}`, transform: `translate(${p.x},${p.y})`, tabindex: 0, role: 'button', 'aria-label': shown ? `${c.name} (${typeLabel(shown)})` : c.name });
    const rect = svgEl('rect', { x: -NODE_W / 2, y: -NODE_H / 2, width: NODE_W, height: NODE_H, rx: NODE_H / 2 });
    g.append(rect, svgEl('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central', text: shorten(c.name, 6), style: 'font-size:18px' }));
    if (shown) {
      const badge = svgEl('g', { class: 'node-badge', transform: `translate(${NODE_W / 2 - 6},${-NODE_H / 2 + 2})` });
      badge.append(svgEl('circle', { r: 13, fill: '#fff', stroke: TYPE_COLOR[shown], 'stroke-width': 2.5 }));
      badge.append(svgEl('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central', text: typeIcon(shown), style: 'font-size:14px' }));
      g.append(badge);
    }
    if (!data.room.locked) {
      g.addEventListener('click', () => openEditor(c.id));
      g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openEditor(c.id); } });
    }
    nodes.append(g);
  }
  // '나'는 빨간 동그라미로 강조
  const meNode = svgEl('g', { class: 'node me', transform: 'translate(0,0)' });
  meNode.append(svgEl('circle', { class: 'me-halo', r: ME_R + 10 }));
  meNode.append(svgEl('ellipse', { cx: 0, cy: ME_R + 4, rx: ME_R * 0.7, ry: 4, fill: '#4a3b2f', opacity: '.10' }));
  meNode.append(svgEl('circle', { class: 'me-body', r: ME_R, fill: 'url(#me-grad)' }));
  meNode.append(svgEl('ellipse', { cx: -ME_R * 0.3, cy: -ME_R * 0.42, rx: ME_R * 0.32, ry: ME_R * 0.2, fill: '#fff', opacity: '.28', transform: `rotate(-20 ${-ME_R * 0.3} ${-ME_R * 0.42})` }));
  // 눈, 볼, 입
  for (const sx of [-10, 10]) {
    meNode.append(svgEl('ellipse', { cx: sx, cy: -2, rx: 4, ry: 5.4, fill: '#2d2f3a' }));
    meNode.append(svgEl('circle', { cx: sx + 1.5, cy: -4, r: 1.4, fill: '#fff' }));
  }
  meNode.append(svgEl('circle', { cx: -20, cy: 8, r: 5, fill: '#ffd2d2', opacity: '.6' }), svgEl('circle', { cx: 20, cy: 8, r: 5, fill: '#ffd2d2', opacity: '.6' }));
  meNode.append(svgEl('path', { d: 'M-7 11 Q0 17 7 11', fill: 'none', stroke: '#2d2f3a', 'stroke-width': 3, 'stroke-linecap': 'round' }));
  const meLabel = svgEl('g', { transform: `translate(0,${ME_R + 16})` });
  meLabel.append(svgEl('rect', { x: -22, y: -12, width: 44, height: 24, rx: 12, fill: '#fff', stroke: '#ff6b6b', 'stroke-width': 2 }));
  meLabel.append(svgEl('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central', text: '나', style: 'font-size:16px;fill:#4a3b2f' }));
  meNode.append(meLabel);
  nodes.append(meNode);
  svg.append(nodes);
  container.replaceChildren(svg);
}

function shorten(s, n) { return s.length > n ? `${s.slice(0, n - 1)}…` : s; }

// 원(중심 c, 반지름 r)에서 목표점 t 방향으로 나가는 경계점
function circleEdge(c, r, t) {
  const dx = t.x - c.x, dy = t.y - c.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: c.x + (dx / len) * r, y: c.y + (dy / len) * r };
}

// 사각형(중심 c, 폭 w, 높이 h)에서 목표점 t 방향으로 나가는 경계점
function rectEdge(c, w, h, t) {
  const dx = t.x - c.x, dy = t.y - c.y;
  if (dx === 0 && dy === 0) return { x: c.x, y: c.y };
  const sx = dx !== 0 ? (w / 2) / Math.abs(dx) : Infinity;
  const sy = dy !== 0 ? (h / 2) / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy);
  const padScale = 1 + 4 / Math.hypot(dx * s, dy * s);
  return { x: c.x + dx * s * padScale, y: c.y + dy * s * padScale };
}

// ---------- 편집 모달 ----------
function openEditor(id) {
  if (data.room.locked) return;
  const mate = data.classmates.find((c) => c.id === id);
  const current = draft[id] ? JSON.parse(JSON.stringify(draft[id])) : null;
  const intro = isIntro();   // 🌱 새 학기 첫 조사: 예전 사이(좋은 · 그냥 아는 · 안 좋은)와 어떻게 아는 사이인지
  const state = { type: current?.type || null, tags: new Set(current?.tags || []), reason: current?.reason || '', how: new Set(current?.how || []) };
  const entry = () => ({ type: state.type, tags: intro ? [] : [...state.tags], reason: state.reason, ...(intro ? { how: [...state.how] } : {}) });
  // The modal is part of the temporary draft, even before '완료'. Closing it keeps what was typed.
  function record() {
    if (state.type || state.reason || state.how.size) draft[id] = entry();
    else delete draft[id];
    relationsDirty = true;
    dirty = true;
    captureDraft();
  }

  const backdrop = el('div', { class: 'modal-backdrop' });
  const modal = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' });
  backdrop.append(modal);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  function close(redraw = true) {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
    closeRelationEditor = null;
    if (redraw) render();
  }
  closeRelationEditor = () => close(false);

  function draw() {
    modal.replaceChildren();
    modal.append(el('h2', { text: intro ? `${mate.name}${josa(mate.name, ['와', '과'])} 예전에…` : `${mate.name}${josa(mate.name, ['와', '과'])} 나는…` }));
    modal.append(el('p', { class: 'muted', text: intro ? '작년이나 그 전에 어떤 사이였는지 골라 줘. 쓰는 중에도 임시 저장돼. 다 고른 뒤 지도 아래에서 제출해 줘.' : '쓰는 중에도 임시 저장돼. 닫아도 쓴 내용은 남아 있어. 다 쓴 뒤 관계 지도에서 제출해 줘.' }));
    const pickType = (type) => () => { state.type = state.type === type ? null : type; record(); draw(); };
    const choice = intro ? el('div', { class: 'type-choice three' }, [
      el('button', { type: 'button', class: `type-btn good ${state.type === 'good' ? 'selected' : ''}`, 'aria-pressed': state.type === 'good' ? 'true' : 'false', onClick: pickType('good') }, [
        el('span', { class: 'big', text: '❤️' }), '좋은 사이였어', el('span', { class: 'desc', text: '친하게 지냈어' }),
      ]),
      el('button', { type: 'button', class: `type-btn know ${state.type === 'know' ? 'selected' : ''}`, 'aria-pressed': state.type === 'know' ? 'true' : 'false', onClick: pickType('know') }, [
        el('span', { class: 'big', text: '🙂' }), '그냥 아는 사이야', el('span', { class: 'desc', text: '얼굴이나 이름을 알아' }),
      ]),
      el('button', { type: 'button', class: `type-btn bad ${state.type === 'bad' ? 'selected' : ''}`, 'aria-pressed': state.type === 'bad' ? 'true' : 'false', onClick: pickType('bad') }, [
        el('span', { class: 'big', text: '⚡' }), '안 좋은 사이였어', el('span', { class: 'desc', text: `무슨 일이 있었는지 ${BAD_REASON_MIN()}자 이상 적어야 해` }),
      ]),
    ]) : el('div', { class: 'type-choice' }, [
      el('button', { type: 'button', class: `type-btn good ${state.type === 'good' ? 'selected' : ''}`, onClick: () => { state.type = state.type === 'good' ? null : 'good'; state.tags.clear(); record(); draw(); } }, [
        el('span', { class: 'big', text: '❤️' }), '좋은 사이', el('span', { class: 'desc', text: '빨간 화살표 · 이유는 골라도 되고 안 골라도 돼' }),
      ]),
      el('button', { type: 'button', class: `type-btn bad ${state.type === 'bad' ? 'selected' : ''}`, onClick: () => { state.type = state.type === 'bad' ? null : 'bad'; state.tags.clear(); record(); draw(); } }, [
        el('span', { class: 'big', text: '⚡' }), '안 좋은 사이', el('span', { class: 'desc', text: `검은 화살표 · 무슨 일이 있었는지 ${BAD_REASON_MIN()}자 이상 직접 적어야 해` }),
      ]),
    ]);
    modal.append(choice);

    if (state.type) {
      const isBad = state.type === 'bad';
      const min = BAD_REASON_MIN();
      // 안 좋은 사이는 객관식(선택지) 없이 무슨 일이 있었는지 직접 적어요. 예전에 고른 선택지가 남아 있어도 비웁니다
      if (isBad || intro) state.tags.clear();
      if (intro) {
        // 어떻게 아는 사이인지 (여러 개 고를 수 있고, 안 골라도 돼요)
        modal.append(el('div', { class: 'field' }, [
          el('label', {}, ['어떻게 아는 사이야? ', el('span', { class: 'muted', text: '(여러 개 골라도 되고 안 골라도 돼)' })]),
          el('div', { class: 'chips', id: 'editor-how' }, (data.knowCatalog || []).map((h) => el('button', {
            type: 'button',
            class: `chip ${state.how.has(h.id) ? 'selected know-theme' : ''}`,
            'aria-pressed': state.how.has(h.id) ? 'true' : 'false',
            text: `${h.emoji ? `${h.emoji} ` : ''}${h.label}`,
            onClick: () => { state.how.has(h.id) ? state.how.delete(h.id) : state.how.add(h.id); record(); draw(); },
          }))),
        ]));
      } else if (!isBad) {
        modal.append(el('div', { class: 'field' }, [
          el('label', {}, ['왜 좋은 사이야? ', el('span', { class: 'muted', text: '(골라도 되고 안 골라도 돼)' })]),
          el('div', { class: 'chips' }, data.catalog.good.map((t) => el('button', {
            type: 'button',
            class: `chip ${state.tags.has(t.id) ? 'selected good-theme' : ''}`,
            text: `${t.emoji ? `${t.emoji} ` : ''}${t.label}`,
            onClick: () => { state.tags.has(t.id) ? state.tags.delete(t.id) : state.tags.add(t.id); record(); draw(); },
          }))),
        ]));
      }
      const ta = el('textarea', { id: 'editor-reason', placeholder: intro
        ? (isBad ? '예: 작년에 같은 모둠이었는데 내 물건을 자꾸 숨겨서 여러 번 다퉜어요.' : state.type === 'know' ? '예: 태권도 학원에서 가끔 봐요.' : '예: 작년에 쉬는 시간마다 같이 놀았어요.')
        : isBad ? '예: 지난주 체육 시간에 내가 공을 놓쳤다고 여러 번 놀려서 속상했어요.' : '예: 쉬는 시간에 항상 같이 놀아요.', maxlength: 300, style: isBad ? { minHeight: '110px', borderColor: 'var(--kid-coral)' } : { minHeight: '90px' } });
      ta.value = state.reason;
      const counter = isBad ? el('div', { class: 'ta-counter', id: 'editor-counter' }) : null;
      ta.addEventListener('input', () => { state.reason = ta.value; record(); updateHint(); });
      modal.append(el('div', { class: 'field' }, [
        el('label', { for: 'editor-reason' }, isBad
          ? ['✏️ 무슨 일이 있었는지 직접 적어 줘 ', el('span', { class: 'req', text: `(${min}자 이상 꼭!)` })]
          : [intro ? '✏️ 한마디 적기 ' : '✏️ 이유 적기 ', el('span', { class: 'muted', text: '(선택)' })]),
        ta,
        counter,
      ]));
      const hint = el('div', { class: 'alert warn hidden', id: 'editor-hint', text: `안 좋은 사이일 때는 무슨 일이 있었는지 ${min}자 이상 직접 적어 줘. 선생님만 볼 수 있어.` });
      modal.append(hint);
      // 글자 수(앞뒤 공백 제외)를 지원서 단계와 같은 모양으로 보여 주고, 모자라면 안내를 띄웁니다
      var updateHint = () => {
        if (!isBad) return;
        const n = badReasonLength(state.reason);
        counter.textContent = n < min ? `${n}자 · 최소 ${min}자 (${min - n}자 더!)` : `${n}자 ✓`;
        counter.className = `ta-counter ${n < min ? 'bad' : 'ok'}`;
        hint.classList.toggle('hidden', n >= min);
      };
      updateHint();
    } else {
      modal.append(el('p', { class: 'muted', text: intro ? '아는 친구라면 위에서 예전 사이를 골라 줘. 모르는 친구면 표시하지 않고 닫으면 돼.' : '위에서 관계를 골라 줘. 아직 잘 모르겠으면 표시하지 않아도 괜찮아.' }));
    }

    modal.append(el('div', { class: 'btn-row', style: { marginTop: '8px' } }, [
      el('button', { type: 'button', class: 'btn primary', text: '완료 ✓', onClick: save }),
      el('button', { type: 'button', class: 'btn', text: '임시 저장', onClick: async () => { captureDraft(); await draftStore.flush(); toast(draftMessage(), 4500); } }),
      current || state.type || state.reason || state.how.size ? el('button', { type: 'button', class: 'btn', text: intro ? '모르는 친구예요 (표시 지우기)' : '표시 지우기', onClick: () => { delete draft[id]; relationsDirty = true; dirty = true; captureDraft(); close(); } }) : null,
      el('button', { type: 'button', class: 'btn', text: '닫기', onClick: close }),
    ]));
  }

  function save() {
    if (!state.type && (state.reason || state.how.size)) { toast(intro ? '예전에 어떤 사이였는지 먼저 골라 줘. 쓴 내용은 임시 저장돼 있어.' : '어떤 관계인지 먼저 골라 줘. 쓴 이유는 임시 저장돼 있어.'); return; }
    if (!state.type) { delete draft[id]; relationsDirty = true; dirty = true; captureDraft(); close(); return; }
    const r = entry();
    if (!relationValid(r)) { toast(`안 좋은 사이일 때는 무슨 일이 있었는지 ${BAD_REASON_MIN()}자 이상 직접 적어 줘! (지금 ${badReasonLength(state.reason)}자)`); return; }
    draft[id] = r;
    relationsDirty = true;
    dirty = true;
    captureDraft();
    close();
  }

  draw();
  document.body.append(backdrop);
}

// ---------- 마감 창 ----------
// 선생님이 조사를 마감하면 전체 화면 창으로 알립니다. 페이지를 처음 열 때, 확인 중에 마감으로 바뀐 때,
// 제출이 403(마감)으로 막힌 때 띄우고, 학생이 닫으면 가만히 있는 동안은 다시 뜨지 않습니다.
function openClosedModal({ openerId = null } = {}) {
  if (closedModal) { closedModal.focus(); return; }
  closeRelationEditor?.();
  const opener = document.activeElement;
  const restoreId = openerId || opener?.id || null;   // 다시 그려서 요소가 바뀌어도 같은 id 의 새 요소로 돌아가게
  // id 가 없는 요소(성향 칩·단계 알약 등)는 data-* 속성 셀렉터로 기억해 두고, 그것도 없으면 늘 있는 요소로 돌아가요
  const dataParts = opener && opener !== document.body ? Object.entries(opener.dataset || {}).map(([k, v]) => `[data-${k.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}="${CSS.escape(v)}"]`) : [];
  const restoreSelector = dataParts.length ? `${opener.tagName.toLowerCase()}${dataParts.join('')}` : null;
  const ok = el('button', { type: 'button', class: 'btn primary', id: 'closed-modal-ok', text: '확인 · 내가 낸 내용 보기', onClick: () => close() });
  const modal = el('div', { class: 'modal closed-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'closed-modal-title', 'aria-describedby': 'closed-modal-desc', tabindex: '-1' }, [
    el('div', { class: 'closed-emoji', 'aria-hidden': 'true', text: '🙏' }),
    el('h2', { id: 'closed-modal-title', text: CLOSED_TITLE }),
    el('p', { id: 'closed-modal-desc', text: `선생님이 ${data.round?.name || '이번'} 조사를 마감했어. 지금은 더 제출하거나 고칠 수 없고, 내가 낸 내용은 잘 저장돼 있어. 선생님이 다음 조사를 시작하면 다시 할 수 있어.` }),
    ok,
  ]);
  const backdrop = el('div', { class: 'modal-backdrop closed-backdrop', id: 'closed-modal' }, [modal]);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  // Esc 로 닫고, Tab 은 창 안에서만 돌게 (간단한 포커스 트랩)
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key !== 'Tab') return;
    const focusable = [...modal.querySelectorAll('button:not(:disabled), a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')];
    if (!focusable.length) { e.preventDefault(); modal.focus(); return; }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', onKey);
  function close() {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
    document.body.classList.remove('modal-open');
    app.inert = false;
    closedModal = null;
    // 이전 포커스 복원: 다시 그려서 요소가 바뀌었으면 같은 id 의 새 요소로
    const usable = (node) => node?.isConnected && node !== document.body && node !== document.documentElement && !node.disabled && typeof node.focus === 'function';
    const candidates = [restoreId ? document.getElementById(restoreId) : null, restoreSelector ? app.querySelector(restoreSelector) : null, opener, app.querySelector('.step-pill.active'), document.getElementById('refresh-student')];
    const restore = candidates.find(usable);
    if (restore) restore.focus({ preventScroll: true });
  }
  closedModal = { close, focus: () => ok.focus() };
  document.body.classList.add('modal-open');
  app.inert = true;        // 뒤의 버튼이 눌리거나 포커스를 받지 않게
  document.body.append(backdrop);
  ok.focus();
}
function closeClosedModal() { closedModal?.close(); }
// 마감 상태에 맞춰 창을 열거나 닫습니다. announce 면 다시 열렸을 때 토스트로 알리고,
// openerId 는 다시 그리기 전에 포커스가 있던 요소의 id(창을 닫으면 그 자리로 돌아감)입니다.
function syncClosedModal({ announce = false, openerId = null } = {}) {
  if (data.room.locked) { openClosedModal({ openerId }); return; }
  closeClosedModal();
  if (announce) toast(REOPENED_TEXT, 4500);
}
// 임시 저장 충돌 등으로 최신 내용을 들여오지 못할 때도, 마감·다시 열림만은 화면에 반영합니다.
function applyLockChange(next) {
  if (Boolean(next.room.locked) === Boolean(data.room.locked)) return;
  const openerId = document.activeElement?.id || null;
  if (!next.room.locked) stepError = null;   // 다시 열렸으면 마감 안내 말풍선은 지움
  data = next;
  closeRelationEditor?.();
  render();
  syncClosedModal({ announce: true, openerId });
}

// ---------- 주기 확인 ----------
// 화면이 보이는 동안 1분마다 마감 여부를 확인합니다. 숨겨지면 멈추고, 다시 보이면 visibilitychange 가 바로 확인한 뒤 다시 시작합니다.
// 먼저 "바뀐 게 있나"만 가볍게 묻고, 바뀌었을 때만 내 화면 자료를 다시 받아요.
async function pollTick() {
  if (document.visibilityState !== 'visible' || refreshPromise || !data) return;
  if (Date.now() - lastActive > POLL_IDLE_MS) return;
  try {
    const { stamp } = await api(`/api/student/${encodeURIComponent(token)}/stamp`);
    if (stamp === lastStamp) return;
    lastStamp = stamp;
  } catch { return; }   // 잠깐 연결이 안 되면 다음 번에 다시 확인
  void refreshStudent();
}
function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => { void pollTick(); }, POLL_MS);
}
// 한동안 쉬다가 다시 화면을 건드리면 바로 한 번 확인해요 (그 사이 마감됐을 수 있으니)
function markActive() {
  const wasIdle = Date.now() - lastActive > POLL_IDLE_MS;
  lastActive = Date.now();
  if (wasIdle) void pollTick();
}
for (const type of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(type, markActive, { passive: true });
function stopPolling() {
  clearInterval(pollTimer);
  pollTimer = null;
}

// ---------- 제출 ----------
async function submit() {
  if (!canSubmit()) return;
  try {
    // 🌱 이번 달 친해진 친구도 관계 지도와 함께 보냅니다 (고른 친구가 없고 글도 없으면 서버가 비움)
    // 🌱 새 학기 첫 조사에는 돌아보기 카드가 없으니 아는 친구 표시만 보내요
    await submitSection('relations', isIntro()
      ? { relations: draft }
      : { relations: draft, closerFriends: { ids: [...closerDraft.ids], text: closerDraft.text.trim(), review: closerDraft.review.trim(), score: closerDraft.score } });
    step = 'relations';
    render();
    toast('제출 완료! 정말 고마워 🎉');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    toast(err.message, 5000);
    if (err.status === 403 || err.status === 409) await reloadAfterRoundChange(err.status);
  }
}

// Delegation runs after each field/chip/role handler, including handlers that redraw their own nodes.
for (const event of ['input', 'change', 'click']) app.addEventListener(event, captureDraft);
function checkpoint() { captureDraft(); void draftStore?.flush({ keepalive: true }); }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { checkpoint(); stopPolling(); }
  else { lastActive = Date.now(); void refreshStudent(); startPolling(); }   // 탭으로 돌아온 것도 '쓰는 중'으로 봐요
});
window.addEventListener('pagehide', checkpoint);
window.addEventListener('pageshow', (e) => { if (e.persisted) void refreshStudent(); });
window.addEventListener('online', () => { void refreshStudent(); });
window.addEventListener('beforeunload', (e) => {
  if (draftStore && !draftStore.getState().safeToLeave) { e.preventDefault(); e.returnValue = ''; }
});

// ---------- 시작 ----------
(async () => {
  try {
    initializeStudent(await api(`/api/student/${encodeURIComponent(token)}`));
    render();
    if (data.room.locked) openClosedModal();   // 처음 열 때부터 마감이면 바로 알림
    if (document.visibilityState === 'visible') startPolling();
  } catch (err) {
    app.replaceChildren(el('section', { class: 'card' }, [
      el('h1', { text: '페이지를 열 수 없어요' }),
      el('p', { text: err.message }),
    ]));
  }
})();

import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { FileStore } from './store.js';
import { newToken, newId } from './tokens.js';
import { REASON_CATALOG, isValidTag, BAD_REASON_MIN, textLength } from './reasons.js';
import { computeStats, listRelations, analyzeConflicts } from './analysis.js';
import { ensureRounds, currentRound, findRound, roundRoom, roundView, makeRound, monthName, nextRoundName, uniqueRoundName } from './rounds.js';
import { analyzeHistory, historyForAi } from './history.js';
import { detectGroups } from './cliques.js';
import { backupOf, restoreRoom, carriedRoles } from './import.js';
import { KNOW_HOW, isIntro, parseKind, cleanHow, listKnown, knownSummary, removeStudentFromKnown, roundHasResponses } from './intro.js';
import { purgeExpired, purgeAll, retentionView, roundExpiresAt, dropStaleAiSeating, RETENTION_MONTHS } from './retention.js';
import { DEFAULT_ROLES, TRAITS, BODY_TRAITS, SELECTION_CRITERIA, normalizeRoles, roomRoles, previousRoleIds, parseHistoryText, validateProfile, validateBody, validateApplication, applicantCounts } from './roles.js';
import { assignRoles, repairAssignment } from './assign.js';
import { DEFAULT_MODEL, aiEnabled, createAiClient, aiAnalyzeRelationships, aiAssignRoles, aiAssignSeats, aiStudentReport } from './ai.js';
import { repairSeating, deskmatePairs } from './seating.js';
import * as pages from './pages.js';
import { findStudents } from '../public/js/notes-parser.js';
import { extractDocument, documentToText, extractRoles, extractRoster, DOC_LIMITS } from './docfiles.js';
import { buildRolesHwpx, buildRolesDocx, makeHwpxDocument, makeDocxDocument } from './export-docs.js';
import { reportDocument } from './report.js';
import { studentReportDocument, studentTimeline, studentFollowups, studentReportFingerprint } from './student-report.js';
import { validateDraft, studentDraftView, saveStudentDraft, clearStudentDraft, removeStudentFromDrafts } from './student-drafts.js';
import { seatingView, saveRoundSeating, removeStudentSeating, walkSeatings } from './seating-history.js';
import { captureAnalysisContext, describeAnalysisContext } from './analysis-context.js';
import { registerGroupRoutes } from './group-routes.js';
import { removeStudentGroups, renameStudentGroups } from './groups.js';
import { registerFollowupRoutes } from './followup-routes.js';
import { followupSummary, removeStudentFollowups, renameStudentFollowups } from './followups.js';
import { summarizeRoleBalance, captureRoleBalanceSnapshot, roleBalancePriorities } from './role-balance.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const LIMITS = {
  roomName: 60,
  roundName: 40,
  studentName: 30,
  students: 80,
  reason: 300,
  minRelations: 10,
  minEach: 10,
  rounds: 36,
};

// 화면은 모두 같은 사이트의 파일만 씁니다. 꾸밈(style 속성)은 화면 코드가 직접 넣어서 허용해요.
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self'", "connect-src 'self'",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

// 악용 방지 한도의 기본값 (환경 변수로 바꿀 수 있고, 0 이면 한도 없음)
const DEFAULT_LIMITS = {
  AI_ROOM_DAILY_LIMIT: 40,    // 교실 하나가 하루에 쓸 수 있는 AI 호출 수
  AI_DAILY_LIMIT: 100,        // 사이트 전체의 하루 AI 호출 수 (API 요금 상한)
  ROOM_DAILY_LIMIT: 300,      // 사이트 전체에서 하루에 만들 수 있는 교실 수 (예시 · 복원 포함)
  IMPORT_DAILY_LIMIT: 30,     // 그 가운데 JSON 복원 수 (복원은 자료가 커요)
  CODE_FAIL_DAILY_LIMIT: 200, // 교실 만들기 코드를 틀릴 수 있는 횟수 (코드를 때려 맞히지 못하게)
};
function limitOf(name) {
  const n = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_LIMITS[name];
}
const kstDay = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
/** 길이가 달라도 걸리는 시간이 같도록 해시끼리 견줍니다. */
const sameSecret = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const bad = (msg) => new HttpError(400, msg);

function cleanName(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim();
}

function parseStudentNames(input) {
  const raw = Array.isArray(input) ? input.join('\n') : String(input ?? '');
  const names = raw
    .split(/[\n,、，;]+/)
    .map(cleanName)
    .filter(Boolean);
  const unique = [];
  const seen = new Set();
  for (const n of names) {
    if (n.length > LIMITS.studentName) throw bad(`이름은 ${LIMITS.studentName}자 이하로 입력해 주세요: ${n.slice(0, 10)}…`);
    if (seen.has(n)) throw bad(`같은 이름이 두 번 있어요: ${n}. 구분할 수 있게 적어 주세요 (예: 김민준A, 김민준B).`);
    seen.add(n);
    unique.push(n);
  }
  return unique;
}

function makeStudent(name) {
  return { id: newId(), name, token: newToken(16), createdAt: new Date().toISOString() };
}

function parseMin(v, fallback) {
  const n = Number.parseInt(v ?? fallback, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(LIMITS.minEach, n));
}

/** 교실의 최소 표시 인원: 좋은 사이 / 안 좋은 사이 각각 */
function minimums(room) {
  const minGood = room.minGood ?? room.minRelations ?? 3;
  const minBad = room.minBad ?? 1;
  return { minGood, minBad };
}

function newRoom(name, names, minGood, minBad, kind = 'regular') {
  const now = new Date().toISOString();
  const round = makeRound(monthName(now), now, kind);
  return {
    id: newId(6),
    name,
    adminToken: newToken(24),
    createdAt: now,
    minGood,
    minBad,
    students: names.map(makeStudent),
    rounds: [round],
    currentRoundId: round.id,
  };
}

// aiClient: 테스트에서 가짜 Claude 클라이언트를 넣을 때만 사용합니다. 평소에는 ANTHROPIC_API_KEY 로 켭니다.
export function createApp({ store = new FileStore(null), baseUrl = process.env.BASE_URL || '', storageNotice = null, storageKind = 'file', aiClient = null } = {}) {
  // 저장소 상태: DB 에 다시 붙는 저장소(ReconnectingStore)는 지금 상태를 직접 알려 줘요
  const storageInfo = () => (typeof store.status === 'function' ? store.status() : { kind: storageKind, notice: storageNotice || null, reason: null });
  const aiOn = () => Boolean(aiClient) || aiEnabled();
  const makeAi = () => createAiClient(aiClient ? { client: aiClient } : undefined);
  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');
  // 본문은 평소 300KB 까지. 전체 JSON 으로 교실을 복원할 때만 4MB 까지 받아요 (Vercel 서버리스 요청 한도 4.5MB 안쪽)
  const jsonBody = express.json({ limit: '300kb' });
  const jsonImportBody = express.json({ limit: '4mb' });
  app.use((req, res, next) => (req.method === 'POST' && req.path === '/api/rooms/import' ? jsonImportBody : jsonBody)(req, res, next));
  app.use((req, res, next) => {
    // 토큰이 담긴 주소가 다른 사이트로 새지 않도록
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    // 이 사이트의 스크립트 · 글꼴 · 그림만 쓰도록 제한 (혹시 화면에 끼어든 스크립트가 있어도 실행되지 않게 하는 이중 안전장치)
    res.set('Content-Security-Policy', CSP);
    res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    // 학생 응답이 담긴 API 응답은 브라우저나 중간 서버에 남기지 않아요 (여럿이 쓰는 컴퓨터 대비)
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
  });

  const publicBase = (req) => (baseUrl ? baseUrl.replace(/\/+$/, '') : `${req.protocol}://${req.get('host')}`);
  const studentUrl = (req, student) => `${publicBase(req)}/s/${student.token}`;
  const adminUrl = (req, room) => `${publicBase(req)}/t/${room.adminToken}`;

  // ---------- helpers ----------
  // 보관 기간이 지난 회차는 교실을 열 때마다 정리합니다 (예약 작업과 별개로 이중 안전장치)
  async function applyRetention(room) {
    const probe = purgeExpired(structuredClone(room));
    if (!probe.changed) return room;
    if (probe.deleteRoom) {
      await store.deleteRoom(room.id);
      throw new HttpError(410, `이 교실은 ${RETENTION_MONTHS}개월 동안 사용되지 않아 보관 기간이 끝나 삭제되었어요.`);
    }
    const updated = await store.updateRoom(room.id, (fresh) => { ensureRounds(fresh); purgeExpired(fresh); });
    return updated || room;
  }

  async function requireRoom(req) {
    const room = await store.findRoomByAdminToken(req.params.adminToken);
    if (!room) throw new HttpError(404, '교실을 찾을 수 없어요. 관리자 링크를 확인해 주세요.');
    return applyRetention(ensureRounds(room));
  }

  async function requireStudent(req) {
    const found = await store.findStudentByToken(req.params.token);
    if (!found) throw new HttpError(404, '링크가 올바르지 않아요. 선생님께 QR 코드를 다시 받아 주세요.');
    ensureRounds(found.room);
    const room = await applyRetention(found.room);
    const student = room.students.find((st) => st.id === found.student.id) || found.student;
    return { room, student };
  }

  // 교실을 잠그고(저장소에 따라) 읽어서 고친 뒤 저장합니다. mutator 가 던지면 아무것도 바뀌지 않습니다.
  async function mutateRoom(room, mutator) {
    const updated = await store.updateRoom(room.id, (fresh) => { ensureRounds(fresh); mutator(fresh); });
    if (!updated) throw new HttpError(404, '교실을 찾을 수 없어요. 관리자 링크를 확인해 주세요.');
    return updated;
  }

  // ---------- 악용 방지: 하루 사용 한도 · 교실 만들기 코드 ----------
  /** 사이트 전체의 하루 횟수를 1 올립니다. 한도에 닿았으면 429 로 거절해요. (한도 0 = 제한 없음) */
  async function spendDaily(kind, limitName, message) {
    const limit = limitOf(limitName);
    if (!limit || typeof store.bumpCounter !== 'function') return;
    const result = await store.bumpCounter(`${kind}:${kstDay()}`, limit);
    if (!result.ok) throw new HttpError(429, message);
  }
  /**
   * 유료 AI 호출 직전에 부릅니다. 교실별 하루 한도와 사이트 전체 하루 한도를 차례로 확인하고 1번 쓴 것으로 기록해요.
   * 누구나 교실을 만들 수 있기 때문에, 한도가 없으면 모르는 사람이 교실을 만들어 API 요금을 쓰게 할 수 있어요.
   */
  async function chargeAi(found) {
    const roomLimit = limitOf('AI_ROOM_DAILY_LIMIT');
    if (roomLimit) {
      await mutateRoom(found, (room) => {
        const day = kstDay();
        const used = room.aiUsage?.day === day ? room.aiUsage.count : 0;
        if (used >= roomLimit) throw new HttpError(429, `이 교실이 오늘 쓸 수 있는 AI 횟수(${roomLimit}번)를 다 썼어요. 내일 다시 시도해 주세요.`);
        room.aiUsage = { day, count: used + 1 };
      });
    }
    await spendDaily('ai', 'AI_DAILY_LIMIT', '오늘 이 사이트에서 쓸 수 있는 AI 횟수를 다 썼어요. 내일 다시 시도해 주세요. (서버의 AI_DAILY_LIMIT 으로 늘릴 수 있어요)');
  }
  /** 교실 만들기 코드(CREATE_CODE)가 설정된 서버에서는 코드를 아는 사람만 교실을 만들 수 있어요. */
  const createCodeRequired = () => Boolean(process.env.CREATE_CODE);
  async function requireCreateCode(req) {
    if (!createCodeRequired()) return;
    const given = String(req.body?.code ?? '');
    // 틀린 횟수를 세어 코드를 때려 맞히지 못하게 합니다. 한도에 닿으면 그날은 맞는 코드도 받지 않아요 (맞았는지조차 알려 주지 않기 위해)
    const failLimit = limitOf('CODE_FAIL_DAILY_LIMIT');
    const failKey = `codefail:${kstDay()}`;
    const locked = '교실 만들기 코드를 너무 많이 틀려서 오늘은 이 사이트에서 교실을 만들 수 없어요. 내일 다시 시도해 주세요.';
    if (failLimit && typeof store.peekCounter === 'function' && (await store.peekCounter(failKey)) >= failLimit) throw new HttpError(429, locked);
    if (given && sameSecret(given, process.env.CREATE_CODE)) return;
    if (given) await spendDaily('codefail', 'CODE_FAIL_DAILY_LIMIT', locked);   // 코드를 아예 안 보낸 요청(첫 화면에서 그냥 누른 경우)은 세지 않아요
    throw Object.assign(new HttpError(403, given ? '교실 만들기 코드가 올바르지 않아요.' : '이 사이트는 교실 만들기 코드가 있어야 교실을 만들 수 있어요.'), { code: 'CREATE_CODE' });
  }
  /** 교실을 새로 만드는 요청(만들기 · 예시 · 복원)을 하루 횟수에 셉니다. 코드 확인(requireCreateCode)은 각 요청의 맨 앞에서 따로 해요. */
  async function countRoomCreation({ isImport = false } = {}) {
    if (isImport) await spendDaily('import', 'IMPORT_DAILY_LIMIT', '오늘은 이 사이트에서 복원을 더 할 수 없어요. 내일 다시 시도해 주세요.');
    await spendDaily('rooms', 'ROOM_DAILY_LIMIT', '오늘은 이 사이트에서 교실을 더 만들 수 없어요. 내일 다시 시도해 주세요.');
  }

  function findStudent(room, studentId) {
    const student = room.students.find((s) => s.id === studentId);
    if (!student) throw new HttpError(404, '학생을 찾을 수 없어요.');
    return student;
  }

  function requireRound(room, roundId) {
    const round = findRound(room, roundId);
    if (!round) throw new HttpError(404, '회차를 찾을 수 없어요.');
    return round;
  }

  // 반 인원이 적으면 최소 인원도 그만큼 줄어듭니다 (둘을 합쳐 반 친구 수를 넘지 않게)
  function effectiveMins(room, classmateCount) {
    let { minGood, minBad } = minimums(room);
    if (minGood + minBad > classmateCount) {
      const scale = classmateCount / (minGood + minBad || 1);
      minGood = Math.floor(minGood * scale);
      minBad = Math.floor(minBad * scale);
    }
    return { minGood: Math.max(0, minGood), minBad: Math.max(0, minBad) };
  }

  function roundSummary(room, round) {
    const rr = roundRoom(room, round);
    const stats = computeStats(rr);
    const submitted = Object.values(stats).filter((s) => s.submitted).length;
    return {
      ...roundView(round),
      expiresAt: roundExpiresAt(round),
      submitted,
      total: room.students.length,
      good: Object.values(stats).reduce((n, s) => n + s.outGood.length, 0),
      bad: Object.values(stats).reduce((n, s) => n + s.outBad.length, 0),
    };
  }

  function teacherView(req, room, roundId = null) {
    const round = roundId ? requireRound(room, roundId) : currentRound(room);
    const rr = roundRoom(room, round);
    const stats = computeStats(rr);
    const analysis = analyzeConflicts(rr, stats);
    analysis.context = captureAnalysisContext(room, round);
    return {
      room: {
        id: room.id,
        name: room.name,
        createdAt: room.createdAt,
        locked: Boolean(round.closedAt),
        minGood: minimums(room).minGood,
        minBad: minimums(room).minBad,
        minRelations: minimums(room).minGood + minimums(room).minBad,
        adminUrl: adminUrl(req, room),
      },
      round: roundView(round),
      currentRoundId: currentRound(room).id,
      rounds: room.rounds.map((r) => roundSummary(room, r)),
      students: room.students.map((s) => ({
        id: s.id,
        name: s.name,
        token: s.token,
        url: studentUrl(req, s),
        submitted: stats[s.id].submitted,
        submittedAt: stats[s.id].submittedAt,
        body: s.body || {},                       // 학생이 고른 몸 특징 (시력·키·추위·더위)
      })),
      relations: listRelations(rr),
      stats,
      analysis,
      cliques: detectGroups(rr),                  // 친한 무리(좋은 사이로 뭉친 학생들) · 무리 사이의 안 좋은 사이
      // 새 학기 첫 조사(round.kind === 'intro')일 때만: 아는 사이 표시와 요약
      known: isIntro(round) ? listKnown(room, round) : [],
      knownSummary: isIntro(round) ? knownSummary(room, round) : null,
      knowCatalog: KNOW_HOW,
      history: analyzeHistory(room),
      closerFriends: round.closerFriends || {},   // { sid: { ids, text, review, updatedAt } } 돌아보기: 친해진 친구 · 한 달은 어땠나요
      catalog: REASON_CATALOG,
      notice: storageInfo().notice,
      ...seatingView(room, round),
      pastSeatings: pastSeatings(room, round),   // 지난 회차의 저장 자리표 (다양한 짝: 같은 짝꿍 피하기용, 최신이 앞)
      aiSeating: aiSeatingView(room, round),
      teacherNotes: room.teacherNotes || { students: {}, rules: [] },
      followupSummary: followupSummary(room),
      retention: retentionView(room),
      ...rolesView(room, round),
    };
  }

  /**
   * 지난 회차(지금 보는 회차보다 앞선 회차)의 저장된 자리표. 최신 회차가 앞, 최대 limit 개.
   * 자동 배정과 AI 배정이 "지난 자리표와 같은 짝꿍"을 피하는 데 써요. 비어 있는 자리표는 뺍니다.
   */
  function pastSeatings(room, round, limit = 6) {
    const rounds = room.rounds || [];
    const idx = rounds.findIndex((r) => r.id === round.id);
    const out = [];
    for (let i = (idx < 0 ? rounds.length : idx) - 1; i >= 0 && out.length < limit; i--) {
      const seating = seatingView(room, rounds[i]).seating;
      if (!seating?.layout?.blocks?.length || !Object.keys(seating.seats || {}).length) continue;
      out.push({ roundId: rounds[i].id, roundName: rounds[i].name, savedAt: seating.updatedAt || null, layout: seating.layout, seats: seating.seats });
    }
    return out;
  }

  function aiAnalysisView(room, round, historyCache = null) {
    if (!round.aiAnalysis) return null;
    // 지난 회차를 함께 읽은 분석이면 지금도 같은 방식으로 지문을 계산해 최신 여부를 비교합니다.
    // historyRounds(회차별 지문)가 없는 옛 기록은 지난 회차를 전체 지문에 넣던 방식으로 비교합니다
    const saved = round.aiAnalysis.provenance;
    const readHistory = Array.isArray(saved?.historyRounds) || Array.isArray(saved?.historyRoundIds);
    const history = readHistory ? historyForAi(room, round, { cache: historyCache }) : undefined;
    const historyInFingerprint = readHistory && !Array.isArray(saved?.historyRounds);
    return { ...round.aiAnalysis, context: describeAnalysisContext(saved, captureAnalysisContext(room, round, { history, historyInFingerprint })) };
  }

  function aiSeatingView(room, round) {
    if (!round.aiSeating) return null;
    return { ...round.aiSeating, context: describeAnalysisContext(round.aiSeating.provenance, captureAnalysisContext(room, round, { kind: 'seating', extra: round.aiSeating.inputConfig || null })) };
  }

  // 1인 1역 관련 정보 (선생님 화면용)
  function rolesView(room, round) {
    const roles = roomRoles(room);
    const prev = previousRoleIds(room, round);
    return {
      roles,
      roleHistory: room.roleHistory || [],
      previousRoles: prev,                       // { month, byStudent: { sid: [roleId] } }
      roleBalance: summarizeRoleBalance(room, round),
      applications: round.applications || {},    // { sid: { choices, updatedAt } }
      profiles: round.profiles || {},            // { sid: { traits, partnerTraits, partnerText, updatedAt } }
      applicantCounts: applicantCounts(roles, round.applications || {}),
      roleAssignment: round.roleAssignment || null,
      aiAnalysis: aiAnalysisView(room, round),
      ai: { enabled: aiOn(), model: process.env.AI_MODEL || DEFAULT_MODEL },
      traits: TRAITS,
      bodyTraits: BODY_TRAITS,
      selectionCriteria: SELECTION_CRITERIA,
    };
  }

  function studentView(req, room, student) {
    const round = currentRound(room);
    const classmates = room.students.filter((s) => s.id !== student.id).map((s) => ({ id: s.id, name: s.name }));
    const mine = round.relations?.[student.id] || {};
    const intro = isIntro(round);
    const relations = {};
    for (const c of classmates) if (mine[c.id]) relations[c.id] = mine[c.id];
    if (intro) {
      // 새 학기 첫 조사: 아는 친구마다 { type: good · bad · know, how: 어떻게 아는 사이, reason } 한 줄로 합쳐 보여 줘요
      const known = round.known?.[student.id] || {};
      for (const c of classmates) {
        const k = known[c.id];
        if (!k && !relations[c.id]) continue;
        const how = Array.isArray(k?.how) ? k.how : [];
        relations[c.id] = relations[c.id]
          ? { ...relations[c.id], how }
          : { type: 'know', tags: [], how, reason: String(k.note || ''), updatedAt: k.updatedAt || null };
      }
    }
    // 새 학기 첫 조사는 아는 친구가 없을 수도 있으니 꼭 표시해야 하는 수가 없어요
    const mins = intro ? { minGood: 0, minBad: 0 } : effectiveMins(room, classmates.length);
    const roles = roomRoles(room);
    const prev = previousRoleIds(room, round);
    const excludedRoleIds = prev.byStudent[student.id] || [];
    const assignment = round.roleAssignment;
    let assignedRole = null;
    if (assignment?.published) {
      for (const [roleId, sids] of Object.entries(assignment.assignments || {})) {
        if ((sids || []).includes(student.id)) assignedRole = roles.find((r) => r.id === roleId) || null;
      }
    }
    return {
      room: { name: room.name, locked: Boolean(round.closedAt), minGood: mins.minGood, minBad: mins.minBad, minRelations: mins.minGood + mins.minBad, rolesEnabled: roles.length > 0, badReasonMin: BAD_REASON_MIN },
      round: roundView(round),
      me: { id: student.id, name: student.name, body: student.body || {} },
      classmates,
      relations,
      closerFriends: round.closerFriends?.[student.id] || null,   // { ids, text, review, updatedAt } 돌아보기: 친해진 친구 · 한 달은 어땠나요
      submittedAt: round.submissions?.[student.id]?.submittedAt || null,
      draft: studentDraftView(round, student.id),
      catalog: REASON_CATALOG,
      knowCatalog: KNOW_HOW,                     // 새 학기 첫 조사: '어떻게 아는 사이야?' 선택지
      // 1인 1역 · 성향
      roles,
      excludedRoleIds,
      previousRoleMonth: prev.month,
      profile: round.profiles?.[student.id] || null,
      application: round.applications?.[student.id] || null,
      assignedRole,
      traits: TRAITS,
      bodyTraits: BODY_TRAITS,
      selectionCriteria: SELECTION_CRITERIA,
    };
  }

  // ---------- pages ----------
  const page = (html) => (req, res) => res.type('html').send(html);
  app.get('/', page(pages.index));
  app.get('/t/:adminToken', page(pages.teacher));
  app.get('/t/:adminToken/print', page(pages.print));
  app.get('/t/:adminToken/seats', page(pages.seats));
  app.get('/t/:adminToken/roles', page(pages.roles));
  app.get('/t/:adminToken/groups', page(pages.groups));
  app.get('/t/:adminToken/followups', page(pages.followups));
  app.get('/t/:adminToken/report', (req, res) => res.type('html').send(pages.report || pages.notFound));
  app.get('/t/:adminToken/student-report', page(pages.studentReport));
  app.get('/s/:token', page(pages.student));
  app.use(express.static(PUBLIC_DIR, { index: false }));

  registerGroupRoutes(app, { requireRoom, mutateRoom, requireRound, currentRound });
  registerFollowupRoutes(app, { requireRoom, mutateRoom });

  app.get('/api/health', (req, res) => { const info = storageInfo(); res.json({ ok: true, storage: info.kind, notice: info.notice || null, ...(info.reason ? { storageReason: info.reason, storageDetail: info.detail || null, storageHost: info.host || null } : {}), retentionMonths: RETENTION_MONTHS, createCodeRequired: createCodeRequired() }); });

  // 보관 기간이 지난 데이터 정리. CRON_SECRET 이 설정되어 있으면 그 값으로만 호출할 수 있습니다.
  const purgeHandler = async (req, res) => {
    const secret = process.env.CRON_SECRET;
    if (secret && req.get('authorization') !== `Bearer ${secret}`) throw new HttpError(401, '권한이 없어요.');
    const result = await purgeAll(store);
    res.json({ ok: true, retentionMonths: RETENTION_MONTHS, ...result });
  };
  app.get('/api/maintenance/purge', purgeHandler);
  app.post('/api/maintenance/purge', purgeHandler);

  // ---------- 파일 올리기 공통 ----------
  const rawFile = express.raw({ type: () => true, limit: DOC_LIMITS.file });
  const uploadedName = (req) => { try { return decodeURIComponent(req.get('x-file-name') || ''); } catch { return ''; } };

  // 학생 명단 파일(한글·워드·텍스트) → 이름 목록 (저장하지 않음; 교실 만들기 화면과 선생님 페이지에서 사용)
  app.post('/api/roster/parse', rawFile, async (req, res) => {
    const doc = extractDocument(req.body, uploadedName(req));
    const result = extractRoster(doc);
    res.json({ format: doc.format, ...result });
  });

  // ---------- room creation ----------
  app.post('/api/rooms', async (req, res) => {
    await requireCreateCode(req);
    const name = cleanName(req.body?.name);
    if (!name) throw bad('교실 이름을 입력해 주세요.');
    if (name.length > LIMITS.roomName) throw bad(`교실 이름은 ${LIMITS.roomName}자 이하로 입력해 주세요.`);
    const names = parseStudentNames(req.body?.students);
    if (names.length < 2) throw bad('학생을 2명 이상 입력해 주세요.');
    if (names.length > LIMITS.students) throw bad(`학생은 최대 ${LIMITS.students}명까지 등록할 수 있어요.`);
    const minGood = parseMin(req.body?.minGood, 3);
    const minBad = parseMin(req.body?.minBad, 1);

    // 반이 바뀌고 처음 하는 조사면 '새 학기 첫 조사'(아는 친구 · 예전 사이 표시)로 시작할 수 있어요
    const room = newRoom(name, names, minGood, minBad, parseKind(req.body?.kind));
    // 새 학년 교실로 시작할 때: 지난 교실의 1인 1역 역할 목록을 함께 가져올 수 있어요 (선택)
    const roles = carriedRoles(req.body?.roles);
    if (roles.length) room.roles = roles;
    await countRoomCreation();   // 내용이 올바른 요청만 하루 한도에 셉니다
    await store.createRoom(room);
    res.status(201).json({ id: room.id, name: room.name, adminToken: room.adminToken, adminUrl: adminUrl(req, room), studentCount: room.students.length, roleCount: roles.length });
  });

  // 전체 JSON(내보내기 파일)의 복원용 원본으로 교실을 그대로 되살립니다. 선생님 열쇠와 학생 링크는 새로 발급해요.
  app.post('/api/rooms/import', async (req, res) => {
    await requireCreateCode(req);   // 큰 파일을 검사하기 전에 먼저 확인해요
    const room = ensureRounds(restoreRoom(req.body?.backup, { name: cleanName(req.body?.name) }));
    // 보관 기간(14개월)이 지난 회차는 복원해도 곧바로 지워지므로, 여기서 미리 정리하고 알려 줍니다
    const before = room.rounds.length;
    const purge = purgeExpired(room);
    if (purge.deleteRoom || purge.removed.length === before) throw bad(`이 파일의 조사 자료는 보관 기간(${RETENTION_MONTHS}개월)이 지나 복원할 수 없어요.`);
    ensureRounds(room);
    // 저장하기 전에 주요 화면을 한 번씩 만들어 봅니다. 여기서 오류가 나면 파일이 손상됐거나 고쳐진 것이므로 받지 않아요
    try {
      teacherView(req, room);
      studentView(req, room, room.students[0]);
      for (const round of room.rounds) {
        teacherView(req, room, round.id);
        reportDocument({ room, round });
      }
      for (const student of room.students) studentReportDocument({ room, studentId: student.id });
    } catch (err) {
      if (err instanceof HttpError && err.status === 400) throw err;
      throw bad('파일 내용을 읽는 중에 문제가 생겼어요. 선생님 페이지에서 내려받은 전체 JSON 파일을 고치지 않고 그대로 올려 주세요.');
    }
    await countRoomCreation({ isImport: true });
    await store.createRoom(room);
    res.status(201).json({
      id: room.id, name: room.name, adminToken: room.adminToken, adminUrl: adminUrl(req, room),
      studentCount: room.students.length, roundCount: room.rounds.length, droppedRounds: purge.removed.length, restored: true,
    });
  });

  // 체험용 예시 교실 (세 회차의 임의 관계 데이터 포함)
  app.post('/api/rooms/demo', async (req, res) => {
    await requireCreateCode(req);
    await countRoomCreation();
    const names = ['김하늘', '이도윤', '박서연', '최지우', '정민준', '강예린', '조현우', '윤서아', '임시우', '한지민', '오준서', '서다은'];
    const room = newRoom('예시 교실 (체험용)', names, 3, 1);
    const ids = room.students.map((s) => s.id);
    const goodTags = REASON_CATALOG.good.map((r) => r.id);
    // 결정적인 의사난수(같은 패턴이 매번 나오도록)
    let seed = 7;
    const rand = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
    const pick = (arr) => arr[Math.floor(rand() * arr.length)];

    const now = new Date();
    const monthsAgo = (k) => new Date(now.getFullYear(), now.getMonth() - k, 5, 9, 0, 0);
    // 안 좋은 사이는 객관식 없이 무슨 일이 있었는지 20자 이상 직접 적음 (BAD_REASON_MIN)
    const badReasons = [
      '지난주에 급식 줄에서 새치기했다고 말다툼을 했어요.',
      '체육 시간에 내가 공을 놓쳤다고 여러 번 놀려서 속상했어요.',
      '내 필통을 허락 없이 가져가서 돌려 달라고 해도 안 줬어요.',
      '같이 놀 때 자기 마음대로만 하고 내 말은 안 들어 줘요.',
    ];
    const closerTexts = ['같은 모둠이 되어서 발표 준비를 같이 하다가 친해졌어요.', '쉬는 시간에 같이 보드게임을 하면서 친해졌어요.', '체육 시간에 같은 팀이 되어서 더 친해졌어요.'];
    const reviewTexts = ['모둠 활동이 재미있었고 친구들이랑 더 친해졌어요.', '수학이 조금 어려웠지만 짝이 도와줘서 괜찮았어요.', '체육 대회 연습이 힘들었는데 끝나고 나니 뿌듯했어요.'];
    const makeRelations = (prev, at, skipLast) => {
      const relations = {};
      const submissions = {};
      const closerFriends = {};
      ids.forEach((from, i) => {
        if (skipLast && i === ids.length - 1) return; // 지금 회차는 한 명 미제출 상태로
        const rels = {};
        const others = ids.filter((x) => x !== from);
        // 지난 회차 관계를 70% 유지하고 일부는 바뀜
        for (const [to, rel] of Object.entries(prev?.[from] || {})) if (rand() < 0.7) rels[to] = { ...rel, updatedAt: at };
        const need = (type) => Object.values(rels).filter((x) => x.type === type).length < 3;
        while (need('good') || need('bad') || Object.keys(rels).length < 6) {
          const to = pick(others);
          if (rels[to]) continue;
          const isBad = need('bad') ? true : need('good') ? false : rand() < 0.4;
          rels[to] = isBad
            ? { type: 'bad', tags: [], reason: pick(badReasons), updatedAt: at }
            : { type: 'good', tags: rand() < 0.7 ? [pick(goodTags)] : [], reason: rand() < 0.3 ? '쉬는 시간에 항상 같이 놀아요.' : '', updatedAt: at };
        }
        relations[from] = rels;
        submissions[from] = { submittedAt: at };
        // 제출한 학생의 40% 정도는 이번 달 친해진 친구를 1~2명 고르고, 그중 절반은 어떻게 친해졌는지도 적음
        if (rand() < 0.4) {
          const picked = [...new Set([pick(others), ...(rand() < 0.5 ? [pick(others)] : [])])];
          closerFriends[from] = { ids: picked, text: rand() < 0.5 ? pick(closerTexts) : '', review: rand() < 0.5 ? pick(reviewTexts) : '', score: 3 + Math.floor(rand() * 3), updatedAt: at };
        } else if (rand() < 0.2) {
          closerFriends[from] = { ids: [], text: '', review: pick(reviewTexts), score: 2 + Math.floor(rand() * 4), updatedAt: at };   // 친구는 안 고르고 한 달 돌아보기만 적은 학생
        } else if (rand() < 0.5) {
          closerFriends[from] = { ids: [], text: '', review: '', score: 2 + Math.floor(rand() * 4), updatedAt: at };   // 점수만 매긴 학생
        }
      });
      return { relations, submissions, closerFriends };
    };

    room.rounds = [];
    let prev = null;
    for (let k = 2; k >= 0; k--) {
      const at = monthsAgo(k).toISOString();
      const data = makeRelations(prev, at, k === 0);
      room.rounds.push({ id: newId(), name: monthName(at), startedAt: at, closedAt: k === 0 ? null : monthsAgo(k - 1).toISOString(), ...data });
      prev = data.relations;
    }
    room.currentRoundId = room.rounds[room.rounds.length - 1].id;
    await store.createRoom(room);
    res.status(201).json({ id: room.id, name: room.name, adminToken: room.adminToken, adminUrl: adminUrl(req, room), studentCount: room.students.length });
  });

  // ---------- 자동 확인용 가벼운 요청 ----------
  // 화면은 일정 간격으로 "바뀐 게 있나"만 묻고, 표시(stamp)가 달라졌을 때만 교실을 다시 불러옵니다.
  // 교실 자료를 통째로 읽지 않으므로 화면을 켜 둬도 DB 전송량을 거의 쓰지 않아요.
  const stampOf = async (method, token) => {
    if (typeof store[method] !== 'function') return String(Date.now());   // 표시를 모르는 저장소면 늘 '바뀜'으로 (예전처럼 매번 다시 불러옴)
    return store[method](token);
  };
  app.get('/api/teacher/:adminToken/stamp', async (req, res) => {
    const stamp = await stampOf('stampByAdminToken', req.params.adminToken);
    if (!stamp) throw new HttpError(404, '교실을 찾을 수 없어요. 관리자 링크를 확인해 주세요.');
    res.json({ stamp });
  });
  app.get('/api/student/:token/stamp', async (req, res) => {
    const stamp = await stampOf('stampByStudentToken', req.params.token);
    if (!stamp) throw new HttpError(404, '링크가 올바르지 않아요. 선생님께 QR 코드를 다시 받아 주세요.');
    res.json({ stamp });
  });

  // ---------- teacher API ----------
  app.get('/api/teacher/:adminToken', async (req, res) => {
    const room = await requireRoom(req);
    res.json(teacherView(req, room, req.query.round ? String(req.query.round) : null));
  });

  app.patch('/api/teacher/:adminToken', async (req, res) => {
    const found = await requireRoom(req);
    const body = req.body || {};
    const room = await mutateRoom(found, (room) => {
      if (typeof body.locked === 'boolean') {
        const round = currentRound(room);
        round.closedAt = body.locked ? (round.closedAt || new Date().toISOString()) : null;
      }
      if (body.minGood !== undefined || body.minBad !== undefined) {
        const cur = minimums(room);
        const g = body.minGood !== undefined ? Number.parseInt(body.minGood, 10) : cur.minGood;
        const b = body.minBad !== undefined ? Number.parseInt(body.minBad, 10) : cur.minBad;
        if (!Number.isFinite(g) || g < 0 || g > LIMITS.minEach || !Number.isFinite(b) || b < 0 || b > LIMITS.minEach) throw bad(`최소 인원은 각각 0~${LIMITS.minEach} 사이여야 해요.`);
        room.minGood = g;
        room.minBad = b;
        delete room.minRelations;
      }
      if (body.name !== undefined) {
        const name = cleanName(body.name);
        if (!name || name.length > LIMITS.roomName) throw bad('교실 이름이 올바르지 않아요.');
        room.name = name;
      }
    });
    res.json(teacherView(req, room));
  });

  app.delete('/api/teacher/:adminToken', async (req, res) => {
    const room = await requireRoom(req);
    await store.deleteRoom(room.id);
    res.json({ ok: true });
  });

  // 선생님 관리 링크 재발급: 링크가 다른 사람에게 알려졌을 때 새 링크를 만들고 예전 링크는 바로 못 쓰게 합니다
  app.post('/api/teacher/:adminToken/rotate', async (req, res) => {
    const found = await requireRoom(req);
    const room = await mutateRoom(found, (room) => {
      if (room.adminToken !== found.adminToken) throw new HttpError(409, '링크가 이미 바뀌었어요. 새 링크로 다시 열어 주세요.');
      room.adminToken = newToken(24);
      room.adminRotatedAt = new Date().toISOString();
    });
    res.json({ adminToken: room.adminToken, adminUrl: adminUrl(req, room) });
  });

  // ---------- rounds ----------
  // 새 회차 시작: 지금 회차를 마감하고 빈 회차를 엽니다.
  app.post('/api/teacher/:adminToken/rounds', async (req, res) => {
    const found = await requireRoom(req);
    const requested = cleanName(req.body?.name);
    if (requested.length > LIMITS.roundName) throw bad(`회차 이름은 ${LIMITS.roundName}자 이하로 적어 주세요.`);
    let created = null;
    const room = await mutateRoom(found, (room) => {
      if (room.rounds.length >= LIMITS.rounds) throw bad(`회차는 ${LIMITS.rounds}개까지 만들 수 있어요.`);
      // 이름을 안 보내면 지금 달 이름으로, 같은 달에 이미 조사했으면 "2026년 10월 2차"처럼 (한 달에 여러 번 조사 가능)
      const name = requested || nextRoundName(room);
      if (room.rounds.some((r) => r.name === name)) {
        const base = name.replace(/\s*\d+차$/, '');   // "2026년 10월 2차"를 또 적었으면 "3차"를 제안 ("2차 2차"가 되지 않게)
        throw bad(`같은 이름의 회차가 이미 있어요: ${name}. 같은 달에 다시 조사하려면 "${uniqueRoundName(room, base)}"처럼 적어 주세요.`);
      }
      const now = new Date().toISOString();
      const cur = currentRound(room);
      if (!cur.closedAt) cur.closedAt = now;
      created = makeRound(name, now, parseKind(req.body?.kind));
      room.rounds.push(created);
      room.currentRoundId = created.id;
    });
    res.status(201).json(teacherView(req, room, created.id));
  });

  // 회차 이름 바꾸기 / 마감 / 마감 해제 (마감 해제는 가장 최근 회차만)
  app.patch('/api/teacher/:adminToken/rounds/:roundId', async (req, res) => {
    const found = await requireRoom(req);
    requireRound(found, req.params.roundId);
    const body = req.body || {};
    const room = await mutateRoom(found, (room) => {
      const round = requireRound(room, req.params.roundId);
      if (body.name !== undefined) {
        const name = cleanName(body.name);
        if (!name || name.length > LIMITS.roundName) throw bad('회차 이름이 올바르지 않아요.');
        if (room.rounds.some((r) => r.id !== round.id && r.name === name)) throw bad(`같은 이름의 회차가 이미 있어요: ${name}`);
        const oldName = round.name;
        round.name = name;
        // 이 회차에서 공개한 배정 기록도 같은 이름을 따라갑니다.
        const history = room.roleHistory || [];
        const mine = history.find((h) => h.roundId === round.id || (h.source === 'published' && h.month === oldName));
        if (mine) {
          mine.roundId = round.id;
          mine.month = name;
          room.roleHistory = history.filter((h) => h === mine || h.month !== name);
        }
      }
      if (body.kind !== undefined) {
        // 조사 종류(평소 조사 ↔ 새 학기 첫 조사)는 응답이 하나도 없을 때만 바꿀 수 있어요
        const kind = parseKind(body.kind);
        if (kind !== (isIntro(round) ? 'intro' : 'regular')) {
          if (roundHasResponses(round)) throw bad('이미 응답이 있는 회차는 조사 종류를 바꿀 수 없어요. 새 회차를 시작해 주세요.');
          if (kind === 'intro') { round.kind = 'intro'; round.known ||= {}; } else { delete round.kind; delete round.known; }
          for (const sid of Object.keys(round.studentDrafts || {})) clearStudentDraft(round, sid, 'relations');   // 다른 종류로 쓰던 임시 저장은 비워요
        }
      }
      if (typeof body.closed === 'boolean') {
        if (!body.closed && round.id !== currentRound(room).id) throw bad('지난 회차는 다시 열 수 없어요. 새 회차를 시작해 주세요.');
        round.closedAt = body.closed ? (round.closedAt || new Date().toISOString()) : null;
      }
    });
    res.json(teacherView(req, room, req.params.roundId));
  });

  app.delete('/api/teacher/:adminToken/rounds/:roundId', async (req, res) => {
    const found = await requireRoom(req);
    requireRound(found, req.params.roundId);
    const room = await mutateRoom(found, (room) => {
      if (room.rounds.length <= 1) throw bad('회차가 하나뿐이면 지울 수 없어요. 대신 학생 응답 초기화를 사용해 주세요.');
      room.rounds = room.rounds.filter((r) => r.id !== req.params.roundId);
      if (room.groupActivities) room.groupActivities = room.groupActivities.filter((a) => a.roundId !== req.params.roundId);
      if (room.currentRoundId === req.params.roundId) room.currentRoundId = room.rounds[room.rounds.length - 1].id;
      dropStaleAiSeating(room);   // 그 회차 응답으로 만든 AI 자리 배정안(실명이 든 갈등 예측)도 함께 지움
    });
    res.json(teacherView(req, room));
  });

  // ---------- students ----------
  app.post('/api/teacher/:adminToken/students', async (req, res) => {
    const found = await requireRoom(req);
    const names = parseStudentNames(req.body?.name ?? req.body?.students);
    if (names.length === 0) throw bad('학생 이름을 입력해 주세요.');
    const room = await mutateRoom(found, (room) => {
      if (room.students.length + names.length > LIMITS.students) throw bad(`학생은 최대 ${LIMITS.students}명까지 등록할 수 있어요.`);
      for (const n of names) {
        if (room.students.some((s) => s.name === n)) throw bad(`이미 있는 이름이에요: ${n}`);
      }
      for (const n of names) room.students.push(makeStudent(n));
    });
    res.status(201).json(teacherView(req, room));
  });

  // 여러 명 한 번에 추가 (명단 파일에서 읽은 이름 등). 이미 있는 이름은 건너뜁니다.
  app.post('/api/teacher/:adminToken/students/bulk', async (req, res) => {
    const found = await requireRoom(req);
    const names = parseStudentNames(req.body?.names ?? req.body?.students);
    if (names.length === 0) throw bad('학생 이름을 입력해 주세요.');
    let added = [];
    let skipped = [];
    const room = await mutateRoom(found, (room) => {
      const have = new Set(room.students.map((s) => s.name));
      added = names.filter((n) => !have.has(n));
      skipped = names.filter((n) => have.has(n));
      if (room.students.length + added.length > LIMITS.students) throw bad(`학생은 최대 ${LIMITS.students}명까지 등록할 수 있어요. (지금 ${room.students.length}명 + ${added.length}명)`);
      for (const n of added) room.students.push(makeStudent(n));
    });
    res.status(added.length ? 201 : 200).json({ ...teacherView(req, room), added, skipped });
  });

  app.patch('/api/teacher/:adminToken/students/:studentId', async (req, res) => {
    const found = await requireRoom(req);
    findStudent(found, req.params.studentId);
    const name = cleanName(req.body?.name);
    if (!name || name.length > LIMITS.studentName) throw bad('이름이 올바르지 않아요.');
    const room = await mutateRoom(found, (room) => {
      const student = findStudent(room, req.params.studentId);
      if (room.students.some((s) => s.id !== student.id && s.name === name)) throw bad(`이미 있는 이름이에요: ${name}`);
      const oldName = student.name;
      student.name = name;
      renameInAiTexts(room, oldName, name);
      renameStudentGroups(room, student, oldName, name);
      renameStudentFollowups(room, student, oldName, name);
    });
    res.json(teacherView(req, room));
  });

  app.delete('/api/teacher/:adminToken/students/:studentId', async (req, res) => {
    const found = await requireRoom(req);
    findStudent(found, req.params.studentId);
    const room = await mutateRoom(found, (room) => {
      const idx = room.students.findIndex((s) => s.id === req.params.studentId);
      if (idx === -1) throw new HttpError(404, '학생을 찾을 수 없어요.');
      const [student] = room.students.splice(idx, 1);
      for (const round of room.rounds) {
        removeStudentFromDrafts(round, student.id);
        delete round.relations[student.id];
        delete round.submissions[student.id];
        for (const targets of Object.values(round.relations)) delete targets[student.id];
        delete round.profiles?.[student.id];
        delete round.applications?.[student.id];
        removeStudentFromCloserFriends(round, student.id);
        removeStudentFromKnown(round, student.id);
        if (round.roleAssignment) {
          const ra = round.roleAssignment;
          for (const [rid, list] of Object.entries(ra.assignments || {})) ra.assignments[rid] = (list || []).filter((x) => x !== student.id);
          if (ra.explanations) delete ra.explanations[student.id];
          if (ra.balanceSnapshot?.choicesByStudent) delete ra.balanceSnapshot.choicesByStudent[student.id];
          ra.unassigned = (ra.unassigned || []).filter((x) => x !== student.id);
        }
        if (round.aiAnalysis) scrubAiAnalysis(round.aiAnalysis, student);
        if (round.aiSeating) scrubAiSeating(round.aiSeating, student);
      }
      for (const h of room.roleHistory || []) {
        for (const [rid, list] of Object.entries(h.assignments || {})) h.assignments[rid] = (list || []).filter((x) => x !== student.id);
        if (h.balanceSnapshot?.choicesByStudent) delete h.balanceSnapshot.choicesByStudent[student.id];
      }
      if (room.teacherNotes) {
        delete room.teacherNotes.students?.[student.id];
        room.teacherNotes.rules = (room.teacherNotes.rules || []).filter((r) => r.a !== student.id && r.b !== student.id);
      }
      removeStudentSeating(room, student.id);
      removeStudentGroups(room, student);
      removeStudentFollowups(room, student);
      if (room.studentReports) {
        delete room.studentReports[student.id];   // 그 학생의 AI 상담 도움말
        const name = String(student.name || '').trim();
        if (name.length >= 2) for (const report of Object.values(room.studentReports)) mapStudentReportTexts(report, (t) => t.split(name).join('(삭제된 학생)'));
      }
    });
    res.json(teacherView(req, room));
  });

  // 교사 메모와 지정 규칙 (앞자리 필요, 떨어뜨리기/가까이 앉히기)
  app.put('/api/teacher/:adminToken/notes', async (req, res) => {
    const found = await requireRoom(req);
    const body = req.body || {};
    const ids = new Set(found.students.map((st) => st.id));
    const students = {};
    for (const [sid, n] of Object.entries(body.notes || {})) {
      if (!ids.has(sid)) throw bad('없는 학생이 메모에 포함되어 있어요.');
      const memo = String(n?.memo ?? '').trim();
      if (memo.length > LIMITS.reason) throw bad(`메모는 ${LIMITS.reason}자 이하로 적어 주세요.`);
      const front = Boolean(n?.front);
      if (memo || front) students[sid] = { memo, front };
    }
    const rules = [];
    const seen = new Set();
    for (const r of Array.isArray(body.rules) ? body.rules : []) {
      if (!r || !['apart', 'together'].includes(r.type)) throw bad('규칙 종류는 떨어뜨리기 또는 가까이 앉히기여야 해요.');
      if (!ids.has(r.a) || !ids.has(r.b) || r.a === r.b) throw bad('규칙의 학생이 올바르지 않아요.');
      const key = [r.a, r.b].sort().join('|');
      if (seen.has(key)) throw bad('같은 두 학생에 대한 규칙이 두 개 있어요.');
      seen.add(key);
      rules.push({ type: r.type, a: r.a, b: r.b, note: String(r.note ?? '').trim().slice(0, 100) });
    }
    if (rules.length > 100) throw bad('규칙은 100개까지 만들 수 있어요.');
    const room = await mutateRoom(found, (rm) => { rm.teacherNotes = { students, rules, updatedAt: new Date().toISOString() }; });
    res.json(teacherView(req, room));
  });

  // 학생 응답 초기화 (기본: 지금 회차, body.roundId 로 지정 가능)
  app.post('/api/teacher/:adminToken/students/:studentId/reset', async (req, res) => {
    const found = await requireRoom(req);
    findStudent(found, req.params.studentId);
    const roundId = req.body?.roundId ? String(req.body.roundId) : null;
    const room = await mutateRoom(found, (room) => {
      const student = findStudent(room, req.params.studentId);
      const round = roundId ? requireRound(room, roundId) : currentRound(room);
      delete round.relations[student.id];
      delete round.submissions[student.id];
      delete round.closerFriends?.[student.id];   // 관계 지도와 함께 낸 '친해진 친구'도 그 학생 것만 지움
      delete round.known?.[student.id];           // 새 학기 첫 조사의 '아는 친구' 표시도 그 학생 것만 지움
      clearStudentDraft(round, student.id);
    });
    res.json(teacherView(req, room, roundId));
  });

  // 학생 링크(QR) 재발급 - 기존 링크는 더 이상 동작하지 않음
  app.post('/api/teacher/:adminToken/students/:studentId/rotate', async (req, res) => {
    const found = await requireRoom(req);
    findStudent(found, req.params.studentId);
    const room = await mutateRoom(found, (room) => {
      findStudent(room, req.params.studentId).token = newToken(16);
    });
    res.json(teacherView(req, room));
  });

  // 자리 배정 본문 검증 (PUT /seating 과 POST /ai/seating 이 같이 씀)
  const SEAT_ZONES = ['ac'];   // 자리 환경 종류: ac = 냉난방기 바람 자리
  const validSeat = /^b\d+-r\d+-c\d+$/;
  function parseSeatingBody(body, room) {
    const blocks = Array.isArray(body.layout?.blocks) ? body.layout.blocks : null;
    if (!blocks || blocks.length < 1 || blocks.length > 6) throw bad('교실 배치는 1~6개 블록으로 입력해 주세요.');
    const layout = { blocks: blocks.map((b) => {
      const cols = Number.parseInt(b?.cols, 10);
      const rows = Number.parseInt(b?.rows, 10);
      if (!(cols >= 1 && cols <= 4) || !(rows >= 1 && rows <= 10)) throw bad('블록은 가로 1~4, 세로 1~10 사이여야 해요.');
      return { cols, rows };
    }) };
    const seats = {};
    const used = new Set();
    for (const [seatId, studentId] of Object.entries(body.seats || {})) {
      if (!validSeat.test(seatId)) throw bad('좌석 정보가 올바르지 않아요.');
      if (!studentId) continue;
      if (!room.students.some((st) => st.id === studentId)) throw bad('없는 학생이 좌석에 포함되어 있어요.');
      if (used.has(studentId)) throw bad('한 학생이 두 자리에 배정되어 있어요.');
      used.add(studentId);
      seats[seatId] = studentId;
    }
    const pinned = [...new Set((Array.isArray(body.pinned) ? body.pinned : []).filter((id) => validSeat.test(id)))];
    // options.variety: 지난 회차 자리표와 다른 짝을 우선할지 ('on' 기본) — 자동 배정(화면)과 AI 배정이 같이 씀
    if (body.options?.variety !== undefined && !['on', 'off'].includes(body.options.variety)) throw bad('지난 자리와 다른 짝 옵션은 우선(on) 또는 상관없음(off)이어야 해요.');
    const options = {
      friends: ['near', 'any', 'apart'].includes(body.options?.friends) ? body.options.friends : 'any',
      variety: body.options?.variety === 'off' ? 'off' : 'on',
    };
    // 자리 환경: 냉난방기 바람이 닿는 자리(zones: seatId → 'ac') 와 지금 냉방/난방 중인지(climate)
    const zones = {};
    for (const [seatId, zone] of Object.entries(body.zones || {})) {
      if (!validSeat.test(seatId)) throw bad('좌석 정보가 올바르지 않아요.');
      if (!zone) continue;
      if (!SEAT_ZONES.includes(zone)) throw bad('자리 환경 표시가 올바르지 않아요.');
      zones[seatId] = zone;
    }
    const climate = ['cool', 'warm', 'off'].includes(body.climate) ? body.climate : 'off';
    // 역할 자리: 이번 회차에 그 역할을 맡은 학생이 앉는 자리 (roleSeats: seatId → roleId)
    const roleIds = new Set(roomRoles(room).map((r) => r.id));
    const roleSeats = {};
    for (const [seatId, roleId] of Object.entries(body.roleSeats || {})) {
      if (!validSeat.test(seatId)) throw bad('좌석 정보가 올바르지 않아요.');
      if (!roleId) continue;
      if (!roleIds.has(roleId)) throw bad('역할 자리에 없는 역할이 있어요.');
      roleSeats[seatId] = roleId;
    }
    return { layout, seats, pinned, options, zones, climate, roleSeats };
  }

  // 자리 배정 저장
  app.put('/api/teacher/:adminToken/seating', async (req, res) => {
    const found = await requireRoom(req);
    const requestedRound = req.body?.roundId || req.query.round || currentRound(found).id;
    if (req.body?.roundId && req.query.round && req.body.roundId !== req.query.round) throw bad('저장할 회차가 일치하지 않아요.');
    const roundId = requireRound(found, String(requestedRound)).id;
    const label = cleanName(req.body?.label || '');
    if (label.length > 80) throw bad('자리표 이름은 80자 이하로 적어 주세요.');
    const room = await mutateRoom(found, (room) => {
      const round = requireRound(room, roundId);
      if (Object.hasOwn(req.body || {}, 'expectedVersionId') && req.body.expectedVersionId !== (round.seating?.versionId || null)) {
        throw new HttpError(409, '다른 화면에서 자리표를 저장했어요. 최신 자리표를 다시 불러와 비교한 뒤 저장해 주세요.');
      }
      const parsed = parseSeatingBody(req.body || {}, room);
      const sourceHistoryId = typeof req.body?.sourceHistoryId === 'string' ? req.body.sourceHistoryId : null;
      if (sourceHistoryId && !(round.seatingHistory || []).some((entry) => entry.id === sourceHistoryId)) throw bad('복원할 자리표 이력을 찾을 수 없어요. 다시 불러와 주세요.');
      const source = sourceHistoryId ? 'restore' : ['automatic', 'ai'].includes(req.body?.source) ? req.body.source : 'manual';
      saveRoundSeating(room, round, parsed, { label, source, sourceHistoryId });
    });
    res.json(teacherView(req, room, roundId));
  });

  app.get('/api/teacher/:adminToken/qr/:studentId.svg', async (req, res) => {
    const room = await requireRoom(req);
    const student = findStudent(room, req.params.studentId);
    const svg = await QRCode.toString(studentUrl(req, student), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
  });

  app.get('/api/teacher/:adminToken/export.json', async (req, res) => {
    const room = await requireRoom(req);
    const view = teacherView(req, room);
    const historyCache = new Map();   // 회차마다 지난 회차 요약을 다시 계산하지 않도록 (이 내보내기 한 번 동안만)
    const rounds = room.rounds.map((r) => {
      const rr = roundRoom(room, r);
      const stats = computeStats(rr);
      return { ...roundView(r), relations: listRelations(rr), analysis: { ...analyzeConflicts(rr, stats), context: captureAnalysisContext(room, r) }, profiles: r.profiles || {}, applications: r.applications || {}, closerFriends: r.closerFriends || {}, ...(isIntro(r) ? { known: listKnown(room, r) } : {}), roleAssignment: r.roleAssignment || null, aiAnalysis: aiAnalysisView(room, r, historyCache), ...seatingView(room, r), aiSeating: aiSeatingView(room, r) };
    });
    res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(room.name)}.json`);
    const { adminUrl: _adminUrl, ...roomInfo } = view.room;   // 파일을 다른 사람에게 건네도 교실 열쇠가 따라가지 않게 선생님 링크는 빼요
    res.json({ exportedAt: new Date().toISOString(), room: roomInfo, students: view.students.map(({ token, url, ...s }) => s), rounds, history: view.history, teacherNotes: view.teacherNotes, seating: view.seating, roles: view.roles, roleHistory: view.roleHistory, groupActivities: room.groupActivities || [], followups: room.followups || [], studentReports: room.studentReports || {},
      // 복원용 원본: 첫 화면의 "JSON 파일로 가져오기"가 이 부분으로 교실을 되살려요 (선생님 열쇠·학생 링크는 들어 있지 않음)
      backup: backupOf(room),
    });
  });

  app.get('/api/teacher/:adminToken/export.csv', async (req, res) => {
    const room = await requireRoom(req);
    const nameOf = Object.fromEntries(room.students.map((s) => [s.id, s.name]));
    // 엑셀은 = + - @ 로 시작하는 칸을 수식으로 실행해요. 학생이 쓴 글이 수식이 되지 않게 그런 칸은 앞에 ' 를 붙여 글자로 만듭니다
    const esc = (v) => {
      const text = String(v ?? '');
      return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
    };
    const rows = [['회차', '보낸 학생', '받은 학생', '관계', '선택한 이유', '직접 쓴 이유', '수정 시각'].map(esc).join(',')];
    for (const round of room.rounds) {
      // 새 학기 첫 조사: 좋은 · 안 좋은 사이는 '예전' 사이이고, 어떻게 아는 사이인지를 선택한 이유 칸에 적어요. 그냥 아는 사이도 한 줄씩 넣어요
      const intro = isIntro(round);
      const known = intro ? listKnown(room, round) : [];
      const howOf = new Map(known.map((k) => [`${k.from}>${k.to}`, k.howLabels]));
      for (const r of listRelations(roundRoom(room, round))) {
        const label = `${intro ? '예전에 ' : ''}${r.type === 'good' ? '좋은 사이' : '안 좋은 사이'}`;
        const tags = intro ? (howOf.get(`${r.from}>${r.to}`) || []) : r.tagLabels;
        rows.push([round.name, nameOf[r.from], nameOf[r.to], label, tags.join('; '), r.reason, r.updatedAt].map(esc).join(','));
      }
      for (const k of known.filter((x) => x.quality === 'know')) {
        rows.push([round.name, nameOf[k.from], nameOf[k.to], '그냥 아는 사이', k.howLabels.join('; '), k.note, k.updatedAt].map(esc).join(','));
      }
    }
    res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(room.name)}.csv`);
    res.type('text/csv; charset=utf-8').send(`﻿${rows.join('\r\n')}`);
  });

  // ---------- student API ----------
  app.get('/api/student/:token', async (req, res) => {
    const { room, student } = await requireStudent(req);
    res.set('Cache-Control', 'no-store');
    res.json(studentView(req, room, student));
  });

  app.put('/api/student/:token/draft', async (req, res) => {
    const { room: found, student: me } = await requireStudent(req);
    let saved;
    await mutateRoom(found, (room) => {
      const student = room.students.find((s) => s.id === me.id && s.token === me.token);
      if (!student) throw new HttpError(404, '링크가 올바르지 않아요. 선생님께 QR 코드를 다시 받아 주세요.');
      const round = currentRound(room);
      if (typeof req.body?.roundId === 'string' && req.body.roundId && req.body.roundId !== round.id) throw Object.assign(new HttpError(409, '선생님이 새 조사를 시작했어요. 화면을 새로고침해 주세요.'), { code: 'ROUND_CHANGED', currentRoundId: round.id });
      // 마감은 최종 제출만 막습니다. 작성 중인 내용은 마감 직후에도 보존합니다.
      saveStudentDraft(round, student.id, req.body?.revision, () => validateDraft(req.body, room, student.id));
      saved = studentDraftView(round, student.id);
    });
    res.set('Cache-Control', 'no-store').json({ draft: saved });
  });

  // 이번 달 친해진 친구(돌아보기) 본문 검증: { ids: [반 친구 id…], text } → 저장할 모양 (둘 다 비어 있으면 null)
  function parseCloserFriends(input, classmates) {
    if (input === null) return null;   // null 은 '비우기' (둘 다 비운 것과 같음)
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('친해진 친구 내용이 올바르지 않아요.');
    const rawIds = input.ids === undefined ? [] : input.ids;
    if (!Array.isArray(rawIds) || rawIds.length > 1000) throw bad('친해진 친구 목록이 올바르지 않아요.');
    const ids = [...new Set(rawIds.map(String))];   // 같은 친구를 두 번 보내도 한 번으로 (개수 검사는 중복을 뺀 뒤에)
    if (ids.length > classmates.size || ids.some((id) => !classmates.has(id))) throw bad('친해진 친구 목록에 우리 반 친구가 아닌 학생이 포함되어 있어요.');
    if (input.text !== undefined && typeof input.text !== 'string') throw bad('어떻게 친해졌는지 글이 올바르지 않아요.');
    const text = input.text === undefined ? '' : input.text.trim();
    if (text.length > LIMITS.reason) throw bad(`어떻게 친해졌는지는 ${LIMITS.reason}자 이하로 적어 주세요.`);
    // 한 달은 어땠나요 (돌아보기 글, 선택)
    if (input.review !== undefined && typeof input.review !== 'string') throw bad('한 달이 어땠는지 글이 올바르지 않아요.');
    const review = input.review === undefined ? '' : input.review.trim();
    if (review.length > LIMITS.reason) throw bad(`한 달이 어땠는지는 ${LIMITS.reason}자 이하로 적어 주세요.`);
    // 우리 반은 몇 점이야? (1~5, 선택)
    const score = input.score === undefined || input.score === null || input.score === '' ? null : Number(input.score);
    if (score !== null && !(Number.isInteger(score) && score >= 1 && score <= 5)) throw bad('우리 반 점수는 1~5 가운데 하나예요.');
    return ids.length || text || review || score ? { ids, text, review, score } : null;
  }

  // 학생을 삭제하면 그 학생의 '친해진 친구' 응답과, 다른 학생이 고른 목록 속 그 학생도 지웁니다
  function removeStudentFromCloserFriends(round, studentId) {
    if (!round.closerFriends) return;
    delete round.closerFriends[studentId];
    for (const [sid, entry] of Object.entries(round.closerFriends)) {
      if (!Array.isArray(entry?.ids) || !entry.ids.includes(studentId)) continue;
      entry.ids = entry.ids.filter((id) => id !== studentId);
      if (!entry.ids.length && !entry.text && !entry.review && !entry.score) delete round.closerFriends[sid];
    }
  }

  app.put('/api/student/:token/relations', async (req, res) => {
    const { room: found, student: me } = await requireStudent(req);
    const input = req.body?.relations;
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('보낸 내용이 올바르지 않아요.');
    const closerInput = req.body?.closerFriends;   // 없으면 저장된 값 그대로 둠
    const roundId = req.body?.roundId ? String(req.body.roundId) : null;

    const room = await mutateRoom(found, (room) => {
      const student = room.students.find((s) => s.id === me.id && s.token === me.token);
      if (!student) throw new HttpError(404, '링크가 올바르지 않아요. 선생님께 QR 코드를 다시 받아 주세요.');
      const round = currentRound(room);
      if (roundId && roundId !== round.id) throw new HttpError(409, '선생님이 새 조사를 시작했어요. 화면을 새로고침한 뒤 다시 표시해 주세요.');
      if (round.closedAt) throw new HttpError(403, '선생님이 이번 조사를 마감했어요. 더 이상 수정할 수 없어요.');

      const classmates = new Set(room.students.filter((s) => s.id !== student.id).map((s) => s.id));
      const now = new Date().toISOString();
      const prev = round.relations[student.id] || {};
      const next = {};
      if (isIntro(round)) {
        // 새 학기 첫 조사: 아는 친구마다 예전 사이(좋은 · 그냥 아는 · 안 좋은)와 어떻게 아는 사이인지. 꼭 표시해야 하는 수는 없어요
        const prevKnown = round.known?.[student.id] || {};
        const nextKnown = {};
        for (const [toId, r] of Object.entries(input)) {
          if (!classmates.has(toId)) throw bad('우리 반 친구가 아닌 학생이 포함되어 있어요.');
          if (!r || !['good', 'bad', 'know'].includes(r.type)) throw bad('예전 사이는 좋은 사이 · 그냥 아는 사이 · 안 좋은 사이 가운데 하나여야 해요.');
          const how = cleanHow(r.how);
          if (!how) throw bad('어떻게 아는 사이인지 고른 내용이 올바르지 않아요.');
          const reason = String(r.reason ?? '').trim();
          if (reason.length > LIMITS.reason) throw bad(`이유는 ${LIMITS.reason}자 이하로 적어 주세요.`);
          if (r.type === 'bad' && textLength(reason) < BAD_REASON_MIN) {
            const name = room.students.find((s) => s.id === toId)?.name || '';
            throw bad(`${name}와(과) 예전에 안 좋은 사이였던 이유를 ${BAD_REASON_MIN}자 이상 직접 적어 주세요. (지금 ${textLength(reason)}자)`);
          }
          if (r.type !== 'know') {
            const same = prev[toId] && prev[toId].type === r.type && prev[toId].reason === reason && !(prev[toId].tags || []).length;
            next[toId] = { type: r.type, tags: [], reason, updatedAt: same ? prev[toId].updatedAt : now };
          }
          const note = r.type === 'know' ? reason : '';
          const before = prevKnown[toId];
          const sameKnown = before && JSON.stringify(before.how || []) === JSON.stringify(how) && String(before.note || '') === note;
          nextKnown[toId] = { how, ...(note ? { note } : {}), updatedAt: sameKnown ? before.updatedAt : now };
        }
        round.relations[student.id] = next;
        round.known ||= {};
        round.known[student.id] = nextKnown;
        round.submissions[student.id] = { submittedAt: now, firstSubmittedAt: round.submissions[student.id]?.firstSubmittedAt || now };
        clearStudentDraft(round, student.id, ['relations', 'closerFriends']);
        return;
      }
      for (const [toId, r] of Object.entries(input)) {
        if (!classmates.has(toId)) throw bad('우리 반 친구가 아닌 학생이 포함되어 있어요.');
        if (!r || (r.type !== 'good' && r.type !== 'bad')) throw bad('관계 종류는 좋은 사이 또는 안 좋은 사이여야 해요.');
        // 안 좋은 사이는 객관식 없이 직접 쓴 이유만 받습니다 (보내온 선택지는 무시). 좋은 사이는 선택지·이유 모두 선택 사항
        const tags = r.type === 'bad' ? [] : Array.isArray(r.tags) ? [...new Set(r.tags.map(String))] : [];
        for (const t of tags) if (!isValidTag(r.type, t)) throw bad('선택한 이유가 올바르지 않아요.');
        const reason = String(r.reason ?? '').trim();
        if (reason.length > LIMITS.reason) throw bad(`이유는 ${LIMITS.reason}자 이하로 적어 주세요.`);
        if (r.type === 'bad' && textLength(reason) < BAD_REASON_MIN) {
          const name = room.students.find((s) => s.id === toId)?.name || '';
          throw bad(`${name}와(과) 안 좋은 사이인 이유를 ${BAD_REASON_MIN}자 이상 직접 적어 주세요. (지금 ${textLength(reason)}자)`);
        }
        const unchanged = prev[toId] && prev[toId].type === r.type && prev[toId].reason === reason && JSON.stringify(prev[toId].tags || []) === JSON.stringify(tags);
        next[toId] = { type: r.type, tags, reason, updatedAt: unchanged ? prev[toId].updatedAt : now };
      }
      const mins = effectiveMins(room, classmates.size);
      const goodCount = Object.values(next).filter((r) => r.type === 'good').length;
      const badCount = Object.values(next).filter((r) => r.type === 'bad').length;
      if (goodCount < mins.minGood) throw bad(`좋은 사이를 ${mins.minGood}명 이상 표시해 주세요. (지금 ${goodCount}명)`);
      if (badCount < mins.minBad) throw bad(`안 좋은 사이를 ${mins.minBad}명 이상 표시해 주세요. (지금 ${badCount}명)`);
      const closer = closerInput === undefined ? undefined : parseCloserFriends(closerInput, classmates);

      round.relations[student.id] = next;
      round.submissions[student.id] = { submittedAt: now, firstSubmittedAt: round.submissions[student.id]?.firstSubmittedAt || now };
      if (closer === null) {
        delete round.closerFriends?.[student.id];
      } else if (closer) {
        round.closerFriends ||= {};
        const before = round.closerFriends[student.id];
        // 고른 친구가 같으면 순서가 달라도 같은 내용으로 보고 저장본(제출 시각 포함)을 그대로 둡니다
        const sameIds = JSON.stringify([...(before?.ids || [])].sort()) === JSON.stringify([...closer.ids].sort());
        const same = before && before.text === closer.text && (before.review || '') === closer.review && (before.score ?? null) === closer.score && sameIds;
        round.closerFriends[student.id] = same ? before : { ...closer, updatedAt: now };
      }
      clearStudentDraft(round, student.id, ['relations', 'closerFriends']);
    });
    res.json(studentView(req, room, room.students.find((s) => s.id === me.id)));
  });

  // 학생: 나의 성향 · 짝 희망 (①②③)
  app.put('/api/student/:token/profile', async (req, res) => {
    const { room: found, student: me } = await requireStudent(req);
    const profile = validateProfile(req.body || {});
    const body = req.body?.body === undefined ? null : validateBody(req.body.body);   // 몸 특징은 학생 정보에 남아 회차가 바뀌어도 유지
    const roundId = req.body?.roundId ? String(req.body.roundId) : null;
    // 특정 친구 이름은 적을 수 없음 (③ 특정인 X)
    if (profile.partnerText) {
      const { sids } = findStudents(profile.partnerText, found.students.filter((s) => s.id !== me.id));
      if (sids.length) {
        const names = sids.map((id) => found.students.find((s) => s.id === id)?.name).filter(Boolean).join(', ');
        throw bad(`특정 친구의 이름(${names})은 적을 수 없어요. 어떤 성격의 짝이 좋은지 적어 주세요.`);
      }
    }
    const room = await mutateRoom(found, (room) => {
      const student = room.students.find((s) => s.id === me.id && s.token === me.token);
      if (!student) throw new HttpError(404, '링크가 올바르지 않아요. 선생님께 QR 코드를 다시 받아 주세요.');
      const round = currentRound(room);
      if (roundId && roundId !== round.id) throw new HttpError(409, '선생님이 새 조사를 시작했어요. 화면을 새로고침한 뒤 다시 표시해 주세요.');
      if (round.closedAt) throw new HttpError(403, '선생님이 이번 조사를 마감했어요. 더 이상 수정할 수 없어요.');
      round.profiles ||= {};
      round.profiles[student.id] = { ...profile, updatedAt: new Date().toISOString() };
      if (body) student.body = body;
      clearStudentDraft(round, student.id, 'profile');
    });
    res.json(studentView(req, room, room.students.find((s) => s.id === me.id)));
  });

  // 학생: 1인 1역 지원서
  app.put('/api/student/:token/application', async (req, res) => {
    const { room: found, student: me } = await requireStudent(req);
    const roundId = req.body?.roundId ? String(req.body.roundId) : null;
    const room = await mutateRoom(found, (room) => {
      const student = room.students.find((s) => s.id === me.id && s.token === me.token);
      if (!student) throw new HttpError(404, '링크가 올바르지 않아요. 선생님께 QR 코드를 다시 받아 주세요.');
      const round = currentRound(room);
      if (roundId && roundId !== round.id) throw new HttpError(409, '선생님이 새 조사를 시작했어요. 화면을 새로고침한 뒤 다시 표시해 주세요.');
      if (round.closedAt) throw new HttpError(403, '선생님이 이번 조사를 마감했어요. 더 이상 수정할 수 없어요.');
      const roles = roomRoles(room);
      if (!roles.length) throw bad('아직 선생님이 역할을 정하지 않았어요.');
      const excluded = previousRoleIds(room, round).byStudent[student.id] || [];
      const application = validateApplication(req.body || {}, roles, excluded);
      round.applications ||= {};
      round.applications[student.id] = { ...application, updatedAt: new Date().toISOString() };
      clearStudentDraft(round, student.id, 'application');
    });
    res.json(studentView(req, room, room.students.find((s) => s.id === me.id)));
  });

  // ---------- 선생님: 1인 1역 ----------
  app.put('/api/teacher/:adminToken/roles', async (req, res) => {
    const found = await requireRoom(req);
    const roles = normalizeRoles(req.body?.roles);
    const room = await mutateRoom(found, (room) => {
      room.roles = roles;
      reconcileRoles(room);
    });
    res.json(teacherView(req, room, req.query.round ? String(req.query.round) : null));
  });

  app.post('/api/teacher/:adminToken/roles/default', async (req, res) => {
    const found = await requireRoom(req);
    const room = await mutateRoom(found, (room) => {
      room.roles = structuredClone(DEFAULT_ROLES);
      reconcileRoles(room);   // 없어진 역할의 배정·역할 자리를 정리 (PUT /roles 와 같은 처리)
    });
    res.json(teacherView(req, room));
  });

  // 지난달 현황 텍스트 미리보기 (저장하지 않음)
  app.post('/api/teacher/:adminToken/roles/history/parse', async (req, res) => {
    const room = await requireRoom(req);
    const roles = roomRoles(room);
    if (!roles.length) throw bad('먼저 역할 목록을 만들어 주세요.');
    const text = String(req.body?.text ?? '');
    if (text.length > 20000) throw bad('내용이 너무 길어요.');
    res.json(parseHistoryText(text, room.students, roles));
  });

  // 파일 업로드(한글·워드·텍스트) → 본문을 읽어 지난달 현황 미리보기 (저장하지 않음)
  app.post('/api/teacher/:adminToken/roles/history/upload', rawFile, async (req, res) => {
    const room = await requireRoom(req);
    const roles = roomRoles(room);
    if (!roles.length) throw bad('먼저 역할 목록을 만들어 주세요.');
    const doc = extractDocument(req.body, uploadedName(req));
    const text = documentToText(doc).slice(0, 20000);
    const tables = doc.blocks.filter((b) => b.type === 'table').length;
    const parsed = parseHistoryText(text, room.students, roles);
    // 반 명단과 맞는 이름이 없을 때 선생님이 원인을 알 수 있도록, 파일에서 읽힌 이름을 함께 돌려줍니다.
    const foundNames = extractRoster(doc).names.slice(0, 60);
    res.json({ format: doc.format, tables, paragraphs: doc.blocks.filter((b) => b.type === 'p').length, text, foundNames, ...parsed });
  });

  // 파일 업로드 → 역할 목록 미리보기 (저장하지 않음; 선생님이 편집기에서 확인한 뒤 저장)
  app.post('/api/teacher/:adminToken/roles/upload', rawFile, async (req, res) => {
    const room = await requireRoom(req);
    const doc = extractDocument(req.body, uploadedName(req));
    const knownNames = [...DEFAULT_ROLES, ...roomRoles(room)].map((r) => r.name);
    const tables = doc.blocks.filter((b) => b.type === 'table').length;
    res.json({ format: doc.format, tables, paragraphs: doc.blocks.filter((b) => b.type === 'p').length, preview: documentToText(doc).slice(0, 800), ...extractRoles(doc, { knownNames }) });
  });

  // 배정표 내보내기: 한글(hwpx) · 워드(docx). 공개 여부와 상관없이 지금 저장된 배정으로 만듭니다.
  const exportRoles = (kind) => async (req, res) => {
    const room = await requireRoom(req);
    const round = req.query.round ? requireRound(room, String(req.query.round)) : currentRound(room);
    const assignment = round.roleAssignment;
    if (!assignment?.assignments) throw bad('아직 배정이 없어요. 먼저 자동 배정이나 직접 배정을 한 뒤 저장해 주세요.');
    const input = { room, round, roles: roomRoles(room), students: room.students, assignment, reasons: req.query.reasons === '1' };
    const file = kind === 'hwpx' ? buildRolesHwpx(input) : buildRolesDocx(input);
    const base = `1인1역_${round.name}`.replace(/[\\/:*?"<>|]+/g, ' ').trim();
    const ascii = `roles_${round.name.replace(/[^0-9A-Za-z]+/g, '-').replace(/^-|-$/g, '') || 'export'}`;
    res.setHeader('Content-Type', kind === 'hwpx' ? 'application/hwp+zip' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    // 한글 이름은 filename* 로, 옛 브라우저용으로 영문 이름을 함께 보냅니다.
    res.setHeader('Content-Disposition', `attachment; filename="${ascii}.${kind}"; filename*=UTF-8''${encodeURIComponent(base)}.${kind}`);
    res.send(file);
  };
  app.get('/api/teacher/:adminToken/roles/export.hwpx', exportRoles('hwpx'));
  app.get('/api/teacher/:adminToken/roles/export.docx', exportRoles('docx'));

  // 종합 보고서: 관계도 분석 · 갈등 가능성 · AI 분석 · 자리 · 1인 1역 · 회차별 변화를 한 문서로 모읍니다.
  const reportFor = (req, room) => {
    const round = req.query.round ? requireRound(room, String(req.query.round)) : currentRound(room);
    return { round, doc: reportDocument({ room, round, reasons: req.query.reasons === '1' }) };
  };
  app.get('/api/teacher/:adminToken/report.json', async (req, res) => {
    const room = await requireRoom(req);
    const { round, doc } = reportFor(req, room);
    res.json({ ...doc, round: { id: round.id, name: round.name }, rounds: room.rounds.map((r) => ({ id: r.id, name: r.name })) });
  });
  const exportReport = (kind) => async (req, res) => {
    const room = await requireRoom(req);
    const { round, doc } = reportFor(req, room);
    const file = kind === 'hwpx' ? makeHwpxDocument(doc) : makeDocxDocument(doc);
    const base = `종합보고서_${round.name}`.replace(/[\\/:*?"<>|]+/g, ' ').trim();
    const ascii = `report_${round.name.replace(/[^0-9A-Za-z]+/g, '-').replace(/^-|-$/g, '') || 'export'}`;
    res.setHeader('Content-Type', kind === 'hwpx' ? 'application/hwp+zip' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${ascii}.${kind}"; filename*=UTF-8''${encodeURIComponent(base)}.${kind}`);
    res.send(file);
  };
  app.get('/api/teacher/:adminToken/report.hwpx', exportReport('hwpx'));
  app.get('/api/teacher/:adminToken/report.docx', exportReport('docx'));

  // 학생별 상담 보고서: 한 학생의 회차별 변화 · 관계 상세 · 돌아보기 · 성향 · 역할 · AI 학급 분석 발췌 · 상담 기록 · AI 상담 도움말
  const studentReportFor = (req, room) => {
    const student = findStudent(room, req.params.studentId);
    const doc = studentReportDocument({ room, studentId: student.id, followups: req.query.followups !== '0', ai: req.query.ai !== '0' });
    const saved = room.studentReports?.[student.id] || null;
    const aiReport = saved ? { createdAt: saved.createdAt || null, model: saved.model || null, truncated: Boolean(saved.truncated), stale: Boolean(saved.fingerprint) && saved.fingerprint !== studentReportFingerprint(room, student.id) } : null;
    return { student, doc, aiReport };
  };
  const studentReportJson = (req, res, room) => {
    const { student, doc, aiReport } = studentReportFor(req, room);
    res.set('Cache-Control', 'no-store').json({ ...doc, student: { id: student.id, name: student.name }, aiReport, ai: { enabled: aiOn() } });
  };
  app.get('/api/teacher/:adminToken/students/:studentId/report.json', async (req, res) => {
    studentReportJson(req, res, await requireRoom(req));
  });
  const exportStudentReport = (kind) => async (req, res) => {
    const room = await requireRoom(req);
    const { student, doc } = studentReportFor(req, room);
    const file = kind === 'hwpx' ? makeHwpxDocument(doc) : makeDocxDocument(doc);
    const base = `학생보고서_${student.name}`.replace(/[\\/:*?"<>|]+/g, ' ').trim();
    res.setHeader('Content-Type', kind === 'hwpx' ? 'application/hwp+zip' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="student-report.${kind}"; filename*=UTF-8''${encodeURIComponent(base)}.${kind}`);
    res.send(file);
  };
  app.get('/api/teacher/:adminToken/students/:studentId/report.hwpx', exportStudentReport('hwpx'));
  app.get('/api/teacher/:adminToken/students/:studentId/report.docx', exportStudentReport('docx'));

  // AI 상담 도움말: 이 학생의 회차별 자료(가명 처리)를 읽고 관심 둘 점 · 상담 방법 · 학부모 상담 멘트를 만들어 학생별로 보관합니다
  app.post('/api/teacher/:adminToken/students/:studentId/ai-report', async (req, res) => {
    const found = await requireRoom(req);
    if (!aiOn()) throw bad('AI 상담 도움말을 쓰려면 서버에 ANTHROPIC_API_KEY 를 설정해 주세요.');
    const student = findStudent(found, req.params.studentId);
    const ai = makeAi();
    const fingerprint = studentReportFingerprint(found, student.id);
    const notes = found.teacherNotes || {};
    await chargeAi(found);
    const result = await aiStudentReport({
      ai,
      students: found.students.map((s) => ({ id: s.id, name: s.name })),
      studentId: student.id,
      timeline: studentTimeline(found, student.id),
      memo: notes.students?.[student.id] || null,
      rules: (notes.rules || []).filter((r) => r.a === student.id || r.b === student.id),
      followups: studentFollowups(found, student.id),
      roles: roomRoles(found),
    });
    const room = await mutateRoom(found, (room) => {
      assertAiRosterUnchanged(found, room);
      room.studentReports ||= {};
      room.studentReports[student.id] = { ...result, fingerprint, createdAt: new Date().toISOString(), model: ai?.model || null };
    });
    studentReportJson(req, res, room);
  });
  app.delete('/api/teacher/:adminToken/students/:studentId/ai-report', async (req, res) => {
    const found = await requireRoom(req);
    findStudent(found, req.params.studentId);
    const room = await mutateRoom(found, (room) => { delete room.studentReports?.[req.params.studentId]; });
    studentReportJson(req, res, room);
  });

  // 지난달(또는 어떤 달) 배정 기록 저장/수정
  app.put('/api/teacher/:adminToken/roles/history', async (req, res) => {
    const found = await requireRoom(req);
    const month = cleanName(req.body?.month);
    if (!month || month.length > LIMITS.roundName) throw bad('달 이름을 입력해 주세요. (예: 2026년 9월)');
    const room = await mutateRoom(found, (room) => {
      const roleIds = new Set(roomRoles(room).map((r) => r.id));
      const studentIds = new Set(room.students.map((s) => s.id));
      const assignments = {};
      const seen = new Set();
      for (const [roleId, sids] of Object.entries(req.body?.assignments || {})) {
        if (!roleIds.has(roleId)) throw bad('없는 역할이 포함되어 있어요.');
        const list = [];
        for (const sid of Array.isArray(sids) ? sids : []) {
          if (!studentIds.has(sid)) throw bad('없는 학생이 포함되어 있어요.');
          if (seen.has(sid)) throw bad('한 학생이 두 역할에 들어 있어요.');
          seen.add(sid);
          list.push(sid);
        }
        if (list.length) assignments[roleId] = list;
      }
      room.roleHistory ||= [];
      const entry = { month, assignments, source: String(req.body?.source || 'import'), updatedAt: new Date().toISOString() };
      const idx = room.roleHistory.findIndex((h) => h.month === month);
      if (idx >= 0) room.roleHistory[idx] = entry; else room.roleHistory.push(entry);
      if (room.roleHistory.length > 36) room.roleHistory = room.roleHistory.slice(-36);
    });
    res.json(teacherView(req, room, req.query.round ? String(req.query.round) : null));
  });

  app.delete('/api/teacher/:adminToken/roles/history/:month', async (req, res) => {
    const found = await requireRoom(req);
    const month = String(req.params.month);
    const room = await mutateRoom(found, (room) => { room.roleHistory = (room.roleHistory || []).filter((h) => h.month !== month); });
    res.json(teacherView(req, room));
  });

  app.get('/api/teacher/:adminToken/roles/balance', async (req, res) => {
    const room = await requireRoom(req);
    const round = req.query.round ? requireRound(room, String(req.query.round)) : currentRound(room);
    res.set('Cache-Control', 'no-store').json({ roleBalance: summarizeRoleBalance(room, round, { semester: req.query.semester }) });
  });

  // 자동 배정 (rules: 규칙 기반, ai: Claude API) → 회차에 초안으로 저장
  app.post('/api/teacher/:adminToken/roles/assign', async (req, res) => {
    const found = await requireRoom(req);
    const roundId = req.body?.roundId ? String(req.body.roundId) : null;
    const round = roundId ? requireRound(found, roundId) : currentRound(found);
    const roles = roomRoles(found);
    if (!roles.length) throw bad('먼저 역할 목록을 만들어 주세요.');
    const method = req.body?.method === 'ai' ? 'ai' : 'rules';
    const inputs = assignmentInputs(found, round);
    if (req.body?.balancePreference !== undefined && typeof req.body.balancePreference !== 'boolean') throw bad('희망 역할 우선 고려 설정이 올바르지 않아요.');
    if (req.body?.balancePreference) {
      if (method === 'ai') throw bad('학기 누적 희망 역할 우선 고려는 규칙 배정에서 사용할 수 있어요.');
      inputs.balancePriority = roleBalancePriorities(summarizeRoleBalance(found, round, { semester: req.body?.semester, beforeRound: true }));
    }
    let result;
    let notes = '';
    let truncated = false;
    if (method === 'ai') {
      if (!aiOn()) throw bad('AI 배정을 쓰려면 서버에 ANTHROPIC_API_KEY 를 설정해 주세요.');
      const ai = makeAi();
      await chargeAi(found);
      const aiResult = await aiAssignRoles({ ai, ...inputs, profiles: round.profiles || {} });
      result = repairAssignment({ assignments: aiResult.assignments, explanations: aiResult.explanations, ...inputs });
      notes = aiResult.notes || '';
      truncated = Boolean(aiResult.truncated);
    } else {
      result = assignRoles({ ...inputs, seed: Number(req.body?.seed) || 1 });
    }
    const room = await mutateRoom(found, (room) => {
      const r = requireRound(room, round.id);
      assertAiRosterUnchanged(found, room);
      r.roleAssignment = {
        assignments: result.assignments,
        explanations: result.explanations || {},
        warnings: result.warnings || [],
        unassigned: result.unassigned || [],
        stats: result.stats || null,
        method,
        notes,
        truncated,
        createdAt: new Date().toISOString(),
        published: false,
        publishedAt: null,
      };
    });
    res.json(teacherView(req, room, round.id));
  });

  // 배정 수정 / 확정(공개). 공개하면 그 달 기록(roleHistory)에도 저장되어 다음 달 금지 규칙에 쓰입니다.
  app.put('/api/teacher/:adminToken/roles/assignment', async (req, res) => {
    const found = await requireRoom(req);
    const roundId = req.body?.roundId ? String(req.body.roundId) : null;
    const round = roundId ? requireRound(found, roundId) : currentRound(found);
    const room = await mutateRoom(found, (room) => {
      const r = requireRound(room, round.id);
      const roleMap = new Map(roomRoles(room).map((x) => [x.id, x]));
      const studentIds = new Set(room.students.map((s) => s.id));
      const assignments = {};
      const seen = new Set();
      for (const [roleId, sids] of Object.entries(req.body?.assignments || {})) {
        const role = roleMap.get(roleId);
        if (!role) throw bad('없는 역할이 포함되어 있어요.');
        const list = [];
        for (const sid of Array.isArray(sids) ? sids : []) {
          if (!studentIds.has(sid)) throw bad('없는 학생이 포함되어 있어요.');
          if (seen.has(sid)) throw bad('한 학생이 두 역할에 들어 있어요.');
          seen.add(sid);
          list.push(sid);
        }
        if (list.length > role.slots) throw bad(`${role.name}의 인원(${role.slots}명)을 넘었어요. (지금 ${list.length}명)`);
        assignments[roleId] = list;
      }
      const prev = r.roleAssignment || {};
      const published = Boolean(req.body?.published);
      r.roleAssignment = {
        ...prev,
        assignments,
        explanations: typeof req.body?.explanations === 'object' && req.body.explanations ? req.body.explanations : (prev.explanations || {}),
        unassigned: room.students.map((s) => s.id).filter((id) => !seen.has(id)),
        method: prev.method || 'manual',
        createdAt: prev.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        published,
        publishedAt: published ? (prev.publishedAt || new Date().toISOString()) : null,
      };
      if (published) {
        room.roleHistory ||= [];
        const balanceSnapshot = captureRoleBalanceSnapshot(room, r, undefined, prev);
        r.roleAssignment.balanceSnapshot = balanceSnapshot;
        const entry = { roundId: r.id, month: r.name, assignments, source: 'published', updatedAt: new Date().toISOString(), balanceSnapshot };
        const idx = room.roleHistory.findIndex((h) => h.roundId === r.id || h.month === r.name);
        if (idx >= 0) room.roleHistory[idx] = entry; else room.roleHistory.push(entry);
        // 같은 회차의 옛 기록(이름이 바뀌기 전 등)은 하나만 남깁니다.
        room.roleHistory = room.roleHistory.filter((h) => h === entry || (h.roundId !== r.id && h.month !== r.name));
      }
    });
    res.json(teacherView(req, room, round.id));
  });

  // AI 관계·역할 분석 → 회차에 저장
  app.post('/api/teacher/:adminToken/ai/analyze', async (req, res) => {
    const found = await requireRoom(req);
    if (!aiOn()) throw bad('AI 분석을 쓰려면 서버에 ANTHROPIC_API_KEY 를 설정해 주세요.');
    const roundId = req.body?.roundId ? String(req.body.roundId) : null;
    const round = roundId ? requireRound(found, roundId) : currentRound(found);
    const rr = roundRoom(found, round);
    const stats = computeStats(rr);
    const analysis = analyzeConflicts(rr, stats);
    const ai = makeAi();
    const history = historyForAi(found, round);   // 지난 회차(지난 달들)의 응답·돌아보기를 함께 읽어 흐름을 봅니다
    const provenance = captureAnalysisContext(found, round, { history });
    await chargeAi(found);
    const result = await aiAnalyzeRelationships({
      ai,
      students: found.students.map((s) => ({ id: s.id, name: s.name })),
      relations: listRelations(rr),
      pairs: analysis.pairs,
      history,
      roundName: round.name,
      submittedIds: found.students.filter((s) => stats[s.id]?.submitted).map((s) => s.id),
      teacherNotes: found.teacherNotes || { students: {}, rules: [] },
      profiles: round.profiles || {},
      applications: round.applications || {},
      closerFriends: round.closerFriends || {},
      intro: isIntro(round),                       // 새 학기 첫 조사: 좋은 · 안 좋은 사이는 '예전 사이', 아는 사이 표시를 함께 읽음
      known: isIntro(round) ? listKnown(found, round) : [],
      roles: roomRoles(found),
      previousRoles: previousRoleIds(found, round),
    });
    const room = await mutateRoom(found, (room) => {
      const r = requireRound(room, round.id);
      r.aiAnalysis = { ...result, provenance, createdAt: new Date().toISOString(), model: ai?.model || null };
      assertAiRosterUnchanged(found, room);
    });
    res.json(teacherView(req, room, round.id));
  });

  // AI 자리 배정은 선택 회차에 보관하고, 자리표 적용은 선생님이 확인한 뒤 저장합니다.
  app.post('/api/teacher/:adminToken/ai/seating', async (req, res) => {
    const found = await requireRoom(req);
    if (!aiOn()) throw bad('AI 자리 배정을 쓰려면 서버에 ANTHROPIC_API_KEY 를 설정해 주세요.');
    if (!found.students.length) throw bad('학생이 없어요. 먼저 학생을 등록해 주세요.');   // 빈 명단으로 유료 호출을 하지 않도록
    const roundId = req.body?.roundId ? String(req.body.roundId) : null;
    const round = roundId ? requireRound(found, roundId) : currentRound(found);
    const { layout, seats, pinned, options, zones, climate, roleSeats } = parseSeatingBody(req.body || {}, found);
    const fixedSeats = {};                       // 📌 고정 자리 중 학생이 앉아 있는 자리
    for (const seatId of pinned) if (seats[seatId]) fixedSeats[seatId] = seats[seatId];
    const rr = roundRoom(found, round);
    const stats = computeStats(rr);
    const analysis = analyzeConflicts(rr, stats);
    const roleAssignment = round.roleAssignment?.assignments || {};
    const students = found.students.map((s) => ({ id: s.id, name: s.name }));
    const ai = makeAi();
    const inputConfig = { layout, fixedSeats, zones, climate, roleSeats, options };
    const provenance = captureAnalysisContext(found, round, { kind: 'seating', extra: inputConfig });
    // 지난 회차 자리표의 짝꿍 (다양한 짝): 최근 3개 회차, 짝꿍이 하나도 없는 자리표는 뺌
    const pastDeskmates = pastSeatings(found, round, 3)
      .map((p) => ({ roundName: p.roundName || '지난 자리표', pairs: deskmatePairs(p.layout, p.seats) }))
      .filter((p) => p.pairs.length);
    await chargeAi(found);
    const result = await aiAssignSeats({
      ai,
      students,
      relations: listRelations(rr),
      pairs: analysis.pairs,
      teacherNotes: found.teacherNotes || { students: {}, rules: [] },
      profiles: round.profiles || {},
      bodies: Object.fromEntries(found.students.map((s) => [s.id, s.body || {}])),
      roles: roomRoles(found).map((r) => ({ id: r.id, name: r.name })),
      roleAssignment,
      aiAnalysis: round.aiAnalysis || null,
      isolated: Object.values(analysis.studentRisk).filter((s) => s.flags.includes('isolated')).map((s) => s.id),
      layout,
      fixedSeats,
      zones,
      climate,
      roleSeats,
      options,
      pastDeskmates,
    });
    const repaired = repairSeating({ assignment: result.assignment, students, layout, fixedSeats, roleSeats, roleAssignment });
    const room = await mutateRoom(found, (room) => {
      const r = requireRound(room, round.id);
      assertAiRosterUnchanged(found, room);
      r.aiSeating = {
        roundId: round.id,
        roundName: round.name,
        createdAt: new Date().toISOString(),
        model: ai?.model || null,
        provenance,
        inputConfig,
        truncated: Boolean(result.truncated),
        pairs: result.pairs,
        assignment: repaired.seats,
        explanations: result.explanations,
        notes: result.notes,
        warnings: repaired.warnings,
      };
    });
    res.json(teacherView(req, room, round.id));
  });

  /** 삭제된 학생의 흔적을 AI 자리 배정안에서 지웁니다. 글에 남은 이름은 '(삭제된 학생)'으로 바꿉니다. */
  function scrubAiSeating(a, student) {
    scrubAiProvenance(a, student.id);
    for (const [seatId, sid] of Object.entries(a.inputConfig?.fixedSeats || {})) if (sid === student.id) delete a.inputConfig.fixedSeats[seatId];
    a.pairs = (a.pairs || []).filter((p) => p.a !== student.id && p.b !== student.id);
    for (const [seatId, sid] of Object.entries(a.assignment || {})) if (sid === student.id) delete a.assignment[seatId];
    if (a.explanations) delete a.explanations[student.id];
    const name = String(student.name || '').trim();
    if (name.length < 2) return;
    const wipe = (t) => (typeof t === 'string' ? t.split(name).join('(삭제된 학생)') : t);
    a.notes = wipe(a.notes);
    for (const p of a.pairs) p.reason = wipe(p.reason);
    for (const sid of Object.keys(a.explanations || {})) a.explanations[sid] = wipe(a.explanations[sid]);
    a.warnings = (a.warnings || []).map(wipe);
  }

  /**
   * 학생 이름을 바꾸면 AI 분석·AI 자리 배정안의 글에 실명으로 들어 있던 옛 이름도 새 이름으로 바꿉니다.
   * (가명 처리는 지금 명단의 이름만 알아서, 그대로 두면 다음 AI 요청 때 옛 실명이 프롬프트에 섞여 나갑니다.)
   */
  function renameInAiTexts(room, oldName, newName) {
    const from = String(oldName || '').trim();
    if (from.length < 2 || from === newName) return;
    const swap = (t) => (typeof t === 'string' ? t.split(from).join(newName) : t);
    for (const round of room.rounds || []) {
      const a = round.aiAnalysis;
      if (!a) continue;
      a.summary = swap(a.summary);
      for (const p of a.pairs || []) { p.analysis = swap(p.analysis); p.advice = swap(p.advice); p.conflictType = swap(p.conflictType); }
      for (const s of a.students || []) {
        s.summary = swap(s.summary); s.strengths = swap(s.strengths); s.watch = swap(s.watch);
        for (const f of s.roleFit || []) f.reason = swap(f.reason);
      }
    }
    for (const report of Object.values(room.studentReports || {})) mapStudentReportTexts(report, swap);   // 학생별 AI 상담 도움말
    for (const round of room.rounds || []) {
      const b = round.aiSeating;
      if (!b) continue;
      b.notes = swap(b.notes);
      for (const p of b.pairs || []) p.reason = swap(p.reason);
      for (const sid of Object.keys(b.explanations || {})) b.explanations[sid] = swap(b.explanations[sid]);
      b.warnings = (b.warnings || []).map(swap);
    }
  }

  /** 학생별 AI 상담 도움말의 모든 글에 fn 을 적용합니다 (이름 바꾸기·삭제 때 실명 정리용) */
  function mapStudentReportTexts(report, fn) {
    if (!report || typeof report !== 'object') return;
    const f = (t) => (typeof t === 'string' ? fn(t) : t);
    report.overview = f(report.overview); report.trend = f(report.trend); report.cautions = f(report.cautions);
    for (const w of report.watchPoints || []) { w.title = f(w.title); w.detail = f(w.detail); }
    if (report.counseling) { report.counseling.approach = f(report.counseling.approach); report.counseling.questions = (report.counseling.questions || []).map(f); report.counseling.tips = (report.counseling.tips || []).map(f); }
    if (report.parentTalk) { report.parentTalk.opening = f(report.parentTalk.opening); report.parentTalk.points = (report.parentTalk.points || []).map(f); report.parentTalk.closing = f(report.parentTalk.closing); }
  }

  /** 삭제된 학생의 흔적을 AI 분석 결과에서 지웁니다. 자유 서술에 남은 이름은 '(삭제된 학생)'으로 바꿉니다. */
  function scrubAiAnalysis(a, student) {
    scrubAiProvenance(a, student.id);
    a.pairs = (a.pairs || []).filter((p) => p.a !== student.id && p.b !== student.id);
    a.students = (a.students || []).filter((s) => s.id !== student.id);
    const name = String(student.name || '').trim();
    if (name.length < 2) return;
    const wipe = (t) => (typeof t === 'string' ? t.split(name).join('(삭제된 학생)') : t);
    a.summary = wipe(a.summary);
    for (const p of a.pairs) { p.analysis = wipe(p.analysis); p.advice = wipe(p.advice); p.conflictType = wipe(p.conflictType); }
    for (const s of a.students) {
      s.summary = wipe(s.summary); s.strengths = wipe(s.strengths); s.watch = wipe(s.watch);
      for (const f of s.roleFit || []) f.reason = wipe(f.reason);
    }
  }

  function scrubAiProvenance(result, studentId) {
    const provenance = result.provenance;
    if (!provenance) return;
    provenance.evidence = (provenance.evidence || []).filter((item) => !(item.studentIds || []).includes(studentId) && item.from !== studentId && item.to !== studentId);
    if (provenance.coverage) provenance.coverage.missingStudentIds = (provenance.coverage.missingStudentIds || []).filter((id) => id !== studentId);
    // Keep the original fingerprint so changes to the roster remain visibly stale.
  }

  function assertAiRosterUnchanged(before, current) {
    const roster = (room) => JSON.stringify(room.students.map(({ id, name }) => ({ id, name })));
    if (roster(before) !== roster(current)) throw new HttpError(409, '분석 중 학생 명단이 바뀌었어요. 최신 명단으로 다시 분석해 주세요.');
  }

  /** 역할 목록이 바뀐 뒤: 지워진 역할에 배정돼 있던 학생은 미배정으로 돌리고 경고를 남깁니다. 정원이 줄어든 역할도 알립니다. */
  function reconcileRoles(room) {
    const roleMap = new Map(roomRoles(room).map((r) => [r.id, r]));
    // 지워진 역할의 역할 자리는 보통 자리로 돌립니다.
    walkSeatings(room, (seating) => {
      for (const [seatId, rid] of Object.entries(seating.roleSeats || {})) if (!roleMap.has(rid)) delete seating.roleSeats[seatId];
    });
    for (const round of room.rounds || []) {
      const ra = round.roleAssignment;
      if (!ra?.assignments) continue;
      const warnings = (ra.warnings || []).filter((w) => !w.startsWith('역할 목록이 바뀌어'));
      const dropped = [];
      for (const [rid, list] of Object.entries(ra.assignments)) {
        const role = roleMap.get(rid);
        if (!role) {
          dropped.push(...(list || []));
          delete ra.assignments[rid];
          continue;
        }
        if ((list || []).length > role.slots) warnings.push(`역할 목록이 바뀌어 ‘${role.name}’ 인원(${role.slots}명)보다 많은 ${list.length}명이 배정돼 있어요. 배정을 고쳐 주세요.`);
      }
      if (dropped.length) {
        for (const sid of dropped) { if (ra.explanations) delete ra.explanations[sid]; }
        const placed = new Set(Object.values(ra.assignments).flat());
        ra.unassigned = (room.students || []).map((s) => s.id).filter((id) => !placed.has(id));
        const names = dropped.map((sid) => room.students.find((s) => s.id === sid)?.name).filter(Boolean).join(', ');
        warnings.push(`역할 목록이 바뀌어 ${dropped.length}명(${names})의 역할이 없어졌어요. 빈자리에 다시 배정해 주세요.${ra.published ? ' 공개된 배정이라 학생 화면에도 역할이 사라졌어요.' : ''}`);
      }
      ra.warnings = warnings;
      if (dropped.length && ra.published) {
        const entry = (room.roleHistory || []).find((h) => h.roundId === round.id || h.month === round.name);
        if (entry) entry.assignments = structuredClone(ra.assignments);
      }
    }
  }

  function assignmentInputs(room, round) {
    const rr = roundRoom(room, round);
    const apart = (room.teacherNotes?.rules || []).filter((r) => r.type === 'apart').map((r) => [r.a, r.b]);
    return {
      students: room.students.map((s) => ({ id: s.id, name: s.name })),
      roles: roomRoles(room).map((r) => ({ id: r.id, name: r.name, slots: r.slots, description: r.description })),
      applications: round.applications || {},
      excluded: previousRoleIds(room, round).byStudent,
      relations: listRelations(rr).map((r) => ({ from: r.from, to: r.to, type: r.type })),
      apartPairs: apart,
      previousRoles: previousRoleIds(room, round),
    };
  }

  // ---------- fallbacks ----------
  app.use('/api', (req, res) => res.status(404).json({ error: '없는 주소예요.' }));
  app.use((req, res) => res.status(404).type('html').send(pages.notFound));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    if (status >= 500 && status !== 503) console.error(err);
    let message = status >= 500 && !err.expose ? '서버에 문제가 생겼어요. 잠시 후 다시 시도해 주세요.' : err.message;
    if (err.type === 'entity.too.large') message = req.path === '/api/rooms/import' ? '파일이 너무 커요. 복원할 수 있는 파일은 4MB 까지예요.' : '보낸 내용이 너무 커요. (파일은 6MB 까지)';
    if (req.path.startsWith('/api')) res.status(status).json({ error: message, ...(err.code === 'DRAFT_CONFLICT' ? { code: err.code, draft: err.draft } : {}), ...(err.code === 'ROUND_CHANGED' ? { code: err.code, currentRoundId: err.currentRoundId } : {}), ...(err.code === 'CREATE_CODE' ? { code: err.code } : {}) });
    else res.status(status).type('text/plain').send(message);
  });

  return app;
}

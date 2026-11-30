// 저장해 둔 AI 글(관계 분석 · 학생별 상담 도움말 · AI 자리 배정 · AI 역할 배정 설명)을 한꺼번에 다루는 도우미.
// - mapAiTexts: 모든 글에 같은 처리를 적용 (학생 이름을 바꿀 때 등)
// - repairAiJosa: 글 속 학생 이름 뒤의 조사를 이름의 받침에 맞게 고침
//   (예전에는 AI 가 가명 S3 에 붙인 조사가 그대로 남아 "강채범를", "정서원가"처럼 보였어요)
import { replaceFixingJosa } from '../public/js/josa.js';

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 학생별 AI 상담 도움말 하나의 모든 글에 fn 을 적용합니다. */
export function mapStudentReportTexts(report, fn) {
  if (!report || typeof report !== 'object') return;
  const f = (t) => (typeof t === 'string' ? fn(t) : t);
  report.overview = f(report.overview); report.trend = f(report.trend); report.cautions = f(report.cautions);
  for (const w of report.watchPoints || []) { w.title = f(w.title); w.detail = f(w.detail); }
  if (report.counseling) { report.counseling.approach = f(report.counseling.approach); report.counseling.questions = (report.counseling.questions || []).map(f); report.counseling.tips = (report.counseling.tips || []).map(f); }
  if (report.parentTalk) { report.parentTalk.opening = f(report.parentTalk.opening); report.parentTalk.points = (report.parentTalk.points || []).map(f); report.parentTalk.closing = f(report.parentTalk.closing); }
}

/** 교실에 저장된 모든 AI 글에 fn 을 적용합니다 (글이 아닌 값은 그대로 둡니다). */
export function mapAiTexts(room, fn) {
  const f = (t) => (typeof t === 'string' ? fn(t) : t);
  const mapValues = (obj) => { if (obj && typeof obj === 'object' && !Array.isArray(obj)) for (const key of Object.keys(obj)) obj[key] = f(obj[key]); };
  for (const round of room?.rounds || []) {
    const a = round.aiAnalysis;
    if (a && typeof a === 'object') {
      a.summary = f(a.summary);
      for (const p of Array.isArray(a.pairs) ? a.pairs : []) { if (!p) continue; p.analysis = f(p.analysis); p.advice = f(p.advice); p.conflictType = f(p.conflictType); }
      for (const s of Array.isArray(a.students) ? a.students : []) {
        if (!s) continue;
        s.summary = f(s.summary); s.strengths = f(s.strengths); s.watch = f(s.watch); s.trend = f(s.trend);
        for (const fit of Array.isArray(s.roleFit) ? s.roleFit : []) if (fit) fit.reason = f(fit.reason);
      }
    }
    const b = round.aiSeating;
    if (b && typeof b === 'object') {
      b.notes = f(b.notes);
      for (const p of Array.isArray(b.pairs) ? b.pairs : []) if (p) p.reason = f(p.reason);
      mapValues(b.explanations);
      if (Array.isArray(b.warnings)) b.warnings = b.warnings.map(f);
    }
    const r = round.roleAssignment;
    if (r && typeof r === 'object' && r.method === 'ai') {   // AI 가 쓴 배정 이유만 (선생님이 직접 적은 글은 건드리지 않아요)
      r.notes = f(r.notes);
      mapValues(r.explanations);
    }
  }
  for (const report of Object.values(room?.studentReports || {})) mapStudentReportTexts(report, f);
}

/** 글에서 지운 학생의 이름을 '(삭제된 학생)'으로 가립니다. 뒤따르는 조사도 맞춰요 (서아와 → (삭제된 학생)과). */
export function wipeName(text, name) {
  return replaceFixingJosa(text, new RegExp(escapeRegExp(name), 'g'), () => '(삭제된 학생)');
}

/** 저장된 AI 글에서 이름 oldName 을 newName 으로 바꿉니다. 뒤따르는 조사도 새 이름에 맞춰요 (서아가 → 서연이). */
export function renameInAiTexts(room, oldName, newName) {
  const from = String(oldName || '').trim();
  if (from.length < 2 || from === newName) return;
  const pattern = new RegExp(escapeRegExp(from), 'g');
  mapAiTexts(room, (text) => replaceFixingJosa(text, pattern, () => newName));
}

/**
 * 저장된 AI 글 속 학생 이름 뒤의 조사를 이름에 맞게 고칩니다. 여러 번 불러도 결과가 같아요.
 * 이 고침이 들어가기 전에 만든 분석을 다시 돌리지 않고도 바르게 보이게 하는 용도입니다.
 */
export function repairAiJosa(room) {
  const names = [...new Set((room?.students || []).map((s) => String(s?.name || '').trim()).filter((n) => n.length >= 2))]
    .sort((a, b) => b.length - a.length);   // 긴 이름부터 (김민준A 가 김민준 보다 먼저)
  if (!names.length) return room;
  const pattern = new RegExp(names.map(escapeRegExp).join('|'), 'g');
  mapAiTexts(room, (text) => replaceFixingJosa(text, pattern, (m) => m[0]));
  return room;
}

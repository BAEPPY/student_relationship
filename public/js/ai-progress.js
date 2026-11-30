// AI 요청이 얼마나 진행됐는지 보여 주는 막대 (자리 배정 · 관계 분석 · 역할 배정 · 상담 도움말이 함께 씁니다).
//
// AI 가 답을 다 만들 때까지 서버는 중간 경과를 알려 주지 않아요. 그래서 "보통 걸리는 시간"에 견준 예상 진행률을 보여 줍니다.
// 보통 걸리는 시간은 이 브라우저에서 같은 기능이 최근에 걸린 시간(가운데 값)으로 배우고, 처음에는 기본값을 써요.
// 예상 시간까지는 85% 까지 고르게 오르고, 그보다 오래 걸리면 99% 를 향해 천천히 올라가요 (끝나기 전에는 100% 가 되지 않아요).
import { el } from './common.js';

const HISTORY_KEY = (kind) => `relmap.aiDuration.${kind}`;
const HISTORY_SIZE = 5;
const MIN_EXPECTED = 8000;
const MAX_EXPECTED = 240000;

/** 예상 진행률(0~99, 정수). elapsed · expected 는 밀리초. */
export function estimateProgress(elapsedMs, expectedMs) {
  const expected = Math.max(1, Number(expectedMs) || 1);
  const x = Math.max(0, Number(elapsedMs) || 0) / expected;
  const value = x <= 1 ? 85 * x : 85 + 14 * (1 - Math.exp(-(x - 1) * 1.2));
  return Math.min(99, Math.max(0, Math.floor(value)));
}

/** 남은 시간을 말로: 예상 시간 안이면 "약 20초 남음", 넘겼으면 "조금 더 걸리고 있어요" */
export function remainingLabel(elapsedMs, expectedMs) {
  const left = Math.round((Number(expectedMs) - Number(elapsedMs)) / 1000);
  if (!(left > 0)) return '조금 더 걸리고 있어요';
  if (left >= 60) return `약 ${Math.floor(left / 60)}분 ${left % 60 ? `${left % 60}초 ` : ''}남음`;
  return `약 ${left}초 남음`;
}

/** 최근 기록(밀리초 배열)의 가운데 값으로 예상 시간을 정해요. 기록이 없으면 기본값. */
export function expectedFrom(history, fallbackMs) {
  const list = (Array.isArray(history) ? history : []).map(Number).filter((v) => v >= 1000 && v <= 600000).sort((a, b) => a - b);
  const picked = list.length ? list[Math.floor(list.length / 2)] : Number(fallbackMs) || 60000;
  return Math.min(MAX_EXPECTED, Math.max(MIN_EXPECTED, picked));
}

function readHistory(kind) {
  try { const list = JSON.parse(localStorage.getItem(HISTORY_KEY(kind)) || '[]'); return Array.isArray(list) ? list : []; } catch { return []; }
}
function remember(kind, ms) {
  try { localStorage.setItem(HISTORY_KEY(kind), JSON.stringify([...readHistory(kind), Math.round(ms)].slice(-HISTORY_SIZE))); } catch { /* 저장하지 못해도 다음에 기본값을 쓰면 돼요 */ }
}

let active = null;

/**
 * 진행 막대를 화면 아래에 띄웁니다. 돌려주는 done({ ok }) 를 요청이 끝났을 때 불러 주세요.
 * @param {{ kind: string, label: string, fallbackMs?: number }} opts kind 는 기능 이름(걸린 시간을 따로 기억해요)
 */
export function startAiProgress({ kind, label, fallbackMs = 60000 }) {
  if (active) active.close();
  const expected = expectedFrom(readHistory(kind), fallbackMs);
  const startedAt = performance.now();
  const fill = el('div', { class: 'ai-progress-fill' });
  const percent = el('b', { class: 'ai-progress-percent', text: '0%' });
  const detail = el('span', { class: 'ai-progress-detail muted', text: '' });
  const bar = el('div', { class: 'ai-progress-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0', 'aria-label': `${label} 예상 진행률` }, [fill]);
  const labelNode = el('span', { class: 'ai-progress-label', text: `🤖 ${label}` });
  const hint = el('span', { class: 'muted', text: '예상 진행률이에요 · 이 페이지를 닫지 말고 기다려 주세요' });
  const node = el('div', { class: 'ai-progress no-print', id: 'ai-progress', dataset: { kind } }, [
    el('div', { class: 'ai-progress-head' }, [labelNode, percent]),
    bar,
    el('div', { class: 'ai-progress-foot' }, [detail, hint]),
  ]);
  document.body.append(node);
  const title = document.title;
  const paint = (value, text) => {
    fill.style.width = `${value}%`;
    percent.textContent = `${value}%`;
    bar.setAttribute('aria-valuenow', String(value));
    detail.textContent = text;
    document.title = `${value}% · ${title}`;
  };
  const tick = () => {
    const elapsed = performance.now() - startedAt;
    paint(estimateProgress(elapsed, expected), `${Math.floor(elapsed / 1000)}초 지남 · ${remainingLabel(elapsed, expected)}`);
  };
  tick();
  const timer = setInterval(tick, 500);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    document.title = title;
    node.remove();
    if (active === handle) active = null;
  };
  const handle = {
    close,
    /** 요청이 끝났을 때: 성공이면 걸린 시간을 기억하고 100% 를 잠깐 보여 준 뒤 닫아요 */
    done({ ok = true } = {}) {
      if (closed) return;
      const elapsed = performance.now() - startedAt;
      clearInterval(timer);
      if (!ok) return close();
      remember(kind, elapsed);
      node.classList.add('done');
      labelNode.textContent = '✅ 다 됐어요';
      hint.textContent = '';
      paint(100, `${Math.round(elapsed / 1000)}초 걸렸어요`);
      document.title = title;
      setTimeout(close, 900);
    },
  };
  active = handle;
  return handle;
}

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { balanceScore, topKind, repeatSeverity, KIND_LABEL } from '../public/js/seat-level.js';
import { matchName, searchStudents, choseongOf, isChoseongQuery } from '../public/js/name-search.js';

describe('자리표 균형 점수', () => {
  const seat = (severity, kind = 'relation') => ({ severity, kind });

  test('모든 자리가 초록이면 100점, 모두 빨강이면 0점, 학생이 없으면 점수 없음', () => {
    assert.deepEqual(balanceScore(Array.from({ length: 26 }, () => seat(0))), { score: 100, penalty: 0, parts: [] });
    assert.equal(balanceScore(Array.from({ length: 26 }, () => seat(100))).score, 0);
    assert.equal(balanceScore([]), null);
    assert.equal(balanceScore(undefined), null);
  });

  test('진한 자리가 많을수록, 더 진할수록 점수가 내려감', () => {
    const cls = (values) => balanceScore([...values.map((v) => seat(v)), ...Array.from({ length: 26 - values.length }, () => seat(0))]).score;
    assert.ok(cls([40, 40]) > cls([40, 40, 40, 40]));
    assert.ok(cls([40, 40]) > cls([98, 98]));
    // 빨강 두 자리(서로 안 좋은 짝꿍 한 쌍)가 연한 노랑 여덟 자리보다 더 깎여요
    assert.ok(cls([98, 98]) < cls([34, 34, 34, 34, 34, 34, 34, 34]));
    assert.equal(cls([98, 98]), 73);
  });

  test('자리가 없는 학생은 100 으로 침', () => {
    const full = balanceScore(Array.from({ length: 26 }, () => seat(0)));
    const missing = balanceScore(Array.from({ length: 24 }, () => seat(0)), { unseated: 2 });
    assert.equal(full.score, 100);
    assert.equal(missing.score, 72);
    assert.deepEqual(missing.parts.map((p) => p.kind), ['unseated']);
    assert.equal(missing.parts[0].label, KIND_LABEL.unseated);
  });

  test('감점 내역: 갈래별로 나누고 큰 것부터, 합은 깎인 점수와 같음', () => {
    const result = balanceScore([seat(98), seat(98), seat(75, 'front'), seat(40, 'body'), seat(30, 'repeat'), seat(30, 'repeat'), ...Array.from({ length: 20 }, () => seat(0))]);
    assert.deepEqual(result.parts.map((p) => p.kind), ['relation', 'front', 'repeat', 'body']);
    const sum = result.parts.reduce((t, p) => t + p.points, 0);
    assert.ok(Math.abs(sum - result.penalty) < 0.3, `${sum} vs ${result.penalty}`);
    assert.equal(result.score, Math.round(100 - result.penalty));
  });

  test('자리의 갈래는 가장 큰 까닭의 갈래, 같은 짝꿍은 최근일수록 크게', () => {
    assert.equal(topKind([{ severity: 30, kind: 'repeat' }, { severity: 83, kind: 'relation' }, { severity: 40, kind: 'body' }]), 'relation');
    assert.equal(topKind([{ severity: 0, kind: 'rule' }]), null);
    assert.equal(topKind([]), null);
    assert.deepEqual([0, 1, 2, 5].map(repeatSeverity), [30, 20, 12, 12]);
  });
});

describe('학생 찾기', () => {
  const students = [{ id: 'a', name: '김하늘' }, { id: 'b', name: '이하늘' }, { id: 'c', name: '하지민' }, { id: 'd', name: '강 예린' }, { id: 'e', name: 'Door Master' }];

  test('이름의 어느 부분이든, 띄어쓰기·대소문자 무시', () => {
    assert.equal(matchName('김하늘', '하늘'), true);
    assert.equal(matchName('김하늘', '김 하늘'), true);
    assert.equal(matchName('강 예린', '강예'), true);
    assert.equal(matchName('Door Master', 'door'), true);
    assert.equal(matchName('김하늘', '서연'), false);
  });

  test('초성만 적어도 찾음', () => {
    assert.equal(choseongOf('김하늘'), 'ㄱㅎㄴ');
    assert.equal(isChoseongQuery('ㄱㅎㄴ'), true);
    assert.equal(isChoseongQuery('김ㅎ'), false);
    assert.equal(matchName('김하늘', 'ㄱㅎㄴ'), true);
    assert.equal(matchName('김하늘', 'ㅎㄴ'), true);
    assert.equal(matchName('김하늘', 'ㄱㄴ'), false);
    assert.equal(matchName('쌍둥이', 'ㅆㄷㅇ'), true);
  });

  test('검색어가 비어 있으면 아무도 찾지 않음', () => {
    assert.equal(matchName('김하늘', ''), false);
    assert.equal(matchName('김하늘', '   '), false);
    assert.deepEqual(searchStudents(students, ''), []);
  });

  test('검색어로 시작하는 이름 먼저, 그다음 가나다순', () => {
    assert.deepEqual(searchStudents(students, '하').map((s) => s.name), ['하지민', '김하늘', '이하늘']);
    assert.deepEqual(searchStudents(students, 'ㅎㄴ').map((s) => s.name), ['김하늘', '이하늘']);
    assert.deepEqual(searchStudents(students, '없는이름'), []);
  });
});

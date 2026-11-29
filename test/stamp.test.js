// 자동 확인용 가벼운 요청(stamp): 교실이 바뀌었는지만 알려 주고, 교실 자료를 통째로 읽지 않는다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { FileStore } from '../server/store.js';
import { PgStore } from '../server/pgstore.js';
import { FakePool } from './fake-pg.js';

async function start(store) {
  const app = createApp({ store });
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, method = 'GET', body) => {
    const res = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => null), headers: res.headers };
  };
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

for (const [kind, makeStore] of [['파일 저장소', async () => ({ store: new FileStore(null), pool: null })], ['PostgreSQL 저장소', async () => { const pool = new FakePool(); return { store: await new PgStore(pool).init(), pool }; }]]) {
  test(`${kind}: 바뀌지 않으면 같은 표시, 학생이 내거나 선생님이 고치면 다른 표시`, async () => {
    const { store, pool } = await makeStore();
    const app = await start(store);
    try {
      const created = await app.call('/api/rooms', 'POST', { name: '표시 반', students: ['가람', '나래', '다온'], minGood: 0, minBad: 0 });
      const t = created.json.adminToken;
      const view = (await app.call(`/api/teacher/${t}`)).json;
      const [a, b] = view.students;

      const first = await app.call(`/api/teacher/${t}/stamp`);
      assert.equal(first.status, 200);
      assert.equal(typeof first.json.stamp, 'string');
      assert.ok(first.json.stamp.length > 0);
      assert.equal(first.headers.get('cache-control'), 'no-store');
      // 읽기만 해서는 바뀌지 않는다 (선생님 화면 · 학생 화면 · 내보내기)
      await app.call(`/api/teacher/${t}`); await app.call(`/api/student/${a.token}`); await app.call(`/api/teacher/${t}/export.json`);
      assert.equal((await app.call(`/api/teacher/${t}/stamp`)).json.stamp, first.json.stamp);
      const studentFirst = await app.call(`/api/student/${a.token}/stamp`);
      assert.equal(studentFirst.status, 200);
      assert.equal(studentFirst.json.stamp, first.json.stamp, '같은 교실이면 선생님 · 학생이 같은 표시를 본다');

      // 학생이 제출하면 바뀐다
      assert.equal((await app.call(`/api/student/${a.token}/relations`, 'PUT', { relations: { [b.id]: { type: 'good', tags: [], reason: '' } } })).status, 200);
      const second = (await app.call(`/api/teacher/${t}/stamp`)).json.stamp;
      assert.notEqual(second, first.json.stamp);
      assert.equal((await app.call(`/api/student/${b.token}/stamp`)).json.stamp, second);
      // 선생님이 마감하면 바뀐다 (학생 화면이 마감을 알아차리는 길)
      await app.call(`/api/teacher/${t}/rounds/${view.round.id}`, 'PATCH', { closed: true });
      const third = (await app.call(`/api/student/${a.token}/stamp`)).json.stamp;
      assert.notEqual(third, second);

      // 없는 링크 · 서로 다른 종류의 링크
      assert.equal((await app.call('/api/teacher/nope/stamp')).status, 404);
      assert.equal((await app.call('/api/student/nope/stamp')).status, 404);
      assert.equal((await app.call(`/api/teacher/${a.token}/stamp`)).status, 404, '학생 링크로 선생님 표시를 볼 수 없다');
      assert.equal((await app.call(`/api/student/${t}/stamp`)).status, 404);
      // 응답에는 표시 말고 아무것도 없다
      assert.deepEqual(Object.keys((await app.call(`/api/student/${a.token}/stamp`)).json), ['stamp']);

      if (pool) {
        // DB 에서는 수정 시각만 읽는다: 교실 자료(data)를 가져오는 질의가 없어야 한다
        pool.log.length = 0;
        await app.call(`/api/teacher/${t}/stamp`);
        await app.call(`/api/student/${a.token}/stamp`);
        assert.equal(pool.log.length, 2, pool.log.join('\n'));
        assert.ok(pool.log.every((sql) => /AS stamp FROM rooms/.test(sql) && !/SELECT data/.test(sql)), pool.log.join('\n'));
      }
    } finally { await app.close(); }
  });
}

test('표시를 모르는 저장소라도 자동 확인은 동작한다 (늘 "바뀜"으로 답해 예전처럼 다시 불러옴)', async () => {
  const inner = new FileStore(null);
  const bare = { createRoom: (r) => inner.createRoom(r), updateRoom: (id, fn) => inner.updateRoom(id, fn), findRoomByAdminToken: (tk) => inner.findRoomByAdminToken(tk), findStudentByToken: (tk) => inner.findStudentByToken(tk), deleteRoom: (id) => inner.deleteRoom(id), listRooms: () => inner.listRooms() };
  const app = await start(bare);
  try {
    const res = await app.call('/api/teacher/anything/stamp');
    assert.equal(res.status, 200);
    assert.ok(res.json.stamp);
  } finally { await app.close(); }
});

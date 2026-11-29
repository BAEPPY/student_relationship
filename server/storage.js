import { FileStore } from './store.js';
import { PgStore } from './pgstore.js';

/**
 * 환경에 맞는 저장소를 엽니다.
 * - DATABASE_URL(또는 POSTGRES_URL) 이 있으면 PostgreSQL
 * - 없으면 JSON 파일 (서버리스 환경에서는 메모리 → 저장되지 않음을 알림)
 */
export async function openStore({
  databaseUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL || '',
  dataFile = null,
  serverless = false,
  connect = (url) => PgStore.connect(url),   // 테스트에서 바꿔 끼울 수 있게
} = {}) {
  const url = String(databaseUrl || '').trim();
  let notice = null;
  if (url) {
    try {
      const store = await connect(url);
      return { store, kind: 'postgres', notice: null };
    } catch (err) {
      console.error('[store] DATABASE_URL 로 PostgreSQL 에 연결하지 못했습니다:', err.message);
      // 서버리스에서는 빈 임시 저장소로 넘어가지 않습니다. 그러면 있던 교실이 없는 것처럼 보이고, 그 사이 낸 응답이 사라져요.
      // 대신 "지금은 연결할 수 없어요"라고 알리고, 요청이 올 때마다(몇 초 간격으로) 다시 연결을 시도해 DB 가 돌아오면 스스로 이어 갑니다.
      if (serverless) {
        const store = new ReconnectingStore(() => connect(url));
        return { store, kind: 'unavailable', notice: UNAVAILABLE_NOTICE };
      }
      notice = 'DATABASE_URL 로 데이터베이스에 연결하지 못해 임시 파일에 저장하고 있어요. 서버가 재시작되면 데이터가 지워질 수 있으니 DATABASE_URL 값을 확인하거나 결과를 내보내 두세요.';
    }
  }
  if (serverless) {
    return {
      store: new FileStore(null),
      kind: 'memory',
      notice: notice || '데이터베이스가 연결되지 않아 만든 교실이 저장되지 않아요. Vercel 프로젝트의 Storage 탭에서 Neon 데이터베이스를 연결한 뒤 다시 배포해 주세요.',
    };
  }
  return { store: new FileStore(dataFile), kind: 'file', notice };
}

export const UNAVAILABLE_NOTICE = '지금 데이터베이스에 연결하지 못하고 있어요. 저장된 교실과 응답은 지워지지 않았고, 연결되면 그대로 다시 보여요. 잠시 뒤에도 계속되면 데이터베이스(Neon 등)가 멈춰 있지 않은지와 DATABASE_URL 값을 확인해 주세요.';
const RETRY_MS = 5000;
const STORE_METHODS = ['getRoom', 'listRooms', 'createRoom', 'updateRoom', 'deleteRoom', 'findRoomByAdminToken', 'findStudentByToken', 'stampByAdminToken', 'stampByStudentToken', 'bumpCounter', 'peekCounter', 'pruneCounters'];

/**
 * 시작할 때 DB 에 붙지 못한 서버가 쓰는 저장소.
 * - 붙기 전에는 모든 요청을 503("지금은 연결할 수 없어요")으로 거절합니다 → 빈 저장소에 쓰고 잃어버리는 일이 없어요.
 * - 요청이 올 때마다 다시 연결을 시도합니다(실패한 뒤 5초 동안은 쉬어요). 한 번 붙으면 그 뒤로는 진짜 저장소가 그대로 일해요.
 */
export class ReconnectingStore {
  constructor(connect, { now = () => Date.now(), retryMs = RETRY_MS } = {}) {
    this.connect = connect;
    this.now = now;
    this.retryMs = retryMs;
    this.real = null;
    this.pending = null;
    this.lastFailure = now();   // 방금(시작할 때) 한 번 실패한 상태로 출발
  }

  /** 지금 상태 (health · 선생님 화면 안내용) */
  status() {
    return this.real ? { kind: 'postgres', notice: null } : { kind: 'unavailable', notice: UNAVAILABLE_NOTICE };
  }

  async ready() {
    if (this.real) return this.real;
    if (!this.pending) {
      if (this.now() - this.lastFailure < this.retryMs) throw unavailable();
      this.pending = Promise.resolve().then(() => this.connect())
        .then((store) => { this.real = store; console.error('[store] 데이터베이스에 다시 연결했습니다.'); return store; })
        .catch((err) => { this.lastFailure = this.now(); console.error('[store] 데이터베이스 재연결 실패:', err?.message); throw unavailable(); })
        .finally(() => { this.pending = null; });
    }
    return this.pending;
  }

  async close() { await this.real?.close?.(); }
}
for (const method of STORE_METHODS) {
  ReconnectingStore.prototype[method] = async function (...args) { return (await this.ready())[method](...args); };
}

function unavailable() {
  return Object.assign(new Error('지금 데이터베이스에 연결하지 못하고 있어요. 저장된 자료는 그대로 있으니 잠시 후 다시 시도해 주세요.'), { status: 503, expose: true });
}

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
        const store = new ReconnectingStore(() => connect(url), { firstError: err, host: hostHint(url) });
        return { store, kind: 'unavailable', notice: store.status().notice };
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
  constructor(connect, { now = () => Date.now(), retryMs = RETRY_MS, firstError = null, host = null } = {}) {
    this.host = host;                         // 어느 데이터베이스에 붙으려 했는지 알아볼 수 있는 가린 주소
    this.detail = safeDetail(firstError);     // 서버가 받은 오류 글 (주소 · 이름은 가림)
    this.connect = connect;
    this.now = now;
    this.retryMs = retryMs;
    this.real = null;
    this.pending = null;
    this.lastFailure = now();   // 방금(시작할 때) 한 번 실패한 상태로 출발
    this.reason = failureReason(firstError);
  }

  /** 지금 상태 (health · 선생님 화면 안내용). 연결하지 못한 까닭을 짧게 덧붙여요 (주소 · 비밀번호 같은 값은 넣지 않아요). */
  status() {
    if (this.real) return { kind: 'postgres', notice: null, reason: null };
    return { kind: 'unavailable', notice: `${UNAVAILABLE_NOTICE} (이유: ${this.reason.text})`, reason: this.reason.code, detail: this.detail, host: this.host };
  }

  async ready() {
    if (this.real) return this.real;
    if (!this.pending) {
      if (this.now() - this.lastFailure < this.retryMs) throw unavailable();
      this.pending = Promise.resolve().then(() => this.connect())
        .then((store) => { this.real = store; console.error('[store] 데이터베이스에 다시 연결했습니다.'); return store; })
        .catch((err) => { this.lastFailure = this.now(); this.reason = failureReason(err); this.detail = safeDetail(err); console.error('[store] 데이터베이스 재연결 실패:', err?.message); throw unavailable(); })
        .finally(() => { this.pending = null; });
    }
    return this.pending;
  }

  async close() { await this.real?.close?.(); }
}
for (const method of STORE_METHODS) {
  ReconnectingStore.prototype[method] = async function (...args) { return (await this.ready())[method](...args); };
}

/**
 * 연결 오류를 사람이 읽을 수 있는 짧은 까닭으로 바꿉니다. 누구나 볼 수 있는 안내에 쓰이므로
 * 원래 오류 글(주소 · 사용자 이름이 들어 있을 수 있음)은 그대로 내보내지 않고 종류만 알려요. 자세한 글은 서버 로그에 남습니다.
 */
export function failureReason(err) {
  const text = `${err?.code || ''} ${err?.message || ''}`;
  const pick = (code, label) => ({ code, text: label });
  if (!err) return pick('unknown', '아직 알 수 없어요');
  if (/timeout exceeded|timeout expired|ETIMEDOUT/i.test(text)) return pick('timeout', '데이터베이스의 응답이 너무 늦어요');   // "timeout exceeded" 가 한도 초과로 읽히지 않게 먼저 봐요
  if (/quota|exceeded|limit reached/i.test(text)) return pick('quota', '데이터베이스 사용 한도를 넘었어요');
  if (/28P01|password authentication failed|authentication failed|SASL/i.test(text)) return pick('auth', '연결 문자열의 비밀번호나 사용자 이름이 맞지 않아요 (DATABASE_URL 을 새로 복사해 넣어야 해요)');
  if (/endpoint.*(disabled|not found|could not be found|does not exist)|project.*(not found|deleted|suspended)|branch.*(not found|deleted)/i.test(text)) return pick('endpoint', '그 데이터베이스가 꺼져 있거나 지워졌어요');
  if (/3D000|28000|database .* does not exist|role .* does not exist/i.test(text)) return pick('missing', '연결 문자열에 적힌 데이터베이스나 사용자가 없어요');
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(text)) return pick('dns', '데이터베이스 주소를 찾을 수 없어요 (지워졌거나 주소가 바뀌었을 수 있어요)');
  if (/ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|terminated unexpectedly|Connection terminated/i.test(text)) return pick('refused', '데이터베이스가 연결을 받지 않아요');
  if (/ETIMEDOUT|timeout|timed out/i.test(text)) return pick('timeout', '데이터베이스의 응답이 너무 늦어요');
  if (/SSL|TLS|certificate|self.signed/i.test(text)) return pick('tls', '보안 연결(SSL) 설정이 맞지 않아요');
  if (/Invalid URL|invalid connection string|ERR_INVALID_URL/i.test(text)) return pick('url', 'DATABASE_URL 값의 모양이 올바르지 않아요');
  if (/permission denied|42501/i.test(text)) return pick('permission', '데이터베이스 사용자에게 표를 만들 권한이 없어요');
  return pick('other', '알 수 없는 오류예요 (서버 로그의 [store] 줄에 자세한 글이 있어요)');
}

/** 서버가 받은 오류 글에서 주소 · 따옴표 안의 이름을 가린 것 (연결하지 못할 때 원인을 바로 알아보기 위한 진단용) */
export function safeDetail(err) {
  if (!err) return null;
  return String(err.message || err.code || '')
    .replace(/postgres(ql)?:\/\/\S+/gi, '[주소]')
    .replace(/"[^"]*"/g, '"…"').replace(/'[^']*'/g, "'…'")
    .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, '[주소]')
    .replace(/\b[\w-]+(\.[\w-]+){2,}\b/g, '[주소]')
    .replace(/\s+/g, ' ').trim().slice(0, 200) || null;
}

/** 연결 문자열의 호스트를 알아볼 수 있을 만큼만: 첫 마디는 앞 6글자만 남기고, 비밀번호 · 사용자 · DB 이름은 넣지 않아요 */
export function hostHint(url) {
  try {
    const host = new URL(url).hostname;
    const [first, ...rest] = host.split('.');
    return `${first.slice(0, 6)}…${rest.length ? `.${rest.join('.')}` : ''}`;
  } catch { return null; }
}

function unavailable() {
  return Object.assign(new Error('지금 데이터베이스에 연결하지 못하고 있어요. 저장된 자료는 그대로 있으니 잠시 후 다시 시도해 주세요.'), { status: 503, expose: true });
}

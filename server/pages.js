// 각 페이지의 HTML 껍데기입니다. 실제 내용은 public/js/*.js 가 그립니다.
// 파일이 아니라 모듈에 두는 이유: 서버리스(Vercel) 번들에 항상 포함되게 하기 위해서입니다.

export const index = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>학생 관계 마인드맵</title>
  <link rel="preload" href="/fonts/GangwonEduAll-Bold.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/css/style.css">
</head>
<body class="kid">
  <header class="kid-header">
    <div class="kid-sky" aria-hidden="true"></div>
    <svg class="kid-wave" viewBox="0 0 1440 60" preserveAspectRatio="none" aria-hidden="true"><path d="M0 30 C 240 70 480 0 720 30 C 960 60 1200 10 1440 30 L1440 60 L0 60 Z" fill="#fff8ee"/></svg>
    <div class="kid-title"><a class="kid-room" href="/">학생 관계 마인드맵</a></div>
  </header>

  <main class="container narrow">
    <div id="storage-notice" class="alert error hidden"></div>
    <section class="card">
      <div class="hero-card">
        <div class="hero-mascot" id="hero-mascot"></div>
        <div>
          <h1>우리 반 친구 관계,<br>한눈에 보기</h1>
          <p class="muted">학생들이 각자 친구 관계를 표시하면, 선생님은 전체 관계도를 종합적으로 확인하고 갈등 가능성을 미리 살펴볼 수 있어요.</p>
        </div>
      </div>
      <div class="steps">
        <div class="step"><span class="n">1</span><div><b>교실 만들기</b><br><span class="muted">학생 이름을 등록하면 학생마다 개인 QR 링크가 만들어져요.</span></div></div>
        <div class="step"><span class="n">2</span><div><b>학생이 관계 표시</b><br><span class="muted">각자 자기 QR로 접속해서 좋은 사이(빨간 화살표)와 안 좋은 사이(검은 화살표)를 표시해요. 다른 학생의 답은 볼 수 없어요.</span></div></div>
        <div class="step"><span class="n">3</span><div><b>선생님이 종합 확인</b><br><span class="muted">관계가 많은 학생은 가운데, 적은 학생은 바깥쪽에 배치된 관계도와 관계 관심 점수를 확인해요.</span></div></div>
      </div>
    </section>

    <section class="card" id="create-card">
      <h2>교실 만들기</h2>
      <form id="create-form">
        <div class="field">
          <label for="room-name">교실 이름</label>
          <input type="text" id="room-name" placeholder="예: 3학년 2반" maxlength="60" required>
        </div>
        <div class="field">
          <label for="students">학생 이름 (한 줄에 한 명)</label>
          <textarea id="students" placeholder="김하늘&#10;이도윤&#10;박서연&#10;..." required></textarea>
          <div class="help">쉼표로 구분해서 적어도 돼요. 같은 이름이 있으면 구분할 수 있게 적어 주세요 (예: 김민준A, 김민준B). <span id="student-count"></span></div>
          <div class="btn-row" style="margin-top:8px">
            <button type="button" class="btn small" id="roster-file-btn">📄 명단 파일 올리기</button>
            <span class="muted">한글(.hwp, .hwpx) · 워드(.docx) · 텍스트(.txt) — 번호·이름 표나 한 줄에 한 명씩 적힌 파일에서 이름을 읽어 와요. 파일은 저장하지 않아요.</span>
          </div>
          <div id="roster-notice" class="alert warn hidden" style="margin-top:8px;margin-bottom:0"></div>
        </div>
        <div id="carry-roles" class="alert info hidden"></div>
        <div class="field">
          <label>학생 한 명이 꼭 표시해야 하는 친구 수</label>
          <div class="btn-row">
            <label style="font-weight:600">❤️ 좋은 사이 <input type="number" id="min-good" value="3" min="0" max="10" style="width:80px;margin-left:6px"> 명 이상</label>
            <label style="font-weight:600">⚡ 안 좋은 사이 <input type="number" id="min-bad" value="1" min="0" max="10" style="width:80px;margin-left:6px"> 명 이상</label>
          </div>
          <div class="help">둘 다 채워야 제출할 수 있어요. 반 인원이 적으면 자동으로 줄어들어요.</div>
        </div>
        <div class="field">
          <label class="import-check" for="intro-kind" style="font-weight:600">
            <input type="checkbox" id="intro-kind">
            <span>🌱 새 학기 첫 조사로 시작하기 <span class="muted" style="font-weight:400">(반이 바뀌고 처음 하는 조사)</span></span>
          </label>
          <div class="help">학생이 <b>아는 친구</b>를 고르고, 예전에 좋은 사이였는지 · 그냥 아는 사이인지 · 안 좋은 사이였는지와 어떻게 아는 사이인지를 표시해요. 아는 친구가 없을 수도 있어서 위의 "꼭 표시해야 하는 친구 수"는 이 첫 조사에는 적용하지 않아요. 다음 달부터는 평소 조사(좋은 사이 · 안 좋은 사이)로 이어 가면 돼요. <span id="intro-kind-hint"></span></div>
        </div>
        <div class="field hidden" id="create-code-field">
          <label for="create-code">교실 만들기 코드</label>
          <input type="password" id="create-code" autocomplete="off" maxlength="100" placeholder="이 사이트를 운영하는 선생님께 받은 코드">
          <div class="help">이 사이트는 코드를 아는 사람만 교실을 만들 수 있어요. 예시 교실 체험과 JSON 복원에도 같은 코드를 써요.</div>
        </div>
        <div id="create-error" class="alert error hidden"></div>
        <div class="btn-row">
          <button type="submit" class="btn primary" id="create-btn">교실 만들기</button>
          <button type="button" class="btn" id="demo-btn">예시 데이터로 체험하기</button>
        </div>
      </form>
    </section>

    <section class="card" id="import-card">
      <h2>JSON 파일로 가져오기</h2>
      <p class="muted" style="margin:0 0 10px">선생님 페이지의 <b>JSON 내보내기</b>로 받아 둔 파일로 교실을 그대로 되살리거나, 지난 교실의 설정으로 새 학년 교실을 시작할 수 있어요.</p>
      <div class="btn-row">
        <button type="button" class="btn" id="import-file-btn">📂 JSON 파일 고르기</button>
        <span class="muted">파일은 고른 뒤 아래에서 확인하고, 버튼을 눌러야 서버로 보내요.</span>
      </div>
      <div id="import-error" class="alert error hidden" style="margin-top:10px;margin-bottom:0"></div>
      <div id="import-preview" class="hidden" style="margin-top:12px"></div>
    </section>

    <section class="card hidden" id="result-card">
      <h2 id="result-title">교실이 만들어졌어요 🎉</h2>
      <div class="alert warn">아래 <b>선생님 관리 링크</b>는 교실에 들어가는 유일한 열쇠예요. 즐겨찾기에 저장하거나 안전한 곳에 복사해 두세요. 학생에게는 절대 알려주지 마세요.</div>
      <div class="link-box">
        <input type="text" id="admin-url" readonly>
        <button type="button" class="btn" id="copy-admin">복사</button>
      </div>
      <div id="result-note" class="alert info hidden" style="margin-top:12px;margin-bottom:0"></div>
      <div class="btn-row" style="margin-top:12px">
        <a class="btn primary" id="go-teacher" href="#">선생님 페이지로 가기</a>
      </div>
    </section>

    <section class="card hidden" id="saved-card">
      <h2>이 기기에서 열었던 교실</h2>
      <p class="muted" style="margin:0 0 10px">선생님 링크를 열면 이 브라우저가 교실을 기억해요. 이 목록은 지금 쓰는 기기의 브라우저에만 저장되고, 다른 사람이나 다른 선생님에게는 보이지 않아요.</p>
      <ul class="room-list" id="saved-list" style="list-style:none;padding:0;margin:0"></ul>
      <p class="muted" style="margin-top:8px">여러 사람이 같이 쓰는 컴퓨터라면 "목록에서 지우기"를 눌러 두세요. 교실이 지워지는 건 아니고, 이 기기의 목록에서만 빠져요.</p>
    </section>

    <section class="card">
      <h2>개인정보와 안전</h2>
      <ul class="muted" style="padding-left:18px">
        <li>학생은 자기 QR 링크로만 접속하며, 자기가 표시한 관계만 볼 수 있어요.</li>
        <li>학생 링크와 선생님 링크는 추측할 수 없는 긴 임의 문자열이에요. 링크가 유출되면 선생님 페이지에서 새 링크를 발급할 수 있어요.</li>
        <li>관계 관심 점수는 학생 응답에 정해진 가중치를 더한 <b>100점 기준 참고 점수</b>이며 실제 발생 확률이 아니에요. 응답 근거와 제출률을 함께 확인해 주세요.</li>
        <li>조사 응답은 마감 뒤 <b>14개월이 지나면 자동으로 삭제</b>돼요. 오래 보관하려면 선생님 페이지에서 CSV/JSON으로 내보내 두세요. 삭제 60일 전부터 선생님 페이지에 미리 알려 드려요.</li>
      </ul>
    </section>
  </main>
  <script type="module" src="/js/index.js"></script>
</body>
</html>
`;

export const teacher = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>선생님 페이지 · 학생 관계 마인드맵</title>
  <link rel="preload" href="/fonts/GangwonEduAll-Bold.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/css/style.css">
  <link rel="stylesheet" href="/css/followups.css">
</head>
<body class="teacher">
  <header class="topbar">
    <div class="topbar-inner">
      <a class="brand" href="/"><span class="logo"></span>학생 관계 마인드맵</a>
      <span class="badge blue">선생님 페이지</span>
      <span class="spacer"></span>
      <span class="muted" id="last-updated"></span>
    </div>
  </header>
  <main class="container" id="app">
    <div class="card" id="loading">불러오는 중…</div>
  </main>
  <script type="module" src="/js/teacher.js"></script>
</body>
</html>
`;

export const student = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#a9ddf6">
  <title>내 친구 관계 지도</title>
  <link rel="preload" href="/fonts/GangwonEduAll-Bold.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/css/style.css">
  <link rel="stylesheet" href="/css/student-steps.css">
</head>
<body class="kid">
  <header class="kid-header">
    <div class="kid-sky" aria-hidden="true"></div>
    <svg class="kid-wave" viewBox="0 0 1440 60" preserveAspectRatio="none" aria-hidden="true"><path d="M0 30 C 240 70 480 0 720 30 C 960 60 1200 10 1440 30 L1440 60 L0 60 Z" fill="#fff8ee"/></svg>
    <div class="kid-title">
      <span class="kid-room" id="room-name">친구 관계 지도</span>
    </div>
  </header>

  <main class="container narrow" id="app">
    <div class="card" id="loading">불러오는 중…</div>
  </main>

  <script type="module" src="/js/student.js"></script>
</body>
</html>
`;

export const print = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>학생 QR 카드</title>
  <link rel="preload" href="/fonts/GangwonEduAll-Bold.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/css/style.css">
</head>
<body>
  <header class="topbar no-print">
    <div class="topbar-inner">
      <a class="brand" href="/"><span class="logo"></span>학생 관계 마인드맵</a>
      <nav class="page-nav" aria-label="선생님 페이지 이동">
        <a class="btn small" data-nav="dashboard" id="back-link" href="#">🗺️ 관계도</a>
        <a class="btn small orange" data-nav="seats" href="#">🪑 자리 배정</a>
        <a class="btn small green" data-nav="roles" href="#">🎒 1인 1역</a>
        <a class="btn small active" data-nav="print" target="_blank" href="#" aria-current="page">🖨️ QR 인쇄</a>
        <a class="btn small" data-nav="report" href="#">📑 보고서</a>
        <a class="btn small" data-nav="groups" href="#">👥 모둠·짝</a>
        <a class="btn small" data-nav="followups" href="#">📝 상담·후속 확인</a>
      </nav>
      <span class="spacer"></span>
      <button type="button" class="btn" id="toggle-links">링크 목록 보기</button>
      <button type="button" class="btn primary" id="print-btn">인쇄하기</button>
    </div>
  </header>
  <main class="container" id="app">
    <div class="card" id="loading">불러오는 중…</div>
  </main>
  <script type="module" src="/js/print.js"></script>
</body>
</html>
`;

export const notFound = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>페이지를 찾을 수 없어요</title>
  <link rel="preload" href="/fonts/GangwonEduAll-Bold.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/css/style.css">
</head>
<body>
  <main class="container narrow">
    <section class="card" style="text-align:center;margin-top:40px">
      <h1>페이지를 찾을 수 없어요</h1>
      <p class="muted">주소가 정확한지 확인해 주세요.</p>
      <a class="btn primary" href="/">처음으로</a>
    </section>
  </main>
</body>
</html>
`;

export const seats = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>자리 배정 · 학생 관계 마인드맵</title>
  <link rel="preload" href="/fonts/GangwonEduAll-Bold.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/css/style.css">
  <link rel="stylesheet" href="/css/seats.css">
</head>
<body>
  <header class="topbar no-print">
    <div class="topbar-inner">
      <a class="brand" href="/"><span class="logo"></span>학생 관계 마인드맵</a>
      <span class="badge blue">자리 배정</span>
      <span class="spacer"></span>
      <nav class="page-nav" aria-label="선생님 페이지 이동">
        <a class="btn small" data-nav="dashboard" id="back-link" href="#">🗺️ 관계도</a>
        <a class="btn small orange active" data-nav="seats" href="#" aria-current="page">🪑 자리 배정</a>
        <a class="btn small green" data-nav="roles" href="#">🎒 1인 1역</a>
        <a class="btn small" data-nav="print" target="_blank" href="#">🖨️ QR 인쇄</a>
        <a class="btn small" data-nav="report" href="#">📑 보고서</a>
        <a class="btn small" data-nav="groups" href="#">👥 모둠·짝</a>
        <a class="btn small" data-nav="followups" href="#">📝 상담·후속 확인</a>
      </nav>
    </div>
  </header>
  <main class="container" id="app">
    <div class="card" id="loading">불러오는 중…</div>
  </main>
  <script type="module" src="/js/seats.js"></script>
</body>
</html>
`;

export const roles = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>1인 1역 · 학생 관계 마인드맵</title>
  <link rel="preload" href="/fonts/GangwonEduAll-Bold.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/css/style.css">
  <link rel="stylesheet" href="/css/roles.css">
</head>
<body>
  <header class="topbar no-print">
    <div class="topbar-inner">
      <a class="brand" href="/"><span class="logo"></span>학생 관계 마인드맵</a>
      <span class="badge blue">1인 1역</span>
      <span class="spacer"></span>
      <nav class="page-nav" aria-label="선생님 페이지 이동">
        <a class="btn small" data-nav="dashboard" id="back-link" href="#">🗺️ 관계도</a>
        <a class="btn small orange" data-nav="seats" href="#">🪑 자리 배정</a>
        <a class="btn small green active" data-nav="roles" href="#" aria-current="page">🎒 1인 1역</a>
        <a class="btn small" data-nav="print" target="_blank" href="#">🖨️ QR 인쇄</a>
        <a class="btn small" data-nav="report" href="#">📑 보고서</a>
        <a class="btn small" data-nav="groups" href="#">👥 모둠·짝</a>
        <a class="btn small" data-nav="followups" href="#">📝 상담·후속 확인</a>
      </nav>
    </div>
  </header>
  <main class="container" id="app">
    <div class="card" id="loading">불러오는 중…</div>
  </main>
  <script type="module" src="/js/roles.js"></script>
</body>
</html>
`;

export const report = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>종합 보고서 · 학생 관계 마인드맵</title>
  <link rel="preload" href="/fonts/GangwonEduAll-Bold.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/css/style.css">
</head>
<body class="report">
  <header class="topbar no-print">
    <div class="topbar-inner">
      <a class="brand" href="/"><span class="logo"></span>학생 관계 마인드맵</a>
      <span class="badge blue">종합 보고서</span>
      <nav class="page-nav" aria-label="선생님 페이지 이동">
        <a class="btn small" data-nav="dashboard" id="back-link" href="#">🗺️ 관계도</a>
        <a class="btn small orange" data-nav="seats" href="#">🪑 자리 배정</a>
        <a class="btn small green" data-nav="roles" href="#">🎒 1인 1역</a>
        <a class="btn small" data-nav="print" target="_blank" href="#">🖨️ QR 인쇄</a>
        <a class="btn small active" data-nav="report" href="#" aria-current="page">📑 보고서</a>
        <a class="btn small" data-nav="studentReport" href="#">👤 학생 보고서</a>
        <a class="btn small" data-nav="groups" href="#">👥 모둠·짝</a>
        <a class="btn small" data-nav="followups" href="#">📝 상담·후속 확인</a>
      </nav>
      <span class="spacer"></span>
      <button type="button" class="btn primary" id="print-btn">🖨️ 인쇄 / PDF</button>
      <button type="button" class="btn" id="dl-hwpx" title="한글 2014 이상에서 열려요">📄 한글 파일</button>
      <button type="button" class="btn" id="dl-docx" title="워드·한글 모두 열려요">📄 워드 파일</button>
    </div>
  </header>
  <main class="container" id="app">
    <div class="card" id="loading">불러오는 중…</div>
  </main>
  <script type="module" src="/js/report.js"></script>
</body>
</html>
`;

export const studentReport = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>학생별 상담 보고서 · 학생 관계 마인드맵</title>
  <link rel="preload" href="/fonts/GangwonEduAll-Bold.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/css/style.css">
</head>
<body class="report student-report">
  <header class="topbar no-print">
    <div class="topbar-inner">
      <a class="brand" href="/"><span class="logo"></span>학생 관계 마인드맵</a>
      <span class="badge blue">학생별 상담 보고서</span>
      <nav class="page-nav" aria-label="선생님 페이지 이동">
        <a class="btn small" data-nav="dashboard" id="back-link" href="#">🗺️ 관계도</a>
        <a class="btn small active" data-nav="studentReport" href="#" aria-current="page">👤 학생 보고서</a>
        <a class="btn small" data-nav="followups" href="#">📝 상담·후속 확인</a>
        <a class="btn small" data-nav="report" href="#">📑 학급 보고서</a>
        <a class="btn small orange" data-nav="seats" href="#">🪑 자리 배정</a>
        <a class="btn small green" data-nav="roles" href="#">🎒 1인 1역</a>
      </nav>
      <span class="spacer"></span>
      <button type="button" class="btn primary" id="print-btn">🖨️ 인쇄 / PDF</button>
      <button type="button" class="btn" id="dl-hwpx" title="한글 2014 이상에서 열려요">📄 한글 파일</button>
      <button type="button" class="btn" id="dl-docx" title="워드·한글 모두 열려요">📄 워드 파일</button>
    </div>
  </header>
  <main class="container" id="app">
    <div class="card" id="loading">불러오는 중…</div>
  </main>
  <script type="module" src="/js/student-report.js"></script>
</body>
</html>
`;

function teacherToolPage(title, script) {
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} · 학생 관계 마인드맵</title>
  <link rel="preload" href="/fonts/GangwonEduAll-Bold.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/css/style.css">
  <link rel="stylesheet" href="/css/${script}.css">
</head>
<body class="teacher ${script}-page">
  <header class="topbar no-print">
    <div class="topbar-inner">
      <a class="brand" href="/"><span class="logo"></span>학생 관계 마인드맵</a>
      <span class="badge blue">${title}</span>
      <span class="spacer"></span>
      <nav class="page-nav" aria-label="선생님 페이지 이동">
        <a class="btn small" data-nav="dashboard" href="#">🗺️ 관계도</a>
        <a class="btn small" data-nav="groups" href="#" ${script === 'groups' ? 'aria-current="page"' : ''}>👥 모둠·짝</a>
        <a class="btn small" data-nav="followups" href="#" ${script === 'followups' ? 'aria-current="page"' : ''}>📝 상담·후속 확인</a>
        <a class="btn small orange" data-nav="seats" href="#">🪑 자리 배정</a>
        <a class="btn small green" data-nav="roles" href="#">🎒 1인 1역</a>
        <a class="btn small" data-nav="report" href="#">📑 보고서</a>
        <a class="btn small" data-nav="studentReport" href="#">👤 학생 보고서</a>
      </nav>
    </div>
  </header>
  <main class="container" id="app"><div class="card" id="loading">불러오는 중…</div></main>
  <script type="module" src="/js/${script}.js"></script>
</body>
</html>`;
}
export const groups = teacherToolPage('모둠·짝 편성', 'groups');
export const followups = teacherToolPage('상담·후속 확인', 'followups');

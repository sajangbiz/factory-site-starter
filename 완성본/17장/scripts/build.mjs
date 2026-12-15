// 홈페이지 만들기: content/site.json의 글로 dist/ 폴더에 페이지를 만든다.
// 설치할 것 없음 (Node.js만 있으면 된다). 실행: npm run build
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 과장·보장 표현 (11장). 확인할 수 없는 말은 신뢰를 깎는다 */
export const BANNED = ['최고', '1위', '100%', '보장', '완벽', '무조건'];

export function loadSite(file = join(root, 'content', 'site.json')) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** 내용 파일의 글자가 HTML로 해석되지 않게 바꾼다 */
export function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** 과장 표현과 고객사 실명을 찾는다. 빈 배열이면 통과 */
export function checkContent(site) {
  const { clientNames = [], _안내, ...rest } = site;
  const text = JSON.stringify(rest);
  return [
    ...BANNED.filter((w) => text.includes(w)).map((w) => `과장·보장 표현이 있습니다: "${w}" (확인할 수 없는 말은 빼거나 실제로 하는 일로 바꾸세요)`),
    ...clientNames.filter((n) => n && text.includes(n)).map((n) => `고객사 이름이 있습니다: "${n}" (업종으로만 쓰세요)`),
    ...(site.equipment ?? []).filter((e) => e.photo && !(/^\/photos\/[^/]+$/.test(e.photo.file ?? '') && existsSync(join(root, 'public', e.photo.file)))).map((e) => `"${e.name}" 사진 파일을 찾을 수 없습니다: ${e.photo.file ?? '(비어 있음)'} (public/photos 폴더에 넣고 /photos/파일이름 으로 적으세요. 다른 사이트의 사진 주소는 쓰지 않습니다)`),
    ...(site.news ?? []).filter((n) => !/^\d{4}-\d{2}-\d{2}$/.test(n.date ?? '') || Number.isNaN(Date.parse(n.date))).map((n) => `소식 날짜가 날짜 모양이 아닙니다: "${n.date ?? '(비어 있음)'}" (2026-12-08처럼 적으세요)`),
    ...(site.news ?? []).filter((n) => !String(n.title ?? '').trim()).map((n) => `${n.date ?? ''} 소식에 제목이 없습니다`),
    ...(site.facility ?? []).filter((f) => /가공량|생산/.test(f.label) && !f.note).map((f) => `"${f.label}"에 기준이 없습니다 (부품마다 달라서 기준이 없으면 약속처럼 읽힙니다. note에 "○○ 부품, 주간 1교대 기준"처럼 적으세요)`),
  ];
}

/** 전화번호로 시작하면 휴대폰에서 눌러 바로 걸 수 있게 한다. 이메일은 스팸 수집 때문에 링크로 걸지 않는다 */
export function contactValue(value) {
  const v = String(value ?? '');
  const phone = v.match(/^\+?\d[\d -]{6,}\d/);
  if (!phone) return esc(v);
  return `<a href="tel:${phone[0].replace(/[^\d+]/g, '')}">${esc(phone[0])}</a>${esc(v.slice(phone[0].length))}`;
}

/**
 * 맨 아래 회사 정보: 상호, 대표, 사업자등록번호, 주소, 연락처. 손님이 "실제로 있는 회사인가"를 여기서 본다.
 * 값이 없는 줄은 빠진다(주소가 없으면 지역만).
 */
export function footer(site) {
  const c = site.company;
  const line = (...xs) => xs.filter(Boolean).join(' · ');
  const rows = [
    `<b>${esc(c.name)}</b>`,
    line(c.ceo && `대표 ${esc(c.ceo)}`, c.bizNumber && `사업자등록번호 ${esc(c.bizNumber)}`),
    esc(c.address || c.region),
    line(...(site.contact?.methods ?? []).map((m) => `${esc(m.label)} ${contactValue(m.value)}`)),
    line(c.since && `${esc(c.since)}년부터`, site.privacy && '<a href="/privacy/">개인정보처리방침</a>'),
  ].filter(Boolean);
  return `<footer class="wrap foot">${rows.map((r) => `<p>${r}</p>`).join('')}</footer>`;
}

const PAGES = [
  { path: '/', file: 'index.html', menu: '홈' },
  { path: '/about/', file: 'about/index.html', menu: '회사 소개' },
  { path: '/trust/', file: 'trust/index.html', menu: '설비·검사' },
  { path: '/info/', file: 'info/index.html', menu: '정보', when: (site) => infoOn(site) }, // 16장: site.json에 info가 있을 때만
  { path: '/contact/', file: 'contact/index.html', menu: '문의' },
  { path: '/privacy/', file: 'privacy/index.html' }, // 메뉴에는 없고 문의 양식과 맨 아래 줄에서 연결한다
];

/**
 * 문의 양식 설정 검사 (12장). 프로젝트 주소와 공개 키만 받는다.
 * 비밀 키(sb_secret_, service_role)는 홈페이지에 넣으면 누구나 문의를 읽고 지울 수 있으므로 만들기를 멈춘다.
 */
export function inquiryConfig(site) {
  const q = site.inquiry;
  if (!q?.supabaseUrl && !q?.publishableKey) return null;
  const url = String(q.supabaseUrl ?? '').replace(/\/+$/, '');
  const key = String(q.publishableKey ?? '');
  if (/^sb_secret_/.test(key) || /service_role/.test(key) || key.split('.').length === 3)
    throw new Error('inquiry.publishableKey에 비밀 키가 들어 있습니다. 바로 지우고, Supabase에서 그 비밀 키를 새로 바꾸세요(12장). 공개 키는 sb_publishable_로 시작합니다.');
  if (!/^sb_publishable_[A-Za-z0-9_-]{10,}$/.test(key)) throw new Error('inquiry.publishableKey가 공개 키가 아닙니다. sb_publishable_로 시작하는 값을 넣으세요.');
  if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url)) throw new Error(`inquiry.supabaseUrl이 Supabase 프로젝트 주소가 아닙니다: ${url} (예: https://abcdefghijklmnopqrst.supabase.co)`);
  return { url, key, drawings: drawingsConfig(q.drawings), itemHint: String(q.itemHint ?? '').trim() };
}

/** 도면 받기 설정 (14장). 비우면 12장처럼 "도면은 메일로" 안내만 나온다. supabase/drawings.sql과 숫자가 같아야 한다 */
export const DRAWING_LIMITS = { maxFiles: 3, maxMB: 10 };
function drawingsConfig(d) {
  if (!d) return null;
  const types = [].concat(d.types ?? []).map((t) => String(t).toLowerCase().replace(/^\./, ''));
  if (!(d.maxFiles >= 1 && d.maxFiles <= DRAWING_LIMITS.maxFiles)) throw new Error(`inquiry.drawings.maxFiles는 1~${DRAWING_LIMITS.maxFiles}입니다`);
  if (!(d.maxMB > 0 && d.maxMB <= DRAWING_LIMITS.maxMB)) throw new Error(`inquiry.drawings.maxMB는 ${DRAWING_LIMITS.maxMB} 이하입니다(바꾸려면 drawings.sql도 같이)`);
  if (!types.length || types.some((t) => !/^[a-z0-9]{2,5}$/.test(t))) throw new Error('inquiry.drawings.types에 파일 형식(pdf, dwg …)을 넣으세요');
  if (types.includes('zip')) throw new Error('압축 파일(zip)은 안을 볼 수 없어 받지 않습니다(14장). 메일로 받으세요');
  return { maxFiles: d.maxFiles, maxMB: d.maxMB, keepDays: d.keepDays ?? 30, types };
}

/**
 * 방문 통계 스크립트(17장). 5장에서 내 주소를 Cloudflare에 연결했으면 Cloudflare가 알아서 넣으므로 여기서는 넣지 않는다.
 * workers.dev 주소만 쓰면 자동으로 안 들어간다 → site.json에 analyticsToken(Web Analytics의 JS Snippet 속 token)을 넣으면 모든 페이지에 붙인다.
 * 토큰은 비밀이 아니다(누구나 페이지 소스에서 본다). 모양만 검사한다.
 */
const ANALYTICS_TOKEN = /^[0-9a-f]{32}$/;
const analyticsTag = (site) => {
  if (site.analyticsToken === undefined || site.analyticsToken === '') return '';
  if (site.analytics !== 'cloudflare') throw new Error('analyticsToken을 쓰려면 analytics도 "cloudflare"로 넣습니다(17장)');
  if (!ANALYTICS_TOKEN.test(String(site.analyticsToken))) throw new Error('analyticsToken에는 Web Analytics JS Snippet의 token 값(영문·숫자 32자)만 넣습니다(17장)');
  return `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${site.analyticsToken}"}'></script>\n`;
};

function layout(site, page, { title, description, body }) {
  const c = site.company;
  const verify =
    page.path === '/'
      ? [
          site.seo?.naverVerification && `<meta name="naver-site-verification" content="${esc(site.seo.naverVerification)}">`,
          site.seo?.googleVerification && `<meta name="google-site-verification" content="${esc(site.seo.googleVerification)}">`,
        ].filter(Boolean)
      : [];
  const nav = PAGES.filter((p) => p.menu && (!p.when || p.when(site))).map((p) => `<a href="${p.path}"${p.path === page.path ? ' aria-current="page"' : ''}>${p.menu}</a>`).join('');
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(site.url)}${page.path}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(site.url)}${page.path}">
<meta property="og:type" content="website">
${verify.join('\n')}
<link rel="stylesheet" href="/styles.css">
</head>
<body>
<a class="skip" href="#main">본문으로 건너뛰기</a>
${site.notice ? `<p class="notice">${esc(site.notice)}</p>` : ''}
<header class="top"><div class="wrap"><a class="brand" href="/">${esc(c.name)}</a><nav>${nav}</nav></div></header>
<main id="main" class="wrap">
${body}
</main>
${footer(site)}
${analyticsTag(site)}</body>
</html>
`;
}

/** 유튜브 영상 한 편. 영상 주소의 v= 뒤 11글자만 받는다. 개인정보를 덜 남기는 youtube-nocookie 주소를 쓴다(보안 정책 _headers에 이미 허용) */
const videoSection = (v) => {
  if (!v?.youtubeId) return '';
  if (!/^[A-Za-z0-9_-]{11}$/.test(v.youtubeId)) throw new Error(`video.youtubeId가 유튜브 영상 번호(11글자)가 아닙니다: ${v.youtubeId}`);
  return `<section><h2>작업 영상</h2><div class="video"><iframe src="https://www.youtube-nocookie.com/embed/${v.youtubeId}" title="${esc(v.title)}" loading="lazy" allow="encrypted-media; picture-in-picture" allowfullscreen></iframe></div>${v.credit ? `<p class="note">${esc(v.credit)}</p>` : ''}</section>`;
};

/** 문의 양식 (12장). 필수: 이름·품목·연락처(전화 또는 이메일)·동의. 도면은 14장 설정(inquiry.drawings)이 있으면 받고, 없으면 메일로 안내한다 */
const inquiryForm = (site, q) => {
  const p = site.privacy ?? {};
  const field = (name, label, attrs = '', hint = '') =>
    `<div class="field"><label for="f-${name}">${label}</label>${hint ? `<small id="h-${name}">${hint}</small>` : ''}<input id="f-${name}" name="${name}" ${attrs}${hint ? ` aria-describedby="h-${name}"` : ''}></div>`;
  return `<section><h2>온라인 견적 문의</h2>
<form id="inquiry" class="inquiry" data-url="${esc(q.url)}" data-key="${esc(q.key)}"${q.drawings ? ` data-drawings-max="${q.drawings.maxFiles}" data-drawings-mb="${q.drawings.maxMB}" data-drawings-types="${esc(q.drawings.types.join(','))}"` : ''} novalidate>
<p class="note"><b class="req">*</b> 표시는 꼭 적어 주세요. 전화와 이메일은 둘 중 하나만 적어도 됩니다.</p>
${field('name', '이름 <b class="req">*</b>', 'autocomplete="name" maxlength="50" required')}
${field('company', '회사명', 'autocomplete="organization" maxlength="100"')}
${field('phone', '전화', 'type="tel" autocomplete="tel" inputmode="tel" maxlength="20"')}
${field('email', '이메일', 'type="email" autocomplete="email" maxlength="254"')}
${field('item', '품목 <b class="req">*</b>', 'maxlength="100" required', esc(q.itemHint || '예: 부품 이름, 도면 번호'))}
${field('quantity', '수량', 'maxlength="50"', '예: 시제품 2개, 월 500개')}
${field('due', '희망 납기', 'maxlength="50"', '예: 3월 말')}
<div class="field"><label for="f-memo">내용</label><textarea id="f-memo" name="memo" rows="5" maxlength="1000"></textarea></div>
<div class="hp" aria-hidden="true"><label for="f-website">이 칸은 비워 두세요</label><input id="f-website" name="website" tabindex="-1" autocomplete="off"></div>
${q.drawings ? drawingField(q.drawings) : '<p class="note">도면은 이 양식으로 받지 않습니다. 접수 뒤 나오는 <b>접수 번호</b>를 메일 제목에 적어 위 이메일로 보내 주세요.</p>'}
<div class="consent"><p>개인정보 수집·이용 안내: 이름, 연락처(전화·이메일), 회사명과 문의 내용을 견적 회신에만 쓰고 <b>${esc(p.retention ?? '1년')}</b> 보관한 뒤 지웁니다.${q.drawings ? ` 올린 도면 파일은 ${q.drawings.keepDays}일 뒤 지웁니다.` : ''} 동의하지 않으셔도 위 전화·이메일로 문의하실 수 있습니다. <a href="/privacy/">개인정보처리방침</a></p>
<label class="check"><input type="checkbox" name="consent" required> 위 내용에 동의합니다 <b class="req">*</b></label></div>
<button type="submit">문의 보내기</button>
<p class="status" role="status" aria-live="polite"></p>
</form>
<noscript><p class="note">이 양식은 자바스크립트가 켜져 있어야 보낼 수 있습니다. 위 전화·이메일로 문의해 주세요.</p></noscript>
<script src="/inquiry.js" defer></script></section>`;
};

/** 도면 칸 (14장). 파일 3개까지, 하나에 10MB. 크면 메일로. "업로드 없이 메일로" 칸을 켜면 파일 칸은 쓰지 않는다 */
const drawingField = (d) => `<div class="field"><label for="f-drawings">도면</label><small id="h-drawings">파일 ${d.maxFiles}개까지, 하나에 ${d.maxMB}MB까지 (${esc(d.types.join(', ').toUpperCase())}). 도면은 견적에만 쓰고 ${d.keepDays}일 뒤 자동으로 지웁니다.</small><input id="f-drawings" name="drawings" type="file"${d.maxFiles > 1 ? ' multiple' : ''} accept="${esc(d.types.map((t) => `.${t}`).join(','))}" aria-describedby="h-drawings"></div>
<label class="check"><input type="checkbox" name="drawing_by_mail"> 업로드 없이 메일로 보낼게요</label>
<p class="note">${d.maxMB}MB가 넘는 파일이나 ${d.maxFiles}개를 넘는 도면은 접수 뒤 나오는 <b>접수 번호</b>를 메일 제목에 적어 위 이메일로 보내 주세요. 모두 메일로 보내실 때는 위 칸을 켜 주세요.</p>`;

/**
 * 소재 가격·환율 상자 (15장). site.json에 market이 있고 문의 양식(inquiry)이 켜져 있을 때만.
 * 값은 public/market.js가 Supabase에서 읽어 채운다. 읽지 못하면 상자는 숨은 채로 남는다.
 * note = 우리 회사 견적 원칙 한 문장. 이 문장이 있어야 숫자가 손님의 결정으로 이어진다.
 */
const marketBox = (site, q, title = '견적 전에 참고하세요', { summary = false } = {}) => {
  const m = site.market;
  if (!m || !q) return '';
  if (!String(m.note ?? '').trim()) throw new Error('market.note에 견적 원칙 한 문장을 넣으세요(15장). 예: 견적은 발행일 기준 14일 유효합니다.');
  return `<section id="market" class="market" data-url="${esc(q.url)}" data-key="${esc(q.key)}" hidden><h2>${esc(title)}</h2>
${summary ? '<p class="market-summary" hidden></p>\n' : ''}<ul class="market-list"></ul>
<p class="market-late" hidden>갱신이 늦어지고 있습니다. 기준일을 확인해 주세요.</p>
<p class="note market-source"></p>
<p class="market-note"><strong>견적 안내</strong> ${esc(m.note)}</p>
<script type="module" src="/market.js"></script></section>`;
};

/** 처리방침 변경 이력(13·14장). 바꿀 때마다 이전 방침의 적용 기간과 그때와 달라진 점을 한 줄씩 남긴다(처리방침 작성지침 24번) */
const history = (p) => {
  const h = [].concat(p.history ?? []).filter((x) => String(x?.period ?? '').trim());
  return h.length ? `\n<p>이전 방침</p><ul>${h.map((x) => `<li>${esc(x.period)}: ${esc(x.change)}</li>`).join('')}</ul>` : '';
};

/** 국외 이전(12장). 해외 회사 서비스(Supabase)를 쓰면 근거와 법 제28조의8 제2항의 다섯 항목을 적는다(시행령 제31조 제1항 제2호) */
const overseas = (p) => {
  const o = [].concat(p.overseas ?? []).filter((x) => String(x ?? '').trim());
  return o.length ? `\n<h3>개인정보의 국외 이전</h3><ul>${o.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
};

/** 개인정보처리방침 (12장). 빈칸은 site.json의 privacy에서 채운다. 작성용 예시이므로 우리 회사 사정에 맞게 확인한다 */
const privacyBody = (site) => {
  const c = site.company;
  const p = site.privacy;
  const d = site.inquiry?.drawings; // 14장: 도면을 받으면 항목과 보관 기간을 더한다
  return `<h1>개인정보처리방침</h1>
<p>${esc(c.name)}(이하 "회사")는 홈페이지 견적 문의로 받은 개인정보를 아래와 같이 처리합니다.</p>
<h2>1. 처리 목적</h2><p>견적 문의에 회신하고 상담하는 데에만 씁니다. 광고나 홍보에는 쓰지 않습니다.</p>
<h2>2. 처리 항목</h2><p>필수: 이름, 연락처(전화 또는 이메일), 품목. 선택: 회사명, 수량, 희망 납기, 문의 내용${d ? ', 도면 파일' : ''}.</p><p>홈페이지에서 문의를 보낼 때 접속 기록이 자동으로 남습니다.</p>
<h2>3. 보유 기간과 파기</h2><p>접수일로부터 ${esc(p.retention)} 보관한 뒤 지웁니다. 전자 파일은 되살릴 수 없는 방법으로 지웁니다.${d ? ` 도면 파일은 견적에만 쓰고, 올린 날로부터 ${esc(d.keepDays ?? 30)}일 뒤 자동으로 지웁니다.` : ''}</p>
<h2>4. 제3자 제공</h2><p>다른 회사나 사람에게 제공하지 않습니다. 법에 따라 요구받는 경우는 예외입니다.</p>
<h2>5. 처리 위탁</h2>${[].concat(p.processor ?? []).map((x) => `<p>${esc(x)}</p>`).join('')}${overseas(p)}
<h2>6. 정보주체의 권리</h2><p>문의하신 분은 언제든지 자기 개인정보를 보거나 고치거나 지우도록 요청할 수 있습니다. 아래 연락처로 요청하시면 지체 없이 처리합니다.</p>
<h2>7. 안전하게 지키는 방법</h2><p>문의 내용은 공개되지 않는 저장소에 두고, 관리 화면은 사장(관리자)만 로그인해 봅니다.</p>
<h2>8. 개인정보 보호책임자</h2><p>${esc(p.manager)} · ${esc(p.contact)}</p>
<h2>9. 권익침해 구제방법</h2><p>개인정보 침해로 상담이나 피해 구제가 필요하면 아래 기관에 신청할 수 있습니다.</p>
<ul><li>개인정보 분쟁조정위원회: (국번없이) 1833-6972 (www.kopico.go.kr)</li><li>개인정보침해 신고센터: (국번없이) 118 (privacy.kisa.or.kr)</li><li>경찰청: (국번없이) 182 (ecrm.police.go.kr)</li></ul>
<h2>10. 시행일과 변경 이력</h2><p>이 방침은 ${esc(p.effective)}부터 시행합니다.</p>${history(p)}`;
};

const list = (items, fn) => (items ?? []).map(fn).join('');
/** 항목이 하나도 없으면 그 칸(제목 포함)을 통째로 숨긴다. 모르는 내용은 지어내지 말고 비워 두면 된다 */
/** 작업 사례 카드(8장): 업종·부품, 그 아래 소재·공정·수량 꼬리표, 맨 아래 한 줄 설명 */
const caseCard = (k) => {
  const tags = [k.material, k.process, k.quantity].filter(Boolean);
  return `<li><h3>${esc(k.industry)} · ${esc(k.part)}</h3>${tags.length ? `<p class="tags">${tags.map((t) => `<span>${esc(t)}</span>`).join('')}</p>` : ''}${k.work ? `<p>${esc(k.work)}</p>` : ''}</li>`;
};
/** 설비·검사 페이지(11장): 설비 이름에 "측정"이나 "검사"가 들어가면 측정 장비 표로, 나머지는 보유 설비 표로 나눈다 */
const isGauge = (e) => /측정|검사/.test(e.name);
const machines = (site) => (site.equipment ?? []).filter((e) => !isGauge(e));
const gauges = (site) => (site.equipment ?? []).filter(isGauge);
const equipTable = (x) => `<table><thead><tr><th>설비</th><th>대수</th></tr></thead><tbody>${x}</tbody></table>`;
const equipRow = (e) => `<tr><td>${esc(e.name)}</td><td>${esc(e.count)}대</td></tr>`;
/** 설비 사진(11장): 설비에 photo가 있으면 표 위에 사진을 놓는다. 사진 설명은 설비 이름. 우리 공장에서 찍은 사진만 붙인다(무료 사진을 우리 설비처럼 쓰지 않는다) */
const equipPhotos = (items) => {
  const withPhoto = items.filter((e) => e.photo?.file);
  return withPhoto.length ? `<div class="photos equip">${list(withPhoto, (e) => `<figure><img src="${esc(e.photo.file)}" alt="${esc(e.photo.alt ?? e.name)}" loading="lazy"><figcaption>${esc(e.name)}${e.photo.credit ? ` <small>${esc(e.photo.credit)}</small>` : ''}</figcaption></figure>`)}</div>` : '';
};
const equipSection = (title, items) => sec(title, items, (x) => `${equipPhotos(items)}${equipTable(x)}`, equipRow);
const sec = (title, items, wrap, fn) => ((items ?? []).length ? `<section><h2>${title}</h2>${wrap(list(items, fn))}</section>` : '');

/**
 * 첫 화면 큰 상자 (9장 고친 뒤 모양). 사진 목록(10장)의 맨 앞 사진이 배경이 된다 — 우리 공장 사진을 맨 앞에 둔다.
 * 사진이 없으면 진한 파란 바탕에 흰 제목. 사진 출처가 있으면 오른쪽 아래에 작게 붙인다.
 * 사진은 CSS 배경이 아니라 <img>로 넣는다(보안 정책 style-src 'self'에서 인라인 스타일이 막히므로).
 */
const heroSection = (site, q = null) => {
  const c = site.company;
  // 16장: 시장 정보 페이지가 켜져 있으면 첫 화면 아래쪽에 오늘 소재값·환율 한 줄(읽지 못하면 숨은 채)
  const strip = q && site.market && infoOn(site)
    ? `<a id="market-strip" class="market-strip" href="/info/" data-url="${esc(q.url)}" data-key="${esc(q.key)}" hidden><b>오늘 시장</b> <span class="strip-values"></span> <span class="strip-go" aria-hidden="true">→</span></a><script type="module" src="/market.js"></script>`
    : '';
  const photo = (site.photos ?? [])[0];
  return `<section class="hero${photo ? ' has-photo' : ''}">
${photo ? `<img class="hero-bg" src="${esc(photo.file)}" alt="" fetchpriority="high">` : ''}<div class="hero-text">
<h1>${esc(c.tagline)}</h1>
<span class="hero-bar" aria-hidden="true"></span>
${c.region || c.since ? `<p class="meta">${[c.region, c.since && `${esc(c.since)}년부터`].filter(Boolean).map(esc).join(' · ')}</p>` : ''}
<p>${esc(c.intro)}</p>
<a class="cta" href="/contact/">견적 문의하기 <span aria-hidden="true">→</span></a>${site.contact?.reply ? `<p class="reply">${esc(site.contact.reply)}</p>` : ''}
<p class="more"><a href="/about/">작업 사례 보기</a><a href="/trust/">설비·검사 보기</a></p>${strip}
</div>${photo?.credit ? `<small class="hero-credit">${esc(photo.credit)}</small>` : ''}
</section>`;
};

/**
 * 시장 정보 페이지(16장). site.json에 info가 있고, 보여 줄 것(문의 양식의 Supabase 값 또는 공장 소식)이 있을 때 켜진다.
 * 사장님이 손대지 않아도 평일마다 바뀌는 것만 싣는다: 소재값 4가지(12달 그래프, 상자 위 요약 한 줄)·환율 3가지.
 * 업계 신문 기사는 싣지 않는다(2026-12-09): 회원 전용 기사·자동 수집 금지 약관을 신문마다 따져야 한다.
 * 켜지면 15장 문의 페이지의 소재값·환율 상자는 이 페이지로 옮겨진다.
 */
const infoOn = (site) => Boolean(site.info) && (Boolean(inquiryConfig(site)) || (site.news ?? []).length > 0);

/**
 * 공장 소식(16장, 선택): 사장님이 쓰는 짧은 글. 비워 두면 칸이 보이지 않는다. 날짜가 최근일수록 "지금도 돌아가는 공장"으로 읽힌다.
 * 새것이 위로 오게 날짜로 줄 세운다. 날짜는 2026-12-08 모양, 화면에는 "2026년 12월 8일"
 */
const newsSorted = (site) => [...(site.news ?? [])].sort((a, b) => b.date.localeCompare(a.date));
const dateText = (d) => { const [y, m, day] = d.split('-').map(Number); return `${y}년 ${m}월 ${day}일`; };
const newsItem = (n) => `<li><time datetime="${esc(n.date)}">${dateText(n.date)}</time><h3>${esc(n.title)}</h3>${n.text ? `<p>${esc(n.text)}</p>` : ''}</li>`;

function pages(site) {
  const c = site.company;
  const q = inquiryConfig(site);
  if (q && !site.privacy) throw new Error('문의 양식을 켜려면 site.json의 privacy(개인정보처리방침 빈칸)를 먼저 채우세요(12장).');
  return {
    '/': {
      title: `${c.name} | ${c.tagline}`,
      description: site.seo.description,
      body: `${heroSection(site, q)}
${sec('할 수 있는 일', site.highlights, (x) => `<ul class="cards">${x}<li class="ask"><a class="go" href="/contact/"><span><b class="card-title">견적 문의</b><span class="card-text">도면과 수량을 보내 주세요.</span></span><span class="arrow" aria-hidden="true">›</span></a></li></ul>`, (h) => `<li><h3>${esc(h.title)}</h3><p>${esc(h.text)}</p></li>`)}
${infoOn(site) ? sec('공장 소식', newsSorted(site).slice(0, 3), (x) => `<ol class="news">${x}</ol>`, newsItem) : ''}
${infoOn(site) ? `<p class="more-link info-link"><a href="/info/">소재값·환율 흐름 보기 <span aria-hidden="true">→</span></a></p>` : ''}
${sec('일하는 순서', site.process, (x) => `<ol class="steps">${x}</ol>`, (p) => `<li><h3>${esc(p.title)}</h3><p>${esc(p.text)}</p></li>`)}
${sec('가공 범위', site.capabilities, (x) => `<dl class="facts">${x}</dl>`, (x) => `<div><dt>${esc(x.label)}</dt><dd>${esc(x.value)}</dd></div>`)}`,
    },
    '/about/': {
      title: `회사 소개 | ${c.name}`,
      description: `${c.name}의 가공 범위와 업종별 작업 사례를 소개합니다.`,
      body: `<h1>회사 소개</h1>
<p>${esc(c.intro)}</p>
${sec('가공 범위', site.capabilities, (x) => `<dl class="facts">${x}</dl>`, (x) => `<div><dt>${esc(x.label)}</dt><dd>${esc(x.value)}</dd></div>`)}
${sec('작업 사례', site.cases, (x) => `<p class="note">고객사 이름 대신 업종으로 소개합니다.</p><ul class="cards cases">${x}</ul>`, caseCard)}
${sec('작업 사진', site.photos, (x) => `<div class="photos">${x}</div>`, (p) => `<figure><img src="${esc(p.file)}" alt="${esc(p.alt)}" loading="lazy"><figcaption>${esc(p.caption)}${p.credit ? ` <small>${esc(p.credit)}</small>` : ''}</figcaption></figure>`)}
${videoSection(site.video)}`,
    },
    '/trust/': {
      title: `설비·검사 | ${c.name}`,
      description: `${c.name}의 공장 규모, 보유 설비, 측정 장비, 출하 전 검사 방식을 소개합니다.`,
      body: `<h1>설비·검사</h1>
${sec('공장 개요', site.facility, (x) => `<dl class="stats">${x}</dl>`, (f) => `<div><dt>${esc(f.label)}</dt><dd>${esc(f.value)}${f.note ? `<small>${esc(f.note)}</small>` : ''}</dd></div>`)}
${equipSection('보유 설비', machines(site))}
${equipSection('측정 장비', gauges(site))}
${sec('검사 방식', site.trust?.inspection, (x) => `<ul>${x}</ul>`, (x) => `<li>${esc(x)}</li>`)}
${sec('인증', site.trust?.certifications, (x) => `<ul class="cards">${x}</ul>`, (x) => `<li><h3>${esc(x.name)}</h3><p>${esc(x.note)}</p></li>`)}`,
    },
    '/info/': infoOn(site) && {
      title: `시장 정보 | ${c.name}`,
      description: `견적 전에 참고할 소재값(철강·알루미늄·구리·냉연강판) 12달 흐름과 환율(달러·엔·위안)을 평일마다 갱신해 보여 드립니다.`,
      body: `<h1>시장 정보</h1>
<p>${esc(site.info.intro ?? '견적 전에 참고하실 수 있게 소재값·환율을 평일마다 받아 옵니다.')}</p>
${marketBox(site, q, '소재값·환율', { summary: true })}
${sec('공장 소식', newsSorted(site), (x) => `<ol class="news">${x}</ol>`, newsItem)}`,
    },
    '/contact/': {
      title: `견적 문의 | ${c.name}`,
      description: `${c.name}에 견적을 문의하는 방법입니다. 도면과 수량을 보내 주세요.`,
      body: `<h1>견적 문의</h1>
<section><h2>이것을 보내 주시면 견적이 빨라집니다</h2><ol>${list(site.contact.send, (x) => `<li>${esc(x)}</li>`)}</ol></section>
${site.contact.reply ? `<p class="reply">${esc(site.contact.reply)}</p>` : ''}
<section><h2>연락처</h2><dl class="facts">${list(site.contact.methods, (m) => `<div><dt>${esc(m.label)}</dt><dd>${contactValue(m.value)}</dd></div>`)}</dl>
${q ? '' : `<p class="note">${esc(site.contact.formNote)}</p>`}</section>
${infoOn(site) ? '' : marketBox(site, q) /* 16장 시장 정보 페이지가 켜지면 상자는 그 페이지로 옮겨진다 */}
${q ? inquiryForm(site, q) : ''}`,
    },
    '/privacy/': site.privacy && {
      title: `개인정보처리방침 | ${c.name}`,
      description: `${c.name} 홈페이지 견적 문의로 받은 개인정보를 어떻게 처리하는지 안내합니다.`,
      body: privacyBody(site),
    },
  };
}

function write(out, file, text) {
  const p = join(out, file);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}

export function build({ site = loadSite(), out = join(root, 'dist') } = {}) {
  const problems = checkContent(site);
  if (problems.length) throw new Error(`내용을 고쳐 주세요:\n- ${problems.join('\n- ')}`);
  rmSync(out, { recursive: true, force: true });
  cpSync(join(root, 'public'), out, { recursive: true });
  const content = pages(site);
  const built = PAGES.filter((p) => content[p.path]);
  for (const page of built) write(out, page.file, layout(site, page, content[page.path]));
  // 문의 양식을 켜면 보안 정책(CSP)에 내 Supabase 주소를 더한다. 안 넣으면 브라우저가 전송을 막는다
  // 방문 통계 토큰(17장, workers.dev)을 넣었으면 통계를 보내는 Cloudflare 주소도 더한다
  const q = inquiryConfig(site);
  const connect = [q?.url, site.analyticsToken && 'https://cloudflareinsights.com'].filter(Boolean);
  if (connect.length) {
    const h = join(out, '_headers');
    write(out, '_headers', readFileSync(h, 'utf8').replace(/(Content-Security-Policy: [^\n]*)/, `$1; connect-src 'self' ${connect.join(' ')}`));
  }
  // 방문 통계(17장): Cloudflare 통계 스크립트 주소 하나만 허용한다. 내 주소를 연결한 사이트(5장)는 Cloudflare가 스크립트를 넣고
  // 전송도 우리 주소(/cdn-cgi/rum)로 가서 'self'로 된다. workers.dev는 analyticsToken으로 직접 넣고, 전송 주소는 위 connect-src에 더했다
  if (site.analytics !== undefined && site.analytics !== null) {
    if (site.analytics !== 'cloudflare') throw new Error(`analytics에는 "cloudflare"만 넣을 수 있습니다(17장): ${site.analytics}`);
    const h = join(out, '_headers');
    write(out, '_headers', readFileSync(h, 'utf8').replace("script-src 'self';", "script-src 'self' https://static.cloudflareinsights.com;"));
  }
  write(
    out,
    '404.html',
    layout(site, { path: '/404' }, { title: `페이지를 찾을 수 없습니다 | ${site.company.name}`, description: site.seo.description, body: '<h1>페이지를 찾을 수 없습니다</h1><p><a href="/">첫 화면으로 가기</a></p>' }),
  );
  const today = new Date().toISOString().slice(0, 10);
  write(
    out,
    'sitemap.xml',
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${built.map((p) => `  <url><loc>${site.url}${p.path}</loc><lastmod>${today}</lastmod></url>`).join('\n')}\n</urlset>\n`,
  );
  write(out, 'robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${site.url}/sitemap.xml\n`);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(`완료: ${build()}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

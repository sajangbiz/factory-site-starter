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
  { path: '/contact/', file: 'contact/index.html', menu: '문의' },
];

function layout(site, page, { title, description, body }) {
  const c = site.company;
  const verify =
    page.path === '/'
      ? [
          site.seo?.naverVerification && `<meta name="naver-site-verification" content="${esc(site.seo.naverVerification)}">`,
          site.seo?.googleVerification && `<meta name="google-site-verification" content="${esc(site.seo.googleVerification)}">`,
        ].filter(Boolean)
      : [];
  const nav = PAGES.map((p) => `<a href="${p.path}"${p.path === page.path ? ' aria-current="page"' : ''}>${p.menu}</a>`).join('');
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
</body>
</html>
`;
}

/** 유튜브 영상 한 편. 영상 주소의 v= 뒤 11글자만 받는다. 개인정보를 덜 남기는 youtube-nocookie 주소를 쓴다(보안 정책 _headers에 이미 허용) */
const videoSection = (v) => {
  if (!v?.youtubeId) return '';
  if (!/^[A-Za-z0-9_-]{11}$/.test(v.youtubeId)) throw new Error(`video.youtubeId가 유튜브 영상 번호(11글자)가 아닙니다: ${v.youtubeId}`);
  return `<section><h2>작업 영상</h2><div class="video"><iframe src="https://www.youtube-nocookie.com/embed/${v.youtubeId}" title="${esc(v.title)}" loading="lazy" allow="encrypted-media; picture-in-picture" allowfullscreen></iframe></div>${v.credit ? `<p class="note">${esc(v.credit)}</p>` : ''}</section>`;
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
const heroSection = (site) => {
  const c = site.company;
  const photo = (site.photos ?? [])[0];
  return `<section class="hero${photo ? ' has-photo' : ''}">
${photo ? `<img class="hero-bg" src="${esc(photo.file)}" alt="" fetchpriority="high">` : ''}<div class="hero-text">
<h1>${esc(c.tagline)}</h1>
<span class="hero-bar" aria-hidden="true"></span>
${c.region || c.since ? `<p class="meta">${[c.region, c.since && `${esc(c.since)}년부터`].filter(Boolean).map(esc).join(' · ')}</p>` : ''}
<p>${esc(c.intro)}</p>
<a class="cta" href="/contact/">견적 문의하기 <span aria-hidden="true">→</span></a>${site.contact?.reply ? `<p class="reply">${esc(site.contact.reply)}</p>` : ''}
<p class="more"><a href="/about/">작업 사례 보기</a><a href="/trust/">설비·검사 보기</a></p>
</div>${photo?.credit ? `<small class="hero-credit">${esc(photo.credit)}</small>` : ''}
</section>`;
};

function pages(site) {
  const c = site.company;
  return {
    '/': {
      title: `${c.name} | ${c.tagline}`,
      description: site.seo.description,
      body: `${heroSection(site)}
${sec('할 수 있는 일', site.highlights, (x) => `<ul class="cards">${x}<li class="ask"><a class="go" href="/contact/"><span><b class="card-title">견적 문의</b><span class="card-text">도면과 수량을 보내 주세요.</span></span><span class="arrow" aria-hidden="true">›</span></a></li></ul>`, (h) => `<li><h3>${esc(h.title)}</h3><p>${esc(h.text)}</p></li>`)}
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
    '/contact/': {
      title: `견적 문의 | ${c.name}`,
      description: `${c.name}에 견적을 문의하는 방법입니다. 도면과 수량을 보내 주세요.`,
      body: `<h1>견적 문의</h1>
<section><h2>이것을 보내 주시면 견적이 빨라집니다</h2><ol>${list(site.contact.send, (x) => `<li>${esc(x)}</li>`)}</ol></section>
${site.contact.reply ? `<p class="reply">${esc(site.contact.reply)}</p>` : ''}
<section><h2>연락처</h2><dl class="facts">${list(site.contact.methods, (m) => `<div><dt>${esc(m.label)}</dt><dd>${contactValue(m.value)}</dd></div>`)}</dl>
<p class="note">${esc(site.contact.formNote)}</p></section>`,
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
  for (const page of PAGES) write(out, page.file, layout(site, page, content[page.path]));
  write(
    out,
    '404.html',
    layout(site, { path: '/404' }, { title: `페이지를 찾을 수 없습니다 | ${site.company.name}`, description: site.seo.description, body: '<h1>페이지를 찾을 수 없습니다</h1><p><a href="/">첫 화면으로 가기</a></p>' }),
  );
  const today = new Date().toISOString().slice(0, 10);
  write(
    out,
    'sitemap.xml',
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${PAGES.map((p) => `  <url><loc>${site.url}${p.path}</loc><lastmod>${today}</lastmod></url>`).join('\n')}\n</urlset>\n`,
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

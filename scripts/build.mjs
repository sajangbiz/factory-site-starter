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
  { path: '/trust/', file: 'trust/index.html', menu: '품질·인증' },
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

const list = (items, fn) => (items ?? []).map(fn).join('');
/** 항목이 하나도 없으면 그 칸(제목 포함)을 통째로 숨긴다. 모르는 내용은 지어내지 말고 비워 두면 된다 */
/** 작업 사례 카드(8장): 업종·부품, 그 아래 소재·공정·수량 꼬리표, 맨 아래 한 줄 설명 */
const caseCard = (k) => {
  const tags = [k.material, k.process, k.quantity].filter(Boolean);
  return `<li><h3>${esc(k.industry)} · ${esc(k.part)}</h3>${tags.length ? `<p class="tags">${tags.map((t) => `<span>${esc(t)}</span>`).join('')}</p>` : ''}${k.work ? `<p>${esc(k.work)}</p>` : ''}</li>`;
};
const sec = (title, items, wrap, fn) => ((items ?? []).length ? `<section><h2>${title}</h2>${wrap(list(items, fn))}</section>` : '');

function pages(site) {
  const c = site.company;
  return {
    '/': {
      title: `${c.name} | ${c.tagline}`,
      description: site.seo.description,
      body: `<section class="hero">
<h1>${esc(c.tagline)}</h1>
<p>${esc(c.intro)}</p>
<a class="cta" href="/contact/">견적 문의하기</a>
</section>
${sec('할 수 있는 일', site.highlights, (x) => `<ul class="cards">${x}</ul>`, (h) => `<li><h3>${esc(h.title)}</h3><p>${esc(h.text)}</p></li>`)}
${sec('일하는 순서', site.process, (x) => `<ol class="steps">${x}</ol>`, (p) => `<li><h3>${esc(p.title)}</h3><p>${esc(p.text)}</p></li>`)}
${sec('가공 범위', site.capabilities, (x) => `<dl class="facts">${x}</dl>`, (x) => `<div><dt>${esc(x.label)}</dt><dd>${esc(x.value)}</dd></div>`)}`,
    },
    '/about/': {
      title: `회사 소개 | ${c.name}`,
      description: `${c.name}의 가공 범위, 보유 설비, 업종별 작업 사례를 소개합니다.`,
      body: `<h1>회사 소개</h1>
<p>${esc(c.intro)}</p>
${sec('가공 범위', site.capabilities, (x) => `<dl class="facts">${x}</dl>`, (x) => `<div><dt>${esc(x.label)}</dt><dd>${esc(x.value)}</dd></div>`)}
${sec('보유 설비', site.equipment, (x) => `<table><thead><tr><th>설비</th><th>대수</th></tr></thead><tbody>${x}</tbody></table>`, (e) => `<tr><td>${esc(e.name)}</td><td>${esc(e.count)}대</td></tr>`)}
${sec('작업 사례', site.cases, (x) => `<p class="note">고객사 이름 대신 업종으로 소개합니다.</p><ul class="cards cases">${x}</ul>`, caseCard)}`,
    },
    '/trust/': {
      title: `품질·인증 | ${c.name}`,
      description: `${c.name}의 품질 인증, 출하 전 검사 방식, 검사 설비를 소개합니다.`,
      body: `<h1>품질·인증</h1>
${sec('인증', site.trust?.certifications, (x) => `<ul class="cards">${x}</ul>`, (x) => `<li><h3>${esc(x.name)}</h3><p>${esc(x.note)}</p></li>`)}
${sec('검사 방식', site.trust?.inspection, (x) => `<ul>${x}</ul>`, (x) => `<li>${esc(x)}</li>`)}
<section><h2>검사 설비</h2><p>${esc((site.equipment ?? []).filter((e) => /측정|검사/.test(e.name)).map((e) => `${e.name} ${e.count}대`).join(', ') || '상담 시 안내드립니다.')}</p></section>`,
    },
    '/contact/': {
      title: `견적 문의 | ${c.name}`,
      description: `${c.name}에 견적을 문의하는 방법입니다. 도면과 수량을 보내 주세요.`,
      body: `<h1>견적 문의</h1>
<section><h2>이것을 보내 주시면 견적이 빨라집니다</h2><ol>${list(site.contact.send, (x) => `<li>${esc(x)}</li>`)}</ol></section>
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

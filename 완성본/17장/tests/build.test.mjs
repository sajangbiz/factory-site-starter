import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, checkContent, contactValue, esc, loadSite } from '../scripts/build.mjs';

const site = loadSite();
const out = mkdtempSync(join(tmpdir(), 'site-'));
build({ site, out });
const read = (p) => readFileSync(join(out, p), 'utf8');
const PAGES = ['index.html', 'about/index.html', 'trust/index.html', 'contact/index.html'];

test('만드는 파일: 페이지 4개, 404, 사이트맵, robots, 보안 헤더, 스타일', () => {
  for (const p of [...PAGES, '404.html', 'sitemap.xml', 'robots.txt', '_headers', 'styles.css']) assert.ok(existsSync(join(out, p)), p);
});

test('페이지마다 한국어, 휴대폰 화면, 제목, 설명, 대표 주소가 있다 (검색 등록 6장)', () => {
  for (const p of PAGES) {
    const h = read(p);
    assert.match(h, /<html lang="ko">/, p);
    assert.match(h, /<meta name="viewport" content="width=device-width, initial-scale=1">/, p);
    assert.match(h, new RegExp(`<title>[^<]*${site.company.name}[^<]*</title>`), p);
    assert.match(h, /<meta name="description" content="[^"]{20,}">/, p);
    assert.match(h, new RegExp(`<link rel="canonical" href="${site.url}/`), p);
  }
});

test('모든 페이지에 같은 메뉴가 있다', () => {
  for (const p of PAGES) for (const href of ['href="/"', 'href="/about/"', 'href="/trust/"', 'href="/contact/"']) assert.ok(read(p).includes(href), `${p} ${href}`);
});

test('첫 화면에 구매 담당자 3분 점검표의 1번(무엇을)과 7번(문의)이 보인다', () => {
  const h = read('index.html');
  assert.ok(h.includes(esc(site.company.tagline)));
  assert.match(h, /class="cta" href="\/contact\/"/);
});

test('사이트맵에 페이지 4개가 실제 주소로 들어간다', () => {
  const x = read('sitemap.xml');
  for (const path of ['/', '/about/', '/trust/', '/contact/']) assert.ok(x.includes(`<loc>${site.url}${path}</loc>`), path);
  assert.match(read('robots.txt'), new RegExp(`Sitemap: ${site.url}/sitemap.xml`));
});

test('네이버·구글 소유 확인 값은 넣었을 때만 나온다', () => {
  // 독자가 6장에서 자기 값을 넣어도 이 시험이 깨지지 않게, 빈 값은 따로 만들어 본다
  const o1 = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, seo: { ...site.seo, naverVerification: '', googleVerification: '' } }, out: o1 });
  assert.doesNotMatch(readFileSync(join(o1, 'index.html'), 'utf8'), /site-verification/);
  const o2 = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, seo: { ...site.seo, naverVerification: 'abc123', googleVerification: 'g456' } }, out: o2 });
  const h = readFileSync(join(o2, 'index.html'), 'utf8');
  assert.match(h, /<meta name="naver-site-verification" content="abc123">/);
  assert.match(h, /<meta name="google-site-verification" content="g456">/);
  assert.doesNotMatch(readFileSync(join(o2, 'about/index.html'), 'utf8'), /naver-site-verification/);
});

test('내용 파일의 글자는 HTML로 해석되지 않는다', () => {
  assert.equal(esc('<script>"&\''), '&lt;script&gt;&quot;&amp;&#39;');
  const o3 = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, company: { ...site.company, tagline: '<img src=x onerror=alert(1)>' } }, out: o3 });
  assert.doesNotMatch(readFileSync(join(o3, 'index.html'), 'utf8'), /<img src=x/);
});

test('이메일 주소를 링크로 걸지 않는다 (스팸 수집 방지)', () => {
  for (const p of PAGES) assert.doesNotMatch(read(p), /mailto:/, p);
});

test('전화번호는 휴대폰에서 눌러 걸 수 있다', () => {
  assert.equal(contactValue('000-0000-0000 (평일 9시~18시)'), '<a href="tel:00000000000">000-0000-0000</a> (평일 9시~18시)');
  assert.equal(contactValue('contact@example-factory.com'), 'contact@example-factory.com');
  // 독자가 전화번호를 비워 두어도(4장) 실패하지 않게, 시험용 전화번호를 넣어 따로 만들어 본다
  const o = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, contact: { ...site.contact, methods: [{ label: '전화', value: '000-0000-0000 (평일 9시~18시)' }] } }, out: o });
  assert.match(readFileSync(join(o, 'contact/index.html'), 'utf8'), /href="tel:/);
});

test('키보드로 쓰는 사람을 위해 "본문으로 건너뛰기"가 있다', () => {
  for (const p of [...PAGES, '404.html']) assert.match(read(p), /<a class="skip" href="#main">[\s\S]*<main id="main"/, p);
});

test('모르는 항목은 비워 두면 그 칸이 통째로 숨는다 (지어내지 않기, 4장)', () => {
  const bare = { ...site, highlights: [], process: [], capabilities: [], facility: [], equipment: [], cases: [], trust: { certifications: [], inspection: [] } };
  const dir = mkdtempSync(join(tmpdir(), 'bare-'));
  build({ site: bare, out: dir });
  const all = ['index.html', 'about/index.html', 'trust/index.html'].map((p) => readFileSync(join(dir, p), 'utf8')).join('');
  for (const h of ['할 수 있는 일', '일하는 순서', '가공 범위', '공장 개요', '보유 설비', '측정 장비', '작업 사례', '인증', '검사 방식']) assert.ok(!all.includes(`<h2>${h}</h2>`), h);
});

test('설비·검사 페이지(11장): 보유 설비와 측정 장비를 나눠 보여 주고, 인증은 있을 때만 맨 아래에 둔다', () => {
  const t = read('trust/index.html');
  assert.match(t, /<h1>설비·검사<\/h1>/);
  const order = ['공장 개요', '보유 설비', '측정 장비', '검사 방식'].map((h) => t.indexOf(`<h2>${h}</h2>`));
  assert.ok(order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1])), String(order));
  const [machines, gauges] = t.split('<h2>측정 장비</h2>');
  for (const e of site.equipment) assert.ok((/측정|검사/.test(e.name) ? gauges : machines).includes(esc(e.name)), e.name);
  assert.ok(!read('about/index.html').includes('<h2>보유 설비</h2>'), '설비 표는 설비·검사 페이지에만');
  const withCert = { ...site, trust: { ...site.trust, certifications: [{ name: 'ISO 9001 품질경영시스템 인증', note: '인증서 사본은 상담 시 보여 드립니다' }] } };
  const dir = mkdtempSync(join(tmpdir(), 'cert-'));
  build({ site: withCert, out: dir });
  const c = readFileSync(join(dir, 'trust/index.html'), 'utf8');
  assert.ok(c.indexOf('<h2>인증</h2>') > c.indexOf('<h2>검사 방식</h2>'), '인증은 검사 방식 아래');
});

test('공장 개요·설비 사진(11장): 숫자 상자에 기준이 붙고, 사진 있는 설비만 사진이 나오며, 가공량에 기준이 없으면 멈춘다', () => {
  const t = read('trust/index.html');
  for (const f of site.facility) {
    assert.ok(t.includes(`<dt>${esc(f.label)}</dt><dd>${esc(f.value)}`), f.label);
    if (f.note) assert.ok(t.includes(esc(f.note)), f.note);
  }
  // 예제정밀은 우리 공장 장비 사진이 없어 설비 사진을 붙이지 않는다. 사진을 붙이면 표 위에 나오는지는 시험용 사본으로 본다
  assert.ok(!site.equipment.some((e) => e.photo), '예제 설비에 무료 사진을 우리 설비처럼 붙이지 않는다');
  assert.equal((t.match(/<figure>/g) ?? []).length, 0);
  const [mct, ...rest] = site.equipment;
  const withPhoto = { ...site, equipment: [{ ...mct, photo: { file: '/photos/machining.jpg' } }, ...rest] };
  const pd = mkdtempSync(join(tmpdir(), 'eq-'));
  build({ site: withPhoto, out: pd });
  const p = readFileSync(join(pd, 'trust/index.html'), 'utf8');
  assert.equal((p.match(/<figure>/g) ?? []).length, 1);
  assert.ok(p.includes(`<img src="/photos/machining.jpg" alt="${esc(mct.name)}" loading="lazy"><figcaption>${esc(mct.name)}`));
  assert.ok(p.indexOf('<figure>') < p.indexOf('<table>'), '사진은 표 위');
  for (const file of ['/photos/없는사진.jpg', 'https://example.com/a.jpg']) {
    const bad = { ...site, equipment: [{ ...mct, photo: { file } }, ...rest] };
    assert.throws(() => build({ site: bad, out: mkdtempSync(join(tmpdir(), 'bp-')) }), /사진 파일을 찾을 수 없습니다/, file);
  }
  const noBasis = { ...site, facility: [{ label: '하루 가공량', value: '약 400개' }] };
  assert.throws(() => build({ site: noBasis, out: mkdtempSync(join(tmpdir(), 'nb-')) }), /기준이 없습니다/);
});

test('첫 화면 큰 상자(9장): 사진 목록 맨 앞 사진이 배경, 출처 표시, 카드 줄 끝에 견적 문의', () => {
  // 사진이 있을 때(10장부터): 예제 사진이 없는 장에서도 시험할 수 있게 사진 한 장을 넣어 만든다
  const first = site.photos?.[0] ?? { file: '/photos/workshop.jpg', alt: '작업장', credit: '사진: 예시' };
  const p = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, photos: [first, ...(site.photos ?? []).slice(1)] }, out: p });
  const h = readFileSync(join(p, 'index.html'), 'utf8');
  assert.match(h, /<section class="hero has-photo">/);
  assert.ok(h.includes(`<img class="hero-bg" src="${esc(first.file)}" alt=""`));
  assert.ok(h.includes(`<small class="hero-credit">${esc(first.credit)}</small>`));
  assert.match(h, /<li class="ask"><a class="go" href="\/contact\/">/);
  // 사진이 없으면(9장 시점) 파란 바탕, 사진 칸 없음
  const o = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, photos: [] }, out: o });
  const h2 = readFileSync(join(o, 'index.html'), 'utf8');
  assert.match(h2, /<section class="hero">/);
  assert.doesNotMatch(h2, /hero-bg|hero-credit/);
});

test('한글 단어가 줄 끝에서 끊기지 않는다', () => {
  assert.match(read('styles.css'), /word-break:\s*keep-all/);
});

test('과장·보장 표현과 고객사 실명은 빌드를 멈춘다 (11장 🔒)', () => {
  assert.deepEqual(checkContent(site), []);
  const bad = { ...site, company: { ...site.company, tagline: '업계 최고 품질, 불량 100% 없음' } };
  assert.ok(checkContent(bad).length >= 2);
  const named = { ...site, clientNames: ['가나다전자'], cases: [{ industry: '전자', part: '가나다전자 브래킷', work: '가공' }] };
  assert.ok(checkContent(named).some((m) => m.includes('가나다전자')));
  assert.throws(() => build({ site: bad, out: mkdtempSync(join(tmpdir(), 'site-')) }), /최고/);
});

test('보안 헤더: 외부 스크립트 금지, 다른 사이트 안에 끼워 넣기 금지', () => {
  const h = read('_headers');
  assert.match(h, /Content-Security-Policy: default-src 'self'/);
  assert.match(h, /frame-ancestors 'none'/);
  assert.match(h, /X-Content-Type-Options: nosniff/);
});

test('방문 통계(17장): analytics를 넣을 때만 Cloudflare 통계 스크립트 주소를 허용한다', () => {
  const csp = (s) => {
    const o = mkdtempSync(join(tmpdir(), 'site-'));
    build({ site: s, out: o });
    return readFileSync(join(o, '_headers'), 'utf8').match(/Content-Security-Policy: [^\n]*/)[0];
  };
  const off = csp({ ...site, analytics: undefined, analyticsToken: undefined });
  assert.doesNotMatch(off, /cloudflareinsights/);
  const on = csp({ ...site, analytics: 'cloudflare' });
  assert.match(on, /script-src 'self' https:\/\/static\.cloudflareinsights\.com;/);
  assert.match(on, /default-src 'self'/, '나머지 규칙은 그대로');
  assert.throws(() => csp({ ...site, analytics: 'google' }), /analytics/);
});

test('방문 통계(17장, workers.dev): analyticsToken을 넣으면 모든 페이지에 통계 한 줄과 전송 주소가 붙는다', () => {
  const T = '0123456789abcdef0123456789abcdef'; // 시험용 토큰(진짜 아님)
  const o = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, analytics: 'cloudflare', analyticsToken: T }, out: o });
  for (const f of ['index.html', 'about/index.html', '404.html']) {
    const h = readFileSync(join(o, f), 'utf8');
    assert.ok(h.includes(`src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${T}"}'></script>\n</body>`), f);
  }
  const c = readFileSync(join(o, '_headers'), 'utf8').match(/Content-Security-Policy: [^\n]*/)[0];
  assert.match(c, /script-src 'self' https:\/\/static\.cloudflareinsights\.com;/);
  assert.match(c, /connect-src 'self'[^;]* https:\/\/cloudflareinsights\.com/);
  assert.equal((c.match(/connect-src/g) ?? []).length, 1, 'connect-src는 한 번만');
  // 토큰이 없으면(내 주소를 연결한 사이트) 페이지에 넣지 않는다 — Cloudflare가 넣는다
  const o2 = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, analytics: 'cloudflare', analyticsToken: undefined }, out: o2 });
  assert.doesNotMatch(readFileSync(join(o2, 'index.html'), 'utf8'), /beacon\.min\.js/);
  assert.doesNotMatch(readFileSync(join(o2, '_headers'), 'utf8'), /https:\/\/cloudflareinsights\.com/);
  for (const bad of ['<script>', 'abc', `${T}"`]) {
    assert.throws(() => build({ site: { ...site, analytics: 'cloudflare', analyticsToken: bad }, out: mkdtempSync(join(tmpdir(), 'site-')) }), /analyticsToken/, bad);
  }
  assert.throws(() => build({ site: { ...site, analytics: undefined, analyticsToken: T }, out: mkdtempSync(join(tmpdir(), 'site-')) }), /analytics/);
});

test('예제 안내 줄(notice)은 값이 있을 때만 모든 페이지 맨 위에 나온다', () => {
  const o = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, notice: '' }, out: o });
  assert.doesNotMatch(readFileSync(join(o, 'index.html'), 'utf8'), /class="notice"/);
  const o2 = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, notice: '책 실습용 가상 회사' }, out: o2 });
  for (const p of PAGES) assert.match(readFileSync(join(o2, p), 'utf8'), /<p class="notice">책 실습용 가상 회사<\/p>/, p);
});

test('맨 아래 회사 정보: 상호·대표·사업자등록번호·주소·연락처가 모든 페이지에 있고, 없는 값은 줄째 빠진다', () => {
  const c = site.company;
  for (const p of PAGES) {
    const f = read(p).match(/<footer[^>]*>.*<\/footer>/)?.[0] ?? '';
    for (const v of [c.name, c.ceo, c.bizNumber, c.address]) if (v) assert.ok(f.includes(esc(v)), `${p} ${v}`);
    for (const m of site.contact.methods) assert.ok(f.includes(esc(m.label)), `${p} ${m.label}`);
  }
  const plain = { ...site, company: { ...c, ceo: '', bizNumber: '', address: '' } };
  const dir = mkdtempSync(join(tmpdir(), 'foot-'));
  build({ site: plain, out: dir });
  const f = readFileSync(join(dir, 'index.html'), 'utf8').match(/<footer[^>]*>.*<\/footer>/)[0];
  assert.ok(!f.includes('대표') && !f.includes('사업자등록번호'));
  assert.ok(f.includes(esc(c.region)), '주소가 없으면 지역');
});

test('일하는 순서(첫 화면)와 작업 사례 꼬리표(회사 소개): 순서대로, 소재·공정·수량이 보인다', () => {
  // 독자가 순서·사례를 비워 두어도(4장) 실패하지 않게, 비어 있으면 시험용 값을 넣어 따로 만들어 본다
  const t = {
    ...site,
    process: site.process.length ? site.process : [{ title: '시험 순서 1', text: '가' }, { title: '시험 순서 2', text: '나' }],
    cases: site.cases.length ? site.cases : [{ industry: '시험', part: '시험 부품', material: '시험 소재', process: '시험 공정', quantity: '시험 수량', work: '시험' }],
  };
  const o = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: t, out: o });
  const h = readFileSync(join(o, 'index.html'), 'utf8');
  const idx = t.process.map((x) => h.indexOf(`<h3>${esc(x.title)}</h3>`));
  assert.ok(idx.every((i, n) => i > 0 && (n === 0 || i > idx[n - 1])), String(idx));
  assert.match(h, /<ol class="steps">/);
  const a = readFileSync(join(o, 'about/index.html'), 'utf8');
  for (const k of t.cases) for (const v of [k.material, k.process, k.quantity]) if (v) assert.ok(a.includes(`<span>${esc(v)}</span>`), v);
});

test('검사 문구는 페이지마다 같은 말: "사장이 직접 눈으로"처럼 12명 공장과 맞지 않는 말이 남지 않는다', () => {
  const all = PAGES.map(read).join('');
  assert.ok(!all.includes('사장이 직접 눈으로'));
});

test('시작 템플릿의 내용 검사: 설비 사진은 사진 폴더의 파일만, 하루 가공량은 기준과 함께 (11장에서 쓴다)', () => {
  const ok = { ...site, facility: [{ label: '하루 가공량', value: '약 400개', note: '지름 30mm 이하 단순 선반 부품, 주간 1교대 기준' }] };
  assert.deepEqual(checkContent(ok), []);
  assert.match(checkContent({ ...site, facility: [{ label: '하루 가공량', value: '약 400개' }] }).join(), /기준이 없습니다/);
  const [first, ...rest] = site.equipment;
  for (const file of ['/photos/없는사진.jpg', 'https://example.com/a.jpg']) {
    assert.match(checkContent({ ...site, equipment: [{ ...first, photo: { file } }, ...rest] }).join(), /사진 파일을 찾을 수 없습니다/, file);
  }
});

test('시작 템플릿에는 책 예제 사이트의 소유 확인 값이 없다 (독자는 6장에서 자기 값을 넣는다)', () => {
  // 비어 있거나 독자 자기 값이면 통과. 책 예제 사이트 값이 남아 있을 때만 실패한다
  assert.notEqual(site.seo.naverVerification, '7cfef1fa102c543e1cb6144be67acf5d6e7a9fd8');
  assert.notEqual(site.seo.googleVerification, '3gxP5UukuIEqK-XsszmC3Jw9aG2arUShGJZSQkMEKPw');
});

test('고친 뒤(9장): 첫 화면에 위치·업력, 회신 시간, 다음 페이지로 가는 두 번째 길이 있다', () => {
  const h = read('index.html');
  assert.match(h, /class="meta">[^<]*경상남도/);
  assert.ok(h.includes(esc(site.contact.reply)));
  assert.match(h, /class="more"><a href="\/about\/">/);
  assert.match(h, /href="\/trust\/">설비·검사 보기/);
  assert.ok(read('contact/index.html').includes(esc(site.contact.reply)));
  assert.ok(site.capabilities.some((x) => x.label === '정밀도'));
});

test('사진·영상(10장): 사진에는 설명(alt)이 있고, 영상은 youtube-nocookie로, 비우면 칸이 숨는다', () => {
  const h = read('about/index.html');
  for (const p of site.photos) {
    assert.ok(h.includes(`src="${p.file}" alt="${esc(p.alt)}"`), p.file);
    assert.ok(p.alt.length >= 5, `사진 설명이 너무 짧다: ${p.file}`);
    assert.ok(existsSync(join(out, p.file)), `사진 파일이 없다: ${p.file}`);
  }
  assert.match(h, /src="https:\/\/www\.youtube-nocookie\.com\/embed\/[A-Za-z0-9_-]{11}"/);
  const o = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, photos: [], video: null }, out: o });
  const e = readFileSync(join(o, 'about/index.html'), 'utf8');
  assert.doesNotMatch(e, /작업 사진|작업 영상/);
  assert.throws(() => build({ site: { ...site, video: { youtubeId: '"><script>' } }, out: mkdtempSync(join(tmpdir(), 'site-')) }), /11글자/);
});

test('사진 한 장은 1MB를 넘지 않는다 (휴대폰에서 빨리 열리게, 10장)', () => {
  for (const p of site.photos ?? []) {
    const size = readFileSync(join(out, p.file)).length;
    assert.ok(size <= 1024 * 1024, `${p.file}: ${Math.round(size / 1024)}KB`);
  }
});

// 12장 문의 양식 시험: 독자가 자기 값을 넣기 전에도 돌도록 시험용 주소·공개 키로 따로 만든다
const FORM = { supabaseUrl: 'https://abcdefghijklmnopqrst.supabase.co', publishableKey: 'sb_publishable_test_only_key', drawings: site.inquiry?.drawings };
const formOut = mkdtempSync(join(tmpdir(), 'form-'));
build({ site: { ...site, inquiry: FORM }, out: formOut });
const readForm = (p) => readFileSync(join(formOut, p), 'utf8');

test('문의 양식(12장): 공개 키로 켜지고, 처리방침과 보안 정책이 같이 따라온다', () => {
  const h = readForm('contact/index.html');
  assert.match(h, /<form id="inquiry"/);
  for (const n of ['name', 'phone', 'email', 'item', 'company', 'quantity', 'due', 'memo', 'consent', 'website']) assert.match(h, new RegExp(`name="${n}"`), n);
  assert.match(h, /<script src="\/inquiry\.js" defer><\/script>/);
  assert.match(h, /href="\/privacy\/"/);
  assert.ok(existsSync(join(formOut, 'inquiry.js')));
  assert.ok(existsSync(join(formOut, 'privacy/index.html')));
  assert.match(readForm('index.html'), /<footer[^>]*>.*href="\/privacy\/"/);
  assert.match(readForm('_headers'), new RegExp(`connect-src 'self' ${FORM.supabaseUrl.replaceAll('.', '\.')}`));
  assert.doesNotMatch(readForm('index.html'), /개인정보처리방침<\/a><\/nav>/, '메뉴에는 넣지 않는다');
});

test('품목 칸 예시(12장): 기본은 업종을 가리지 않는 말, inquiry.itemHint를 넣으면 우리 회사 예시로 바뀐다', () => {
  assert.match(readForm('contact/index.html'), /<small id="h-item">예: 부품 이름, 도면 번호<\/small>/);
  const hintOut = mkdtempSync(join(tmpdir(), 'hint-'));
  build({ site: { ...site, inquiry: { ...FORM, itemHint: '예: <식품기계> 롤러' } }, out: hintOut });
  const h = readFileSync(join(hintOut, 'contact/index.html'), 'utf8');
  assert.match(h, /<small id="h-item">예: &lt;식품기계&gt; 롤러<\/small>/);
  assert.doesNotMatch(h, /알루미늄 브래킷, 축 부품/);
});

test('문의 양식을 비우면 양식 대신 "준비 중" 안내가 나오고, 보안 정책도 그대로다', () => {
  const o = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, inquiry: null, analyticsToken: undefined }, out: o }); // 통계 토큰(17장)도 connect-src를 붙이므로 뺀다
  const h = readFileSync(join(o, 'contact/index.html'), 'utf8');
  assert.doesNotMatch(h, /<form/);
  assert.ok(h.includes(esc(site.contact.formNote)));
  assert.doesNotMatch(readFileSync(join(o, '_headers'), 'utf8'), /Content-Security-Policy:.*connect-src/);
});

test('비밀 키를 넣으면 홈페이지를 만들지 않는다 (12장 🔒)', () => {
  const tryKey = (publishableKey, supabaseUrl = FORM.supabaseUrl) => () =>
    build({ site: { ...site, inquiry: { supabaseUrl, publishableKey } }, out: mkdtempSync(join(tmpdir(), 'site-')) });
  assert.throws(tryKey('sb_secret_abcdefghijklmnop'), /비밀 키/);
  assert.throws(tryKey('eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.x'), /비밀 키/);
  assert.throws(tryKey('아무 글자'), /공개 키가 아닙니다/);
  assert.throws(tryKey(FORM.publishableKey, 'https://evil.example.com'), /프로젝트 주소가 아닙니다/);
  assert.throws(() => build({ site: { ...site, inquiry: FORM, privacy: undefined }, out: mkdtempSync(join(tmpdir(), 'site-')) }), /privacy/);
});

test('처리방침 위탁(12·13장): 문의 저장(Supabase)과 카톡 알림(카카오)을 모두 적는다', () => {
  const h = readForm('privacy/index.html');
  const part = h.slice(h.indexOf('5. 처리 위탁'), h.indexOf('6. 정보주체'));
  assert.match(part, /Supabase Pte\. Ltd\./);
  assert.match(part, /주식회사 카카오/);
  assert.equal((part.match(/<p>/g) ?? []).length, 2, '위탁 한 곳에 한 문단');
});

test('처리방침 국외 이전(12장): 계약 회사 이름과 근거·다섯 항목을 적고, 비우면 칸이 빠진다', () => {
  const h = readForm('privacy/index.html');
  const part = h.slice(h.indexOf('개인정보의 국외 이전'), h.indexOf('6. 정보주체'));
  for (const w of ['이전받는 자', 'privacy@supabase.io', '이전 항목', '이전 국가', '이전 시기와 방법', '이용 목적과 보유 기간', '제28조의8 제1항 제3호', '거부 방법과 효과', '다시 위탁받는 회사', 'supabase.com/legal/customer-resources/subprocessor-list']) assert.ok(part.includes(w), w);
  assert.doesNotMatch(h, /Supabase Inc\./);
  assert.match(h.slice(h.indexOf('2. 처리 항목'), h.indexOf('3. 보유 기간')), /접속 기록/);
  const o = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, inquiry: FORM, privacy: { ...site.privacy, overseas: [] } }, out: o });
  assert.doesNotMatch(readFileSync(join(o, 'privacy/index.html'), 'utf8'), /<h3>개인정보의 국외 이전/);
});

test('도면 받기(14장): 파일 칸(3개·10MB·형식), "메일로" 선택칸, 30일 삭제 안내가 양식과 처리방침에 나온다', () => {
  const h = readForm('contact/index.html');
  const d = FORM.drawings;
  assert.match(h, /<input id="f-drawings" name="drawings" type="file" multiple accept="\.pdf,\.dwg,/);
  assert.match(h, new RegExp(`data-drawings-max="${d.maxFiles}" data-drawings-mb="${d.maxMB}"`));
  assert.match(h, /name="drawing_by_mail"/);
  assert.ok(h.includes('도면은 견적에만 쓰고 30일 뒤 자동으로 지웁니다.'), 'DK 결정 문구 그대로');
  assert.doesNotMatch(h, /도면은 이 양식으로 받지 않습니다/);
  assert.ok(h.includes('보관한 뒤 지웁니다. 올린 도면 파일은 30일 뒤 지웁니다.'), '동의 상자에도 도면 30일(DK 결정)');
  assert.ok(h.includes('10MB가 넘는 파일이나 3개를 넘는 도면은'), '나머지만 메일로 — "메일로" 칸을 켜면 파일이 다 빠진다(14장 시험)');
  assert.doesNotMatch(h, /파일이 많으면 위 칸을 켜고/);
  const p = readForm('privacy/index.html');
  assert.match(p, /문의 내용, 도면 파일\.<\/p>/);
  assert.match(p, /30일 뒤 자동으로 지웁니다/);
  assert.match(p, /도면 내려받기 링크/);
});

test('도면 설정을 비우면 12장처럼 "도면은 메일로" 안내만 나온다', () => {
  const o = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, inquiry: { ...FORM, drawings: undefined } }, out: o });
  const h = readFileSync(join(o, 'contact/index.html'), 'utf8');
  assert.doesNotMatch(h, /type="file"/);
  assert.match(h, /도면은 이 양식으로 받지 않습니다/);
  assert.doesNotMatch(h, /올린 도면 파일은/, '동의 상자에 도면 문장 없음');
  const p = readFileSync(join(o, 'privacy/index.html'), 'utf8');
  assert.match(p, /희망 납기, 문의 내용\.<\/p>/, '처리 항목에 도면 없음');
  assert.doesNotMatch(p, /자동으로 지웁니다/);
});

test('도면 설정이 drawings.sql 한도를 넘거나 zip을 넣으면 홈페이지를 만들지 않는다', () => {
  const tryD = (drawings) => () => build({ site: { ...site, inquiry: { ...FORM, drawings } }, out: mkdtempSync(join(tmpdir(), 'site-')) });
  assert.throws(tryD({ ...FORM.drawings, maxFiles: 5 }), /maxFiles/);
  assert.throws(tryD({ ...FORM.drawings, maxMB: 50 }), /maxMB/);
  assert.throws(tryD({ ...FORM.drawings, types: ['pdf', 'zip'] }), /zip/);
});

test('시장 정보(16장): Supabase 값이 있으면 페이지·메뉴 "정보"가 생기고, 소재값·환율 상자가 나온다(업계 소식은 없다)', () => {
  if (!site.info) return;
  const n = readForm('info/index.html');
  assert.match(n, /<h1>시장 정보<\/h1>/);
  if (site.market) assert.match(n, /<section id="market"[^>]* hidden><h2>소재값·환율<\/h2>\n<p class="market-summary" hidden><\/p>/);
  if (site.market && site.inquiry) assert.doesNotMatch(readForm('contact/index.html'), /market-summary/);
  assert.doesNotMatch(n, /업계 소식|id="industry"|info\.js/);
  for (const p of PAGES) assert.match(readForm(p), /<a href="\/info\/"[^>]*>정보<\/a>/, p);
  assert.match(readForm('index.html'), /href="\/info\/">소재값·환율 흐름 보기/);
  assert.match(readForm('sitemap.xml'), /\/info\/<\/loc>/);
  assert.doesNotMatch(readForm('contact/index.html'), /id="market"/, '정보 페이지가 있으면 문의 페이지에는 상자가 없다');
  assert.ok(!existsSync(join(formOut, 'info.js')));
  const h = readForm('index.html');
  if (site.market) {
    assert.match(h, /<a id="market-strip" class="market-strip" href="\/info\/" data-url="https:\/\/[a-z0-9]{20}\.supabase\.co" data-key="sb_publishable_[^"]+" hidden>/, '첫 화면 띠');
    assert.ok(h.indexOf('id="market-strip"') < h.indexOf('</section>'), '띠는 첫 화면(hero) 안');
  }
});

test('시장 정보: Supabase 값이 없거나 info를 지우면 페이지·메뉴가 없다(15장까지와 같다)', () => {
  const o0 = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, inquiry: { ...site.inquiry, supabaseUrl: '', publishableKey: '' }, news: [] }, out: o0 });
  assert.ok(!existsSync(join(o0, 'info/index.html')), 'Supabase 값이 비어 있으면 없음');
  assert.doesNotMatch(readFileSync(join(o0, 'index.html'), 'utf8'), /href="\/info\/"/);
  assert.doesNotMatch(readFileSync(join(o0, 'index.html'), 'utf8'), /market-strip/);
  const o = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, info: undefined, inquiry: FORM }, out: o });
  assert.ok(!existsSync(join(o, 'info/index.html')));
  assert.doesNotMatch(readFileSync(join(o, 'index.html'), 'utf8'), /href="\/info\/"/);
  if (site.market) assert.match(readFileSync(join(o, 'contact/index.html'), 'utf8'), /id="market"/, '15장처럼 문의 페이지에 상자');
});

test('공장 소식(선택): 비워 두면 칸이 없고, 쓰면 새것이 위·첫 화면에 3개, 날짜·제목 검사', () => {
  assert.doesNotMatch(readForm('info/index.html'), /<h2>공장 소식<\/h2>/);
  assert.doesNotMatch(readForm('index.html'), /<h2>공장 소식<\/h2>/);
  const news = [
    { date: '2026-11-10', title: '지그 플레이트를 보냈습니다' },
    { date: '2026-12-08', title: '12월 납기 안내', text: '연말 휴무는 12월 31일부터입니다.' },
    { date: '2026-12-01', title: '측정기 교정' },
    { date: '2026-11-24', title: '롤러 양산 시작' },
  ];
  const o = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, info: site.info ?? {}, inquiry: FORM, news }, out: o });
  const n = readFileSync(join(o, 'info/index.html'), 'utf8');
  const dates = [...n.matchAll(/<time datetime="([\d-]+)">/g)].map((m) => m[1]);
  assert.deepEqual(dates, ['2026-12-08', '2026-12-01', '2026-11-24', '2026-11-10'], '새 소식이 위');
  const h = readFileSync(join(o, 'index.html'), 'utf8');
  assert.equal((h.match(/<time /g) ?? []).length, 3);
  assert.match(checkContent({ ...site, news: [{ date: '12월 8일', title: '안내' }] }).join(), /날짜 모양이 아닙니다/);
  assert.match(checkContent({ ...site, news: [{ date: '2026-12-08', title: ' ' }] }).join(), /제목이 없습니다/);
});

test('처리방침(12~14장): 권익침해 구제기관 세 곳과 시행일, 바꾼 적이 있으면 이전 방침의 기간·달라진 점이 나온다(작성지침 20·24번)', () => {
  const o = mkdtempSync(join(tmpdir(), 'hist-'));
  const p0 = site.privacy ?? {};
  const base = { ...p0, retention: '1년', manager: '대표', contact: 'contact@example.com', effective: '2026년 12월 6일' };
  build({ site: { ...site, inquiry: FORM, privacy: { ...base, history: [] } }, out: o });
  let h = readFileSync(join(o, 'privacy/index.html'), 'utf8');
  for (const t of ['1833-6972', '(국번없이) 118', '(국번없이) 182']) assert.ok(h.includes(t), t);
  assert.ok(h.includes('이 방침은 2026년 12월 6일부터 시행합니다.'));
  assert.doesNotMatch(h, /이전 방침/, '바꾼 적이 없으면 이력 칸 없음');
  const o2 = mkdtempSync(join(tmpdir(), 'hist-'));
  build({ site: { ...site, inquiry: FORM, privacy: { ...base, history: [{ period: '2026년 12월 3일 ~ 2026년 12월 5일', change: '카카오 알림을 더하기 전 <방침>' }] } }, out: o2 });
  h = readFileSync(join(o2, 'privacy/index.html'), 'utf8');
  assert.ok(h.includes('<li>2026년 12월 3일 ~ 2026년 12월 5일: 카카오 알림을 더하기 전 &lt;방침&gt;</li>'));
});

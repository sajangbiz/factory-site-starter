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
  assert.match(read('contact/index.html'), /href="tel:/);
});

test('키보드로 쓰는 사람을 위해 "본문으로 건너뛰기"가 있다', () => {
  for (const p of [...PAGES, '404.html']) assert.match(read(p), /<a class="skip" href="#main">[\s\S]*<main id="main"/, p);
});

test('모르는 항목은 비워 두면 그 칸이 통째로 숨는다 (지어내지 않기, 4장)', () => {
  const bare = { ...site, highlights: [], process: [], capabilities: [], equipment: [], cases: [], trust: { certifications: [], inspection: [] } };
  const dir = mkdtempSync(join(tmpdir(), 'bare-'));
  build({ site: bare, out: dir });
  const all = ['index.html', 'about/index.html', 'trust/index.html'].map((p) => readFileSync(join(dir, p), 'utf8')).join('');
  for (const h of ['할 수 있는 일', '일하는 순서', '가공 범위', '보유 설비', '작업 사례', '인증', '검사 방식']) assert.ok(!all.includes(`<h2>${h}</h2>`), h);
  assert.ok(all.includes('상담 시 안내드립니다'));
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
  const h = read('index.html');
  const idx = site.process.map((x) => h.indexOf(`<h3>${esc(x.title)}</h3>`));
  assert.ok(idx.every((i, n) => i > 0 && (n === 0 || i > idx[n - 1])), String(idx));
  assert.match(h, /<ol class="steps">/);
  const a = read('about/index.html');
  for (const k of site.cases) for (const t of [k.material, k.process, k.quantity]) if (t) assert.ok(a.includes(`<span>${esc(t)}</span>`), t);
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

test('시작 템플릿에는 책 계정 값이 없다 (소유 확인 값은 독자가 6장에서 넣는다)', () => {
  assert.equal(site.seo.naverVerification, '');
  assert.equal(site.seo.googleVerification, '');
});

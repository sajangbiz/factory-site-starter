// 문의 양식 보내기 (12장, 14장 도면). 설치할 것 없음. 공개 키로 두 가지만 한다.
// 1) (14장) 도면을 보관함(drawings)의 incoming/ 에 올린다. 공개 키로는 올리기만 되고 보기·지우기는 안 된다.
// 2) 검사 함수(submit_inquiry)를 불러 문의를 저장한다. 올린 도면은 이때 문의에 붙는다.
// 검사와 저장은 Supabase 쪽이 한다. 이 파일은 칸을 모아 보내고 결과를 보여 줄 뿐이다.
// 도면을 못 올려도 문의는 보낸다. 대신 "메일로 보내 주세요"라고 알려 준다.
const form = document.getElementById('inquiry');
if (form) {
  const status = form.querySelector('.status');
  const button = form.querySelector('button[type="submit"]');
  const fileInput = form.querySelector('input[name="drawings"]');
  const byMail = form.querySelector('input[name="drawing_by_mail"]');
  const limits = {
    max: Number(form.dataset.drawingsMax || 0),
    mb: Number(form.dataset.drawingsMb || 0),
    types: (form.dataset.drawingsTypes || '').split(',').filter(Boolean),
  };
  const fallback = ' 급하시면 위 전화·이메일로 연락해 주세요.';
  const mailHint = (no) => `도면은 이 번호(${no})를 메일 제목에 적어 위 이메일로 보내 주세요.`;
  /** 결과 보여 주기. warn(빨간 글씨로 덧붙일 말)이 있으면 접수는 초록, 그 말은 빨강 — 도면 실패를 놓치지 않게 */
  const show = (text, ok, warn = '') => {
    status.textContent = text;
    status.className = `status ${ok ? 'ok' : 'error'}`;
    if (warn) {
      const b = document.createElement('strong');
      b.className = 'warn';
      b.textContent = ` ${warn}`;
      status.append(b);
    }
  };
  const extOf = (name) => (name.match(/\.([A-Za-z0-9]+)$/)?.[1] ?? '').toLowerCase();

  // "업로드 없이 메일로"를 켜면 파일 칸을 쓰지 않는다
  if (fileInput && byMail) {
    byMail.addEventListener('change', () => {
      fileInput.disabled = byMail.checked;
      if (byMail.checked) fileInput.value = '';
    });
  }

  /** 고른 파일 검사. 문제가 있으면 안내 문장, 없으면 빈 글자 */
  const checkFiles = (files) => {
    if (files.length > limits.max) return `도면은 ${limits.max}개까지 올릴 수 있습니다. ${limits.max}개만 골라 보내시고, 나머지는 접수 뒤 나오는 접수 번호를 메일 제목에 적어 보내 주세요.`;
    for (const f of files) {
      if (!limits.types.includes(extOf(f.name))) return `"${f.name}"은(는) 받을 수 없는 형식입니다. ${limits.types.join(', ').toUpperCase()} 파일만 올릴 수 있습니다.`;
      if (f.size > limits.mb * 1024 * 1024) return `"${f.name}"이(가) ${limits.mb}MB를 넘습니다. 그 파일을 빼거나 "업로드 없이 메일로 보낼게요"를 켜 주세요.`;
    }
    return '';
  };

  /** 도면 하나 올리기. 보관함 안 이름은 1.pdf처럼 바꾼다(한글 이름은 보관함이 받지 않을 수 있다). 원래 이름은 문의에 따로 적는다 */
  const upload = async (file, folder, i) => {
    const path = `incoming/${folder}/${i}.${extOf(file.name)}`;
    const res = await fetch(`${form.dataset.url}/storage/v1/object/drawings/${path}`, {
      method: 'POST',
      headers: { apikey: form.dataset.key, 'Content-Type': file.type || 'application/octet-stream', 'x-upsert': 'false' },
      body: file,
    });
    if (!res.ok) throw new Error(`도면 올리기 실패 ${res.status}`);
    return { path, name: file.name };
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    const files = fileInput && !fileInput.disabled ? [...fileInput.files] : [];
    const payload = {
      name: d.name ?? '', company: d.company ?? '', phone: d.phone ?? '', email: d.email ?? '',
      item: d.item ?? '', quantity: d.quantity ?? '', due: d.due ?? '', memo: d.memo ?? '',
      website: d.website ?? '', consent: d.consent === 'on',
    };
    // 보내기 전에 화면에서 먼저 알려 준다 (같은 검사를 Supabase 함수가 한 번 더 한다)
    if (!payload.name.trim() || !payload.item.trim()) return show('이름과 품목을 적어 주세요.');
    if (!payload.phone.trim() && !payload.email.trim()) return show('전화나 이메일 중 하나는 적어 주세요. 회신을 드릴 곳입니다.');
    if (!payload.consent) return show('개인정보 수집·이용 안내를 읽고 동의에 표시해 주세요.');
    const fileProblem = files.length ? checkFiles(files) : '';
    if (fileProblem) return show(fileProblem);

    button.disabled = true;
    let failed = 0;
    try {
      if (files.length) {
        show(`도면 올리는 중입니다… (${files.length}개)`, true);
        const folder = crypto.randomUUID();
        const done = await Promise.allSettled(files.map((f, i) => upload(f, folder, i + 1)));
        payload.drawings = done.filter((r) => r.status === 'fulfilled').map((r) => r.value);
        failed = done.length - payload.drawings.length;
        if (failed) payload.drawings_failed = failed; // 사장님 카톡에 "올리기 실패 N개"로 알린다
      }
      if (byMail?.checked) payload.drawing_by_mail = true;

      show('보내는 중입니다…', true);
      const res = await fetch(`${form.dataset.url}/rest/v1/rpc/submit_inquiry`, {
        method: 'POST',
        headers: { apikey: form.dataset.key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message || '접수하지 못했습니다.');
      const sent = payload.drawings?.length ?? 0;
      const ok = `접수되었습니다. 접수 번호는 ${body} 입니다.`;
      form.reset();
      if (fileInput) fileInput.disabled = false;
      if (failed) show(`${ok}${sent ? ` 도면 ${sent}개를 함께 받았습니다.` : ''}`, true, `도면 ${failed}개를 올리지 못했습니다. ${mailHint(body)}`);
      else show(`${ok} ${sent ? `도면 ${sent}개를 함께 받았습니다.` : mailHint(body)}`, true);
    } catch (err) {
      show(`${err.message === 'Failed to fetch' ? '인터넷 연결 문제로 보내지 못했습니다.' : err.message}${fallback}`);
    } finally {
      button.disabled = false;
    }
  });
}

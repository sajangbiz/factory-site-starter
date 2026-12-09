// 문의 양식 보내기 (12장). 설치할 것 없음. 공개 키로 Supabase의 검사 함수(submit_inquiry) 하나만 부른다.
// 검사와 저장은 Supabase 쪽 함수가 한다. 이 파일은 칸을 모아 보내고 결과를 보여 줄 뿐이다.
const form = document.getElementById('inquiry');
if (form) {
  const status = form.querySelector('.status');
  const button = form.querySelector('button[type="submit"]');
  const fallback = ' 급하시면 위 전화·이메일로 연락해 주세요.';
  const show = (text, ok) => {
    status.textContent = text;
    status.className = `status ${ok ? 'ok' : 'error'}`;
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    const payload = {
      name: d.name ?? '', company: d.company ?? '', phone: d.phone ?? '', email: d.email ?? '',
      item: d.item ?? '', quantity: d.quantity ?? '', due: d.due ?? '', memo: d.memo ?? '',
      website: d.website ?? '', consent: d.consent === 'on',
    };
    // 보내기 전에 화면에서 먼저 알려 준다 (같은 검사를 Supabase 함수가 한 번 더 한다)
    if (!payload.name.trim() || !payload.item.trim()) return show('이름과 품목을 적어 주세요.');
    if (!payload.phone.trim() && !payload.email.trim()) return show('전화나 이메일 중 하나는 적어 주세요. 회신을 드릴 곳입니다.');
    if (!payload.consent) return show('개인정보 수집·이용 안내를 읽고 동의에 표시해 주세요.');

    button.disabled = true;
    show('보내는 중입니다…', true);
    try {
      const res = await fetch(`${form.dataset.url}/rest/v1/rpc/submit_inquiry`, {
        method: 'POST',
        headers: { apikey: form.dataset.key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message || '접수하지 못했습니다.');
      form.reset();
      show(`접수되었습니다. 접수 번호는 ${body} 입니다. 도면은 이 번호를 메일 제목에 적어 보내 주세요.`, true);
    } catch (err) {
      show(`${err.message === 'Failed to fetch' ? '인터넷 연결 문제로 보내지 못했습니다.' : err.message}${fallback}`);
    } finally {
      button.disabled = false;
    }
  });
}

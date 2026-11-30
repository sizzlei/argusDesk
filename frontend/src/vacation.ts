// Registering holidays: several can be planned ahead. While one lasts, the
// avatar rests in the lodge in the basement instead of standing in the centre.

import type { Backend } from './backend';
import { avatarIcon, LOOKS } from './avatars';
import type { Vacation, Vacations } from './types';
import { confirmAction, errText, h, toast } from './ui';

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** "2026-12-01 ~ 2026-12-03", or the one day. */
export const days = (v: { from: string; to: string }) => (v.from === v.to ? v.from : `${v.from} ~ ${v.to}`);

/** Says how saving went. The holiday is saved either way; the team calendar is a second step that can fail on its own. */
function vacationToast(saved: Vacations | undefined, done: string) {
  if (saved?.calendar && saved.calendar !== 'ok') toast(`${done} 다만 팀 캘린더에는 반영하지 못했습니다: ${saved.calendar}`, 'error');
  else toast(saved?.calendar === 'ok' ? `${done} 팀 캘린더에도 반영했습니다.` : done);
}

/**
 * My holidays: the ones planned, each to change or cancel, and a form to add
 * another. `me` is my name as the calendar will show it; `people` are the
 * teammates who can cover.
 */
export async function openVacation(backend: Backend, me: string, people: { id: string; name: string }[]) {
  let mine = await backend.myVacations();
  let editing: Vacation | null = null; // the one being changed; null = a new one
  const dlg = h('dialog', { class: 'confirm vacation' });
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  const draw = () => {
    // a server that keeps one per person: the form changes that one
    if (!mine.multi && !editing && mine.list.length) editing = mine.list[0];
    const v = editing;
    const from = h('input', { type: 'date', id: 'vac-from', value: v?.from || today(), min: today() });
    const to = h('input', { type: 'date', id: 'vac-to', value: v?.to || v?.from || today(), min: today() });
    const kind = h('select', { id: 'vac-kind' }, ...mine.kinds.map((k) => h('option', { value: k.name }, k.name)));
    if (v?.kind) kind.value = v.kind;
    const cover = h('select', { id: 'vac-cover' }, h('option', { value: '' }, '없음'), ...people.map((p) => h('option', { value: p.id }, p.name)));
    cover.value = people.some((p) => p.id === v?.coverId) ? v!.coverId : '';
    const error = h('p', { class: 'error' });
    const title = h('p', { class: 'quiet' });
    const half = () => mine.kinds.find((k) => k.name === kind.value)?.half ?? false;
    /** Part of a day is for one day only; and the calendar title is shown as it will read. */
    const sync = () => {
      if (half()) to.value = from.value;
      to.disabled = half();
      if (to.value < from.value) to.value = from.value;
      const who = people.find((p) => p.id === cover.value)?.name;
      title.textContent = `캘린더 제목: ${me || '이름'} / ${kind.value}${who ? ` / 대무자 : ${who}` : ''}${half() ? ' · 하루만 등록되고 아바타는 센터에 남습니다' : ''}`;
    };
    [from, to, kind, cover].forEach((el) => el.addEventListener('change', sync));
    sync();
    const busy = (on: boolean) => dlg.querySelectorAll<HTMLButtonElement>('button').forEach((b) => (b.disabled = on));
    const save = async () => {
      error.textContent = '';
      busy(true);
      try {
        const done = `${kind.value}를 ${v ? '변경' : '등록'}했습니다: ${days({ from: from.value, to: to.value })}.`;
        mine = await backend.saveVacation(v?.id ?? '', from.value, to.value, kind.value, cover.value);
        editing = null;
        vacationToast(mine, done);
        draw(); // stays open: another can be planned right away
      } catch (e) {
        const why = errText(e);
        // another computer may have changed the list meanwhile: show it as it is now
        try {
          mine = await backend.myVacations();
          if (v && !mine.list.some((x) => x.id === v.id)) editing = null;
          draw();
          dlg.querySelector('p.error')!.textContent = why;
        } catch {
          busy(false);
          error.textContent = why;
        }
      }
    };
    const cancel = async (x: Vacation) => {
      if (!(await confirmAction('휴가를 취소할까요?', `${days(x)} ${x.kind || '휴가'}를 취소합니다. 팀 캘린더의 일정도 지웁니다.`, '휴가 취소', true))) return;
      busy(true);
      try {
        mine = await backend.deleteVacation(x.id);
        if (editing === x) editing = null;
        vacationToast(mine, '휴가를 취소했습니다.');
        draw();
      } catch (e) {
        busy(false);
        error.textContent = errText(e);
      }
    };
    const list = mine.list.length
      ? h(
          'ul',
          { class: 'vac-list' },
          ...mine.list.map((x) =>
            h(
              'li',
              { class: x === editing ? 'on' : '' },
              h('span', { class: 'when' }, days(x)),
              h('span', { class: 'what' }, [x.kind || '휴가', x.cover ? `대무자 ${x.cover}` : ''].filter(Boolean).join(' · ')),
              mine.multi ? h('button', { type: 'button', onclick: () => ((editing = x), draw()) }, '변경') : null,
              h('button', { type: 'button', class: 'danger', onclick: () => void cancel(x) }, '취소'),
            ),
          ),
        )
      : h('p', { class: 'quiet' }, '등록된 휴가가 없습니다. 휴가 기간 동안 내 아바타는 지하 숙소에서 쉽니다.');
    dlg.replaceChildren(
      ...([
      h('h3', {}, '내 휴가'),
      list,
      mine.offline ? h('p', { class: 'quiet' }, 'Argus에 연결하지 못해 이 컴퓨터에 저장된 휴가만 보입니다.') : null,
      !mine.multi && !mine.offline ? h('p', { class: 'quiet' }, '지금 Argus 서버는 휴가를 한 건만 보관합니다. 서버가 업데이트되면 여러 건을 미리 등록할 수 있습니다.') : null,
      h('h4', {}, v ? `휴가 변경: ${days(v)}` : '새 휴가'),
      h(
        'div',
        { class: 'dates' },
        h('label', { for: 'vac-kind' }, '구분'),
        kind,
        h('label', { for: 'vac-from' }, '시작일'),
        from,
        h('label', { for: 'vac-to' }, '종료일'),
        to,
        h('label', { for: 'vac-cover' }, '대무자'),
        cover,
      ),
      title,
      h('p', { class: 'quiet' }, '팀원에게도 보이고, 팀 캘린더에도 올라갑니다.'),
      error,
      h(
        'div',
        { class: 'buttons' },
        v && mine.multi ? h('button', { onclick: () => ((editing = null), draw()) }, '새 휴가로') : null,
        h('button', { onclick: close }, '닫기'),
        h('button', { class: 'primary', onclick: () => void save() }, v ? '변경' : '등록'),
      ),
      ] as (Node | null)[]).filter((n): n is Node => !!n),
    );
  };
  draw();
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), close()));
  document.body.append(dlg);
  dlg.showModal();
}

/** Lets the user pick the look of their own avatar. */
export function openAvatarPicker(backend: Backend, current: number | undefined) {
  const dlg = h('dialog', { class: 'confirm avatars' });
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  const error = h('p', { class: 'error' });
  dlg.append(
    h('h3', {}, '아바타 선택'),
    h('p', { class: 'quiet' }, '센터와 화면 위쪽에 보이는 내 모습입니다.'),
    h(
      'div',
      { class: 'looks' },
      ...LOOKS.map((look, i) =>
        h(
          'button',
          {
            class: i === current ? 'on' : '',
            'aria-label': `아바타 ${i + 1}`,
            'aria-pressed': String(i === current),
            onclick: async () => {
              try {
                await backend.setAvatar(i);
                close();
                toast('아바타를 바꿨습니다.');
              } catch (e) {
                error.textContent = errText(e);
              }
            },
          },
          avatarIcon(look, 44),
        ),
      ),
    ),
    error,
    h('div', { class: 'buttons' }, h('button', { onclick: close }, '닫기')),
  );
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), close()));
  document.body.append(dlg);
  dlg.showModal();
}

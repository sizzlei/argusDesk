// The seed cabinet: my personal Claude Code skills (~/.claude/skills). Each
// skill is a folder with a SKILL.md whose front matter (name, description)
// tells Claude when to use it. These are the skills Claude Code loads
// everywhere on this computer, the terminal too, so the window says so.

import type { Backend } from './backend';
import type { SkillDetail, SkillInfo, SkillVersion } from './roofmodel';
import { lineDiff } from './linediff';
import { confirmAction, errText, fill, h } from './ui';

const when = (iso: string) => {
  const t = Date.parse(iso);
  if (!t || t < Date.parse('2000-01-01')) return '';
  const ms = Date.now() - t;
  return ms < 3600_000 ? '방금 고침' : ms < 86400_000 ? `${Math.round(ms / 3600_000)}시간 전` : `${Math.round(ms / 86400_000)}일 전`;
};

/** Opens the window. */
export async function openSkills(backend: Backend) {
  const dlg = h('dialog', { class: 'confirm roof-teams roof-skills' }) as HTMLDialogElement;
  document.body.append(dlg);
  let list: SkillInfo[] = [];
  let dir = '~/.claude/skills';
  let open: SkillDetail | null = null;
  let text = ''; // SKILL.md as edited
  let making = false; // the new-skill form
  let hist: { list: SkillVersion[]; id: string; body: string } | null = null; // earlier versions, when shown
  let note = '';
  let busy = false;
  const dirty = () => !!open && text !== open.content;
  const leave = async () => !dirty() || (await confirmAction('스킬', '저장하지 않은 변경이 있습니다. 버릴까요?', '버리기', true));
  const close = async () => {
    if (!(await leave())) return;
    dlg.close();
    dlg.remove();
  };
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), void close()));
  const run = async (what: () => Promise<string>) => {
    busy = true;
    draw();
    try {
      note = await what();
    } catch (e) {
      note = errText(e);
    }
    busy = false;
    draw();
  };
  const reload = async (name = open?.name ?? '') => {
    list = await backend.roofSkills();
    const pick = list.find((s) => s.name === name) ?? list[0];
    open = pick ? await backend.roofSkill(pick.name) : null;
    text = open?.content ?? '';
  };
  const choose = async (name: string) => {
    if (!(await leave())) return;
    making = false;
    hist = null;
    note = '';
    await run(async () => {
      open = await backend.roofSkill(name);
      text = open.content;
      return '';
    });
  };
  const bring = async (replace = false, path = ''): Promise<void> => {
    if (!(await leave())) return;
    const src = path || (await backend.chooseSkillSource().catch(() => ''));
    if (!src) return;
    busy = true;
    draw();
    try {
      const d = await backend.roofImportSkill(src, replace);
      making = false;
      await reload(d.name);
      note = `가져왔습니다 · ${d.name}`;
    } catch (e) {
      const msg = errText(e);
      busy = false;
      if (msg.startsWith('exists:') && !replace) {
        const name = msg.split(': ').pop() ?? '';
        if (await confirmAction('스킬 가져오기', `${name} 스킬이 이미 있습니다. 바꿀까요? 지금 것은 옥상 휴지통(~/.argusdesk/roof/skills-trash)으로 옮깁니다.`, '바꾸기', true)) return bring(true, src);
        note = '가져오지 않았습니다.';
      } else note = msg;
    }
    busy = false;
    draw();
  };

  function draw() {
    const left = h(
      'aside',
      { class: 'rt-left' },
      h('p', { class: 'rt-cap' }, `스킬 ${list.length}개`),
      ...list.map((s) =>
        h(
          'button',
          { class: `rt-item${!making && open?.name === s.name ? ' on' : ''}`, onclick: () => void choose(s.name) },
          h('b', {}, s.name),
          h('span', { class: `quiet${s.problem ? ' task-blocked' : ''}` }, s.problem ?? [when(s.modified), s.files ? `파일 ${s.files}개 더` : ''].filter(Boolean).join(' · ')),
        ),
      ),
      !list.length ? h('p', { class: 'quiet small' }, '아직 스킬이 없습니다.') : null,
      h('button', { class: 'rt-add', disabled: busy || undefined, onclick: async () => (await leave()) && ((making = true), (note = ''), draw()) }, '＋ 새 스킬'),
      h('button', { class: 'rt-add', disabled: busy || undefined, onclick: () => void bring() }, '가져오기'),
      h('p', { class: 'quiet small' }, '폴더나 .skill · .zip 파일을 가져옵니다.'),
    );
    let main: HTMLElement;
    if (making) {
      const name = h('input', { type: 'text', class: 'mono', placeholder: 'slow-query-review', maxlength: '64', 'aria-label': '스킬 이름' }) as HTMLInputElement;
      const desc = h('textarea', { rows: '3', placeholder: '언제 쓰는 스킬인지. Claude는 이 설명을 보고 스킬을 쓸지 정합니다.', 'aria-label': '설명' }) as HTMLTextAreaElement;
      const make = h('button', { class: 'primary', disabled: busy || undefined }, '만들기') as HTMLButtonElement;
      make.onclick = () =>
        void run(async () => {
          const d = await backend.roofNewSkill(name.value.trim(), desc.value.trim());
          making = false;
          await reload(d.name);
          return `만들었습니다 · ${d.name}. 본문을 채워 저장하세요.`;
        });
      main = h(
        'section',
        { class: 'rt-main' },
        h('h4', {}, '새 스킬'),
        h('label', { class: 'rt-field' }, h('span', {}, '이름 · 폴더 이름이 됩니다 (영문 소문자 · 숫자 · -)'), name),
        h('label', { class: 'rt-field' }, h('span', {}, '설명'), desc),
        h('div', { class: 'buttons' }, h('button', { onclick: () => ((making = false), draw()) }, '취소'), make),
      );
      queueMicrotask(() => name.focus());
    } else if (!open) main = h('section', { class: 'rt-main' }, h('p', { class: 'quiet' }, '왼쪽에서 스킬을 고르거나 새로 만드세요.'));
    else if (hist) {
      const hs = hist;
      const pick = async (id: string) => {
        try {
          hs.body = await backend.roofSkillVersion(open!.name, id);
          hs.id = id;
        } catch (e) {
          note = errText(e);
        }
        draw();
      };
      const diff = hs.id ? lineDiff(hs.body, text) : [];
      main = h(
        'section',
        { class: 'rt-main' },
        h('h4', {}, `${open.name} · 이전 판`),
        hs.list.length
          ? h(
              'div',
              { class: 'sk-hist' },
              h(
                'div',
                { class: 'sk-vers' },
                ...hs.list.map((v) =>
                  h(
                    'button',
                    { class: `rt-item${v.id === hs.id ? ' on' : ''}`, onclick: () => void pick(v.id) },
                    h('b', {}, new Date(v.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })),
                    h('span', { class: 'quiet' }, (v.title || '설명 없음').slice(0, 40)),
                  ),
                ),
              ),
              hs.id
                ? h(
                    'div',
                    {},
                    h('p', { class: 'quiet small' }, '이 판(빨강)에서 지금 편집 중인 내용(초록)으로 바뀐 줄'),
                    h('pre', { class: 'sk-diff' }, ...diff.map((l) => h('span', { class: l.op === '-' ? 'del' : l.op === '+' ? 'add' : '' }, `${l.op} ${l.text}\n`))),
                    h('div', { class: 'buttons' }, h('button', { onclick: () => ((text = hs.body), (hist = null), (note = '이 판의 내용을 편집기에 넣었습니다. 저장해야 바뀝니다.'), draw()) }, '이 판 내용으로 되돌리기')),
                  )
                : h('p', { class: 'quiet' }, '왼쪽에서 판을 고르면 바뀐 줄을 보여 줍니다.'),
            )
          : h('p', { class: 'quiet' }, '아직 이전 판이 없습니다. 여기서 저장할 때마다 바뀌기 전 내용을 남깁니다(30개까지).'),
      );
    }
    else {
      const o = open;
      const area = h('textarea', { class: 'rs-md mono', spellcheck: 'false', 'aria-label': 'SKILL.md' }) as HTMLTextAreaElement;
      area.value = text;
      area.addEventListener('input', () => {
        text = area.value;
        const b = dlg.querySelector<HTMLButtonElement>('.buttons .primary');
        if (b) b.disabled = busy || !dirty();
      });
      area.addEventListener('keydown', (e) => {
        if (e.key === 'Tab' && !e.shiftKey) {
          // a tab in Markdown is two spaces; the focus does not leave
          e.preventDefault();
          area.setRangeText('  ', area.selectionStart, area.selectionEnd, 'end');
          area.dispatchEvent(new Event('input'));
        }
      });
      main = h(
        'section',
        { class: 'rt-main' },
        h('h4', {}, o.name),
        h('p', { class: `quiet small${o.problem ? ' task-blocked' : ''}` }, o.problem ?? (o.description || '설명이 없습니다')),
        h('label', { class: 'rt-field' }, h('span', {}, 'SKILL.md · 맨 앞 --- 머리말의 name과 description은 꼭 있어야 합니다'), area),
        o.others.length ? h('p', { class: 'quiet small' }, `함께 있는 파일: ${o.others.slice(0, 12).join(', ')}${o.others.length > 12 ? ` 외 ${o.others.length - 12}개` : ''} · 폴더 열기로 고칩니다`) : null,
      );
    }
    fill(
      dlg,
      h('h3', {}, '씨앗 보관함 · 스킬'),
      h('p', { class: 'quiet' }, `이 PC의 Claude Code 개인 스킬(${dir})입니다. 여기서 고친 스킬은 옥상의 대화와 프로젝트, 터미널의 Claude Code에서 함께 쓰입니다.`),
      h('div', { class: 'rt-body' }, left, main),
      note ? h('p', { class: /했습니다|왔습니다|었습니다/.test(note) ? 'quiet' : 'error' }, note) : null,
      h(
        'div',
        { class: 'buttons' },
        open && !making
          ? h('button', {
              class: 'rt-left-btn',
              disabled: busy || undefined,
              onclick: async () => {
                const o = open!;
                if (!(await confirmAction('스킬 치우기', `${o.name}을(를) 치울까요? 옥상 휴지통(~/.argusdesk/roof/skills-trash)으로 옮기고, 그 뒤로 Claude가 쓰지 않습니다.`, '치우기', true))) return;
                void run(async () => {
                  await backend.roofRemoveSkill(o.name);
                  open = null;
                  await reload('');
                  return '휴지통으로 옮겼습니다.';
                });
              },
            }, '치우기')
          : null,
        open && !making
          ? h('button', {
              disabled: busy || undefined,
              onclick: async () => {
                if (hist) return void ((hist = null), draw());
                try {
                  hist = { list: await backend.roofSkillVersions(open!.name), id: '', body: '' };
                  note = '';
                } catch (e) {
                  note = errText(e);
                }
                draw();
              },
            }, hist ? '편집으로' : '이전 판')
          : null,
        open && !making ? h('button', { disabled: busy || undefined, onclick: () => void backend.roofRevealSkill(open!.name).catch((e) => ((note = errText(e)), draw())) }, '폴더 열기') : null,
        h('button', { onclick: () => void close() }, '닫기'),
        open && !making
          ? h('button', {
              class: 'primary',
              disabled: busy || !dirty() || undefined,
              onclick: () =>
                void run(async () => {
                  const d = await backend.roofSaveSkill(open!.name, text);
                  hist = null;
                  list = await backend.roofSkills();
                  open = d;
                  text = d.content;
                  return '저장했습니다.';
                }),
            }, busy ? '저장하는 중' : '저장')
          : null,
      ),
    );
  }

  draw();
  dlg.showModal();
  try {
    dir = await backend.roofSkillsDir();
    await reload('');
  } catch (e) {
    note = `스킬을 읽지 못했습니다: ${errText(e)}`;
  }
  draw();
}

/**
 * Which skills a role or a chat gets: every personal skill (as in the
 * terminal), or only the ones ticked here. `changed` is told each change.
 */
export function skillPicker(list: SkillInfo[], only: boolean, picked: string[], changed: (only: boolean, picked: string[]) => void, name: string) {
  let on = only;
  let chosen = [...picked];
  const box = h('div', { class: 'sk-pick' });
  const draw = () => {
    const radio = (value: boolean, label: string) => {
      const r = h('input', { type: 'radio', name, checked: on === value || undefined }) as HTMLInputElement;
      r.addEventListener('change', () => {
        on = value;
        changed(on, chosen);
        draw();
      });
      return h('label', { class: 'sk-mode' }, r, label);
    };
    const missing = chosen.filter((n) => !list.some((s) => s.name === n));
    const rows: HTMLElement[] = [
      ...list.map((s) => {
        const c = h('input', { type: 'checkbox', checked: chosen.includes(s.name) || undefined, disabled: !!s.problem || undefined }) as HTMLInputElement;
        c.addEventListener('change', () => {
          chosen = c.checked ? [...chosen, s.name] : chosen.filter((n) => n !== s.name);
          changed(on, chosen);
        });
        return h('label', { class: 'sk-item', title: s.problem ?? s.description }, c, h('code', {}, s.name), h('span', { class: 'quiet' }, s.problem ?? s.description));
      }),
      ...missing.map((n) => {
        const c = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
        c.addEventListener('change', () => {
          chosen = chosen.filter((x) => x !== n);
          changed(on, chosen);
          draw();
        });
        return h('label', { class: 'sk-item task-blocked' }, c, h('code', {}, n), h('span', {}, '씨앗 보관함에 없음 · 이대로면 시작하지 못합니다'));
      }),
    ];
    if (!rows.length) rows.push(h('p', { class: 'quiet small' }, '씨앗 보관함에 스킬이 없습니다. 고르지 않으면 작업 폴더의 .claude/skills만 씁니다.'));
    box.replaceChildren(radio(false, '내 스킬 모두 · 터미널과 같게'), radio(true, '고른 스킬만 · 내 다른 스킬과 플러그인은 쓰지 않음'));
    if (on) box.append(h('div', { class: 'sk-list' }, ...rows));
  };
  draw();
  return box;
}

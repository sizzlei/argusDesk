// How a chat or a project is approved: every risky call asked here (the
// gate), or Claude Code's auto mode, where its classifier approves what it
// judges safe and only the rest is asked. Picked per chat and per project;
// the last pick is offered again.

import { h } from './ui';

const KEY = 'argusdesk.autoApprove';

export const AUTO_NOTE = 'Auto: Claude Code의 Auto 모드로 돌립니다. 안전하다고 본 셸 명령과 파일 쓰기는 묻지 않고 실행하고, 위험해 보이는 작업은 Claude Code가 막거나 여기서 묻습니다. MCP 서버의 도구는 계속 여기서 승인합니다. 폴더 밖 읽기·쓰기는 막히고, 읽기 전용이거나 claude.ai 커넥터를 쓰는 대화·역할은 직접 승인으로 돕니다. 자동으로 넘어간 작업은 승인 기록 없이 도구 기록만 남습니다.';

const kept = () => {
  try {
    return localStorage.getItem(KEY) === 'auto';
  } catch {
    return false;
  }
};

/** A select for the approval mode; `auto()` reads it and keeps the pick for next time. */
export function approvalPicker(id: string) {
  const sel = h('select', { id }, h('option', { value: '' }, '직접 승인 · 셸 명령과 파일 쓰기를 내가 승인'), h('option', { value: 'auto' }, 'Auto · Claude가 판단, 위험한 것만 승인')) as HTMLSelectElement;
  sel.value = kept() ? 'auto' : '';
  const note = h('p', { class: 'quiet', hidden: sel.value !== 'auto' }, AUTO_NOTE);
  sel.addEventListener('change', () => (note.hidden = sel.value !== 'auto'));
  return {
    sel,
    note,
    auto: () => {
      const on = sel.value === 'auto';
      try {
        localStorage.setItem(KEY, on ? 'auto' : 'manual');
      } catch {
        // offered as manual next time
      }
      return on;
    },
  };
}

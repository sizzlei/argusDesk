import { describe, expect, it } from 'vitest';
import { chatsOf, isChat } from './roofchat';
import type { Item } from './roofmodel';

let seq = 0;
const it_ = (runId: string, type: string, extra: Partial<Item> = {}): Item => ({ seq: ++seq, id: `e${seq}`, runId, type, actor: 'x', at: new Date(2026, 11, 4, 10, seq).toISOString(), ...extra });

describe('chatsOf', () => {
  it('builds a transcript, turns and tokens; projects are left out', () => {
    const items = [
      it_('run_1', 'run.started', { text: '프로젝트' }),
      it_('chat_a', 'chat.started', { text: '새 대화', meta: { dir: '/tmp/chat_a', scratch: true, model: 'sonnet' } }),
      it_('chat_a', 'chat.turn', { meta: { state: 'start' }, text: '안녕\n두 줄' }),
      it_('chat_a', 'tool.called', { actor: 'ag1', meta: { tool: 'Read' } }),
      it_('chat_a', 'tool.called', { actor: 'ag1', meta: { tool: 'Grep' } }),
      it_('chat_a', 'agent.output', { actor: 'ag1', text: '반갑습니다' }),
      it_('chat_a', 'agent.output', { actor: 'ag1', subject: 'result', meta: { final: true }, text: '반갑습니다' }),
      it_('chat_a', 'agent.tokens', { actor: 'ag1', meta: { in: 100, out: 50, live: true } }),
      it_('chat_a', 'agent.tokens', { actor: 'ag1', meta: { in: 300, out: 100 } }),
      it_('chat_a', 'chat.turn', { meta: { state: 'end', reason: 'done', session: 's' } }),
      it_('chat_a', 'chat.turn', { meta: { state: 'start' }, text: '파일 써 줘' }),
      it_('chat_a', 'agent.tokens', { actor: 'ag2', meta: { in: 1000 } }),
      it_('chat_a', 'gate.requested', { actor: 'ag2', subject: 'g1', meta: { tool: 'Write' }, text: JSON.stringify({ file_path: 'a.md', content: 'x' }) }),
    ];
    const [c] = chatsOf(items, [{ id: 'g1', kind: 'gate', runId: 'chat_a', role: 'gardener', at: '' }]);
    expect(c.title).toBe('안녕');
    expect(c.lines.map((l) => [l.who, l.text])).toEqual([
      ['me', '안녕\n두 줄'],
      ['tool', 'Read · Grep'],
      ['bot', '반갑습니다'],
      ['me', '파일 써 줘'],
    ]);
    expect(c.busy).toBe(true);
    expect(c.state).toBe('wait');
    expect(c.gate?.label).toBe('a.md');
    expect(c.tokens).toBe(1400);
    // an approval the core no longer waits on is not shown
    expect(chatsOf(items, [])[0].gate).toBeUndefined();
  });

  it('drops closed chats and notes a stopped turn', () => {
    const items = [
      it_('chat_b', 'chat.started', { text: '이름', meta: { dir: '/w', scratch: false } }),
      it_('chat_b', 'chat.turn', { meta: { state: 'start' }, text: 'q' }),
      it_('chat_b', 'chat.turn', { meta: { state: 'end', reason: 'canceled' } }),
      it_('chat_c', 'chat.started', { text: '닫힘' }),
      it_('chat_c', 'chat.ended'),
    ];
    const out = chatsOf(items, []);
    expect(out.map((c) => c.id)).toEqual(['chat_b']);
    expect(out[0].title).toBe('이름');
    expect(out[0].busy).toBe(false);
    expect(out[0].lines.at(-1)).toMatchObject({ who: 'note', text: '답을 멈췄습니다' });
    expect(isChat('chat_b') && !isChat('run_1')).toBe(true);
  });
  it('reads a daily routine, its runs and its MCP servers', () => {
    const items = [
      it_('chat_s', 'chat.started', { text: '어제 슬랙 요약', meta: { dir: '/tmp/s', scratch: true, mcp: ['slack'], kind: 'slack' } }),
      it_('chat_s', 'chat.routine', { meta: { at: '09:00' }, text: '{어제} 요약' }),
      it_('chat_s', 'chat.turn', { meta: { state: 'start', routine: '2026-12-04' }, text: '매일 09:00 자동 · 2026-12-03(목)' }),
      it_('chat_s', 'chat.turn', { meta: { state: 'end', reason: 'done' } }),
    ];
    const [c] = chatsOf(items, []);
    expect(c.title).toBe('어제 슬랙 요약');
    expect(c.kind).toBe('slack');
    expect(c.mcp).toEqual(['slack']);
    expect(c.routine).toEqual({ at: '09:00', prompt: '{어제} 요약', save: false, saveDir: '', days: [] });
    expect(c.ranDay).toBe('2026-12-04');
    expect(c.lines[0].who).toBe('auto');
    const [off] = chatsOf([...items, it_('chat_s', 'chat.routine', { meta: { off: true } })], []);
    expect(off.routine).toBeUndefined();
  });
});

describe('ticket chats', () => {
  it('keep the ticket; the latest answer is the note; a handoff marks it posted', async () => {
    const { liftOfChat } = await import('./roofticket');
    const items = [
      it_('chat_t', 'chat.started', { text: 'OPS-1 검토', meta: { dir: '/tmp/t', scratch: true, ticket: 'OPS-1' } }),
      it_('chat_t', 'chat.turn', { meta: { state: 'start' }, text: '티켓과 할 일' }),
      it_('chat_t', 'agent.output', { actor: 'a', text: '첫 답' }),
      it_('chat_t', 'chat.turn', { meta: { state: 'end', reason: 'done' } }),
    ];
    let [c] = chatsOf(items, []);
    expect(c.ticket).toBe('OPS-1');
    let l = liftOfChat(c);
    expect([l.ready, l.posted, l.result, l.state, l.chat]).toEqual([true, false, '첫 답', '결과 메모 대기', true]);
    items.push(it_('chat_t', 'chat.turn', { meta: { state: 'start' }, text: '더 짧게' }));
    [c] = chatsOf(items, []);
    expect(liftOfChat(c).ready).toBe(false); // answering again
    items.push(it_('chat_t', 'agent.output', { actor: 'a', text: '짧은 답' }), it_('chat_t', 'chat.turn', { meta: { state: 'end', reason: 'done' } }), it_('chat_t', 'run.handoff', { meta: { ticket: 'OPS-1' } }));
    [c] = chatsOf(items, []);
    l = liftOfChat(c);
    expect([l.result, l.posted, l.state]).toEqual(['짧은 답', true, '메모 올림']);
    expect(chatsOf([it_('chat_x', 'chat.started', { text: 'x' })], [])[0].ticket).toBeUndefined();
  });
});

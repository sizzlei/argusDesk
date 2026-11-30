// The loading screen: it covers the window from the first paint until the
// centre has its first snapshot (and the team's figures, or a few seconds
// more), so nothing half drawn shows on the way.

import type { AppState } from './types';

let done = false;
let snapAt = 0;
let slow = 0; // a timer: when it takes long, a way past the screen is offered
let shown = 0; // the share on the ring, in percent: it only goes up
let jira = 0; // how far the first reading of Jira is, 0 to 1
let stage: 'config' | 'sign' | 'jira' | 'team' = 'config';
let creep = 0; // a timer: the last stretch, the team's figures, moves on its own

/**
 * The ring's share: the settings and the sign-in a tenth, reading Jira
 * most of it, the team's figures the last stretch.
 */
function paint(at = 0) {
  const floor = Math.max({ config: 2, sign: 6, jira: 10, team: 90 }[stage], jira ? 10 + jira * 80 : 0);
  const pct = Math.min(100, Math.max(shown, at, Math.floor(floor)));
  if (pct === shown && pct) return;
  shown = pct;
  const ring = document.querySelector<HTMLElement>('#loading .loading-ring');
  const fill = ring?.querySelector<SVGCircleElement>('.fill');
  const text = document.getElementById('loading-pct');
  if (!ring || !fill || !text?.firstChild) return;
  ring.setAttribute('aria-valuenow', String(pct));
  fill.style.strokeDashoffset = String(100 - pct);
  fill.style.opacity = pct ? '1' : '0';
  text.firstChild.textContent = String(pct);
}

/** How far the app is in reading Jira, from 0 to 1. */
export function loadProgress(f: number) {
  if (done) return;
  jira = Math.max(jira, f);
  paint();
}

/** Takes the screen away. */
function lift(el: HTMLElement) {
  paint(100);
  done = true;
  window.clearTimeout(slow);
  window.clearInterval(creep);
  el.classList.add('gone');
  window.setTimeout(() => el.remove(), 400);
}

/** Says what is being waited for, or lifts the screen when there is enough to show. */
export function loading(state: AppState, hasSnap: boolean, hasGame: boolean, setupShown: boolean) {
  const el = document.getElementById('loading');
  if (!el || done) return;
  if (!slow) {
    slow = window.setTimeout(() => {
      if (done) return;
      const card = el.querySelector('.loading-card')!;
      const go = document.createElement('button');
      go.type = 'button';
      go.textContent = '그래도 들어가기';
      go.addEventListener('click', () => lift(el));
      const p = document.createElement('p');
      p.textContent = '생각보다 오래 걸리고 있습니다. 들어가서 알림과 내 상태 › 진단 정보를 확인해 보세요.';
      card.append(p, go);
    }, 20_000);
  }
  if (hasSnap && !snapAt) {
    snapAt = Date.now();
    // the team's figures may take a while: the centre opens without them after a moment
    window.setTimeout(() => loading(state, true, true, false), 2500);
  }
  if (setupShown || (hasSnap && hasGame)) return lift(el);
  stage = !state.configLoaded ? 'config' : !state.signedIn ? 'sign' : hasSnap ? 'team' : 'jira';
  // waiting on the team's figures: the ring keeps moving towards the end, never reaching it
  if (stage === 'team' && !creep) creep = window.setInterval(() => shown < 98 && paint(shown + 1), 250);
  paint();
  const text = document.getElementById('loading-text')!;
  text.textContent = { config: 'Argus에서 설정을 받는 중', sign: 'Jira에 연결하는 중', jira: 'Jira에서 상자를 읽는 중', team: '팀 기록을 불러오는 중' }[stage];
}

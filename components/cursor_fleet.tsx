// components/cursor_fleet.tsx
// A fleet of "AI agent" cursors that builds the page in real time as it
// scrolls into view. Mount it inside the container to build: any element
// in that container tagged with
// data-build="box" | "type" | "pop" stays hidden until an agent flies to it
// and builds it:
//   box  – drag a selection from top-left to bottom-right (cards, paragraphs)
//   type – write it left to right, character by character (titles, labels)
//   pop  – drop it in place with a click (tags, logos, small items)
// A tagged element nested in another tagged element waits for its parent,
// so cards are framed first and then filled.
'use client';
import * as React from 'react';
import './cursor_fleet.css';

type Mode = 'box' | 'type' | 'pop';
type Phase = 'idle' | 'travel' | 'press' | 'work' | 'release';

interface Task {
  el: HTMLElement;
  mode: Mode;
  parent: Task | null;
  state: 'pending' | 'claimed' | 'built';
  visible: boolean;
  chars: number;
  label: string;
  kids: number;
}

interface Agent {
  node: HTMLDivElement;
  status: HTMLSpanElement;
  sel: HTMLDivElement;
  tag: HTMLSpanElement;
  x: number;
  y: number;
  opacity: number;
  scale: number;
  phase: Phase;
  task: Task | null;
  t0: number;
  dur: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  arc: number;
  wanderAt: number;
}

const AGENTS = [
  { name: 'Atlas', color: '#f03a2a' },
  { name: 'Nova', color: '#2f6fde' },
  { name: 'Pixel', color: '#16a34a' },
  { name: 'Echo', color: '#d97706' },
  { name: 'Orbit', color: '#9333ea' },
  { name: 'Flux', color: '#0891b2' },
];

const VERB: Record<Mode, string> = {
  box: 'drafting',
  type: 'writing',
  pop: 'placing',
};

const ARROW_PATH =
  'M3 3L10 22L12.0513 15.8461C12.6485 14.0544 14.0544 12.6485 15.846 12.0513L22 10L3 3Z';
// Tip of the arrow, in px, for the 20px rendered icon (3/24 of 20).
const TIP = 2.5;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const easeInOut = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const easeSine = (t: number) => -(Math.cos(Math.PI * t) - 1) / 2;
const backOut = (t: number) => {
  const c = 1.70158;
  return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
};

function startPoint(r: DOMRect, mode: Mode): [number, number] {
  if (mode === 'box') return [r.left, r.top];
  if (mode === 'type') return [r.left, r.top + r.height / 2];
  return [r.left + r.width / 2, r.top + r.height / 2];
}

function workDuration(t: Task, r: DOMRect, viewH: number): number {
  // A container taller than the screen only gets a quick frame: its
  // children are what the visitor is waiting for.
  if (t.mode === 'box' && r.height > viewH * 0.7) return 420;
  if (t.mode === 'box') return clamp(Math.sqrt(r.width * r.height) * 1.5, 380, 950);
  if (t.mode === 'type') return clamp(t.chars * 28, 260, 820);
  return 300;
}

function describe(el: HTMLElement): string {
  const tag = el.tagName.toLowerCase();
  const cls = el.classList[0];
  return cls ? `<${tag}.${cls}>` : `<${tag}>`;
}

function reveal(t: Task, p: number) {
  const s = t.el.style;
  if (t.mode === 'box') {
    s.opacity = '1';
    const q = ((1 - p) * 100).toFixed(2);
    s.clipPath = `inset(0 ${q}% ${q}% 0)`;
  } else if (t.mode === 'type') {
    s.opacity = '1';
    // Step by character so it reads as typing rather than a wipe.
    const n = Math.max(t.chars, 1);
    const stepped = Math.ceil(p * n) / n;
    s.clipPath = `inset(0 ${((1 - stepped) * 100).toFixed(2)}% 0 0)`;
  } else {
    s.opacity = String(clamp(p * 1.6, 0, 1));
    s.transform = `scale(${(0.55 + 0.45 * backOut(p)).toFixed(3)})`;
  }
}

function finish(t: Task) {
  t.state = 'built';
  const s = t.el.style;
  s.removeProperty('opacity');
  s.removeProperty('clip-path');
  s.removeProperty('transform');
  t.el.setAttribute('data-built', '');
}

const useIsoLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

export default function CursorFleet() {
  const overlayRef = React.useRef<HTMLDivElement>(null);

  useIsoLayoutEffect(() => {
    // The parent's own ref is not attached yet when this layout effect runs,
    // so take the container from the DOM.
    const overlay = overlayRef.current;
    const root = overlay?.parentElement;
    if (!root || !overlay) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    // ── Tasks ───────────────────────────────────────────────
    const els = Array.from(root.querySelectorAll<HTMLElement>('[data-build]'));
    if (els.length === 0) return;
    const byEl = new Map<Element, Task>();
    const tasks: Task[] = els.map((el) => {
      // Strict Mode runs this effect twice in dev, and the first cleanup
      // marks everything built: start again from a clean slate.
      el.removeAttribute('data-built');
      const raw = el.getAttribute('data-build');
      const mode: Mode = raw === 'type' || raw === 'pop' ? raw : 'box';
      const t: Task = {
        el,
        mode,
        parent: null,
        state: 'pending',
        visible: false,
        chars: Math.min((el.textContent || '').trim().length, 48),
        label: describe(el),
        kids: 0,
      };
      byEl.set(el, t);
      return t;
    });
    for (const t of tasks) {
      const p = t.el.parentElement?.closest('[data-build]');
      t.parent = p ? byEl.get(p) ?? null : null;
      if (t.parent) t.parent.kids++;
    }
    root.classList.add('fleet-armed');

    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const t = byEl.get(e.target);
          if (!t) continue;
          t.visible = e.isIntersecting;
          // Scrolled past before anyone got to it: build it silently so
          // nothing above the fold is left missing.
          const top = e.rootBounds ? e.rootBounds.top : 0;
          if (!e.isIntersecting && t.state === 'pending' && e.boundingClientRect.bottom < top) {
            finish(t);
          }
        }
      },
      { rootMargin: '0px 0px -6% 0px', threshold: 0 },
    );
    tasks.forEach((t) => io.observe(t.el));

    // ── Agents ──────────────────────────────────────────────
    const count = window.matchMedia('(max-width: 880px)').matches ? 4 : AGENTS.length;
    const clip0 = root.getBoundingClientRect();
    const agents: Agent[] = AGENTS.slice(0, count).map((a, i) => {
      const sel = document.createElement('div');
      sel.className = 'fleet-sel';
      sel.style.setProperty('--c', a.color);
      const tag = document.createElement('span');
      tag.className = 'fleet-sel-tag';
      sel.appendChild(tag);

      const node = document.createElement('div');
      node.className = 'fleet-agent';
      node.style.setProperty('--c', a.color);
      node.innerHTML =
        `<svg class="fleet-arrow" viewBox="0 0 24 24" aria-hidden="true">` +
        `<path d="${ARROW_PATH}" fill="${a.color}" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>` +
        `<span class="fleet-label">${a.name}<span class="fleet-status"></span></span>`;
      const status = node.querySelector('.fleet-status') as HTMLSpanElement;

      overlay.appendChild(sel);
      overlay.appendChild(node);

      // Fly in from just below the visible area, spread across it.
      const vw = Math.min(clip0.right, window.innerWidth) - Math.max(clip0.left, 0);
      const x = Math.max(clip0.left, 0) + vw * (0.15 + (0.7 * i) / Math.max(count - 1, 1));
      const y = Math.min(clip0.bottom, window.innerHeight) + 40 + (i % 2) * 30;
      return {
        node,
        status,
        sel,
        tag,
        x,
        y,
        opacity: 1,
        scale: 1,
        phase: 'idle',
        task: null,
        t0: 0,
        dur: 0,
        fromX: x,
        fromY: y,
        toX: x,
        toY: y,
        arc: i % 2 ? 1 : -1,
        wanderAt: 0,
      };
    });

    // ── Loop ────────────────────────────────────────────────
    let raf = 0;
    let last = performance.now();
    let lastBusy = last;

    const frame = (now: number) => {
      const dt = Math.min(now - last, 64);
      last = now;

      // Visible part of the root: agents and selections are clipped to it.
      const rr = root.getBoundingClientRect();
      const cl = Math.max(rr.left, 0);
      const ct = Math.max(rr.top, 0);
      const cr = Math.min(rr.right, window.innerWidth);
      const cb = Math.min(rr.bottom, window.innerHeight);
      const os = overlay.style;
      os.left = `${cl}px`;
      os.top = `${ct}px`;
      os.width = `${Math.max(cr - cl, 0)}px`;
      os.height = `${Math.max(cb - ct, 0)}px`;
      const cx = (v: number) => clamp(v, cl + 4, cr - 8);
      const cy = (v: number) => clamp(v, ct + 4, cb - 8);

      const eligible = tasks.filter(
        (t) => t.state === 'pending' && t.visible && (!t.parent || t.parent.state === 'built'),
      );
      // The more there is to build, the faster the fleet works.
      const speed = 1 + Math.min(eligible.length / 7, 2.2);

      // Hand work to idle agents. Favour what is near the agent, containers
      // (they unlock their children), and spots no other agent is working
      // on, with a light pull towards document order.
      for (const a of agents) {
        if (a.phase !== 'idle') continue;
        const pool = eligible.filter((t) => t.state === 'pending').slice(0, 40);
        if (pool.length === 0) break;
        const taken: [number, number][] = [];
        for (const o of agents) {
          if (o.task) taken.push(startPoint(o.task.el.getBoundingClientRect(), o.task.mode));
        }
        let best = pool[0];
        let bestD = 0;
        let bestScore = Infinity;
        pool.forEach((t, rank) => {
          const [sx, sy] = startPoint(t.el.getBoundingClientRect(), t.mode);
          const d = Math.hypot(sx - a.x, sy - a.y);
          let crowd = 0;
          for (const [ox, oy] of taken) if (Math.hypot(sx - ox, sy - oy) < 170) crowd++;
          const score = d + rank * 4 + crowd * 160 - (t.kids > 0 ? 260 : 0);
          if (score < bestScore) {
            bestScore = score;
            bestD = d;
            best = t;
          }
        });
        best.state = 'claimed';
        a.task = best;
        a.phase = 'travel';
        a.t0 = now;
        a.fromX = a.x;
        a.fromY = a.y;
        a.dur = clamp(bestD * 0.8, 200, 620) / speed;
        a.arc = Math.random() < 0.5 ? -1 : 1;
        a.status.textContent = ` · ${VERB[best.mode]}`;
      }

      let busy = eligible.length > 0;

      for (const a of agents) {
        const t = a.task;
        const sel = a.sel;

        if (t && !t.visible) {
          // Scrolled away mid-build: finish it at once and move on.
          finish(t);
          a.task = null;
          a.phase = 'idle';
          a.status.textContent = '';
          sel.classList.remove('is-on');
        }

        if (a.task) {
          busy = true;
          const task = a.task;
          const r = task.el.getBoundingClientRect();
          const el = now - a.t0;

          if (a.phase === 'travel') {
            const p = clamp(el / a.dur, 0, 1);
            const e = easeInOut(p);
            const [tx, ty] = startPoint(r, task.mode);
            const gx = cx(tx);
            const gy = cy(ty);
            const dx = gx - a.fromX;
            const dy = gy - a.fromY;
            const len = Math.hypot(dx, dy) || 1;
            const bend = Math.sin(Math.PI * e) * Math.min(len * 0.18, 46) * a.arc;
            a.x = a.fromX + dx * e + (-dy / len) * bend;
            a.y = a.fromY + dy * e + (dx / len) * bend;
            if (p >= 1) {
              a.phase = 'press';
              a.t0 = now;
            }
          } else if (a.phase === 'press') {
            const [tx, ty] = startPoint(r, task.mode);
            a.x = cx(tx);
            a.y = cy(ty);
            a.scale = 0.84;
            if (el > 90) {
              a.phase = 'work';
              a.t0 = now;
              a.dur = workDuration(task, r, cb - ct) / speed;
              sel.className = `fleet-sel is-on${
                task.mode === 'type' ? ' is-caret' : task.mode === 'pop' ? ' is-ring' : ''
              }`;
            }
          } else if (a.phase === 'work') {
            const p = clamp(el / a.dur, 0, 1);
            reveal(task, p);
            const ss = sel.style;
            if (task.mode === 'box') {
              const e = easeSine(p);
              a.x = cx(r.left + r.width * e);
              a.y = cy(r.top + r.height * e);
              const w = r.width * e;
              const h = r.height * e;
              ss.transform = `translate(${r.left - cl}px, ${r.top - ct}px)`;
              ss.width = `${w}px`;
              ss.height = `${h}px`;
              a.tag.textContent = `${task.label} ${Math.round(w)}×${Math.round(h)}`;
            } else if (task.mode === 'type') {
              const n = Math.max(task.chars, 1);
              const stepped = Math.ceil(p * n) / n;
              const x = r.left + r.width * stepped;
              a.x = cx(x + 2);
              a.y = cy(r.top + r.height / 2);
              ss.transform = `translate(${x - cl}px, ${r.top - ct}px)`;
              ss.width = '2px';
              ss.height = `${r.height}px`;
            } else {
              const jig = Math.sin(p * Math.PI * 3) * 2 * (1 - p);
              a.x = cx(r.left + r.width / 2 + jig);
              a.y = cy(r.top + r.height / 2);
              ss.transform = `translate(${r.left - cl - 4}px, ${r.top - ct - 4}px)`;
              ss.width = `${r.width + 8}px`;
              ss.height = `${r.height + 8}px`;
            }
            if (p >= 1) {
              a.phase = 'release';
              a.t0 = now;
            }
          } else if (a.phase === 'release') {
            a.scale = 1;
            if (el > 70 / speed) {
              finish(task);
              sel.classList.remove('is-on');
              a.task = null;
              a.phase = 'idle';
              a.status.textContent = '';
              a.wanderAt = now + 300;
            }
          }
        } else {
          // Idle: drift a little near where the agent stopped.
          a.scale = 1;
          if (now >= a.wanderAt) {
            a.fromX = a.x;
            a.fromY = a.y;
            a.toX = clamp(a.x + (Math.random() - 0.5) * 220, cl + 40, cr - 120);
            a.toY = clamp(a.y + (Math.random() - 0.5) * 160, ct + 40, cb - 60);
            a.t0 = now;
            a.dur = 1200;
            a.wanderAt = now + 1500 + Math.random() * 1800;
          }
          const p = clamp((now - a.t0) / a.dur, 0, 1);
          const e = easeInOut(p);
          a.x = a.fromX + (a.toX - a.fromX) * e;
          a.y = a.fromY + (a.toY - a.fromY) * e;
        }
      }

      if (busy) lastBusy = now;
      // Fade the fleet out once there is nothing left on screen to build,
      // and back in when the next section scrolls into view.
      const target = now - lastBusy < 1400 ? 1 : 0;
      for (const a of agents) {
        a.opacity += (target - a.opacity) * Math.min(dt / (target ? 140 : 380), 1);
        const ns = a.node.style;
        ns.opacity = a.opacity.toFixed(3);
        // Near the right edge, hang the name tag on the other side.
        a.node.classList.toggle('is-flip', a.x > cr - 140);
        ns.transform = `translate3d(${(a.x - cl - TIP).toFixed(1)}px, ${(a.y - ct - TIP).toFixed(1)}px, 0) scale(${a.scale})`;
      }

      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      tasks.forEach((t) => t.state !== 'built' && finish(t));
      root.classList.remove('fleet-armed');
      overlay.replaceChildren();
    };
  }, []);

  return <div ref={overlayRef} className="fleet-overlay" aria-hidden="true" />;
}

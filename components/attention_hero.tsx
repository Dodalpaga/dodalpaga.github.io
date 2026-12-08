'use client';

/*
 * Attention hero: the landing portrait seen through a vision transformer.
 *
 * The portrait is cut into a 24 × 24 grid of patches (tokens). One query
 * patch follows the pointer (or drifts on its own), and a heat map shows how
 * strongly every other patch "attends" to it under one of four heads. Three
 * detection boxes sit on the face, hands and watch; each one is a link to a
 * page of the site.
 *
 * Everything is drawn on two canvases laid exactly over the static <Image>
 * that the page renders first: WebGL for the patches, 2D for the boxes. If
 * WebGL is missing or the visitor prefers reduced motion, the engine never
 * starts and the static image stays.
 */

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useThemeContext } from '@/context/ThemeContext';
import './attention_hero.css';

type Props = {
  src: string;
  /** Called once the first frame is drawn, so the page can fade the static image out. */
  onLive?: () => void;
};

type Feature = { r: number; g: number; b: number; l: number; a: number };
type Rect = {
  k: string;
  to: string;
  href: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

const IS = 1024; // texture side the portrait is sampled at
const G = 24; // patches per side
const HEADS = ['Colour', 'Neighbourhood', 'Brightness', 'Symmetry'];
const HEAD_MS = 6000;

// Detections double as navigation: each box leads to a page of the site.
// u, v, w, h are fractions of the portrait square.
const BOXES = [
  { k: 'watch', u: 0.72, v: 0.68, w: 0.1, h: 0.09, c: '#d9900b', conf: '0.87', to: 'Blog', href: '/blog' },
  { k: 'hands', u: 0.39, v: 0.61, w: 0.29, h: 0.14, c: '#2f9fde', conf: '0.91', to: 'Projects', href: '/projects' },
  { k: 'face', u: 0.37, v: 0.28, w: 0.27, h: 0.33, c: '#f03a2a', conf: '0.95', to: 'Profile', href: '/profile' },
];

const QV = `attribute vec2 a_q;varying vec2 v_uv;
void main(){v_uv=vec2(a_q.x*0.5+0.5,0.5-a_q.y*0.5);gl_Position=vec4(a_q,0.0,1.0);}`;

// u_aux holds one texel per patch: r = attention weight, a = entrance progress.
const F_ATTN = `precision highp float;
uniform sampler2D u_tex;uniform sampler2D u_aux;
uniform vec2 u_res;uniform vec3 u_rect;uniform float u_dark;uniform float u_G;uniform vec2 u_q;
varying vec2 v_uv;
vec3 un(vec4 c){return c.rgb/max(c.a,0.001);}
float lum(vec3 c){return dot(c,vec3(0.3,0.59,0.11));}
vec3 ramp(float t,vec3 a,vec3 b,vec3 c,vec3 d){t=clamp(t,0.0,1.0)*3.0;return t<1.0?mix(a,b,t):(t<2.0?mix(b,c,t-1.0):mix(c,d,t-2.0));}
vec3 thermal(float t){return ramp(t,vec3(0.05,0.02,0.15),vec3(0.55,0.08,0.55),vec3(0.98,0.35,0.12),vec3(1.0,0.95,0.55));}
void main(){
  vec2 p=v_uv*u_res;vec2 uv=(p-u_rect.xy)/u_rect.z;
  if(uv.x<0.0||uv.x>1.0||uv.y<0.0||uv.y>1.0){gl_FragColor=vec4(0.0);return;}
  vec2 cell=floor(uv*u_G);vec2 f=fract(uv*u_G);
  vec4 ax=texture2D(u_aux,(cell+0.5)/u_G);
  float rv=ax.a;
  if(rv<0.999){
    vec2 ff=(f-0.5)/max(rv,0.001)+0.5;
    if(rv<0.01||ff.x<0.0||ff.x>1.0||ff.y<0.0||ff.y>1.0){gl_FragColor=vec4(0.0);return;}
    uv=(cell+ff)/u_G;f=ff;
  }
  vec4 c=texture2D(u_tex,uv);vec3 rgb=un(c);
  float w=ax.r;
  vec3 base=mix(vec3(lum(rgb)),rgb,0.4)*mix(1.0,0.8,u_dark);
  vec3 col=mix(base,thermal(0.25+w*0.75),smoothstep(0.03,0.6,w)*0.92);
  float a=c.a;
  vec2 dp=min(f,1.0-f)*u_rect.z/u_G*rv;
  float solid=step(0.05,a);
  float line=(1.0-step(0.6,min(dp.x,dp.y)))*solid*0.28;
  float flash=(1.0-rv)*(1.0-step(1.2,min(dp.x,dp.y)))*solid;
  vec3 lc=mix(vec3(0.1,0.2,0.32),vec3(0.94,0.91,0.85),u_dark);
  col=mix(col,lc,max(line,flash));
  float isQ=step(abs(cell.x-u_q.x)+abs(cell.y-u_q.y),0.5);
  float qe=isQ*(1.0-step(2.0,min(dp.x,dp.y)));
  vec4 o=vec4(col*a,a);
  o=mix(o,vec4(0.94,0.23,0.16,1.0),qe);
  gl_FragColor=o;
}`;

export default function AttentionHero({ src, onLive }: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const hudRef = useRef<HTMLCanvasElement>(null);
  const readoutRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const { theme } = useThemeContext();

  // The engine reads these through refs so it never has to restart.
  const darkRef = useRef(theme === 'dark');
  const routerRef = useRef(router);
  const onLiveRef = useRef(onLive);
  darkRef.current = theme === 'dark';
  routerRef.current = router;
  onLiveRef.current = onLive;

  useEffect(() => {
    const stage = stageRef.current;
    const glc = glRef.current;
    const hud = hudRef.current;
    const readout = readoutRef.current;
    if (!stage || !glc || !hud || !readout) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const gl = glc.getContext('webgl', {
      premultipliedAlpha: true,
      alpha: true,
      antialias: false,
    });
    const hx = hud.getContext('2d');
    if (!gl || !hx) return;

    let disposed = false;
    let raf = 0;
    let W = 0;
    let H = 0;
    let DPR = 1;
    let R = { x: 0, y: 0, s: 1 };
    let T0 = 0;
    const mouse = { x: -9999, y: -9999, in: false };
    const mono =
      getComputedStyle(stage).getPropertyValue('--font-dm-mono').trim() ||
      '"DM Mono", monospace';

    /* ---------- WebGL setup ---------- */
    const shaders: WebGLShader[] = [];
    const prog = gl.createProgram()!;
    for (const [type, source] of [
      [gl.VERTEX_SHADER, QV],
      [gl.FRAGMENT_SHADER, F_ATTN],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.error(gl.getShaderInfoLog(s));
      }
      gl.attachShader(prog, s);
      shaders.push(s);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    const uni = (n: string) => gl.getUniformLocation(prog, n);
    const loc = {
      tex: uni('u_tex'),
      aux: uni('u_aux'),
      res: uni('u_res'),
      rect: uni('u_rect'),
      dark: uni('u_dark'),
      G: uni('u_G'),
      q: uni('u_q'),
    };
    const aQ = gl.getAttribLocation(prog, 'a_q');

    const bufQ = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, bufQ);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );

    const makeTex = (filter: number) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    const tex = makeTex(gl.LINEAR);
    const texAtt = makeTex(gl.NEAREST);

    /* ---------- attention state ---------- */
    const FE: Feature[] = [];
    const AW = new Float32Array(G * G); // smoothed weights
    const AT = new Float32Array(G * G); // target weights
    const AB = new Uint8Array(G * G * 2); // texture bytes
    const APPEAR = new Float32Array(G * G);
    const ATT = {
      qx: 12,
      qy: 8,
      head: 0,
      pin: null as [number, number] | null,
      rects: [] as Rect[],
      hover: null as Rect | null,
      down: null as Rect | null,
    };

    // Patches land from the face outwards, with a little jitter.
    for (let j = 0; j < G * G; j++) {
      APPEAR[j] =
        120 +
        Math.hypot((j % G) - 12, Math.floor(j / G) - 10) * 38 +
        Math.random() * 260;
    }

    function buildFeatures(px: Uint8ClampedArray) {
      // Patch edges fall between pixels (1024 / 24): round them, or reads go NaN.
      const cs = IS / G;
      for (let gy = 0; gy < G; gy++) {
        for (let gx = 0; gx < G; gx++) {
          let r = 0, g = 0, b = 0, a = 0, n = 0;
          const y0 = Math.floor(gy * cs), y1 = Math.floor((gy + 1) * cs);
          const x0 = Math.floor(gx * cs), x1 = Math.floor((gx + 1) * cs);
          for (let y = y0; y < y1; y += 3) {
            for (let x = x0; x < x1; x += 3) {
              const i = (y * IS + x) * 4, w = px[i + 3];
              r += px[i] * w; g += px[i + 1] * w; b += px[i + 2] * w; a += w; n++;
            }
          }
          const k = Math.max(a, 1) * 255;
          const fr = r / k, fg = g / k, fb = b / k;
          FE.push({ r: fr, g: fg, b: fb, l: 0.3 * fr + 0.59 * fg + 0.11 * fb, a: a / n / 255 });
        }
      }
    }

    const patchOf = (x: number, y: number): [number, number] => [
      Math.max(0, Math.min(G - 1, Math.floor(((x - R.x) / R.s) * G))),
      Math.max(0, Math.min(G - 1, Math.floor(((y - R.y) / R.s) * G))),
    ];

    function headWeight(h: number, f: Feature, q: Feature, x: number, y: number) {
      const sd = Math.hypot(x - ATT.qx, y - ATT.qy);
      if (h === 0) {
        const cd = (f.r - q.r) ** 2 + (f.g - q.g) ** 2 + (f.b - q.b) ** 2;
        return Math.exp(-cd / 0.012) * Math.exp(-sd / 6);
      }
      if (h === 1) return Math.exp((-sd * sd) / 10);
      if (h === 2) {
        const ld = f.l - q.l;
        return Math.exp((-ld * ld) / 0.0025) * (0.6 + 0.4 * Math.exp(-sd / 14));
      }
      const md = Math.hypot(x - (G - 1 - ATT.qx), y - ATT.qy);
      return Math.exp((-md * md) / 3) + 0.6 * Math.exp((-sd * sd) / 2);
    }

    const hitBox = (x: number, y: number) =>
      ATT.rects.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) || null;

    /* ---------- nav highlight ---------- */
    let navLit: string | null = null;
    function setNavHighlight(href: string | null) {
      if (href === navLit) return;
      navLit = href;
      document.querySelectorAll<HTMLAnchorElement>('.navbar-pill a[href]').forEach((a) => {
        a.classList.toggle('attn-nav-hl', a.getAttribute('href') === href);
      });
    }

    /* ---------- desktop readout ---------- */
    const roLines = readout.querySelector('.attn-readout-lines') as HTMLDivElement;
    let roKey = '';
    function setReadout(lines: string[]) {
      const key = lines.join('|');
      if (key === roKey) return;
      roKey = key;
      roLines.replaceChildren(
        ...lines.map((l) => {
          const s = document.createElement('span');
          s.textContent = l;
          return s;
        })
      );
    }

    /* ---------- HUD helpers ---------- */
    function chip(text: string, x: number, y: number, color: string) {
      hx!.font = `500 11px ${mono}`;
      hx!.textBaseline = 'middle';
      const w = hx!.measureText(text).width + 10;
      hx!.fillStyle = color;
      hx!.fillRect(x, y - 18, w, 16);
      hx!.fillStyle = '#fff';
      hx!.fillText(text, x + 5, y - 10);
    }

    /* ---------- geometry ---------- */
    function resize() {
      W = stage!.clientWidth;
      H = stage!.clientHeight;
      DPR = Math.min(window.devicePixelRatio || 1, 2);
      // Same box as the static image: a square as tall as the stage, centred.
      R = { s: H, x: (W - H) / 2, y: 0 };
      for (const c of [glc!, hud!]) {
        c.width = Math.round(W * DPR);
        c.height = Math.round(H * DPR);
      }
    }

    /* ---------- frame ---------- */
    function frame(now: number) {
      if (disposed) return;
      const t = now - T0;
      const dark = darkRef.current;

      const h = Math.floor(Math.max(0, t - 1500) / HEAD_MS) % HEADS.length;
      ATT.head = h;

      const over = mouse.in && mouse.x > R.x && mouse.x < R.x + R.s;
      let qx: number, qy: number;
      if (over) [qx, qy] = patchOf(mouse.x, mouse.y);
      else if (ATT.pin) [qx, qy] = ATT.pin;
      else
        [qx, qy] = patchOf(
          R.x + (0.5 + 0.17 * Math.sin(now / 1900)) * R.s,
          R.y + (0.44 + 0.22 * Math.sin(now / 2700 + 1)) * R.s
        );
      if (FE[qy * G + qx].a > 0.1) {
        ATT.qx = qx;
        ATT.qy = qy;
      }
      const q = FE[ATT.qy * G + ATT.qx];

      let max = 1e-6;
      for (let j = 0; j < G * G; j++) {
        const f = FE[j];
        if (f.a < 0.08) {
          AT[j] = 0;
          continue;
        }
        AT[j] =
          f.a *
          headWeight(ATT.head, f, q, j % G, Math.floor(j / G)) *
          (0.85 + 0.15 * Math.sin(now / 380 + j * 1.7));
        if (AT[j] > max) max = AT[j];
      }
      const heat = Math.min(1, Math.max(0, (t - 1000) / 600));
      let hot = 0;
      for (let j = 0; j < G * G; j++) {
        AW[j] += (Math.pow(AT[j] / max, 0.8) * heat - AW[j]) * 0.18;
        if (AW[j] > 0.5) hot++;
        const rv = Math.min(1, Math.max(0, (t - APPEAR[j]) / 240));
        AB[j * 2] = AW[j] * 255;
        AB[j * 2 + 1] = (1 - (1 - rv) ** 3) * 255;
      }

      // Patches
      gl!.viewport(0, 0, glc!.width, glc!.height);
      gl!.clearColor(0, 0, 0, 0);
      gl!.clear(gl!.COLOR_BUFFER_BIT);
      gl!.enable(gl!.BLEND);
      gl!.blendFunc(gl!.ONE, gl!.ONE_MINUS_SRC_ALPHA);
      gl!.useProgram(prog);
      gl!.bindTexture(gl!.TEXTURE_2D, texAtt);
      gl!.pixelStorei(gl!.UNPACK_ALIGNMENT, 1);
      gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.LUMINANCE_ALPHA, G, G, 0, gl!.LUMINANCE_ALPHA, gl!.UNSIGNED_BYTE, AB);
      gl!.bindBuffer(gl!.ARRAY_BUFFER, bufQ);
      gl!.enableVertexAttribArray(aQ);
      gl!.vertexAttribPointer(aQ, 2, gl!.FLOAT, false, 0, 0);
      gl!.activeTexture(gl!.TEXTURE0);
      gl!.bindTexture(gl!.TEXTURE_2D, tex);
      gl!.uniform1i(loc.tex, 0);
      gl!.activeTexture(gl!.TEXTURE1);
      gl!.bindTexture(gl!.TEXTURE_2D, texAtt);
      gl!.uniform1i(loc.aux, 1);
      gl!.activeTexture(gl!.TEXTURE0);
      gl!.uniform2f(loc.res, W, H);
      gl!.uniform3f(loc.rect, R.x, R.y, R.s);
      gl!.uniform1f(loc.dark, dark ? 1 : 0);
      gl!.uniform1f(loc.G, G);
      gl!.uniform2f(loc.q, ATT.qx, ATT.qy);
      gl!.drawArrays(gl!.TRIANGLES, 0, 6);

      // Detection boxes
      hx!.setTransform(DPR, 0, 0, DPR, 0, 0);
      hx!.clearRect(0, 0, W, H);
      ATT.rects = [];
      BOXES.slice()
        .reverse()
        .forEach((bx, i) => {
          const at = t - 1400 - i * 320;
          if (at < 0) return;
          const x = Math.max(R.x + bx.u * R.s, 4);
          const y = Math.max(R.y + bx.v * R.s, 96);
          const w = bx.w * R.s;
          const hh = Math.min(bx.h * R.s, H - y - 2);
          // On narrow screens the portrait overflows the sides: a box cut by
          // the edge reads as a glitch, so leave it out.
          if (x + w > W - 4) return;
          const hov = ATT.hover?.k === bx.k;
          ATT.rects.push({ k: bx.k, to: bx.to, href: bx.href, x, y, w, h: hh });
          const alpha = Math.min(1, at / 250);
          hx!.globalAlpha = alpha;
          if (hov) {
            hx!.fillStyle = bx.c;
            hx!.globalAlpha = alpha * 0.14;
            hx!.fillRect(x, y, w, hh);
            hx!.globalAlpha = alpha;
          }
          hx!.strokeStyle = bx.c;
          hx!.lineWidth = hov ? 2.5 : 1.5;
          hx!.strokeRect(x, y, w, hh);
          chip(
            `${bx.k} ${bx.conf} → ${bx.to}`.slice(0, Math.max(1, Math.floor(at / 26))),
            x - 0.75,
            y,
            bx.c
          );
          hx!.globalAlpha = 1;
        });
      // Smallest first, so a box nested in a bigger one wins the hit test.
      ATT.rects.sort((a, b) => a.w * a.h - b.w * b.h);

      setReadout([
        `ViT · 576 tokens · ${HEADS.length} heads`,
        `Head ${ATT.head + 1}/${HEADS.length} · ${HEADS[ATT.head]}`,
        `Token [${ATT.qx}, ${ATT.qy}] · ${hot} tokens above 0.5`,
        'Click a box to open its page',
      ]);

      raf = requestAnimationFrame(frame);
    }

    /* ---------- events ---------- */
    function local(e: PointerEvent) {
      const r = stage!.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top] as const;
    }
    function onMove(e: PointerEvent) {
      [mouse.x, mouse.y] = local(e);
      mouse.in = true;
      const b = e.pointerType === 'mouse' ? hitBox(mouse.x, mouse.y) : null;
      ATT.hover = b;
      setNavHighlight(b ? b.href : null);
      hud!.style.cursor = b ? 'pointer' : '';
    }
    function onLeave() {
      mouse.in = false;
      ATT.hover = null;
      setNavHighlight(null);
      hud!.style.cursor = '';
    }
    function onDown(e: PointerEvent) {
      const [x, y] = local(e);
      ATT.down = hitBox(x, y);
    }
    function onUp(e: PointerEvent) {
      const [x, y] = local(e);
      const b = hitBox(x, y);
      if (b && ATT.down?.k === b.k) {
        routerRef.current.push(b.href);
        return;
      }
      // On touch there is no hover: a tap pins the query patch instead.
      if (e.pointerType !== 'mouse') {
        ATT.pin = patchOf(x, y);
        mouse.in = false;
      }
    }
    hud.addEventListener('pointermove', onMove);
    hud.addEventListener('pointerleave', onLeave);
    hud.addEventListener('pointerdown', onDown);
    hud.addEventListener('pointerup', onUp);
    const ro = new ResizeObserver(resize);
    ro.observe(stage);

    /* ---------- start ---------- */
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (disposed) return;
      const c = document.createElement('canvas');
      c.width = c.height = IS;
      const cx = c.getContext('2d', { willReadFrequently: true });
      if (!cx) return;
      cx.drawImage(img, 0, 0, IS, IS);
      buildFeatures(cx.getImageData(0, 0, IS, IS).data);

      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

      resize();
      T0 = performance.now();
      stage.classList.add('is-live');
      onLiveRef.current?.();
      raf = requestAnimationFrame(frame);
    };
    img.src = src;

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      img.onload = null;
      ro.disconnect();
      hud.removeEventListener('pointermove', onMove);
      hud.removeEventListener('pointerleave', onLeave);
      hud.removeEventListener('pointerdown', onDown);
      hud.removeEventListener('pointerup', onUp);
      setNavHighlight(null);
      stage.classList.remove('is-live');
      // Free GPU objects; the context itself stays, since Strict Mode
      // remounts on the same canvas and a lost context would not come back.
      gl.deleteTexture(tex);
      gl.deleteTexture(texAtt);
      gl.deleteBuffer(bufQ);
      gl.deleteProgram(prog);
      shaders.forEach((s) => gl.deleteShader(s));
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      hx.setTransform(1, 0, 0, 1, 0, 0);
      hx.clearRect(0, 0, hud.width, hud.height);
    };
  }, [src]);

  return (
    <div ref={stageRef} className="attn-stage">
      <canvas ref={glRef} className="attn-canvas" aria-hidden="true" />
      <canvas ref={hudRef} className="attn-canvas attn-hud" aria-hidden="true" />
      <div ref={readoutRef} className="attn-readout" aria-hidden="true">
        <div className="attn-readout-lines" />
      </div>
    </div>
  );
}

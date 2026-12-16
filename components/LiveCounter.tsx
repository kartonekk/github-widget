"use client";

// Live download counter (the site's homepage): Modrinth + CurseForge totals, polled from the
// viewer's browser (see lib/live-downloads.ts), rolled up odometer-style,
// with confetti when the total passes a number set in the settings menu.

import { useCallback, useEffect, useRef, useState } from "react";
import { AUTHOR_CONFIG } from "@/lib/projects.config";
import {
  fetchCurseForgeTotal,
  fetchModrinthTotal,
  parseCurseForge,
  parseModrinth,
  type SourceResult,
} from "@/lib/live-downloads";
import s from "./live-counter.module.css";

interface Settings {
  modrinth: string; // Modrinth username, project slug, or link
  curseforge: string; // CurseForge project links, one per line
  from: string; // progress bar start
  goal: string; // progress bar end
  confetti: string; // confetti fires when the total reaches this
  interval: string; // seconds between refreshes
  live: string; // "on": keep ticking between updates at the measured rate
}

const DEFAULTS: Settings = {
  modrinth: AUTHOR_CONFIG.modrinthUser,
  curseforge: AUTHOR_CONFIG.projects
    .filter((p) => p.curseforge)
    .map((p) => `https://www.curseforge.com/minecraft/${p.curseforge!.category}/${p.curseforge!.slug}`)
    .join("\n"),
  from: "0",
  goal: "100000",
  confetti: "100000",
  interval: "1",
  live: "on",
};

const STORAGE_KEY = "live-counter-settings-v2"; // v1 saved every field, which pinned old defaults
const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const num = (v: string, fallback: number) => {
  const n = Number(v.replace(/[.\s,]/g, ""));
  return Number.isFinite(n) ? n : fallback;
};

/* ---------- odometer ---------- */

function Odometer({ value, pop }: { value: number | null; pop: number }) {
  if (value === null) return <div className={`${s.num} ${s.placeholder}`}>—</div>;
  const str = fmt(value);
  return (
    <div className={`${s.num} ${pop ? s.pop : ""}`} key={pop} aria-label={str}>
      {[...str].map((ch, i) =>
        ch === "." ? (
          <span className={s.dot} key={`d${str.length - i}`}>
            .
          </span>
        ) : (
          // keyed from the right so digits keep their column when the number grows a digit
          <span className={s.slot} key={`s${str.length - i}`} aria-hidden>
            <span className={s.col} style={{ transform: `translateY(-${Number(ch) * 1.15}em)` }}>
              {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                <span key={d}>{d}</span>
              ))}
            </span>
          </span>
        )
      )}
    </div>
  );
}

/* ---------- confetti ---------- */

interface Bit {
  x: number; y: number; vx: number; vy: number; w: number; h: number; r: number; vr: number; c: string; life: number;
}
const COLORS = ["#ffc83d", "#ff4f9a", "#5ee0ff", "#8cff6b", "#ffffff", "#b07bff"];

function useConfetti(canvas: React.RefObject<HTMLCanvasElement | null>) {
  const bits = useRef<Bit[]>([]);
  const running = useRef(false);

  const draw = useCallback(() => {
    const cv = canvas.current;
    const cx = cv?.getContext("2d");
    if (!cv || !cx) return void (running.current = false);
    const d = devicePixelRatio;
    if (cv.width !== innerWidth * d) {
      cv.width = innerWidth * d;
      cv.height = innerHeight * d;
    }
    cx.clearRect(0, 0, cv.width, cv.height);
    bits.current = bits.current.filter((b) => b.y < innerHeight + 40 && b.life < 600);
    for (const b of bits.current) {
      b.life++;
      b.vx *= 0.985;
      b.vy = b.vy * 0.985 + 0.28;
      b.x += b.vx;
      b.y += b.vy;
      b.r += b.vr;
      cx.save();
      cx.translate(b.x * d, b.y * d);
      cx.rotate(b.r);
      cx.scale(1, Math.cos(b.life * 0.15 + b.r));
      cx.fillStyle = b.c;
      cx.fillRect((-b.w * d) / 2, (-b.h * d) / 2, b.w * d, b.h * d);
      cx.restore();
    }
    if (bits.current.length) requestAnimationFrame(draw);
    else {
      running.current = false;
      cx.clearRect(0, 0, cv.width, cv.height);
    }
  }, [canvas]);

  return useCallback(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const W = innerWidth, H = innerHeight;
    const piece = (x: number, y: number, vx: number, vy: number, i: number): Bit => ({
      x, y, vx, vy, w: 6 + Math.random() * 8, h: 4 + Math.random() * 6,
      r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, c: COLORS[i % COLORS.length], life: 0,
    });
    for (const side of [0, 1])
      for (let i = 0; i < 140; i++)
        bits.current.push(piece(side ? W : 0, H * 0.8, (side ? -1 : 1) * (4 + Math.random() * 12), -(12 + Math.random() * 12), i));
    for (let i = 0; i < 120; i++)
      bits.current.push(piece(Math.random() * W, -20 - Math.random() * H * 0.5, (Math.random() - 0.5) * 3, 2 + Math.random() * 3, i));
    if (!running.current) {
      running.current = true;
      requestAnimationFrame(draw);
    }
  }, [draw]);
}

/* ---------- page ---------- */

export default function LiveCounter() {
  const [settings, setSettings] = useState<Settings>(DEFAULTS);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const [mr, setMr] = useState<SourceResult | null>(null);
  const [cf, setCf] = useState<SourceResult | null>(null);
  const [shown, setShown] = useState<number | null>(null);
  const [pop, setPop] = useState(0);
  const [bumps, setBumps] = useState<{ id: number; n: number }[]>([]);

  const canvas = useRef<HTMLCanvasElement>(null);
  const panel = useRef<HTMLElement>(null);
  const gear = useRef<HTMLButtonElement>(null);
  const shownRef = useRef<number | null>(null);
  const resetNext = useRef(false); // next real number replaces the shown one (sources changed)
  const party = useConfetti(canvas);

  // settings: load once, then save on every change
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (saved && typeof saved === "object") setSettings({ ...DEFAULTS, ...saved });
    } catch {}
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (!loaded) return;
    try {
      // only what differs from the defaults, so changed defaults still reach you
      const changed = Object.fromEntries(
        Object.entries(settings).filter(([k, v]) => DEFAULTS[k as keyof Settings] !== v)
      );
      localStorage.setItem(STORAGE_KEY, JSON.stringify(changed));
      localStorage.removeItem("live-counter-settings-v1");
    } catch {}
  }, [settings, loaded]);
  const set = (k: keyof Settings) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setSettings((p) => ({ ...p, [k]: e.target.value }));

  // sources are applied 700ms after you stop typing
  const [sources, setSources] = useState({ modrinth: DEFAULTS.modrinth, curseforge: DEFAULTS.curseforge });
  useEffect(() => {
    const t = setTimeout(() => setSources({ modrinth: settings.modrinth, curseforge: settings.curseforge }), loaded ? 700 : 0);
    return () => clearTimeout(t);
  }, [settings.modrinth, settings.curseforge, loaded]);

  const intervalMs = Math.max(1, num(settings.interval, 1)) * 1000;

  // new sources: start fresh, and don't treat the jump as a milestone crossing
  useEffect(() => {
    resetNext.current = true;
    realRef.current = null;
    setMr(null);
    setCf(null);
  }, [sources]);

  // polling — straight from the browser, one round at a time
  useEffect(() => {
    if (!loaded) return;
    const mrTarget = parseModrinth(sources.modrinth);
    const cfTargets = parseCurseForge(sources.curseforge);
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;

    const round = async () => {
      const [m, c] = await Promise.all([
        mrTarget
          ? fetchModrinthTotal(mrTarget, ctrl.signal).then(
              (r) => r,
              (e: Error): SourceResult => ({ total: NaN, error: e.message })
            )
          : Promise.resolve<SourceResult>({ total: 0 }),
        fetchCurseForgeTotal(cfTargets, AUTHOR_CONFIG.dataRepo, ctrl.signal).catch(
          (e: Error): SourceResult => ({ total: NaN, error: e.message })
        ),
      ]);
      if (ctrl.signal.aborted) return;
      // on a failed round keep the last good number, just show the error
      setMr((p) => (Number.isNaN(m.total) ? { total: p?.total ?? NaN, error: m.error } : m));
      setCf((p) => (Number.isNaN(c.total) ? { total: p?.total ?? NaN, error: c.error } : c));
      timer = setTimeout(round, intervalMs);
    };
    round();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [sources, intervalMs, loaded]);

  const mrTotal = mr && !Number.isNaN(mr.total) ? mr.total : null;
  const cfTotal = cf && !Number.isNaN(cf.total) ? cf.total : null;
  const target = mrTotal === null && cfTotal === null ? null : (mrTotal ?? 0) + (cfTotal ?? 0);
  const confettiAt = num(settings.confetti, NaN);

  // ---- the shown number ----
  // Real counts only change every so often, so between updates the counter
  // keeps ticking at the measured download rate ("live estimate"), then
  // lines up with each real number as it arrives. It never runs backwards.
  const live = settings.live !== "off";
  const model = useRef({
    mode: "idle" as "idle" | "tween" | "run",
    from: 0, to: 0, t0: 0, dur: 0, // tween
    base: 0, since: 0, // run: base + rate * (now - since)
    ahead: false, // estimate is ahead of the real number: tick at half speed
    quiet: false, // a jump after changing sources: no confetti for it
  });
  const rateRef = useRef(0); // downloads per ms
  const liveRef = useRef(live);
  const confettiRef = useRef(confettiAt);
  const realRef = useRef<number | null>(null);
  liveRef.current = live;
  confettiRef.current = confettiAt;

  const histKey = `live-counter-history-v1:${sources.modrinth}|${sources.curseforge}`;

  useEffect(() => {
    if (target === null) return;
    const lastReal = realRef.current;
    realRef.current = target;
    if (lastReal !== null && target > lastReal && !resetNext.current)
      setBumps((l) => [...l.slice(-3), { id: performance.now(), n: target - lastReal }]);

    // download rate: from this browser's own history once it covers 6h+,
    // otherwise from what the sites report (Modrinth lifetime average,
    // CurseForge last month)
    let rate = ((mr?.ratePerDay ?? 0) + (cf?.ratePerDay ?? 0)) / 86_400_000;
    try {
      const hist: { t: number; v: number }[] = JSON.parse(localStorage.getItem(histKey) || "[]");
      const now = Date.now();
      if (!hist.length || now - hist[hist.length - 1].t > 60_000) {
        hist.push({ t: now, v: target });
        while (hist.length > 600) hist.shift();
        localStorage.setItem(histKey, JSON.stringify(hist));
      }
      const recent = hist.filter((h) => now - h.t < 7 * 86_400_000);
      const first = recent[0], last = recent[recent.length - 1];
      if (first && last.t - first.t > 6 * 3_600_000 && last.v > first.v) rate = (last.v - first.v) / (last.t - first.t);
    } catch {}
    rateRef.current = rate;

    const m = model.current;
    const now = performance.now();
    const cur = shownRef.current;
    if (cur === null) {
      // first number: show the live total straight away
      Object.assign(m, { mode: "run", base: target, since: now, ahead: false, quiet: false });
      resetNext.current = false;
    } else if (resetNext.current) {
      // sources changed: roll to the new total without confetti for the jump
      Object.assign(m, { mode: "tween", from: cur, to: target, t0: now, dur: 1200, ahead: false, quiet: true });
      resetNext.current = false;
    } else if (target > cur) {
      Object.assign(m, { mode: "tween", from: cur, to: target, t0: now, dur: Math.min(1200, Math.max(300, intervalMs * 0.8)), ahead: false, quiet: false });
    } else {
      Object.assign(m, { mode: "run", base: cur, since: now, ahead: target < cur });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  // one animation loop for the page's lifetime
  useEffect(() => {
    let raf = 0;
    let lastInt: number | null = null;
    const frame = (now: number) => {
      const m = model.current;
      let v: number | null = null;
      if (m.mode === "tween") {
        const t = Math.min(1, (now - m.t0) / m.dur);
        v = m.from + (m.to - m.from) * (1 - (1 - t) ** 3);
        if (t >= 1) Object.assign(m, { mode: "run", base: m.to, since: now });
      } else if (m.mode === "run") {
        let rate = liveRef.current ? rateRef.current : 0;
        if (m.ahead) rate /= 2;
        v = m.base + rate * (now - m.since);
        // don't let the estimate run off: at most ~10 minutes' worth ahead of the real number
        const real = realRef.current ?? v;
        const cap = real + Math.max(3, rateRef.current * 600_000);
        if (v > cap) {
          v = Math.max(m.base, cap);
          m.base = v;
          m.since = now;
        }
      }
      if (v !== null) {
        shownRef.current = v;
        const i = Math.floor(v + 1e-6);
        if (i !== lastInt) {
          const c = confettiRef.current;
          if (lastInt !== null && !m.quiet && lastInt < c && i >= c) {
            party();
            setPop((n) => n + 1);
          }
          lastInt = i;
          setShown(i);
        }
        if (m.mode === "run") m.quiet = false; // a quiet jump is over once it has landed
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [party]);

  // close the menu on outside click / Escape
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !gear.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const from = num(settings.from, 0);
  const goal = num(settings.goal, 100000);
  const pct = shown === null ? 0 : Math.min(100, Math.max(0, ((shown - from) / (goal - from || 1)) * 100));
  const toGo = shown === null ? null : Math.max(0, goal - shown);
  const errors = [mr?.error, cf?.error].filter(Boolean) as string[];
  const cfCount = parseCurseForge(settings.curseforge).length;

  const known = (mrTotal ?? 0) + (cfTotal ?? 0);
  const mrShare = known ? ((mrTotal ?? 0) / known) * 100 : 0;
  const pctLabel = shown === null ? "" : `${(Math.floor(pct * 10) / 10).toFixed(1).replace(".", ",")}%`;

  return (
    <div className={s.page}>
      <header className={s.top}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={s.avatar} src={`https://github.com/${AUTHOR_CONFIG.githubUser}.png?size=96`} alt="" width={40} height={40} />
        <span className={s.name}>{AUTHOR_CONFIG.displayName}</span>
        <span className={`${s.livePill} ${live ? "" : s.liveOff}`}>
          <i />
          {live ? "Live" : "Updates"}
        </span>
      </header>

      <div className={s.wrap}>
        <p className={s.eyebrow}>Total downloads · road to {fmt(goal)}</p>
        <div className={s.numWrap}>
          <Odometer value={shown} pop={pop} />
          {bumps.map((b) => (
            <span className={s.bump} key={b.id} onAnimationEnd={() => setBumps((l) => l.filter((x) => x.id !== b.id))}>
              +{fmt(b.n)}
            </span>
          ))}
        </div>

        <div className={s.progress}>
          <div className={s.bar}>
            <div className={s.fill} style={{ width: `${pct}%` }} />
            {[25, 50, 75].map((t) => (
              <span className={s.tick} style={{ left: `${t}%` }} key={t} />
            ))}
          </div>
          <div className={s.barLabels}>
            <span>{toGo === null ? "Loading downloads…" : toGo ? `${fmt(toGo)} to go` : "Goal reached!"}</span>
            <b>{pctLabel}</b>
          </div>
        </div>

        <div className={s.stats}>
          <div className={s.stat}>
            <span className={s.statName}>
              <i className={s.mrDot} />
              Modrinth
            </span>
            <b>{mrTotal === null ? "—" : fmt(mrTotal)}</b>
            <small>{known ? `${Math.round(mrShare)}% of total` : " "}</small>
          </div>
          <div className={s.stat}>
            <span className={s.statName}>
              <i className={s.cfDot} />
              CurseForge
            </span>
            <b>{cfTotal === null ? "—" : fmt(cfTotal)}</b>
            <small>{known ? `${100 - Math.round(mrShare)}% of total` : " "}</small>
          </div>
        </div>
        <div className={s.splitBar} aria-hidden>
          <span className={s.splitMr} style={{ width: `${mrShare}%` }} />
          {known > 0 && <span className={s.splitCf} />}
        </div>

        <p className={s.hint}>
          {live && rateRef.current > 0
            ? `Live estimate between updates · about ${fmt(rateRef.current * 86_400_000)} downloads a day`
            : "Real numbers only"}
        </p>
        {errors.map((e) => (
          <p className={s.err} key={e}>
            {e}
          </p>
        ))}
      </div>

      <button
        ref={gear}
        className={`${s.gear} ${open ? s.gearOpen : ""}`}
        aria-label="Settings"
        aria-expanded={open}
        aria-controls="counter-settings"
        onClick={() => setOpen((o) => !o)}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      </button>

      <section ref={panel} id="counter-settings" className={`${s.panel} ${open ? "" : s.closed}`} aria-label="Settings">
        <h2>
          Settings
          <button className={`${s.btn} ${s.small}`} onClick={() => setOpen(false)}>
            Done
          </button>
        </h2>

        <h3>Sources</h3>
        <label>
          Modrinth username or project
          <input value={settings.modrinth} onChange={set("modrinth")} placeholder="Kartonek or https://modrinth.com/mod/…" spellCheck={false} />
        </label>
        <label>
          CurseForge project links (one per line)
          <textarea
            value={settings.curseforge}
            onChange={set("curseforge")}
            placeholder="https://www.curseforge.com/minecraft/mc-mods/…"
            spellCheck={false}
          />
        </label>
        <p className={s.hint}>
          {cfCount} CurseForge project{cfCount === 1 ? "" : "s"} recognised. Leave a field empty to skip that site.
        </p>

        <h3>Goal</h3>
        <div className={s.row}>
          <label>
            Bar starts at
            <input inputMode="numeric" value={settings.from} onChange={set("from")} />
          </label>
          <label>
            Goal
            <input inputMode="numeric" value={settings.goal} onChange={set("goal")} />
          </label>
        </div>
        <div className={s.row}>
          <label>
            Confetti at
            <input inputMode="numeric" value={settings.confetti} onChange={set("confetti")} />
          </label>
          <label>
            Refresh every (s)
            <input inputMode="numeric" value={settings.interval} onChange={set("interval")} />
          </label>
        </div>

        <label className={s.check}>
          <input
            type="checkbox"
            checked={live}
            onChange={(e) => setSettings((p) => ({ ...p, live: e.target.checked ? "on" : "off" }))}
          />
          Live estimate: keep counting between updates
        </label>

        <div className={s.btns}>
          <button className={`${s.btn} ${s.party}`} onClick={() => { party(); setPop((n) => n + 1); }}>
            Test confetti
          </button>
          <button className={s.btn} onClick={() => setSettings(DEFAULTS)}>
            Reset settings
          </button>
        </div>
        <p className={s.hint}>Settings are saved in this browser. Confetti fires when the live total passes your number.</p>
      </section>

      <canvas ref={canvas} className={s.fx} />
    </div>
  );
}

/* Workout PWA — vanilla JS, no build step. Data comes from data.js (window.PROGRAM). */
(() => {
  "use strict";

  const P = window.PROGRAM;
  const $app = document.getElementById("app");
  const $timer = document.getElementById("timer");
  const $lightbox = document.getElementById("lightbox");
  const $toast = document.getElementById("toast");

  // ---------------------------------------------------------------- storage
  const K = { history: "wk.history", active: "wk.active", settings: "wk.settings", timer: "wk.timer" };
  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
  const save = (k, v) => (v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)));

  const DEFAULT_SETTINGS = { sound: true, vibrate: true, autoRest: true, restPick: "min", wakeLock: true, sheetUrl: "", customRest: {} };
  let settings = { ...DEFAULT_SETTINGS, ...load(K.settings, {}) };
  let history = load(K.history, []);
  let active = load(K.active, null);
  let timer = load(K.timer, null); // {end, total, label, mini, doneAt}
  let syncing = false;

  // ---------------------------------------------------------------- helpers
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const dayById = (id) => P.days.find((d) => d.id === id);
  const fmtClock = (sec) => { sec = Math.max(0, Math.round(sec)); const m = Math.floor(sec / 60); return `${m}:${String(sec % 60).padStart(2, "0")}`; };
  const fmtDur = (ms) => { const m = Math.round(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)} ชม. ${m % 60} นาที` : `${m} นาที`; };
  const fmtDate = (t) => new Date(t).toLocaleDateString("th-TH", { weekday: "short", day: "numeric", month: "short", year: "2-digit" });
  const fmtTime = (t) => new Date(t).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });
  const num = (v) => { const n = parseFloat(String(v).replace(",", ".")); return isFinite(n) ? n : 0; };
  const fmtNum = (n) => (Math.round(n * 10) / 10).toLocaleString("th-TH");

  /** "3–4" → [3,4], "3" → [3,3] */
  function parseRange(s) {
    const n = String(s).match(/\d+(\.\d+)?/g)?.map(Number) || [0];
    return [n[0], n[n.length - 1]];
  }
  /** "90 วินาที–2 นาที" → [90,120]; "60–90 วินาที" → [60,90]; "60 วินาที" → [60,60] */
  function parseRest(s) {
    const parts = String(s).split(/[–\-~]/).map((p) => p.trim()).filter(Boolean);
    const unitOf = (p) => (/วินาที|วิ|sec|s\b/i.test(p) ? 1 : /นาที|min/i.test(p) ? 60 : null);
    const lastUnit = unitOf(parts[parts.length - 1]) ?? 1;
    const vals = parts.map((p) => num(p.match(/\d+(\.\d+)?/)?.[0] ?? 0) * (unitOf(p) ?? lastUnit));
    return [vals[0], vals[vals.length - 1]];
  }
  const NO_GIF = new Set(["lateral-raise", "incline-curl", "goblet-squat"]);
  const imgSrc = (ex) => `images/${ex.img}.${NO_GIF.has(ex.img) ? "jpg" : "gif"}`;
  const placeholder = (ex) =>
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#161B26"/><text x="100" y="92" font-size="64" text-anchor="middle">🏋️</text><text x="100" y="140" font-size="13" fill="#8d97ab" text-anchor="middle" font-family="sans-serif">${esc(ex.name.split("(")[0].trim()).slice(0, 28)}</text></svg>`
    );
  const imgTag = (ex, cls) => `<img class="${cls}" src="${imgSrc(ex)}" alt="${esc(ex.name)}" loading="lazy" onerror="if(!this.dataset.fb){this.dataset.fb=1;this.src='images/${ex.img}.jpg';return;}this.onerror=null;this.src='${placeholder(ex)}'">`;
  const refLink = (ex) => ex.link || `https://www.youtube.com/results?search_query=${encodeURIComponent(ex.name.split("(")[0].trim() + " exercise")}`;

  function toast(msg, ms = 2200) {
    $toast.textContent = msg;
    $toast.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => $toast.classList.add("hidden"), ms);
  }

  // last logged sets for an exercise (by name) across all history
  function lastSets(name) {
    for (let i = history.length - 1; i >= 0; i--) {
      const ex = history[i].exercises.find((e) => e.name === name);
      if (ex) { const done = ex.sets.filter((s) => s.done); if (done.length) return { date: history[i].end, sets: done }; }
    }
    return null;
  }
  const lastDoneOfDay = (id) => { for (let i = history.length - 1; i >= 0; i--) if (history[i].dayId === id) return history[i]; return null; };

  // ---------------------------------------------------------------- audio / vibration / wake lock
  let actx = null;
  function unlockAudio() {
    if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch { /* no audio */ } }
    if (actx && actx.state === "suspended") actx.resume();
  }
  function beep(freq = 880, dur = 0.18, when = 0, vol = 0.35) {
    if (!actx) return;
    const t = actx.currentTime + when, o = actx.createOscillator(), g = actx.createGain();
    o.type = "sine"; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(actx.destination); o.start(t); o.stop(t + dur + 0.02);
  }
  function alertDone() {
    if (settings.sound) { beep(880, 0.2, 0); beep(880, 0.2, 0.3); beep(1320, 0.45, 0.6); }
    if (settings.vibrate && navigator.vibrate) navigator.vibrate([250, 120, 250, 120, 500]);
  }
  function tick3() { if (settings.sound) beep(660, 0.09, 0, 0.2); }

  let wakeLock = null;
  async function keepAwake(on) {
    try {
      if (on && settings.wakeLock && "wakeLock" in navigator && !wakeLock) {
        wakeLock = await navigator.wakeLock.request("screen");
        wakeLock.addEventListener("release", () => (wakeLock = null));
      } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch { /* ignore */ }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { if (active) keepAwake(true); renderTimer(); }
  });

  // ---------------------------------------------------------------- active workout
  function startWorkout(dayId) {
    const day = dayById(dayId);
    active = {
      dayId, start: Date.now(), exIndex: 0,
      exercises: day.exercises.map((ex) => {
        const [, maxSets] = parseRange(ex.sets);
        const [, maxReps] = parseRange(ex.reps);
        const prev = lastSets(ex.name);
        return {
          name: ex.name,
          sets: Array.from({ length: maxSets }, (_, i) => {
            const p = prev?.sets[Math.min(i, prev.sets.length - 1)];
            return { w: p ? p.w : "", r: p ? p.r : maxReps, done: false };
          }),
        };
      }),
    };
    save(K.active, active);
    keepAwake(true);
    go(`#/workout`);
  }

  function finishWorkout() {
    const doneSets = active.exercises.reduce((a, e) => a + e.sets.filter((s) => s.done).length, 0);
    if (!doneSets) {
      if (!confirm("ยังไม่ได้ติ๊กเซ็ตไหนเลย ต้องการยกเลิกการฝึกครั้งนี้ใช่ไหม?")) return;
      discardWorkout(); return;
    }
    const day = dayById(active.dayId);
    const session = { id: Date.now(), dayId: active.dayId, dayName: `${day.name} · ${day.focus}`, start: active.start, end: Date.now(), exercises: active.exercises, synced: false };
    history.push(session); save(K.history, history);
    active = null; save(K.active, null);
    stopTimer(); keepAwake(false);
    go(`#/summary/${session.id}`);
    if (settings.sheetUrl) syncPending(true);
  }
  function discardWorkout() { active = null; save(K.active, null); stopTimer(); keepAwake(false); go("#/"); }

  const persist = () => save(K.active, active);

  // ---------------------------------------------------------------- rest timer
  function startTimer(seconds, label = "พักระหว่างเซ็ต") {
    unlockAudio();
    timer = { end: Date.now() + seconds * 1000, total: seconds, label, mini: false, doneAt: null, beeped: [] };
    save(K.timer, timer); renderTimer(); loop();
  }
  function stopTimer() { timer = null; save(K.timer, null); renderTimer(); }
  function adjustTimer(delta) {
    if (!timer) return;
    if (timer.doneAt) { startTimer(Math.max(5, delta), timer.label); return; }
    timer.end += delta * 1000; timer.total = Math.max(1, timer.total + delta);
    if (timer.end < Date.now()) timer.end = Date.now();
    save(K.timer, timer); renderTimer();
  }
  let rafId = null;
  function loop() {
    cancelAnimationFrame(rafId);
    const step = () => {
      if (!timer) return;
      const left = (timer.end - Date.now()) / 1000;
      if (!timer.doneAt && left <= 3.05 && left > 0) {
        const s = Math.ceil(left);
        if (!timer.beeped.includes(s)) { timer.beeped.push(s); tick3(); }
      }
      if (!timer.doneAt && left <= 0) { timer.doneAt = Date.now(); timer.mini = false; save(K.timer, timer); alertDone(); }
      renderTimerFrame();
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
  }
  function defaultRestFor(ex) { const [a, b] = parseRest(ex.rest); return settings.restPick === "max" ? b : a; }
  function restFor(ex) {
    const c = settings.customRest?.[ex.name];
    return c > 0 ? c : defaultRestFor(ex);
  }

  function renderTimer() {
    if (!timer) { $timer.classList.add("hidden"); $timer.innerHTML = ""; cancelAnimationFrame(rafId); return; }
    $timer.classList.remove("hidden");
    $timer.classList.toggle("mini", !!timer.mini);
    const ex = currentEx();
    const [rmin, rmax] = ex ? parseRest(ex.rest) : [60, 90];
    const presets = [...new Set([30, rmin, rmax, 180])].sort((a, b) => a - b);
    if (timer.mini) {
      $timer.innerHTML = `<div class="inner" data-act="timer-expand">
        <span>⏱</span><span class="mtime" id="t-time">0:00</span>
        <div class="bar"><i id="t-bar"></i></div>
        <button class="btn sm ghost" style="width:auto" data-act="timer-skip">ข้าม</button></div>`;
    } else {
      $timer.innerHTML = `<div class="inner">
        <div class="head"><span id="t-label">${esc(timer.label)}</span>
          <button class="icon-btn" data-act="timer-min" aria-label="ย่อ">▾</button></div>
        <div class="ring-wrap">
          <svg viewBox="0 0 120 120"><circle class="bg" cx="60" cy="60" r="54" fill="none" stroke-width="8"/>
          <circle class="fg" id="t-ring" cx="60" cy="60" r="54" fill="none" stroke-width="8" stroke-dasharray="339.3" stroke-dashoffset="0"/></svg>
          <div class="time"><span id="t-time">0:00</span><small id="t-sub">เวลาพัก</small></div>
        </div>
        <div class="presets">${presets.map((s) => `<button data-act="timer-set" data-sec="${s}" class="${s === timer.total ? "on" : ""}">${fmtClock(s)}</button>`).join("")}</div>
        <div class="ctrl">
          <button class="btn" data-act="timer-adj" data-sec="-15">−15 วิ</button>
          <button class="btn" data-act="timer-adj" data-sec="15">+15 วิ</button>
          <button class="btn primary" data-act="timer-skip" id="t-skip">ข้ามการพัก</button>
        </div></div>`;
    }
    renderTimerFrame();
    loop();
  }
  function renderTimerFrame() {
    if (!timer) return;
    const left = Math.max(0, (timer.end - Date.now()) / 1000);
    const done = !!timer.doneAt;
    $timer.classList.toggle("finished", done);
    const t = document.getElementById("t-time");
    if (t) t.textContent = done ? "0:00" : fmtClock(Math.ceil(left));
    const frac = done ? 0 : left / timer.total;
    const ring = document.getElementById("t-ring");
    if (ring) ring.style.strokeDashoffset = String(339.3 * (1 - frac));
    const bar = document.getElementById("t-bar");
    if (bar) bar.style.width = `${frac * 100}%`;
    const sub = document.getElementById("t-sub");
    if (sub) sub.textContent = done ? "พร้อมเซ็ตถัดไป! 💪" : "เวลาพัก";
    const skip = document.getElementById("t-skip");
    if (skip) skip.textContent = done ? "ไปต่อ" : "ข้ามการพัก";
  }

  // ---------------------------------------------------------------- router
  function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
  window.addEventListener("hashchange", render);

  function currentEx() {
    if (!active) return null;
    return dayById(active.dayId).exercises[active.exIndex];
  }

  function render() {
    const h = location.hash || "#/";
    const [, route, arg] = h.split("/");
    window.scrollTo(0, 0);
    if (route === "day") return renderDay(arg);
    if (route === "workout") return active ? renderWorkout() : go("#/");
    if (route === "summary") return renderSummary(arg);
    if (route === "history") return renderHistory();
    if (route === "settings") return renderSettings();
    return renderHome();
  }

  const tabs = (on) => `<nav class="tabs"><div class="inner">
    <a href="#/" class="${on === "home" ? "on" : ""}"><span class="i">🏠</span>ตารางฝึก</a>
    <a href="#/history" class="${on === "history" ? "on" : ""}"><span class="i">📈</span>ประวัติ</a>
    <a href="#/settings" class="${on === "settings" ? "on" : ""}"><span class="i">⚙️</span>ตั้งค่า</a>
  </div></nav>`;

  // ---------------------------------------------------------------- views
  function renderHome() {
    const wd = new Date().getDay();
    const today = P.days.find((d) => d.weekday === wd);
    const dateStr = new Date().toLocaleDateString("th-TH", { weekday: "long", day: "numeric", month: "long" });
    let hero;
    if (active) {
      const d = dayById(active.dayId);
      const done = active.exercises.filter((e) => e.sets.some((s) => s.done)).length;
      hero = `<div class="card hero"><div class="eyebrow">กำลังฝึกอยู่ · ${fmtClock((Date.now() - active.start) / 1000)} นาที</div>
        <h2>${esc(d.name)} · ${esc(d.focus)}</h2><p>ทำไปแล้ว ${done}/${active.exercises.length} ท่า</p>
        <a class="btn primary" href="#/workout">▶ ฝึกต่อ</a></div>`;
    } else if (today) {
      hero = `<div class="card hero"><div class="eyebrow">วันนี้ · ${esc(dateStr)}</div>
        <h2>${esc(today.focus)}</h2><p>${esc(today.muscles)} · ${today.exercises.length} ท่า</p>
        <button class="btn primary" data-act="start" data-day="${today.id}">▶ เริ่มฝึกวันนี้</button></div>`;
    } else {
      hero = `<div class="card hero"><div class="eyebrow">วันนี้ · ${esc(dateStr)}</div>
        <h2>วันพักฟื้น 💤</h2><p>${esc(P.restNote)}</p>
        <div class="small muted">อยากฝึกชดเชย? เลือกวันจากรายการด้านล่างได้เลย</div></div>`;
    }
    $app.innerHTML = `
      <div class="topbar"><h1>${esc(P.title)}<span class="sub">${esc(P.subtitle)}</span></h1></div>
      ${hero}
      <div class="section-title">ตารางประจำสัปดาห์</div>
      ${P.days.map((d) => {
        const last = lastDoneOfDay(d.id);
        return `<a class="day ${today?.id === d.id ? "today" : ""}" href="#/day/${d.id}" style="text-decoration:none;color:inherit">
          <div class="badge">${esc(d.name.replace("วัน", "").slice(0, 2))}</div>
          <div class="info"><div class="t">${esc(d.name)} · ${esc(d.focus)}</div>
            <div class="s">${esc(d.muscles)}</div>
            ${last ? `<div class="done">✓ ฝึกล่าสุด ${fmtDate(last.end)}</div>` : ""}</div>
          <span class="chev">›</span></a>`;
      }).join("")}
      <div class="card small"><div class="kv"><span>อุปกรณ์</span><span>${esc(P.equipment)}</span></div>
        <div class="kv"><span>ความถี่</span><span>${esc(P.frequency)}</span></div></div>
      ${tabs("home")}`;
  }

  function renderDay(id) {
    const d = dayById(id);
    if (!d) return go("#/");
    const isActive = active?.dayId === id;
    $app.innerHTML = `
      <div class="topbar"><a class="icon-btn" href="#/" style="text-decoration:none">‹</a>
        <h1>${esc(d.name)}<span class="sub">${esc(d.focus)} · ${esc(d.muscles)}</span></h1></div>
      ${d.exercises.map((ex, i) => `
        <button class="ex" data-act="preview" data-day="${id}" data-i="${i}">
          ${imgTag(ex, "thumb")}
          <div class="info"><div class="no">ท่าที่ ${i + 1}</div><div class="n">${esc(ex.name)}</div>
            <div class="m">${esc(ex.muscle)}</div>
            <div class="meta">${esc(ex.sets)} เซ็ต × ${esc(ex.reps)} · พัก ${esc(ex.rest)}</div></div>
        </button>`).join("")}
      <div class="actionbar"><div class="inner" style="grid-template-columns:1fr">
        ${isActive ? `<a class="btn primary" href="#/workout">▶ ฝึกต่อ</a>` : `<button class="btn primary" data-act="start" data-day="${id}">▶ เริ่มฝึก ${esc(d.focus)}</button>`}
      </div></div>`;
  }

  function renderWorkout() {
    const day = dayById(active.dayId);
    const i = active.exIndex;
    const ex = day.exercises[i];
    const st = active.exercises[i];
    const [minSets] = parseRange(ex.sets);
    const [minReps, maxReps] = parseRange(ex.reps);
    const prev = lastSets(ex.name);
    const last = i === day.exercises.length - 1;
    const exDone = (k) => active.exercises[k].sets.filter((s) => s.done).length >= parseRange(day.exercises[k].sets)[0];

    $app.innerHTML = `
      <div class="topbar">
        <a class="icon-btn" href="#/" style="text-decoration:none" aria-label="หน้าหลัก">‹</a>
        <h1>ท่าที่ ${i + 1}/${day.exercises.length}<span class="sub">${esc(day.name)} · ${esc(day.focus)}</span></h1>
        <span class="pill live" id="elapsed">⏱ ${fmtClock((Date.now() - active.start) / 1000)}</span>
      </div>
      <div class="dots">${day.exercises.map((_, k) => `<button data-act="goto" data-i="${k}" class="${k === i ? "cur" : exDone(k) ? "done" : ""}" aria-label="ท่าที่ ${k + 1}"></button>`).join("")}</div>

      <div class="ex-img-wrap" data-act="zoom">${imgTag(ex, "ex-img")}<span class="zoom">🔍 ขยาย</span></div>
      <h2 class="ex-title">${esc(ex.name)}</h2>
      <div class="chips"><span class="chip accent">🎯 ${esc(ex.muscle)}</span><span class="chip">🛠 ${esc(ex.equipment)}</span></div>

      <div class="target">
        <div><b>${esc(ex.sets)}</b><span>เซ็ต</span></div>
        <div><b>${esc(ex.reps.replace(" ครั้ง", ""))}</b><span>ครั้ง (Reps)</span></div>
        <div class="rest-box ${settings.customRest?.[ex.name] ? "custom" : ""}">
          <div class="rest-edit">
            <button data-act="ex-rest" data-sec="-15" aria-label="ลดเวลาพัก 15 วินาที">−</button>
            <b data-act="ex-rest-reset" title="แตะเพื่อรีเซ็ตเป็นค่าเริ่มต้น">${fmtClock(restFor(ex))}</b>
            <button data-act="ex-rest" data-sec="15" aria-label="เพิ่มเวลาพัก 15 วินาที">+</button>
          </div>
          <span>${settings.customRest?.[ex.name] ? "พัก (ปรับเอง · แตะเวลารีเซ็ต)" : `พัก (${esc(ex.rest)})`}</span>
        </div>
      </div>

      <div class="sets">
        <div class="set-head"><span>เซ็ต</span><span>ครั้งก่อน</span><span>กก.</span><span>ครั้ง</span><span></span></div>
        ${st.sets.map((s, k) => {
          const p = prev?.sets[k];
          return `<div class="set-row ${s.done ? "done" : ""}">
            <div class="num ${k >= minSets ? "opt" : ""}">${k >= minSets ? `${k + 1}<br>เสริม` : k + 1}</div>
            <div class="prev">${p ? `${p.w || 0}×${p.r}` : "—"}</div>
            <input type="number" inputmode="decimal" step="0.5" min="0" placeholder="0" value="${esc(s.w)}" data-act="w" data-k="${k}" aria-label="น้ำหนัก เซ็ต ${k + 1}">
            <div class="stepper">
              <button data-act="rep-" data-k="${k}" aria-label="ลดครั้ง">−</button>
              <input type="number" inputmode="numeric" min="0" value="${esc(s.r)}" data-act="r" data-k="${k}" aria-label="จำนวนครั้ง เซ็ต ${k + 1}">
              <button data-act="rep+" data-k="${k}" aria-label="เพิ่มครั้ง">+</button>
            </div>
            <button class="check" data-act="done" data-k="${k}" aria-label="ทำเซ็ตนี้เสร็จ">✓</button>
          </div>`;
        }).join("")}
        <div class="set-actions">
          <button class="btn ghost" data-act="add-set">＋ เพิ่มเซ็ต</button>
          <button class="btn ghost" data-act="del-set" ${st.sets.length <= 1 ? "disabled" : ""}>－ ลบเซ็ต</button>
        </div>
        <div class="small muted" style="margin-top:8px">เป้าหมาย ${minReps}–${maxReps} ครั้ง/เซ็ต${prev ? ` · ครั้งก่อนเมื่อ ${fmtDate(prev.date)}` : ""}</div>
      </div>

      <details class="howto" open><summary>📋 วิธีฝึก & ข้อควรระวัง</summary>
        <p>${esc(ex.howto)}</p>
        <a href="${esc(refLink(ex))}" target="_blank" rel="noopener" class="small">${ex.link ? "🔗 ดูภาพ/วิดีโอต้นฉบับ" : "🔎 ค้นหาวิดีโอท่านี้บน YouTube"}</a>
      </details>

      <button class="btn danger sm" data-act="discard" style="margin-top:6px">ยกเลิกการฝึกครั้งนี้</button>

      <div class="actionbar"><div class="inner">
        <button class="btn nav" data-act="prev" ${i === 0 ? "disabled" : ""} aria-label="ท่าก่อนหน้า">‹</button>
        ${last
          ? `<button class="btn primary" data-act="finish">✓ จบการฝึก</button>`
          : `<button class="btn" data-act="rest">⏱ จับเวลาพัก ${fmtClock(restFor(ex))}</button>`}
        <button class="btn nav ${last ? "" : "primary"}" data-act="next" ${last ? "disabled" : ""} aria-label="ท่าถัดไป">›</button>
      </div></div>`;
  }

  function renderSummary(id) {
    const s = history.find((x) => String(x.id) === String(id));
    if (!s) return go("#/");
    const st = sessionStats(s);
    const syncBadge = settings.sheetUrl
      ? `<div class="center" style="margin:-8px 0 14px"><span class="sync-pill ${s.synced ? "ok" : ""}">${s.synced ? "☁️ บันทึกลง Google Sheet แล้ว" : syncing ? "⏳ กำลังซิงก์ลง Google Sheet..." : "⚠️ รอซิงก์ลง Google Sheet"}</span></div>`
      : "";
    $app.innerHTML = `
      <div class="big-emoji">🎉</div>
      <h1 class="center" style="margin:6px 0 2px">ฝึกเสร็จแล้ว!</h1>
      <p class="center muted" style="margin:0 0 16px">${esc(s.dayName)} · ${fmtDate(s.end)}</p>
      ${syncBadge}
      <div class="stats">
        <div class="stat"><b>${fmtDur(s.end - s.start)}</b><span>เวลาฝึก</span></div>
        <div class="stat"><b>${st.sets}</b><span>เซ็ตที่ทำ</span></div>
        <div class="stat"><b>${st.reps}</b><span>จำนวนครั้งรวม</span></div>
        <div class="stat"><b>${fmtNum(st.volume)}</b><span>ปริมาณรวม (กก.)</span></div>
      </div>
      <div class="card">${sessionDetail(s)}</div>
      <a class="btn primary" href="#/">กลับหน้าหลัก</a>`;
  }

  function sessionStats(s) {
    let sets = 0, reps = 0, volume = 0;
    s.exercises.forEach((e) => e.sets.forEach((x) => { if (x.done) { sets++; reps += num(x.r); volume += num(x.r) * num(x.w); } }));
    return { sets, reps, volume };
  }
  function sessionDetail(s) {
    return s.exercises.map((e) => {
      const done = e.sets.filter((x) => x.done);
      return `<div class="hist-ex"><div>${esc(e.name)}</div>
        <div class="sets-line">${done.length ? done.map((x) => `${x.w || 0} กก. × ${x.r}`).join(" · ") : "ไม่ได้ทำ"}</div></div>`;
    }).join("");
  }

  function renderHistory() {
    const list = [...history].reverse();
    const week = history.filter((s) => Date.now() - s.end < 7 * 864e5).length;
    const pending = history.filter((s) => !s.synced).length;
    $app.innerHTML = `
      <div class="topbar"><h1>ประวัติการฝึก<span class="sub">ทั้งหมด ${history.length} ครั้ง · 7 วันล่าสุด ${week} ครั้ง</span></h1></div>
      ${settings.sheetUrl && pending ? `<div class="card row" style="align-items:center;padding:12px 14px">
        <div class="small" style="flex:2">มี ${pending} รายการที่ยังไม่ซิงก์ลง Google Sheet</div>
        <button class="btn primary sm" data-act="sync-now" ${syncing ? "disabled" : ""}>${syncing ? "กำลังซิงก์..." : "☁️ ซิงก์เลย"}</button>
      </div>` : ""}
      ${list.length ? list.map((s) => {
        const st = sessionStats(s);
        const tag = settings.sheetUrl ? (s.synced ? ` · <span style="color:var(--ok)">☁️</span>` : ` · <span style="color:var(--accent2)">⏳</span>`) : "";
        return `<details class="hist"><summary>
          <div style="flex:1"><div style="font-weight:600">${esc(s.dayName)}</div>
          <div class="small muted">${fmtDate(s.end)} ${fmtTime(s.start)} · ${fmtDur(s.end - s.start)} · ${st.sets} เซ็ต · ${fmtNum(st.volume)} กก.${tag}</div></div>
          <span class="chev">›</span></summary>
          <div class="body">${sessionDetail(s)}
            <button class="btn danger sm" data-act="del-hist" data-id="${s.id}" style="margin-top:8px">ลบรายการนี้</button></div></details>`;
      }).join("") : `<div class="empty">ยังไม่มีประวัติ<br>เริ่มฝึกครั้งแรกจากหน้าตารางฝึกได้เลย 💪</div>`}
      ${list.length ? `<div class="row" style="margin-top:12px"><button class="btn ghost sm" data-act="export">⬇ ส่งออก CSV</button></div>` : ""}
      ${tabs("history")}`;
  }

  function renderSettings() {
    const sw = (key, label, sub) => `<label class="toggle"><div><div>${label}</div>${sub ? `<div class="small muted">${sub}</div>` : ""}</div>
      <span class="switch"><input type="checkbox" data-act="setting" data-key="${key}" ${settings[key] ? "checked" : ""}><span></span></span></label>`;
    const pending = history.filter((s) => !s.synced).length;
    $app.innerHTML = `
      <div class="topbar"><h1>ตั้งค่า</h1></div>
      <div class="card">
        <div style="font-weight:600;margin-bottom:4px">☁️ ซิงก์ประวัติกับ Google Sheet</div>
        <div class="small muted" style="margin-bottom:10px">วาง Web App URL จาก Google Apps Script เพื่อให้แอพส่งประวัติไปเก็บในแท็บ “ประวัติการฝึก” อัตโนมัติทุกครั้งที่ฝึกจบ</div>
        <input class="text-in" id="sheet-url" type="url" placeholder="https://script.google.com/macros/s/.../exec" value="${esc(settings.sheetUrl || "")}" autocomplete="off" spellcheck="false" />
        <div class="row" style="margin-top:10px">
          <button class="btn primary sm" data-act="save-sheet">บันทึก & ทดสอบ</button>
          ${settings.sheetUrl ? `<button class="btn ghost sm" data-act="sync-now" ${syncing ? "disabled" : ""}>☁️ ซิงก์${pending ? ` (${pending})` : ""}</button>` : ""}
        </div>
        ${settings.sheetUrl ? `<button class="btn ghost sm" data-act="pull-sheet" style="margin-top:8px" ${syncing ? "disabled" : ""}>⬇ ดึงประวัติจาก Google Sheet ลงเครื่อง</button>` : ""}
        <div class="small muted" id="sheet-status" style="margin-top:8px">${settings.sheetUrl ? "สถานะ: ตั้งค่า URL แล้ว ✓" : "ยังไม่ได้เชื่อมต่อ (เก็บประวัติไว้ในเครื่องอย่างเดียว)"}</div>
      </div>
      <div class="card">
        ${sw("autoRest", "เริ่มจับเวลาพักอัตโนมัติ", "เมื่อกด ✓ ทำเซ็ตเสร็จ")}
        <div class="toggle"><div><div>เวลาพักเริ่มต้น</div><div class="small muted">เมื่อตารางระบุเป็นช่วง เช่น 90 วิ–2 นาที</div></div>
          <div class="seg"><button data-act="restpick" data-v="min" class="${settings.restPick === "min" ? "on" : ""}">ค่าต่ำสุด</button>
          <button data-act="restpick" data-v="max" class="${settings.restPick === "max" ? "on" : ""}">ค่าสูงสุด</button></div></div>
        ${sw("sound", "เสียงเตือนเมื่อหมดเวลาพัก", "")}
        ${sw("vibrate", "สั่นเมื่อหมดเวลาพัก", "รองรับบน Android")}
        ${sw("wakeLock", "ไม่ให้หน้าจอดับระหว่างฝึก", "")}
      </div>
      <div class="card small muted">
        <div style="color:var(--text);font-weight:600;margin-bottom:4px">เกี่ยวกับข้อมูล</div>
        ตารางฝึกดึงมาจาก Google Sheet “${esc(P.title)}” และเก็บสำรองไว้ในเครื่องนี้ตลอดเวลา (ใช้งานออฟไลน์ได้)
      </div>
      <button class="btn ghost sm" data-act="test-sound">🔔 ทดสอบเสียง/การสั่น</button>
      <div style="height:10px"></div>
      <button class="btn danger sm" data-act="wipe">ล้างประวัติทั้งหมด</button>
      ${tabs("settings")}`;
  }

  // ---------------------------------------------------------------- events
  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-act]");
    unlockAudio();
    if (!el) return;
    const act = el.dataset.act;
    const k = +el.dataset.k;
    const st = active?.exercises[active.exIndex];
    switch (act) {
      case "start": {
        const id = el.dataset.day;
        if (active && active.dayId !== id) {
          if (!confirm("มีการฝึกที่ยังไม่จบอยู่ ต้องการยกเลิกแล้วเริ่มวันใหม่ไหม?")) return;
        } else if (active) return go("#/workout");
        startWorkout(id); break;
      }
      case "preview": {
        const d = dayById(el.dataset.day);
        openLightbox(d.exercises[+el.dataset.i]); break;
      }
      case "zoom": openLightbox(currentEx()); break;
      case "goto": active.exIndex = +el.dataset.i; persist(); renderWorkout(); window.scrollTo(0, 0); break;
      case "prev": if (active.exIndex > 0) { active.exIndex--; persist(); renderWorkout(); window.scrollTo(0, 0); } break;
      case "next": {
        const n = dayById(active.dayId).exercises.length;
        if (active.exIndex < n - 1) { active.exIndex++; persist(); renderWorkout(); window.scrollTo(0, 0); }
        break;
      }
      case "rep-": case "rep+": {
        const s = st.sets[k];
        s.r = Math.max(0, num(s.r) + (act === "rep+" ? 1 : -1));
        persist(); el.parentElement.querySelector("input").value = s.r; break;
      }
      case "done": {
        const s = st.sets[k];
        s.done = !s.done;
        persist(); renderWorkout();
        if (s.done) {
          const ex = currentEx();
          const doneCount = st.sets.filter((x) => x.done).length;
          const allDone = st.sets.every((x) => x.done);
          const isLastEx = active.exIndex === dayById(active.dayId).exercises.length - 1;
          if (allDone && isLastEx) { toast("ครบทุกท่าแล้ว! กด “จบการฝึก” ได้เลย 🎉"); stopTimer(); }
          else if (settings.autoRest) {
            const label = allDone ? `ครบ ${doneCount} เซ็ต · พักก่อนไปท่าถัดไป` : `พักก่อนเซ็ตที่ ${doneCount + 1}`;
            startTimer(restFor(ex), label);
          }
          if (allDone && !isLastEx) toast("ครบทุกเซ็ตแล้ว ✓ กด › เพื่อไปท่าถัดไป");
        }
        break;
      }
      case "add-set": {
        const lastSet = st.sets[st.sets.length - 1] || { w: "", r: parseRange(currentEx().reps)[1] };
        st.sets.push({ w: lastSet.w, r: lastSet.r, done: false }); persist(); renderWorkout(); break;
      }
      case "del-set": if (st.sets.length > 1) { st.sets.pop(); persist(); renderWorkout(); } break;
      case "ex-rest": {
        const ex = currentEx();
        if (!ex) break;
        const next = Math.min(600, Math.max(15, restFor(ex) + +el.dataset.sec));
        settings.customRest = { ...(settings.customRest || {}), [ex.name]: next };
        save(K.settings, settings);
        renderWorkout();
        break;
      }
      case "ex-rest-reset": {
        const ex = currentEx();
        if (!ex || !settings.customRest?.[ex.name]) break;
        const nextMap = { ...settings.customRest };
        delete nextMap[ex.name];
        settings.customRest = nextMap;
        save(K.settings, settings);
        toast(`รีเซ็ตเวลาพักเป็น ${fmtClock(defaultRestFor(ex))}`);
        renderWorkout();
        break;
      }
      case "rest": startTimer(restFor(currentEx())); break;
      case "finish": finishWorkout(); break;
      case "discard": if (confirm("ยกเลิกการฝึกครั้งนี้? ข้อมูลที่บันทึกไว้จะหายไป")) discardWorkout(); break;
      case "timer-skip": stopTimer(); break;
      case "timer-min": timer.mini = true; save(K.timer, timer); renderTimer(); break;
      case "timer-expand": if (!e.target.closest('[data-act="timer-skip"]')) { timer.mini = false; save(K.timer, timer); renderTimer(); } break;
      case "timer-adj": adjustTimer(+el.dataset.sec); break;
      case "timer-set": startTimer(+el.dataset.sec, timer?.label); break;
      case "restpick": settings.restPick = el.dataset.v; save(K.settings, settings); renderSettings(); break;
      case "test-sound": unlockAudio(); alertDone(); break;
      case "wipe": if (confirm("ล้างประวัติการฝึกทั้งหมด? ไม่สามารถกู้คืนได้")) { history = []; save(K.history, history); toast("ล้างประวัติแล้ว"); } break;
      case "del-hist": if (confirm("ลบรายการนี้?")) { history = history.filter((s) => String(s.id) !== el.dataset.id); save(K.history, history); renderHistory(); } break;
      case "export": exportCSV(); break;
      case "save-sheet": saveAndTestSheet(); break;
      case "sync-now": syncPending(false); break;
      case "pull-sheet": pullFromSheet(); break;
    }
  });

  document.addEventListener("input", (e) => {
    const el = e.target;
    if (!active || !el.dataset) return;
    const st = active.exercises[active.exIndex];
    if (el.dataset.act === "w") {
      const idx = +el.dataset.k;
      const val = el.value;
      st.sets[idx].w = val;
      for (let j = idx + 1; j < st.sets.length; j++) {
        if (!st.sets[j].done) {
          st.sets[j].w = val;
          const inp = document.querySelector(`.set-row input[data-act="w"][data-k="${j}"]`);
          if (inp) inp.value = val;
        }
      }
      persist();
    }
    if (el.dataset.act === "r") { st.sets[+el.dataset.k].r = el.value; persist(); }
  });
  document.addEventListener("change", (e) => {
    const el = e.target;
    if (el.dataset?.act === "setting") {
      settings[el.dataset.key] = el.checked; save(K.settings, settings);
      if (el.dataset.key === "wakeLock") keepAwake(!!active && el.checked);
    }
  });
  // select-all on focus for quick number entry
  document.addEventListener("focusin", (e) => { if (e.target.matches?.(".set-row input")) setTimeout(() => e.target.select(), 0); });

  function openLightbox(ex) {
    if (!ex) return;
    $lightbox.innerHTML = imgTag(ex, "");
    $lightbox.classList.remove("hidden");
  }
  $lightbox.addEventListener("click", () => $lightbox.classList.add("hidden"));

  function exportCSV() {
    const rows = [["วันที่", "เวลาเริ่ม", "วันฝึก", "ท่าฝึก", "เซ็ต", "น้ำหนัก (กก.)", "จำนวนครั้ง"]];
    history.forEach((s) => s.exercises.forEach((e) => e.sets.filter((x) => x.done).forEach((x, i) =>
      rows.push([new Date(s.start).toLocaleDateString("th-TH"), fmtTime(s.start), s.dayName, e.name, i + 1, x.w || 0, x.r]))));
    const csv = "\ufeff" + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `workout-history-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------------------------------------------------------------- Google Sheet sync
  async function saveAndTestSheet() {
    const inp = document.getElementById("sheet-url");
    const url = (inp?.value || "").trim();
    settings.sheetUrl = url;
    save(K.settings, settings);
    if (!url) { toast("ยกเลิกการเชื่อมต่อ Google Sheet แล้ว"); renderSettings(); return; }
    if (!/^https:\/\/script\.google\.com\/macros\/s\//.test(url)) {
      toast("URL ต้องขึ้นต้นด้วย https://script.google.com/macros/s/..."); return;
    }
    const statusEl = document.getElementById("sheet-status");
    if (statusEl) statusEl.textContent = "กำลังทดสอบการเชื่อมต่อ...";
    try {
      const res = await fetch(`${url}${url.includes("?") ? "&" : "?"}action=ping`, { method: "GET" });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "failed");
      toast(`เชื่อมต่อสำเร็จ! แท็บ "${data.sheet}" (${data.rows} แถว)`);
      renderSettings();
      const s2 = document.getElementById("sheet-status");
      if (s2) s2.textContent = `เชื่อมต่อสำเร็จ ✓ (แท็บ ${data.sheet} · ${data.rows} แถว)`;
      if (history.some((s) => !s.synced)) syncPending(true);
    } catch (err) {
      toast("เชื่อมต่อไม่สำเร็จ ตรวจสิทธิ์ Web App เป็น 'ทุกคน (Anyone)'");
      if (statusEl) statusEl.textContent = `เชื่อมต่อไม่สำเร็จ: ${err.message || err}`;
    }
  }

  async function syncPending(silent) {
    if (!settings.sheetUrl || syncing || !navigator.onLine) return;
    const pending = history.filter((s) => !s.synced);
    if (!pending.length) { if (!silent) toast("ประวัติทั้งหมดซิงก์ลงชีตครบแล้ว ✓"); return; }
    syncing = true;
    const route = (location.hash || "#/").split("/")[1];
    if (route === "summary" || route === "history" || route === "settings") render();
    try {
      const res = await fetch(settings.sheetUrl, {
        method: "POST",
        body: JSON.stringify({ action: "sync", sessions: pending }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "sync failed");
      const doneSet = new Set((data.syncedIds || []).map(String));
      history.forEach((s) => { if (doneSet.has(String(s.id))) s.synced = true; });
      save(K.history, history);
      toast(silent ? "☁️ บันทึกลง Google Sheet แล้ว" : `☁️ ซิงก์สำเร็จ ${doneSet.size} ครั้ง (${data.addedRows} แถว)`);
    } catch {
      if (!silent) toast("ซิงก์ไม่สำเร็จ จะลองใหม่อัตโนมัติเมื่อมีเน็ต");
    } finally {
      syncing = false;
      const r2 = (location.hash || "#/").split("/")[1];
      if (r2 === "summary" || r2 === "history" || r2 === "settings") render();
    }
  }

  async function pullFromSheet() {
    if (!settings.sheetUrl || syncing) return;
    syncing = true; renderSettings();
    try {
      const url = settings.sheetUrl;
      const res = await fetch(`${url}${url.includes("?") ? "&" : "?"}action=list`, { method: "GET" });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "pull failed");
      const existing = new Set(history.map((s) => String(s.id)));
      let added = 0;
      (data.sessions || []).forEach((s) => {
        if (!existing.has(String(s.id))) {
          // map dayId if matching dayName
          const matchDay = P.days.find((d) => s.dayName.includes(d.name));
          s.dayId = matchDay ? matchDay.id : "";
          s.synced = true;
          history.push(s);
          added++;
        }
      });
      history.sort((a, b) => Number(a.end) - Number(b.end));
      save(K.history, history);
      toast(added ? `⬇ ดึงประวัติเพิ่ม ${added} ครั้งสำเร็จ` : "ประวัติในเครื่องครบตรงกับชีตแล้ว ✓");
    } catch {
      toast("ดึงข้อมูลไม่สำเร็จ ลองเช็กการเชื่อมต่ออีกครั้ง");
    } finally {
      syncing = false;
      renderSettings();
    }
  }

  window.addEventListener("online", () => { if (settings.sheetUrl) syncPending(true); });

  // live elapsed clock on workout screen
  setInterval(() => {
    const el = document.getElementById("elapsed");
    if (el && active) el.textContent = `⏱ ${fmtClock((Date.now() - active.start) / 1000)}`;
  }, 1000);

  // ---------------------------------------------------------------- boot
  render();
  if (timer) { if (timer.doneAt && Date.now() - timer.doneAt > 60000) stopTimer(); else renderTimer(); }
  if (active) keepAwake(true);
  if (settings.sheetUrl && navigator.onLine) syncPending(true);
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  window.__wk = { parseRest, parseRange }; // for quick debugging
})();

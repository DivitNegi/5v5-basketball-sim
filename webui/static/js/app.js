// 5v5 Sim — browser UI (no build step, no external libraries)

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// Screens redraw their whole contents on every update (a new play, a sort click, an expanded row). A redrawn element starts at scroll
// 0, so every scrolled table and the page itself jumped back to the top. Replacing the contents of any element that has an id now
// remembers the scroll of the container, of everything scrolled inside it (found again by its position), and of the page.
const KEEP_SCROLL_SKIP = new Set(["rawlog", "feed"]);
function scrollSnapshot(root) {
  const out = [];
  const visit = (el, path) => {
    if (el.scrollTop > 0 || el.scrollLeft > 0) out.push([path.slice(), el.scrollTop, el.scrollLeft]);
    let i = 0;
    for (const child of el.children) { path.push(i++); visit(child, path); path.pop(); }
  };
  visit(root, []);
  return out;
}
function scrollRestore(root, snap) {
  for (const [path, top, left] of snap) {
    let el = root;
    for (const i of path) { el = el?.children?.[i]; if (!el) break; }
    if (el) { el.scrollTop = top; el.scrollLeft = left; }
  }
}
const nativeReplaceChildren = Element.prototype.replaceChildren;
Element.prototype.replaceChildren = function (...nodes) {
  if (!this.id || KEEP_SCROLL_SKIP.has(this.id)) return nativeReplaceChildren.apply(this, nodes);
  const snap = scrollSnapshot(this), x = window.scrollX, y = window.scrollY;
  const rootTop = this.scrollTop, rootLeft = this.scrollLeft;
  nativeReplaceChildren.apply(this, nodes);
  this.scrollTop = rootTop; this.scrollLeft = rootLeft;
  scrollRestore(this, snap.filter((s) => s[0].length));
  if (window.scrollY !== y || window.scrollX !== x) window.scrollTo(x, y);
};
const nativeReplaceWith = Element.prototype.replaceWith;
Element.prototype.replaceWith = function (...nodes) {
  const next = nodes.length === 1 && nodes[0] instanceof Element ? nodes[0] : null;
  if (!this.id || !next) return nativeReplaceWith.apply(this, nodes);
  const snap = scrollSnapshot(this), x = window.scrollX, y = window.scrollY;
  nativeReplaceWith.apply(this, nodes);
  for (const [path, top, left] of snap) {
    let el = next;
    for (const i of path) { el = el?.children?.[i]; if (!el) break; }
    if (el) { el.scrollTop = top; el.scrollLeft = left; }
  }
  if (window.scrollY !== y || window.scrollX !== x) window.scrollTo(x, y);
};

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const api = {
  async get(path) { const r = await fetch(path); return r.json(); },
  async post(path, body) {
    const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) throw new Error(data.error || `Request failed (${r.status})`);
    return data;
  },
};

function toast(text, kind = "") {
  const el = h("div", { class: `toast ${kind}` }, text);
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 4200);
}

// ───────────────────────── state ─────────────────────────
const S = {
  meta: null,
  teamA: null, teamB: null, rules: "NBA", mode: "Game",
  identities: [null, null],      // team identity of the two teams in the current game
  live: null, prevOnCourt: [new Set(), new Set()],
  score: [0, 0], flow: [], series: null,
  active: false, paused: false, speed: 1,
  feedFilter: "raw", boxTeam: 0, boxSort: null,
  gameNo: 1, gameSnapshots: new Map(), gameShots: new Map(), goodPlays: [], lastScoreClock: null,
};

// badges with their level: one chip per badge (highest level kept), coloured by tier, with what the badge does on hover
const BADGE_INFO = {
  acrobat: "Tough layups (contested, over a rim protector, floaters in traffic) go in more",
  deadeye: "Contested jumpers go in more", midrange_maestro: "Every midrange jumper goes in more", post_maestro: "Post-ups, hooks and fadeaways go in more",
  bully: "Draws more shooting fouls going inside", ice_veins: "Free throws in the last five minutes of a close game go in more",
  interceptor: "Picks off more passes and pokes more balls loose", unpluckable: "Gets stripped and picked off less",
  hands_up: "Jumpers he contests go in less", post_wall: "Post-ups against him go in less",
  verticality: "Layups at him go in less, and he is called for fewer fouls going straight up",
  limitless_range: "Takes and makes threes from far beyond the line", catch_shoot: "Cashes open catch-and-shoot looks", ankle_breaker: "Shakes defenders loose off the dribble",
  posterizer: "Dunks through contact", clutch: "Better late in close games", closer: "Takes over late", lockdown: "Gets the toughest defensive assignment",
  rim_protector: "Protects the paint", chasedown: "Chase-down blocks in transition", lob_threat: "Finishes lobs",
  sniper: "Wide-open threes go in more", tough_shot_maker: "Heavily contested jumpers go in more",
  volume_scorer: "Every shot goes in more once he has 12+ attempts in the game", heat_check: "Threes go in more after he makes his last two shots",
  fourth_quarter: "Every shot goes in more in the fourth quarter and overtime", comeback: "Every shot goes in more while his team trails by 8+",
  fast_starter: "Every shot goes in more in the first quarter", giant_slayer: "Layups and dunks over a defender 4+ inches taller go in more",
  sparkplug: "Every shot goes in more when he comes off the bench", big_stage: "Every shot goes in more in playoff games",
  stretch_big: "Threes by a power forward or center go in more", floater_ace: "Floaters and runners in the lane go in more",
  paint_patroller: "Layups and dunks go in less while he is on the floor as the help defender",
  perimeter_lock: "Guards and wings he defends finish worse on drives", closeout_king: "Wide-open threes against him go in less (he closes out late)",
  charity_stripe: "Every free throw goes in more", pickpocket: "Strips the dribbler more often", box_out: "Wins more defensive rebounds",
  putback_boss: "Wins more offensive rebounds", iron_man: "Feels much less fatigue late in games and long stints",
  foul_magnet: "Draws more shooting fouls on jumpers", dimer: "Passes that lead to a shot after a move still count as his assist more often",
};
const TIER_ORDER = { bronze: 1, silver: 2, gold: 3, plat: 4, platinum: 4, hof: 4 };
function badgeList(values) {
  const best = new Map();
  for (const raw of values || []) {
    const m = String(raw).trim().toLowerCase().match(/^(.*?)(?:_(bronze|silver|gold|plat|platinum|hof))?$/);
    const base = m[1], lvl = m[2] || "bronze", t = TIER_ORDER[lvl] || 1;
    if (!base) continue;
    const cur = best.get(base);
    if (!cur || t > cur.t || (!m[2] && false)) best.set(base, { base, t, lvl: m[2] ? lvl : (cur?.lvl || "bronze") });
  }
  return [...best.values()].sort((a, b) => b.t - a.t || a.base.localeCompare(b.base));
}
function badgeChips(values, extra = []) {
  const label = { 1: "Bronze", 2: "Silver", 3: "Gold", 4: "HOF" };
  return h("div", { class: "badges" }, badgeList(values).map((b) => h("span", { class: `badge tier-${b.t}`, title: BADGE_INFO[b.base] || "" },
    `${b.base.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())} · ${b.base === "limitless_range" && b.t === 4 ? "Plat" : label[b.t]}`)), ...extra);
}
function cleanBadges(values) {
  const seen = new Set();
  return (values || []).map((value) => String(value).replace(/_/g, " ").trim().toLowerCase()
    .replace(/\s+(bronze|silver|gold|plat|platinum|hall of fame|hof)$/i, "").trim())
    .filter((value) => value && !seen.has(value) && seen.add(value))
    .map((value) => value.charAt(0).toUpperCase() + value.slice(1));
}

// ───────────────────────── logos & faces ─────────────────────────
// Each image is probed once; afterwards a known-missing one is never requested again (the live view redraws several times a second).
const imageState = new Map();   // url -> "ok" | "missing" | Promise
function withImage(el, url, cls = "") {
  const state = imageState.get(url);
  const attach = () => { el.textContent = ""; const img = h("img", { src: url, alt: "", class: cls });
    // NBA headshots are wide (body included) and are zoomed in the CSS; a square, face-only photo (other sources) must not be zoomed
    const mark = () => img.classList.toggle("sq", img.naturalHeight > 0 && img.naturalWidth / img.naturalHeight < 1.2);
    if (img.complete) mark(); else img.addEventListener("load", mark);
    el.append(img); };
  if (state === "ok") { attach(); return; }
  if (state === "missing") return;
  if (!state) {
    // 200 = image, 202 = the server is downloading it (ask again shortly), anything else = none
    imageState.set(url, (async () => {
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          const r = await fetch(url, { cache: "force-cache" });
          if (r.status === 200) { imageState.set(url, "ok"); return true; }
          if (r.status !== 202) break;
        } catch { break; }
        await new Promise((res) => setTimeout(res, 2500));
      }
      imageState.set(url, "missing");
      return false;
    })());
  }
  imageState.get(url).then?.((ok) => ok && el.isConnected && attach());
}
function logoEl(team, cls = "") {
  const el = h("div", { class: `logo ${cls}`, style: { "--c": team?.color || "#334155" }, ...(team?.name ? { "data-team": team.name } : {}) }, team?.initials || "?");
  if (team?.logo) withImage(el, `/media/logo?code=${team.logo}`);
  return el;
}
function faceEl(name) {
  const parts = (name || "").split(" ").filter(Boolean);
  const init = ((parts[0] || "")[0] || "") + ((parts[parts.length - 1] || "")[0] || "");
  const el = h("div", { class: "face", "data-player": name || "" }, init.toUpperCase());
  withImage(el, `/media/headshot?name=${encodeURIComponent(name)}`);
  return el;
}

// Click any player's name or face, anywhere (box scores, the floor, leaders, awards, schedules...), for his stats pop-up; click any team logo or
// team header for the team card. Places that already open a pop-up on click keep their own behaviour.
const NAME_CELLS = ".pcell, .tcell, .rtop, .court-team-head, .tm, .cmp-name, .pname, .face, .logo";
document.addEventListener("click", (e) => {
  if (performance.now() - (window.__ppAt || 0) < 120) return;   // a row's own handler just opened one
  if (e.target.closest("button, select, input, a, label, .picker-btn, .picker-pop, .coach-card, #setup, .seg, .pp-x, .bld-card")) return;
  const cell = e.target.closest(NAME_CELLS);
  if (!cell) return;
  const teamEl = e.target.closest("[data-team]") || (cell.matches(".court-team-head, .tcell, .tm") ? cell.querySelector("[data-team]") : null);
  const playerEl = cell.matches("[data-player]") ? cell : cell.querySelector("[data-player]") || cell.closest("td, .rtop, .pcell")?.querySelector("[data-player]");
  if (teamEl && (!playerEl || e.target.closest("[data-team]") || cell.matches(".court-team-head, .tcell, .tm"))) { openTeamCard(teamEl.dataset.team); return; }
  // the table he was clicked in names its team (data-pteam), so a 2018 player opens as the 2018 version, not whichever year has the most games
  if (playerEl?.dataset.player) openStatsPlayer(cell.closest("[data-pteam]")?.dataset.pteam || "", playerEl.dataset.player, "auto");
});

// ───────────────────────── team picker ─────────────────────────
function makePicker(root, onPick, extras = null) {   // extras: [{ key, label, sub }] listed above the teams; picking one calls onPick({ extra: key, ... })
  let open = false, hl = 0, filtered = [];
  const btn = h("button", { class: "picker-btn", type: "button" });
  const pop = h("div", { class: "picker-pop hidden" });
  const input = h("input", { placeholder: "Search teams or years…" });
  const list = h("div", { class: "picker-list" });
  pop.append(input, list);
  root.append(btn, pop);

  const show = (team) => {
    if (team?.extra) { btn.replaceChildren(h("div", { class: "logo picker-all" }, "★"), h("span", { class: "t-name" }, team.label), h("span", { class: "t-year" }, team.sub || "")); return; }
    btn.replaceChildren(logoEl(team), h("span", { class: "t-name" }, team ? team.short : "Choose a team"), h("span", { class: "t-year" }, team?.year || ""));
  };
  const render = () => {
    const q = input.value.trim().toLowerCase();
    const teams = S.meta.teams;
    filtered = q ? teams.filter((t) => t.name.toLowerCase().includes(q)) : teams;
    list.replaceChildren();
    if (extras && !q) extras.forEach((x) => list.append(h("div", { class: "picker-opt picker-extra", onclick: () => choose({ ...x, extra: x.key }) },
      h("div", { class: "logo picker-all" }, "★"), h("span", {}, x.label), h("span", { class: "t-year" }, x.sub || ""))));
    let lastYear = null;
    filtered.slice(0, 400).forEach((t, i) => {
      if (!q && t.year !== lastYear) { list.append(h("div", { class: "picker-group" }, t.year || "Other")); lastYear = t.year; }
      list.append(h("div", { class: `picker-opt ${i === hl ? "hl" : ""}`, onclick: () => choose(t) }, logoEl(t), h("span", {}, t.short), h("span", { class: "t-year" }, t.year || "")));
    });
    if (!filtered.length) list.append(h("div", { class: "empty" }, "No team matches."));
  };
  const toggle = (state) => {
    open = state ?? !open;
    pop.classList.toggle("hidden", !open);
    if (open) { hl = 0; input.value = ""; render(); input.focus(); }
  };
  const choose = (t) => { toggle(false); show(t); onPick(t); };
  btn.addEventListener("click", () => toggle());
  input.addEventListener("input", () => { hl = 0; render(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { hl = Math.min(hl + 1, filtered.length - 1); render(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { hl = Math.max(hl - 1, 0); render(); e.preventDefault(); }
    else if (e.key === "Enter" && filtered[hl]) choose(filtered[hl]);
    else if (e.key === "Escape") toggle(false);
  });
  document.addEventListener("click", (e) => { if (open && !root.contains(e.target)) toggle(false); });
  return { set: show };
}

// ───────────────────────── scoreboard ─────────────────────────
function renderScoreboard() {
  const [a, b] = S.identities;
  const side = (team, score, cls) => {
    const el = $(cls === "left" ? "#sbA" : "#sbB");
    if (!team) { el.replaceChildren(); return; }
    const poss = h("div", { class: `poss ${S.live?.possession === team.name ? "on" : ""}` });
    const scoreEl = h("div", { class: "sb-score", id: cls === "left" ? "scA" : "scB" }, score);
    const sub = S.live ? `${(S.live.teams[cls === "left" ? 0 : 1].totals.timeouts ?? "-")} timeouts` : "";
    el.replaceChildren(logoEl(team, "xl"), h("div", { class: "sb-name" }, h("div", { class: "yr" }, team.year || ""), h("div", { class: "nm" }, team.short), h("div", { class: "sub" }, sub)), poss, scoreEl);
  };
  side(a, S.score[0], "left");
  side(b, S.score[1], "right");
  document.documentElement.style.setProperty("--team-a", a?.color || "#4f8cff");
  document.documentElement.style.setProperty("--team-b", b?.color || "#f43f5e");
  const margin = S.score[0] - S.score[1];
  const fill = $("#sbMargin");
  const w = Math.min(50, Math.abs(margin) * 2.2);
  fill.style.width = `${w}%`;
  fill.style.left = margin >= 0 ? `${50 - w}%` : "50%";
  fill.style.background = margin >= 0 ? (a?.color || "#4f8cff") : (b?.color || "#f43f5e");
}

function bumpScore(idx) {
  const el = $(idx === 0 ? "#scA" : "#scB");
  if (!el) return;
  el.classList.remove("bump"); void el.offsetWidth; el.classList.add("bump");
}

function setStatus(text, live) {
  $("#sbStatus").replaceChildren(h("span", { class: `pill ${live ? "live" : ""}` }, text));
}

// ───────────────────────── on the floor ─────────────────────────
const STAT_COLS = [
  ["min", "MIN"], ["pts", "PTS"], ["reb", "REB"], ["ast", "AST"], ["stl", "STL"], ["blk", "BLK"], ["tov", "TO"], ["pf", "PF"],
  ["fg", "FG"], ["tp", "3PT"], ["ft", "FT"], ["pm", "+/-"],
];
const cell = (p, key) => {
  if (key === "fg") return `${p.fgm}-${p.fga}`;
  if (key === "tp") return `${p.tpm}-${p.tpa}`;
  if (key === "ft") return `${p.ftm}-${p.fta}`;
  if (key === "pm") return h("span", { class: p.pm > 0 ? "pm-pos" : p.pm < 0 ? "pm-neg" : "" }, p.pm > 0 ? `+${p.pm}` : p.pm);
  if (key === "min") return (p.min ?? 0).toFixed(1);
  return p[key];
};

function playerCell(p, slot) {
  return h("td", { class: "l" }, h("div", { class: "pcell" },
    slot ? h("span", { class: "slot" }, slot) : null,
    faceEl(p.name),
    h("span", { class: "pname" }, p.name, p.rookie ? h("span", { class: "tag rk" }, "R") : null, p.pf >= 5 ? h("span", { class: "tag foul" }, `${p.pf} PF`) : null)));
}

// ---- On the floor: form badges, foul pips, energy, ball handler, scoring floaters and sub animations
S.recentScores = {}; S.enteredAt = {}; S.leaving = [];
// hot after 3 straight makes (or 3 of the last 4 with the last two in); cold after 0-for-4. Read from the shot log, newest first.
function shotForm(name) {
  const last = [];
  for (let i = S.shots.length - 1; i >= 0 && last.length < 4; i--) if (S.shots[i].player === name) last.push(S.shots[i].made);
  if (last.length >= 3 && last[0] && last[1] && last[2]) return "hot";
  if (last.length === 4 && last[0] && last[1] && last.filter(Boolean).length >= 3) return "hot";
  if (last.length === 4 && !last.some(Boolean)) return "cold";
  return "";
}
function courtPlayerCell(p, slot) {
  const form = shotForm(p.name), now = performance.now();
  const energy = p.energy == null ? null : Math.max(0, Math.min(100 - (p.stint || 0) * 6, ((p.energy - 85) / 15) * 100));
  const rec = S.recentScores[p.name], age = rec ? now - rec.at : 1e9;
  const pips = h("span", { class: "pips", title: `${p.pf} personal fouls` }, Array.from({ length: p.foul_limit || 6 }, (_, i) => i).map((i) => h("i", { class: i < p.pf ? (p.pf >= 5 ? "red" : p.pf >= 3 ? "yel" : "on") : "" })));
  return h("td", { class: "l" }, h("div", { class: "pcell" }, slot ? h("span", { class: "slot" }, slot) : null, faceEl(p.name),
    h("div", { class: "pstack" },
      h("span", { class: "pname" }, p.name, p.rookie ? h("span", { class: "tag rk" }, "R") : null,
        form ? h("span", { class: `form ${form}`, title: form === "hot" ? "Hot: making his shots" : "Cold: has missed his last four" }, form === "hot" ? "🔥" : "🧊") : null,
        age < 1500 ? h("span", { class: "floater2", style: { animationDelay: `-${Math.round(age)}ms` } }, `+${rec.pts}`) : null),
      h("div", { class: "pmeta" }, pips, energy == null ? null : h("span", { class: "energy", title: `Energy ${p.energy}% · ${p.stint} min this stint` }, h("i", { style: { width: `${Math.max(6, energy)}%`, background: energy >= 70 ? "var(--green)" : energy >= 35 ? "var(--accent)" : "var(--red)" } }))))));
}

function renderCourt() {
  const root = $("#court");
  if (!S.live) { root.replaceChildren(h("div", { class: "empty" }, "The ten players on the floor show here during a game.")); return; }
  const blocks = S.live.teams.map((t, i) => {
    const prev = S.prevOnCourt[i];
    const now = new Set(t.court.map((p) => p.name));
    const nowMs = performance.now();
    if (prev.size) {   // a substitution: the player coming in is flagged for ~1.2 s, the one going out is kept as a fading ghost row
      for (const p of t.court) if (!prev.has(p.name)) S.enteredAt[p.name] = nowMs;
      for (const n of prev) if (!now.has(n)) S.leaving.push({ name: n, side: i, at: nowMs });
    }
    S.leaving = S.leaving.filter((g) => nowMs - g.at < 1300);
    const rows = t.court.map((p) => {
      const sinceIn = nowMs - (S.enteredAt[p.name] ?? -1e9), isIn = sinceIn < 1300, onBall = t.ball === p.name;
      return h("tr", { class: `${isIn ? "entered" : ""} ${onBall ? "on-ball" : ""}`, style: isIn ? { "--delay": `-${Math.round(sinceIn)}ms` } : null }, courtPlayerCell(p, p.pos), ...STAT_COLS.map(([k]) => h("td", { class: k === "pts" ? "pts" : k === "pm" ? (p.pm > 0 ? "pm-pos" : p.pm < 0 ? "pm-neg" : "") : "" }, cell(p, k))));
    });
    for (const g of S.leaving.filter((x) => x.side === i)) rows.push(h("tr", { class: "leaving", style: { "--delay": `-${Math.round(nowMs - g.at)}ms` } }, h("td", { class: "l", colspan: STAT_COLS.length + 1 }, `↓ ${g.name} checks out`)));
    S.prevOnCourt[i] = now;
    const tot = t.totals;
    return h("div", { class: "court-team", "data-pteam": t.name, style: { "--c": t.color } },
      h("div", { class: "court-team-head" }, logoEl(t), t.short, h("span", { class: "tot" }, `FG ${tot.fgm}-${tot.fga} · 3PT ${tot.tpm}-${tot.tpa} · FT ${tot.ftm}-${tot.fta}`)),
      h("div", { class: "court-scroll" }, h("table", { class: "stats" }, h("thead", {}, h("tr", {}, h("th", { class: "l" }, "Player"), ...STAT_COLS.map(([, l]) => h("th", {}, l)))), h("tbody", {}, rows))));
  });
  const keep = $$("#court .court-scroll").map((el) => el.scrollLeft);   // a re-render must not snap the scroll back
  root.replaceChildren(...blocks);
  $$("#court .court-scroll").forEach((el, i) => { el.scrollLeft = keep[i] || 0; });
  // "checks out" ghost rows fade to invisible after ~1.3 s but stay in the table until the next render, which may never come (paused, jump to Final):
  // schedule one more render so they are removed instead of leaving blank rows
  clearTimeout(S.leavingTimer);
  if (S.leaving.length) S.leavingTimer = setTimeout(() => { S.leaving = S.leaving.filter((g) => performance.now() - g.at < 1300); if (S.live) renderCourt(); }, 1400);
}

// ───────────────────────── team compare ─────────────────────────
function renderCompare() {
  const root = $("#compare");
  if (!S.live) { root.replaceChildren(h("div", { class: "empty" }, "Team stats appear once the game starts.")); return; }
  const [A, B] = S.live.teams;
  const rows = [
    ["FG%", A.totals.fgp, B.totals.fgp, true], ["3PT%", A.totals.tpp, B.totals.tpp, true], ["FT%", A.totals.ftp, B.totals.ftp, true],
    ["Rebounds", A.totals.reb, B.totals.reb], ["Assists", A.totals.ast, B.totals.ast], ["Steals", A.totals.stl, B.totals.stl],
    ["Blocks", A.totals.blk, B.totals.blk], ["Turnovers", A.totals.tov, B.totals.tov], ["Points in paint", A.totals.paint, B.totals.paint],
    ["Fast break", A.totals.fastbreak, B.totals.fastbreak], ["2nd chance", A.totals.second, B.totals.second],
  ];
  root.replaceChildren(
    h("div", { class: "cmp-head" }, h("span", {}, A.short), h("span", {}, ""), h("span", {}, B.short)),
    ...rows.map(([label, a, b, pct]) => {
      const va = a ?? 0, vb = b ?? 0, max = pct ? 100 : Math.max(1, va, vb);
      return h("div", { class: "cmp-row" },
        h("span", { class: "v" }, pct ? (a == null ? "–" : a.toFixed(1)) : va),
        h("div", { class: "bar left" }, h("i", { style: { width: `${(va / max) * 100}%`, background: A.color } })),
        h("span", { class: "lbl" }, label),
        h("div", { class: "bar" }, h("i", { style: { width: `${(vb / max) * 100}%`, background: B.color } })),
        h("span", { class: "v r" }, pct ? (b == null ? "–" : b.toFixed(1)) : vb));
    }));
}

// ───────────────────────── box score ─────────────────────────
const BOX_COLS = [
  ["min", "MIN"], ["pts", "PTS"], ["reb", "REB"], ["oreb", "OREB"], ["ast", "AST"], ["stl", "STL"], ["blk", "BLK"], ["tov", "TO"], ["pf", "PF"],
  ["fg", "FG"], ["fgp", "FG%"], ["tp", "3PT"], ["tpp", "3P%"], ["ft", "FT"], ["ftp", "FT%"], ["pm", "+/-"],
];
// During a series (a lone series, a playoff bracket, or a season's playoffs) the picker also offers every earlier game of it, from the bracket's box scores.
S.boxGame = "live";
async function refreshBoxSeries() {
  try { BR.data = await api.get("/api/bracket"); } catch { return; }
  if ($("#view-box").classList.contains("active")) renderBox();
}
function boxSeries() {
  const names = (S.live?.teams || []).map((t) => t.name);
  return names.length === 2 ? seriesFor(names[0], names[1]) : null;
}
function boxGamePicker() {
  const sel = $("#boxGame");
  if (!sel) return;
  const sr = boxSeries(), games = sr ? [...(sr.games || [])].filter(([n]) => sr.boxes?.[n] || sr.boxes?.[String(n)]).reverse() : [];
  if (S.boxGame !== "live" && !games.some(([n]) => n === S.boxGame)) S.boxGame = "live";
  sel.hidden = !games.length;
  const names = (S.live?.teams || []).map((t) => t.name);
  const sig = games.map(([n]) => n).join(",") + "|" + S.boxGame + "|" + names.join(",");
  if (sel.dataset.sig === sig) return;
  sel.dataset.sig = sig;
  const scoreOf = (n, sa, sb) => { const aFirst = sr.a === names[0]; const nick = (nm) => (identOf(nm).short || nm).split(" ").pop(); return `${nick(names[0])} ${aFirst ? sa : sb} – ${aFirst ? sb : sa} ${nick(names[1])}`; };
  sel.replaceChildren(h("option", { value: "live", selected: S.boxGame === "live" }, "Live game"),
    ...games.map(([n, sa, sb]) => h("option", { value: String(n), selected: S.boxGame === n }, `Game ${n} · ${scoreOf(n, sa, sb)}`)));
}
// one earlier series game as the live table's team shape (box rows + totals)
function boxFromBracket(n, teamName) {
  const sr = boxSeries(), boxes = sr?.boxes?.[n] || sr?.boxes?.[String(n)];
  const tm = boxes?.find((t) => t.name === teamName);
  if (!tm) return null;
  const pc = (m, a) => (a ? 100 * m / a : null);
  const rows = (tm.players || []).map((r) => ({ ...r, starter: !!r.st, on: false, fgp: pc(r.fgm, r.fga), tpp: pc(r.tpm, r.tpa), ftp: pc(r.ftm, r.fta) }));
  const tot = {};
  ["pts", "reb", "oreb", "ast", "stl", "blk", "tov", "pf", "fgm", "fga", "tpm", "tpa", "ftm", "fta"].forEach((k) => { tot[k] = rows.reduce((a, r) => a + (r[k] || 0), 0); });
  Object.assign(tot, { fgp: pc(tot.fgm, tot.fga), tpp: pc(tot.tpm, tot.tpa), ftp: pc(tot.ftm, tot.fta) });
  return { box: rows, totals: tot, past: true };
}
function renderBox() {
  const root = $("#boxTable");
  if (!S.live) { root.replaceChildren(h("div", { class: "empty" }, "No game yet.")); return; }
  if (!BR.data && !S.boxFetching) { S.boxFetching = true; refreshBoxSeries().finally(() => { S.boxFetching = false; }); }
  boxGamePicker();
  $$("#boxTeam button").forEach((b, i) => { b.textContent = S.live.teams[i].short; });
  const t = S.boxGame === "live" ? S.live.teams[S.boxTeam] : boxFromBracket(S.boxGame, S.live.teams[S.boxTeam].name);
  if (!t) { root.replaceChildren(h("div", { class: "empty" }, "That game's box score is not available.")); return; }
  let players = [...t.box];
  const sortKey = S.boxSort;
  if (sortKey) players.sort((x, y) => (y[sortKey] ?? -1) - (x[sortKey] ?? -1));
  const starters = sortKey ? players : players.filter((p) => p.starter);
  const bench = sortKey ? [] : players.filter((p) => !p.starter);
  const fmtCell = (p, k) => (k === "fgp" || k === "tpp" || k === "ftp") ? (p[k] == null ? "–" : p[k].toFixed(1)) : cell(p, k);
  const row = (p) => h("tr", { class: `${p.on ? "" : "bench"} ${p.out ? "out" : ""}` }, playerCell(p, p.on ? "●" : ""), ...BOX_COLS.map(([k]) => h("td", { class: k === "pts" ? "pts" : "" }, fmtCell(p, k))));
  const tot = t.totals;
  const totals = h("tr", { class: "total" }, h("td", { class: "l" }, "Team"), ...BOX_COLS.map(([k]) => h("td", {}, k === "min" ? "" : k === "pm" ? "" : k === "oreb" ? "" : fmtCell(tot, k))));
  const head = h("tr", {}, h("th", { class: "l" }, "Player"), ...BOX_COLS.map(([k, l]) => h("th", {
    class: `sortable ${S.boxSort === k ? "sorted" : ""}`,
    onclick: () => { S.boxSort = S.boxSort === k ? null : (["fg", "tp", "ft"].includes(k) ? { fg: "fgm", tp: "tpm", ft: "ftm" }[k] : k); renderBox(); },
  }, l)));
  const body = [];
  if (!sortKey) body.push(h("tr", { class: "sep" }, h("td", { class: "l", colspan: BOX_COLS.length + 1 }, "Starters")));
  body.push(...starters.map(row));
  if (bench.length) { body.push(h("tr", { class: "sep" }, h("td", { class: "l", colspan: BOX_COLS.length + 1 }, "Bench"))); body.push(...bench.map(row)); }
  body.push(totals);
  root.replaceChildren(h("table", { class: "stats", "data-pteam": S.live.teams[S.boxTeam].name }, h("thead", {}, head), h("tbody", {}, body)));
}

// ───────────────────────── play-by-play ─────────────────────────
const SCORE_RE = /^(.+?) \| ([0-9]+:[0-9]{2}) \| (.+?): (\d+)\s+(.+?): (\d+)$/;
const feed = { block: null, lines: [], last: [0, 0] };

function classifyLines(lines) {
  const text = lines.join(" ").toLowerCase();
  if (/turnover|steal|stolen|picks? (him|it) off|offensive foul|travel|shot clock violation|out of bounds off|loses (it|the handle)/.test(text)) return "tov";
  if (/foul/.test(text)) return "foul";
  if (/miss|no good|off the rim|won.t drop|spins off|rims out|comes? off long|blocked|swat/.test(text)) return "miss";
  return "";
}

function newBlock() {
  feed.block = h("div", { class: "ev pending" }, h("div", { class: "rail" }), h("div", { class: "body" }));
  feed.lines = [];
  feed.miss = false;
}

// "X will guard Y" opening-matchup lines are left out of the play-by-play
const GUARD_RE = /\bwill guard\b|^\s*When .+ are on offense:\s*$/;
const rawState = { last: [0, 0], namesKey: "", re: null };
// glide to the newest line; repeated calls just re-aim the same glide
function pinBottom(root) {
  root._stick = true; root._auto = true;
  clearTimeout(root._autoT);
  root.scrollTo({ top: root.scrollHeight, behavior: "smooth" });
  root._autoT = setTimeout(() => {
    if (root._auto) root.scrollTo({ top: root.scrollHeight, behavior: "instant" });   // the glide did not finish (busy or background tab): land exactly on the newest line
    root._auto = false; root._stick = root.scrollHeight - root.scrollTop - root.clientHeight < 48; if (root._stick) { root._behind = 0; } syncLatestButton();
  }, 450);
}
// the "Jump to latest" button: visible only while you are scrolled up, with how many new plays you are missing
function syncLatestButton() {
  const root = $("#rawlog"), btn = $("#pbpLatest");
  if (!btn) return;
  const behind = !root._stick && root.scrollHeight - root.scrollTop - root.clientHeight > 80;
  btn.classList.toggle("hidden", !behind || S.feedFilter !== "raw");
  btn.textContent = root._behind ? `Jump to latest · ${root._behind} new ⤓` : "Jump to latest ⤓";
}
const escHtml = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
function nameRegex() {
  const names = (S.live?.teams || []).flatMap((t) => (t.box || []).map((p) => p.name)).filter(Boolean);
  const key = names.join("|");
  if (key !== rawState.namesKey) {
    rawState.namesKey = key;
    rawState.re = names.length ? new RegExp(`(${names.sort((x, y) => y.length - x.length).map((n) => escHtml(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "g") : null;
  }
  return rawState.re;
}
function rawLine(line, shot) {
  const root = $("#rawlog");
  root.querySelector(".empty")?.remove();
  if (!root.dataset.watch) {   // follow the newest line until the user scrolls up; following resumes when they scroll back to the bottom
    root.dataset.watch = "1"; root._stick = true;
    // our own smooth scrolling must not look like the user scrolling away: only user input (wheel, touch, keys, scrollbar drag) can unpin
    const userScrolling = () => { root._auto = false; clearTimeout(root._autoT); };
    ["wheel", "touchstart", "keydown", "pointerdown"].forEach((ev) => root.addEventListener(ev, userScrolling, { passive: true }));
    root.addEventListener("scroll", () => {
      if (root._auto) return;
      root._stick = root.scrollHeight - root.scrollTop - root.clientHeight < 48;
      if (root._stick) root._behind = 0;
      syncLatestButton();
    }, { passive: true });
    $("#pbpLatest").addEventListener("click", () => { root._behind = 0; pinBottom(root); syncLatestButton(); });
  }
  const t = line.trim();
  let el;
  const sm = t.match(SCORE_RE);
  if (sm) {
    const [, period, clock, na, sa, nb, sb] = sm;
    const idA = S.identities?.find((x) => x && x.name === na), idB = S.identities?.find((x) => x && x.name === nb);
    const now = [Number(sa), Number(sb)];
    const scored = now[0] > rawState.last[0] ? 0 : now[1] > rawState.last[1] ? 1 : -1;
    if (scored >= 0 && root.lastElementChild) { root.lastElementChild.classList.remove("miss", "tov", "foul"); root.lastElementChild.classList.add("made"); }   // the play that scored is a make, whatever else its words say
    rawState.last = now;
    const side = (id, name, sc, hot) => h("span", { class: `sb-side ${hot ? "hot" : ""}`, style: { "--c": id?.color || "#64748b" } }, h("span", { class: "sb-name" }, id?.short || name.replace(/^\d{4} /, "")), h("b", {}, sc));
    el = h("div", { class: "pbp-score" }, h("span", { class: "pbp-clock" }, `${period} · ${clock}`), side(idA, na, sa, scored === 0), h("span", { class: "sb-dash" }, "–"), side(idB, nb, sb, scored === 1));
  } else if (/^-{2,}\s*(start|end) of|^(halftime|end of regulation|final)/i.test(t)) {
    el = h("div", { class: "pbp-period" }, h("span", {}, t.replace(/-/g, "").trim().toUpperCase()));
    rawState.last = rawState.last;
  } else if (/^\[(GUI|Simulation)/.test(t)) {
    el = h("div", { class: "pbp-sys" }, t.replace(/^\[GUI\]\s*/, ""));
  } else {
    el = h("div", { class: "pbp-line" });
    let html = escHtml(line.replace(/\s+$/, ""));
    const re = nameRegex();
    if (re) html = html.replace(re, '<b class="nm">$1</b>');
    el.innerHTML = html;
    if (shot === "make") el.classList.add("made");          // the engine says how the shot ended: no guessing from the wording
    else if (shot === "miss") el.classList.add("miss");
    else if (/steal|stolen|turnover|loses the|travel/i.test(t)) el.classList.add("tov");
    else if (/foul/i.test(t)) el.classList.add("foul");
  }
  root.append(el);
  while (root.children.length > 5000) root.firstChild.remove();
  if (PF.open) pbpFloatAdd(el);
  // the "N new" button is refreshed once per batch (drainEvents): it reads the log's scroll height, and reading it after every line
  // made the browser lay out all 5,000 lines per line -- a jump while scrolled up crawled at ~15 lines a second
  if (!root._stick && el.className !== "pbp-sys") { root._behind = (root._behind || 0) + 1; root._wantSync = true; }
  if (root._stick) root._wantPin = true;   // the batch scrolls once, after all its lines are in
}

// ---- the pop-out play-by-play: a small window that stays on screen on every tab (Game, Coach, Stats...). Drag it by its top bar, resize
// it from the corner, minimise it to just the score. Where it sits and whether it is open are remembered in this browser.
const PF = { open: false, el: null, body: null, score: null, stick: true, pinQueued: false };
function pbpFloatSave() {
  if (!PF.el) return;
  try { localStorage.setItem("pbpFloat", JSON.stringify({ open: PF.open, min: PF.el.classList.contains("min"), left: PF.el.style.left, top: PF.el.style.top, w: PF.el.style.width, h: PF.el.style.height })); } catch {}
}
function pbpFloatAdd(el) {
  if (!PF.body) return;
  const c = el.cloneNode(true);
  if (c.classList.contains("pbp-score")) PF.score.replaceChildren(el.cloneNode(true));
  PF.body.append(c);
  while (PF.body.children.length > 400) PF.body.firstChild.remove();
  if (PF.stick && !PF.pinQueued) { PF.pinQueued = true; requestAnimationFrame(() => { PF.pinQueued = false; PF.body.scrollTop = PF.body.scrollHeight; }); }
}
function pbpFloatOpen(on) {
  PF.open = on;
  if (!on) { PF.el?.remove(); PF.el = PF.body = PF.score = null; try { const st = JSON.parse(localStorage.getItem("pbpFloat") || "{}"); st.open = false; localStorage.setItem("pbpFloat", JSON.stringify(st)); } catch {} return; }
  if (PF.el) return;
  let st = {};
  try { st = JSON.parse(localStorage.getItem("pbpFloat") || "{}"); } catch {}
  PF.score = h("div", { class: "pf-score" });
  const minBtn = h("button", { class: "pf-btn", title: "Minimise / restore" }, "–");
  const closeBtn = h("button", { class: "pf-btn", title: "Close (the play-by-play stays on the Game tab)" }, "✕");
  const head = h("div", { class: "pf-head" }, h("span", { class: "pf-title" }, "Live"), PF.score, minBtn, closeBtn);
  PF.body = h("div", { class: "rawlog pf-body" });
  PF.el = h("div", { class: `pbp-float${st.min ? " min" : ""}` }, head, PF.body);
  if (st.left && st.top) Object.assign(PF.el.style, { left: st.left, top: st.top, right: "auto", bottom: "auto" });
  if (st.w) PF.el.style.width = st.w;
  if (st.h) PF.el.style.height = st.h;
  document.body.append(PF.el);
  // what is already in the game log, so the window does not open empty
  const log = $("#rawlog"), have = [...log.children].filter((x) => !x.classList.contains("empty")).slice(-200);
  have.forEach((x) => PF.body.append(x.cloneNode(true)));
  const lastScore = [...log.querySelectorAll(".pbp-score")].pop();
  if (lastScore) PF.score.replaceChildren(lastScore.cloneNode(true));
  PF.body.scrollTop = PF.body.scrollHeight;
  PF.body.addEventListener("scroll", () => { PF.stick = PF.body.scrollHeight - PF.body.scrollTop - PF.body.clientHeight < 40; }, { passive: true });
  minBtn.addEventListener("click", () => { PF.el.classList.toggle("min"); pbpFloatSave(); });
  closeBtn.addEventListener("click", () => pbpFloatOpen(false));
  // drag by the top bar (not the buttons); kept inside the window
  head.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".pf-btn")) return;
    const r = PF.el.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    head.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const x = Math.max(0, Math.min(window.innerWidth - 120, ev.clientX - dx)), y = Math.max(0, Math.min(window.innerHeight - 40, ev.clientY - dy));
      Object.assign(PF.el.style, { left: `${x}px`, top: `${y}px`, right: "auto", bottom: "auto" });
    };
    const up = () => { head.removeEventListener("pointermove", move); head.removeEventListener("pointerup", up); pbpFloatSave(); };
    head.addEventListener("pointermove", move); head.addEventListener("pointerup", up);
  });
  new ResizeObserver(() => pbpFloatSave()).observe(PF.el);
  pbpFloatSave();
}

function addFeedLine(line, shot) {
  const root = $("#feed");
  const empty = $(".empty", root);
  if (empty) empty.remove();
  if (GUARD_RE.test(line)) return;
  if (!line.trim() && !$("#rawlog").lastChild?.textContent) return;
  rawLine(line, shot);
  if (!line.trim()) return;
  const m = line.match(SCORE_RE);
  if (m) { closeBlock(m); return; }
  if (/^-{2,}\s*(start|end) of/i.test(line) || /^(halftime|end of regulation|final)/i.test(line.trim())) {
    root.prepend(h("div", { class: "ev period" }, line.replace(/-/g, "").trim().toUpperCase()));
    return;
  }
  if (line.startsWith("[GUI]") || line.startsWith("[Simulation")) {
    root.prepend(h("div", { class: "ev sys" }, h("div", { class: "rail" }), h("div", {}, line.replace("[GUI] ", ""))));
    return;
  }
  if (!feed.block) newBlock();
  feed.lines.push(line);
  if (shot === "miss") feed.miss = true;
}

function closeBlock(m) {
  const root = $("#feed");
  const [, period, clock, , sa, , sb] = m;
  const now = [Number(sa), Number(sb)];
  const delta = [now[0] - feed.last[0], now[1] - feed.last[1]];
  feed.last = now;
  if (!feed.block || !feed.lines.length) { newBlock(); return; }
  const block = feed.block;
  const scored = delta[0] > 0 ? 0 : delta[1] > 0 ? 1 : -1;
  const pts = scored >= 0 ? delta[scored] : 0;
  const kind = scored >= 0 ? (pts >= 3 ? "three" : "score") : (feed.miss ? "miss" : classifyLines(feed.lines));
  const isDunk = scored >= 0 && /dunk|slam|jam|throws it down|hammers/i.test(feed.lines.join(" "));
  block.className = `ev ${kind} ${isDunk ? "dunk" : ""}`;
  block.dataset.kind = scored >= 0 ? "score" : (kind || "other");
  const team = scored >= 0 ? S.identities[scored] : null;
  if (team) block.querySelector(".rail").style.background = team.color;
  const body = block.querySelector(".body");
  const result = feed.lines[feed.lines.length - 1];
  const detail = feed.lines.slice(0, -1);
  body.append(...[
    h("span", { class: "sc" }, `${period} ${clock} · ${now[0]}-${now[1]}`),
    h("div", { class: scored >= 0 ? "result made" : "result" }, result),
    detail.length ? h("div", { class: "detail" }, detail.slice(-2).join(" ")) : null,
  ].filter(Boolean));
  const positive = scored >= 0
    ? feed.lines.filter((line) => /\b(buries|drills|hits|makes|cash|scores|finishes|slams|dunks|lays? it in|knocks? down|connects|assist|finds)\b/i.test(line))
    : feed.lines.filter((line) => /\b(steals?|stolen|picks? .* off|blocks?|swats?|chasedown|forces? the turnover|draws? (?:the )?charge)\b/i.test(line));
  for (const line of positive) {
    S.goodPlays.unshift({ game: S.gameNo, period, clock, score: `${now[0]}-${now[1]}`, text: line });
  }
  S.goodPlays.length = Math.min(S.goodPlays.length, 3000);
  S.plays.unshift({ period, clock, score: `${now[0]}-${now[1]}`, text: feed.lines.join(" ") });
  S.plays.length = Math.min(S.plays.length, 1500);
  root.prepend(block);
  applyFeedFilter(block);
  while (root.children.length > 450) root.lastChild.remove();
  newBlock();
}

function applyFeedFilter(el) {
  const k = el.dataset.kind;
  let show = true;
  if (S.feedFilter === "scores") show = k === "score";
  else if (S.feedFilter === "key") show = k === "score" || k === "tov" || k === "foul";
  el.style.display = show ? "" : "none";
}

// ───────────────────────── game flow chart ─────────────────────────
function periodIndex(label) {
  const l = (label || "").toLowerCase();
  const q = { "1st": 0, "2nd": 1, "3rd": 2, "4th": 3 }[l];
  if (q !== undefined) return q;
  const ot = l.match(/ot\s*(\d*)/);
  if (ot) return 3 + (Number(ot[1]) || 1);
  return 0;
}
function flowElapsed(period, clock) {
  const qLen = S.rules === "FIBA" ? 600 : 720;
  const idx = periodIndex(period);
  const [mm, ss] = (clock || "0:00").split(":").map(Number);
  const left = mm * 60 + ss;
  return idx < 4 ? idx * qLen + (qLen - left) : 4 * qLen + (idx - 4) * 300 + (300 - left);
}
function flowPoints() {
  // time only moves forward: a point that goes backwards is a replay of one already drawn (e.g. after a reconnect)
  const out = [];
  for (const [period, clock, margin] of S.flow) {
    const t = flowElapsed(period, clock);
    if (out.length && t < out[out.length - 1][0]) continue;
    out.push([t, margin]);
  }
  return out;
}
function renderFlow(rootSel, height) {
  const root = $(rootSel);
  const pts = flowPoints();
  if (!pts.length) { root.replaceChildren(h("div", { class: "empty" }, "The scoring margin is drawn here as the game goes.")); return; }
  const qLen = S.rules === "FIBA" ? 600 : 720;
  const W = 1000, H = height, pad = 26;
  const maxT = Math.max(4 * qLen, pts[pts.length - 1][0]);
  const maxM = Math.max(8, ...pts.map((p) => Math.abs(p[1]))) * 1.15;
  const x = (t) => pad + (t / maxT) * (W - pad * 2);
  const y = (m) => H / 2 - (m / maxM) * (H / 2 - 14);
  const [A, B] = S.identities;
  let d = `M ${x(0)} ${y(0)}`;
  for (const [t, m] of pts) d += ` L ${x(t)} ${y(m)}`;
  const area = `${d} L ${x(pts[pts.length - 1][0])} ${y(0)} Z`;
  const svg = `
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${H}px">
      <defs>
        <clipPath id="up${height}"><rect x="0" y="0" width="${W}" height="${H / 2}"/></clipPath>
        <clipPath id="dn${height}"><rect x="0" y="${H / 2}" width="${W}" height="${H / 2}"/></clipPath>
        <linearGradient id="ga${height}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${A?.color || "#4f8cff"}" stop-opacity=".55"/><stop offset="1" stop-color="${A?.color || "#4f8cff"}" stop-opacity=".05"/></linearGradient>
        <linearGradient id="gb${height}" x1="0" x2="0" y1="1" y2="0"><stop offset="0" stop-color="${B?.color || "#f43f5e"}" stop-opacity=".55"/><stop offset="1" stop-color="${B?.color || "#f43f5e"}" stop-opacity=".05"/></linearGradient>
      </defs>
      ${[1, 2, 3].map((q) => `<line class="grid" x1="${x(q * qLen)}" x2="${x(q * qLen)}" y1="8" y2="${H - 8}"/>`).join("")}
      <line class="axis" x1="${pad}" x2="${W - pad}" y1="${y(0)}" y2="${y(0)}"/>
      <path d="${area}" fill="url(#ga${height})" clip-path="url(#up${height})"/>
      <path d="${area}" fill="url(#gb${height})" clip-path="url(#dn${height})"/>
      <path d="${d}" fill="none" stroke="rgba(232,237,246,.85)" stroke-width="1.6" vector-effect="non-scaling-stroke"/>
    </svg>`;
  const lead = Math.round(maxM / 1.15);
  const dot = (c) => `<i style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${c};margin-right:6px"></i>`;
  const legend = `<div class="flow-legend"><span>${dot(A?.color || "#4f8cff")}${A?.short || "A"} ahead (up)</span><span>${dot(B?.color || "#f43f5e")}${B?.short || "B"} ahead (down)</span><span class="muted">scale ±${lead}</span></div>`;
  const qlabels = `<div class="flow-q">${["Q1", "Q2", "Q3", "Q4"].map((q, i) => `<span style="left:${100 * x(i * qLen + qLen / 2) / W}%">${q}</span>`).join("")}</div>`;
  root.innerHTML = legend + `<div class="flow-plot">${svg}${qlabels}</div>`;
  const last = pts[pts.length - 1][1];
  const big = Math.max(...pts.map((p) => p[1])), small = Math.min(...pts.map((p) => p[1]));
  $("#flowNote").textContent = `Largest leads: ${A?.short || "A"} ${Math.max(0, big)}, ${B?.short || "B"} ${Math.max(0, -small)} · now ${last > 0 ? `${A?.short} by ${last}` : last < 0 ? `${B?.short} by ${-last}` : "tied"}`;
}

// ───────────────────────── live data ─────────────────────────
function applyLive(snap) {
  // a live view whose score dropped is the next game of a series: keep the finished game's last view for its snapshot
  const tot = (v) => (v?.teams || []).reduce((n, t) => n + (t.score || 0), 0);
  if (S.live && snap?.teams && tot(snap) < tot(S.live) && tot(S.live) > 0 && S.live !== S.snappedLive) S.finishedLive = { n: S.gameNo, live: S.live };
  S.live = snap;
  if (snap?.teams) {
    S.identities = snap.teams.map((t) => ({ name: t.name, short: t.short, year: t.year, initials: t.initials, logo: t.logo, color: t.color, color2: t.color2 }));
    const scores = snap.teams.map((t) => t.score);
    const changed = [scores[0] !== S.score[0], scores[1] !== S.score[1]];
    S.score = scores;
    renderScoreboard();
    changed.forEach((c, i) => c && bumpScore(i));
  }
  renderCourt();
  renderCompare();
  if ($("#view-box").classList.contains("active")) renderBox();
}

function applyScore(msg, paint = true) {
  const startsFresh = /^1st$/i.test(msg.period || "") && /^(12|10):00$/.test(msg.clock || "") && Number(msg.score_a) === 0 && Number(msg.score_b) === 0;
  // a new game in a series starts when a 1st-quarter score arrives right after a later period's (the 12:00 0-0 line is not always the first one seen)
  const newGame = (startsFresh && S.lastScoreClock === "0:00") || (/^1st$/i.test(msg.period || "") && S.lastScorePeriod && !/^1st$/i.test(S.lastScorePeriod));
  if (newGame && S.live) {
    S.gameSnapshots.set(S.gameNo, structuredClone(S.finishedLive?.n === S.gameNo ? S.finishedLive.live : S.live)); S.snappedLive = S.live; S.finishedLive = null;
    S.gameShots.set(S.gameNo, S.shots); S.shots = []; redrawShotCharts();   // the finished game's shots are kept for its player cards
    S.gameNo += 1;
  }
  $("#sbPeriod").textContent = (msg.period || "").toUpperCase();
  $("#sbClock").textContent = msg.clock || "";
  const lastFlow = S.flow[S.flow.length - 1];
  if (!lastFlow || flowElapsed(msg.period, msg.clock) >= flowElapsed(lastFlow[0], lastFlow[1])) S.flow.push([msg.period, msg.clock, Number(msg.score_a) - Number(msg.score_b)]);
  const newScore = [Number(msg.score_a), Number(msg.score_b)];
  const before = S.score.slice();
  S.score = newScore;
  S.lastScoreClock = msg.clock || null;
  S.lastScorePeriod = msg.period || null;
  if (paint) paintScore(before);
}
function paintScore(before) {
  renderScoreboard();
  [0, 1].forEach((i) => { if (S.score[i] !== before[i]) bumpScore(i); });
  renderFlow("#flowMini", 320);
  if ($("#view-flow").classList.contains("active")) renderFlow("#flowBig", 420);
}

function applyStatus(s) {
  S.active = !!s.active; S.paused = !!s.paused; S.speed = s.speed ?? S.speed;
  if (s.seasonSpeed !== undefined) S.seasonSpeed = !!s.seasonSpeed;
  // while a season sims, the buttons set how long each game takes; the top step runs it as fast as possible
  $("#speedVal").textContent = S.seasonSpeed && S.speed >= 20 ? "Max" : `${Number(S.speed).toFixed(S.speed < 10 ? 1 : 0)}×`;
  $("#speedLbl").textContent = S.seasonSpeed ? "season speed" : "speed";
  $("#pauseText").textContent = S.paused ? "Resume" : "Pause";
  $("#pauseIcon").textContent = S.paused ? "▶" : "❚❚";
  $("#start").disabled = S.active;
  renderSeasonBar();
  const live = S.active && !S.paused;
  setStatus(s.text || (S.active ? "Running" : "Ready"), live);
}

// Everything a finished season/game leaves behind: the live game (score, plays, box, shot chart, snapshots), the playoff bracket and series,
// compare / player-card picks, every Stats and Shots table, and the season views' cached data. A new season starts from a clean slate.
function clearAllResults(msg, keepSeason = false) {
  S.shots = []; redrawShotCharts();
  S.plays = []; S.goodPlays = []; S.gameNo = 1; S.gameSnapshots = new Map(); S.gameShots = new Map(); S.finishedLive = null; S.snappedLive = null; S.lastScoreClock = null; S.lastScorePeriod = null;
  S.live = null; S.flow = []; S.score = [0, 0]; S.prevOnCourt = [new Set(), new Set()]; S.leaving = []; S.recentScores = {};
  S.identities = msg?.teams || [null, null];
  feed.block = null; feed.lines = []; feed.last = [0, 0];
  $("#feed").replaceChildren(h("div", { class: "empty" }, "Nothing yet."));
  $("#rawlog").replaceChildren(h("div", { class: "empty" }, "Nothing yet.")); $("#rawlog")._stick = true; $("#rawlog")._behind = 0; syncLatestButton();
  rawState.last = [0, 0];
  $("#sbSeries").textContent = ""; $("#sbPeriod").textContent = "1ST"; $("#sbClock").textContent = S.rules === "FIBA" ? "10:00" : "12:00";
  BR.data = null; BR.selected = null; BR.game = null; BR.avg = null; BR.pi = null;
  GV.pc = { team: null, name: null, quarter: "all", game: "live" };
  if (keepSeason) {   // the playoffs follow the season just played: its stats stay, only the live game and bracket start over
    document.querySelector(".pp-back")?.remove();
    renderScoreboard(); renderCourt(); renderCompare(); renderFlow("#flowMini", 320);
    $("#pcardBody")?.replaceChildren(h("div", { class: "empty" }, "Start a game, then pick a player."));
    return;
  }
  GV.comp = { a: [null, null], b: [null, null], data: null };
  for (const k of Object.keys(STX)) delete STX[k];
  SH.data = null; SH.game = "All Games"; SH.team = "All Teams"; SH.defender = "All Defenders"; SH.guarded = "All Guarded"; SH.rank = "Team order";
  AV.data = null; AV.team = "All Teams"; AV.quarter = "All"; AV.rank = "Team order"; AV.sort = null; AV.filter = "";
  SE.data = null; SE.players = null; SE.advStats = null; SE.highs = null; SE.sbox = null; SE.sched = null; SE.upcoming = []; SE.team = null; SE.tsort = null; SE.teams = null;
  document.querySelector(".pp-back")?.remove();
  renderScoreboard(); renderCourt(); renderCompare(); renderFlow("#flowMini", 320);
  $("#pcardBody")?.replaceChildren(h("div", { class: "empty" }, "Start a game, then pick a player."));
  $("#compBody")?.replaceChildren(h("div", { class: "empty" }, "Pick two players once games have been played."));
}

function resetGame(msg) {
  if (msg.mode !== "Replay season game" && msg.mode !== "Replay playoff game") clearAllResults(msg, msg.mode === "2027 play-in & playoffs");   // a replay must leave the finished season as it was
  const quietSeason = isSeasonMode(msg.mode) && msg.mode !== "2027 play-in & playoffs";
  $("#scoreboard").classList.toggle("hidden", quietSeason);
  $("#simSeries").classList.toggle("hidden", !["Playoff series", "2027 play-in & playoffs"].includes(msg.mode));
  $("#simPlayoffs").classList.toggle("hidden", msg.mode !== "2027 play-in & playoffs");
  if (msg.mode === "2027 play-in & playoffs") { $('#nav .nav-item[data-view="bracket"]').click(); BR.selected = null; return; }
  // season-style runs that still show live games (custom season, fantasy season + playoffs): open the Season tab too
  if (!isSeasonMode(msg.mode) && /^(Custom season|Fantasy draft: )/.test(msg.mode || "")) { $('#nav .nav-item[data-view="season"]').click(); refreshSeason(); }
  if (isSeasonMode(msg.mode)) {
    $('#nav .nav-item[data-view="season"]').click();
    refreshSeason();
    return;
  }
  S.shots = []; redrawShotCharts();
  S.plays = []; S.goodPlays = []; S.gameNo = 1; S.gameSnapshots = new Map(); S.gameShots = new Map(); S.lastScoreClock = null; S.lastScorePeriod = null;
  S.live = null; S.flow = []; S.score = [0, 0]; S.prevOnCourt = [new Set(), new Set()];
  S.identities = msg.teams || [null, null];
  (msg.teams || []).forEach((t, i) => {     // keep the setup bar on the teams actually playing
    if (!t) return;
    const full = S.meta?.teams.find((x) => x.name === t.name) || t;
    S.pickers?.[i]?.set(full);
    if (i === 0) S.teamA = t.name; else S.teamB = t.name;
  });
  feed.block = null; feed.lines = []; feed.last = [0, 0];
  $("#feed").replaceChildren(h("div", { class: "empty" }, "Tipping off…"));
  $("#rawlog").replaceChildren(h("div", { class: "empty" }, "Tipping off…")); $("#rawlog")._stick = true; $("#rawlog")._behind = 0; syncLatestButton();
  rawState.last = [0, 0];
  $("#sbSeries").textContent = "";
  $("#sbPeriod").textContent = "1ST"; $("#sbClock").textContent = S.rules === "FIBA" ? "10:00" : "12:00";
  $("#simSeries").classList.toggle("hidden", !["Playoff series", "2027 play-in & playoffs"].includes(msg.mode));
  $("#simPlayoffs").classList.toggle("hidden", msg.mode !== "2027 play-in & playoffs");
  renderScoreboard(); renderCourt(); renderCompare(); renderFlow("#flowMini", 320);
}

// While the page thinks a sim is running, it re-checks the server every few seconds: a page that was in the background (or fell behind
// a very fast sim) can miss the "finished" event and would otherwise stay stuck on "Running" with Tip off greyed out.
setInterval(async () => {
  if (!S.active) return;
  try {
    const st = await api.get("/api/state");
    if (!st.active) { applyStatus({ text: st.status, active: false, paused: false, speed: st.speed, seasonSpeed: st.seasonSpeed }); scheduleStats(); scheduleSeasonRefresh(); }
  } catch {}
}, 4000);
function connect() {
  const conn = $("#conn");
  const es = new EventSource("/api/events");
  es.onopen = async () => {
    conn.className = "conn ok"; conn.lastElementChild.textContent = "Connected";
    const st = await api.get("/api/state");
    applyStatus({ text: st.status, active: st.active, paused: st.paused, speed: st.speed, seasonSpeed: st.seasonSpeed });
    if (st.live) applyLive(st.live);
    // a page opened (or refreshed) in the middle of a run: show the series / playoffs buttons for that mode (they were only set at reset)
    const runMode = st.active ? st.mode : null;
    $("#simSeries").classList.toggle("hidden", !["Playoff series", "2027 play-in & playoffs"].includes(runMode));
    $("#simPlayoffs").classList.toggle("hidden", runMode !== "2027 play-in & playoffs");
    api.get("/api/trade/prompt").then((r) => showTradePrompt(r.prompt)).catch(() => {});
    api.get("/api/game/shotlog").then((r) => { S.shots = r.shots || []; redrawShotCharts(); }).catch(() => {});
    if (st.flow?.length) { S.flow = st.flow; renderFlow("#flowMini", 320); }
  };
  es.onerror = () => { conn.className = "conn bad"; conn.lastElementChild.textContent = "Reconnecting…"; };
  es.onmessage = (e) => { evQueue.push(JSON.parse(e.data)); scheduleDrain(); };
}

// Events are queued and applied in short batches (about 12 ms each): thousands of plays and score updates arrive in a few seconds
// during a "sim to" jump, and drawing every one separately froze the page. The scoreboard is drawn once per batch with the latest score,
// like Tk's polling, while every play still lands in the log and every score still lands in the game-flow data.
const evQueue = [];
let drainScheduled = false;
function scheduleDrain() {
  if (drainScheduled) return;
  drainScheduled = true;
  let ran = false;
  const run = () => { if (ran) return; ran = true; drainScheduled = false; drainEvents(); };
  requestAnimationFrame(run);
  setTimeout(run, 100);   // a hidden tab does not run animation frames
}
// the engine says the shot just described missed (a rebound is being resolved): colour that line red
function markLastMiss() {
  const last = $("#rawlog").lastElementChild;
  if (last && last.classList.contains("pbp-line") && !last.classList.contains("made")) { last.classList.remove("tov", "foul"); last.classList.add("miss"); }
  feed.miss = true;
}
function drainEvents() {
  const t0 = performance.now();
  const before = S.score.slice();
  let sawScore = false, lastLive = null;
  while (evQueue.length && performance.now() - t0 < 12) {
    const msg = evQueue.shift();
    if (msg.type === "pbp") addFeedLine(msg.text, msg.shot);
    else if (msg.type === "shotmark") markLastMiss();
    else if (msg.type === "shot") addShot(msg, evQueue.length < 120);   // a long queue is a jump to Final: place the dots, do not animate them
    else if (msg.type === "score") { applyScore(msg, false); sawScore = true; }
    else if (msg.type === "live") lastLive = msg;
    else handleEvent(msg);
  }
  if (sawScore) paintScore(before);
  if (lastLive) { applyLive(lastLive.data); scheduleGameViews(); scheduleStats(); }
  const log = $("#rawlog");
  if (log._wantPin) { log._wantPin = false; if (log._stick) pinBottom(log); }
  if (log._wantSync) { log._wantSync = false; syncLatestButton(); }
  if (evQueue.length) scheduleDrain();
}
function handleEvent(msg) {
    switch (msg.type) {
      case "reset": resetGame(msg); break;
      case "status": applyStatus(msg); break;
      case "series":
        if (msg.series_status?.startsWith("SERIES FINAL")) $("#sbSeries").textContent = `${S.seriesText || "Series"} · Final`;
        else if (msg.series_status) { S.seriesText = msg.series_status; $("#sbSeries").textContent = msg.series_status; }
        break;
      case "season": SE.data = { ...(SE.data || {}), state: msg.season }; renderSeasonBar(msg.season); scheduleSeasonRefresh(); break;
      case "sections": scheduleSeasonRefresh(); scheduleStats(); break;
      case "draft": loadDraft(); break;
      case "trade_prompt": showTradePrompt(msg.data); break;
      case "bracket": scheduleBracket(); break;
      case "finished": scheduleStats(); scheduleSeasonRefresh(); break;
    }
}

// ───────────────────────── season ─────────────────────────
const SEASON_MODE_NAMES = ["2016 season", "2021 season", "2022 season", "2023 season", "2024 season", "2025 season", "2026 season", "2027 season", "2018 season", "2027 play-in"];
const isSeasonMode = (m) => SEASON_MODE_NAMES.some((x) => (m || "").startsWith(x));
const SE = { tab: "standings", data: null, players: null, sort: "pts", filter: "", loading: false };

async function refreshSeason() {
  if (SE.loading) return;
  SE.loading = true;
  try {
    SE.data = await api.get("/api/season");
    renderSeasonBar();
    if ($("#view-season").classList.contains("active")) {
      if (SE.tab === "players") { const q = new URLSearchParams({ team: AV.team, quarter: AV.quarter, rank: AV.rank, source: AV.source }); AV.data = await api.get(`/api/season/avg?${q}`); (AV.data.rows || []).forEach(withTwos); }
      if (SE.tab === "advanced") SE.advStats = await api.get("/api/stats?kind=advanced&source=Season&team=All+teams&quarter=All");
      if (SE.tab === "teams") SE.teams = (await api.get("/api/season/teams")).teams;
      if (SE.tab === "shots") { SH.source = SH.source || "Season"; await loadShots2(); }
      if (SE.tab === "recap") RC.data = await api.get(`/api/season/recap?team=${encodeURIComponent(RC.team)}`);
      if (SE.tab === "highs" && !HV.box) SE.highs = await api.get(`/api/season/highs?${new URLSearchParams({ view: HV.view, stat: HV.stat, team: HV.team })}`);
      if (SE.tab === "schedule" && SE.team) SE.sched = (await api.get(`/api/season/schedule?team=${encodeURIComponent(SE.team)}`)).games;
      renderSeasonBody();
    }
  } finally { SE.loading = false; }
}
let seasonTimer = null;
function scheduleSeasonRefresh() {
  if (seasonTimer) return;                       // one refresh at a time, at most every ~0.9s while games finish quickly
  seasonTimer = setTimeout(() => { seasonTimer = null; refreshSeason(); }, 900);
}

function renderSeasonBar(state) {
  const st = state || SE.data?.state;
  if (!st) return;
  const p = st.progress;
  const pct = p ? Math.min(100, (100 * p.completed) / Math.max(1, p.total)) : (st.ready ? 100 : 0);
  $("#seasonFill").style.width = `${pct}%`;
  $("#seasonProgText").textContent = st.ready ? "Regular season complete. Browse the tabs, or start the play-in and playoffs."
    : p ? `Game ${p.completed} of ${p.total} (${pct.toFixed(0)}%)` : S.active ? "Season starting…"
    : "No season running. Start one from Custom modes: a full season by year, or pick 30 teams and press Run 30-team season.";
  $("#nextPost").classList.toggle("hidden", !st.ready || S.active);
}

function teamCell(r) {
  return h("div", { class: "tcell" }, logoEl({ logo: r.logo, color: r.color, initials: r.initials }), r.year ? h("span", { class: "yr" }, r.year) : null, h("span", { class: "pname" }, r.short));
}

function standingsTable(title, rows) {
  const body = rows.map((r, i) => h("tr", { class: `clickable ${i === 5 || i === 9 ? "cut" : ""}`, title: "Click for the team card", onclick: () => openTeamCard(r.team) },
    h("td", { class: "l" }, h("span", { class: "seed" }, i + 1), teamCell(r)),
    h("td", {}, r.wins), h("td", {}, r.losses), h("td", {}, (r.pct ?? 0).toFixed(3)), h("td", {}, r.diff > 0 ? `+${r.diff.toFixed(1)}` : (r.diff ?? 0).toFixed(1))));
  return h("div", {}, h("h3", {}, title),
    h("table", { class: "stats" }, h("thead", {}, h("tr", {}, h("th", { class: "l" }, "Team"), h("th", {}, "W"), h("th", {}, "L"), h("th", {}, "PCT"), h("th", {}, "DIFF"))), h("tbody", {}, body)));
}

function renderStandings() {
  const rows = SE.data?.standings || [];
  if (!rows.length) return h("div", { class: "empty" }, "Standings appear as the season runs.");
  const byConf = {};
  rows.forEach((r) => { (byConf[r.conference || "League"] ||= []).push(r); });
  const confOrder = (k) => (k === "West" ? 0 : k === "East" ? 1 : 2);   // West on the left, East on the right
  return h("div", { class: "conf-grid" }, Object.keys(byConf).sort((a, b) => confOrder(a) - confOrder(b)).map((k) => standingsTable(k === "League" ? "League" : `${k} conference`, byConf[k])));
}

// "31.8 PPG, 6.5 RPG, ..." -> small stat tiles
function statChips(text) {
  const parts = (text || "").split(/,\s*|\s*\|\s*/).filter(Boolean);
  return h("div", { class: "chips" }, parts.map((s) => {
    const m = s.match(/^([+-]?[\d.]+(?:\/[\d.]+)?)\s*(.*)$/);
    return m ? h("div", { class: "chip" }, h("b", {}, m[1]), h("span", {}, m[2])) : h("div", { class: "chip wide" }, h("span", {}, s));
  }));
}
const shortTeam = (t) => t || "";   // award / race lines keep the year: "2021 Brooklyn Nets"
function raceCard(title, list) {
  return h("div", { class: "race-card" }, h("h3", {}, title),
    list.map((r, i) => {
      const id = identOf(r.team);
      return h("div", { class: `race-item clickable ${i === 0 ? "lead" : ""}`, title: "Click for full stats", style: { "--c": id.color || "#64748b" }, onclick: () => openStatsPlayer(r.team, r.player, "Season") },
        h("div", { class: "rk" }, r.rank),
        h("div", { class: "rb" }, h("div", { class: "rtop" }, faceEl(r.player), h("div", {}, h("div", { class: "who" }, r.player), h("div", { class: "tm" }, logoEl(id), shortTeam(r.team)))), statChips(r.stats)));
    }));
}
function renderRaces() {
  const ready = !!SE.data?.state?.ready;
  if (!ready) {
    const races = SE.data?.races || {};
    const titles = { mvp: "MVP race", dpoy: "DPOY race", roy: "Rookie of the Year race", mip: "Most Improved race" };
    const cards = Object.keys(titles).filter((k) => (races[k] || []).length).map((k) => raceCard(titles[k], races[k]));
    return cards.length ? h("div", {}, h("div", { class: "muted", style: { marginBottom: "10px" } }, "Live standings for the awards. They update as the season goes and become the official awards when it ends."), h("div", { class: "race-grid" }, cards))
      : h("div", { class: "empty" }, "The award races appear once games are played.");
  }
  const groups = {};
  (SE.data?.awards || []).forEach((a) => { (groups[a.award] ||= []).push(a); });
  // the All-Rookie teams sit above the All-Star entries; Rookie of the Year stays up top with the main awards (right below DPOY)
  const order = (name) => (/all-star/i.test(name) ? 2 : /all-rookie/i.test(name) ? 1 : 0);
  const cleanName = (n) => String(n || "").replace(/^\d+\.\s*/, "").replace(/\s*\([A-Z]{1,2}\)\s*$/, "").trim();   // "1. LeBron James (G)" -> "LeBron James"
  const cards = Object.entries(groups).sort((x, y) => order(x[0]) - order(y[0])).map(([name, list]) => h("div", { class: "award-card" }, h("div", { class: "a" }, name),
    list.map((a) => {
      const id = identOf(a.team);
      const nm = cleanName(a.player);
      const isPlayer = !/\bwin\b/i.test(nm);
      return h("div", { class: `award-item${isPlayer ? " clickable" : ""}`, title: isPlayer ? "Click for full stats" : "", style: { "--c": id.color || "#64748b" }, onclick: isPlayer ? () => openStatsPlayer(a.team, nm, "Season") : null }, h("div", { class: "rtop" }, isPlayer ? faceEl(nm) : null, h("div", {}, h("div", { class: "p" }, a.player), h("div", { class: "tm" }, logoEl(id), shortTeam(a.team)))), statChips(a.stats));
    })));
  return cards.length ? h("div", {}, h("div", { class: "muted", style: { marginBottom: "10px" } }, "Final season awards"), h("div", { class: "award-grid" }, cards)) : h("div", { class: "empty" }, "Awards are given out when the regular season ends.");
}

const AV = { team: "All Teams", quarter: "All", rank: "Team order", source: "Season", sort: null, dir: -1, filter: "", data: null };
const AVG_RANKS = ["Team order", "GP", "GS", "MIN", "PTS", "REB", "ORB", "AST", "STL", "BLK", "TOV", "FG", "FG%", "3P", "3P%", "FT", "FT%", "TS%", "+/-", "STK", "AST/TOV", "STL/TOV", "PTS/48", "REB/48", "AST/48", "STL/48", "BLK/48"];
// [key, header, sort key, formatter]
const f1 = (v) => (v == null ? "–" : v.toFixed(1));
const PCOLS = [["gp", "GP", "gp", (v) => v], ["gs", "GS", "gs", (v) => (v == null ? "–" : v)], ["min", "MIN", "min", f1], ["pts", "PTS", "pts", f1], ["reb", "REB", "reb", f1], ["orb", "ORB", "orb", f1], ["ast", "AST", "ast", f1],
  ["stl", "STL", "stl", f1], ["blk", "BLK", "blk", f1], ["tov", "TOV", "tov", f1],
  // shooting laid out like Basketball-Reference: makes, attempts and % each in their own column, twos split out, then eFG%
  ["fgm", "FG", "fgm", f1], ["fga", "FGA", "fga", f1], ["fgp", "FG%", "fgp", f1], ["tpm", "3P", "tpm", f1], ["tpa", "3PA", "tpa", f1], ["tpp", "3P%", "tpp", f1],
  ["twm", "2P", "twm", f1], ["twa", "2PA", "twa", f1], ["twp", "2P%", "twp", f1], ["efg", "eFG%", "efg", f1],
  ["ftm", "FT", "ftm", f1], ["fta", "FTA", "fta", f1], ["ftp", "FT%", "ftp", f1], ["ts", "TS%", "ts", f1], ["pm", "+/-", "pm", (v) => (v > 0 ? `+${v.toFixed(1)}` : v.toFixed(1))]];
const withTwos = (r) => {   // 2P / 2PA / 2P% and eFG% come straight from the made and attempted counts already on the row
  if (r.fga == null) return r;
  r.twm = r.fgm - r.tpm; r.twa = r.fga - r.tpa;
  r.twp = r.twa > 0 ? 100 * r.twm / r.twa : null;
  r.efg = r.fga > 0 ? 100 * (r.fgm + 0.5 * r.tpm) / r.fga : null;
  return r;
};

async function loadAvg() {
  const q = new URLSearchParams({ team: AV.team, quarter: AV.quarter, rank: AV.rank, source: AV.source });
  AV.data = await api.get(`/api/season/avg?${q}`);
  (AV.data.rows || []).forEach(withTwos);
  if (AV.data.source && AV.data.sources.length && !AV.data.sources.includes(AV.source)) AV.source = AV.data.source;
  renderSeasonBody();
}
function avSelect(label, value, options, onchange) {
  return h("label", { class: "fsel" }, h("span", { class: "muted" }, label), h("select", { onchange: (e) => onchange(e.target.value) }, options.map((o) => h("option", { value: o.v ?? o, selected: (o.v ?? o) === value }, o.t ?? o))));
}
function renderPlayers() {
  const d = AV.data;
  if (!d) { loadAvg(); return h("div", { class: "empty" }, "Loading player stats…"); }
  if (!d.teams.length) return h("div", { class: "empty" }, "Player stats appear once games are played.");
  const set = (k) => (v) => { AV[k] = v; if (k === "rank") { AV.sort = null; } loadAvg(); };
  const teamOpts = [{ v: "All Teams", t: "All Teams" }, ...d.teams.map((t) => ({ v: t, t: identOf(t).short }))];
  const q = AV.filter.toLowerCase();
  const input = h("input", { placeholder: "Search player…", value: AV.filter, oninput: (e) => { AV.filter = e.target.value; const pos = e.target.selectionStart; renderSeasonBody(); const i = $("#seasonBody input"); i.focus(); i.setSelectionRange(pos, pos); } });
  const filters = h("div", { class: "filters" }, avSelect("Team", AV.team, teamOpts, set("team")), avSelect("Quarter", AV.quarter, ["All", "Q1", "Q2", "Q3", "Q4", "OT"], set("quarter")),
    avSelect("Rank by", AV.rank, AVG_RANKS, set("rank")), avSelect("Show", d.source, (d.sources.length ? d.sources : [d.source]), set("source")), input);
  let rows = d.rows.filter((r) => !q || (r.kind === "player" && r.name.toLowerCase().includes(q)) || (r.kind === "team" && q.length < 1));
  let sorted = false;
  if (AV.sort && !d.flat) {
    rows = rows.filter((r) => r.kind === "player").sort((a, b) => AV.dir * ((a[AV.sort] ?? -1e9) - (b[AV.sort] ?? -1e9)));
    sorted = true;
  }
  const flat = d.flat || sorted;
  const sortBy = (key) => () => { if (d.flat) { AV.rank = "Team order"; AV.sort = key; AV.dir = -1; loadAvg(); return; } if (AV.sort === key) AV.dir *= -1; else { AV.sort = key; AV.dir = -1; } renderSeasonBody(); };
  const head = h("tr", {}, h("th", { class: "l sortable", onclick: () => { AV.sort = null; AV.dir = -1; if (d.flat) { AV.rank = "Team order"; loadAvg(); } else renderSeasonBody(); } }, flat ? "Team" : "Team / player"),
    ...(flat ? [h("th", { class: "l" }, "Player")] : []),
    ...PCOLS.map(([k, l, sk]) => h("th", { class: `sortable ${AV.sort === sk && !d.flat ? "sorted" : ""}`, onclick: sortBy(sk) }, l, AV.sort === sk && !d.flat ? (AV.dir < 0 ? " ▾" : " ▴") : "")));
  const cells = (r) => PCOLS.map(([k, , sk, fmt]) => {
    let v;
    if (k === "min" && r.kind === "team") v = "--"; else v = fmt(r[sk]);
    return h("td", { class: k === "pts" ? "pts" : k === "pm" ? (r.pm > 0 ? "pm-pos" : r.pm < 0 ? "pm-neg" : "") : "" }, v);
  });
  const body = rows.map((r) => {
    if (r.kind === "team") return h("tr", { class: "team-row" }, h("td", { class: "l", colspan: 1 }, h("div", { class: "tcell" }, logoEl(r), h("span", { class: "pname" }, r.short), h("span", { class: "muted" }, `${AV.quarter === "All" ? "team avg" : AV.quarter + " avg"}`))), ...cells(r));
    const who = h("div", { class: "pcell" }, faceEl(r.name), h("span", { class: "pname" }, r.rank ? `${r.rank}. ${r.name}` : r.name));
    const open = { class: "clickable", title: "Click for full stats", onclick: () => openStatsPlayer(r.team, r.name, d.source) };
    return flat ? h("tr", open, h("td", { class: "l" }, h("div", { class: "tcell" }, logoEl(r), h("span", { class: "pname" }, r.short))), h("td", { class: "l" }, who), ...cells(r))
      : h("tr", open, h("td", { class: "l" }, who), ...cells(r));
  });
  const note = d.flat ? `Ranked by ${AV.rank}${["FG%", "FT%", "3P%", "AST/TOV", "STL/TOV"].includes(AV.rank) || AV.rank.endsWith("/48") ? " (NBA leaderboard minimums apply)" : ""}` : AV.sort ? "Sorted across all players · click Team to go back to team order" : "Grouped by team · click any column to sort";
  return h("div", {}, filters, h("div", { class: "muted", style: { margin: "2px 2px 10px" } }, `${d.source} · per-game averages · ${note}`),
    h("div", { class: "table-wrap tall" }, h("table", { class: "stats avg" }, h("thead", {}, head), h("tbody", {}, body))));
}


const TCOLS = [["w", "W"], ["l", "L"], ["pts", "PTS"], ["opp", "OPP"], ["diff", "DIFF"], ["ortg", "ORtg"], ["drtg", "DRtg"], ["net", "NET"], ["pace", "PACE"], ["efg", "eFG%"], ["ts", "TS%"], ["tpp", "3P%"], ["reb", "REB"], ["ast", "AST"], ["tov", "TO"], ["oppfg", "OPP FG%"], ["opp3", "OPP 3P%"],
  ["rim_g", "RIM/G"], ["rim_p", "RIM%"], ["mid_g", "MID/G"], ["mid_p", "MID%"], ["three_g", "3PA/G"], ["c3_g", "C3/G"], ["c3_p", "C3%"], ["post_g", "POST/G"], ["post_p", "POST%"], ["fta_g", "FTA/G"]];
const ACOLS = [["gp", "GP"], ["mpg", "MPG"], ["ts", "TS%"], ["efg", "eFG%"], ["usg", "USG%"], ["astto", "AST/TO"], ["p36", "PTS/36"], ["r36", "REB/36"], ["a36", "AST/36"], ["s36", "STK/36"], ["tpar", "3PAr"], ["ftr", "FTr"], ["pm", "+/-"]];

function simpleTable(head, rows) {
  return h("div", { class: "table-wrap" }, h("table", { class: "stats" }, h("thead", {}, head), h("tbody", {}, rows)));
}
function renderTeamsTab() {
  const rows = SE.teams || [];
  if (!rows.length) return h("div", { class: "empty" }, "Team stats appear once games are played.");
  const key = SE.tsort || "net";
  const lowIsGood = ["opp", "drtg", "tov", "oppfg", "opp3"].includes(key);
  const sorted = [...rows].sort((a, b) => lowIsGood ? (a[key] ?? 999) - (b[key] ?? 999) : (b[key] ?? -999) - (a[key] ?? -999));
  const head = h("tr", {}, h("th", { class: "l" }, "Team"), ...TCOLS.map(([k, l]) => h("th", { class: `sortable ${key === k ? "sorted" : ""}`, onclick: () => { SE.tsort = k; renderSeasonBody(); } }, l)));
  return simpleTable(head, sorted.map((t) => h("tr", { class: "clickable", title: "Click for the team card", onclick: () => openTeamCard(t.team) }, h("td", { class: "l" }, teamCell(t)), ...TCOLS.map(([k]) => h("td", { class: k === "net" ? "pts" : "" }, t[k] == null ? "–" : (k === "diff" || k === "net") && t[k] > 0 ? `+${t[k]}` : t[k])))));
}
function renderAdvancedTab() {
  const box = h("div", { id: "seasonAdv" });
  if (!SE.advStats || !SE.advStats.rows?.length) return h("div", { class: "empty" }, "Advanced stats appear once games are played.");
  renderStatsInto(box, SE.advStats);
  return box;
}
async function openScheduleBox(gid) {
  const d = await api.get(`/api/season/box?gid=${encodeURIComponent(gid)}`);
  if (d.error) { toast(d.error, "err"); return; }
  SE.sbox = d; renderSeasonBody();
}
function renderScheduleTab() {
  if (SE.sbox) {
    const b = SE.sbox;
    return h("div", {}, h("div", { class: "filters" }, h("button", { class: "btn", onclick: () => { SE.sbox = null; renderSeasonBody(); } }, "‹ Back to schedule"),
      h("b", {}, b.teams.map((t) => `${t.short} ${t.score}`).join("  –  ")), h("span", { class: "muted" }, `(team game ${b.game})`),
      b.order != null ? h("button", { class: "btn", onclick: () => startSpecial("Replay season game", { order: b.order }) }, "Replay this game") : null), fullBox(b));
  }
  // the teams come from the season's own standings, so a fantasy draft's teams (which are not in the built-in team list) work too
  const teams = [...new Set((SE.data?.standings || []).map((r) => r.team))].sort((a, b) => shortTeam(a).localeCompare(shortTeam(b)));
  const sel = h("select", { onchange: (e) => { SE.team = e.target.value; loadSchedule(); } }, h("option", { value: "" }, "Pick a team"), teams.map((n) => h("option", { value: n, selected: n === SE.team }, shortTeam(n))));
  const g = SE.sched || [];
  const w = g.filter((x) => x.win).length;
  const played = g.map((x) => h("tr", { class: x.mine != null && x.gid != null ? "pl-row" : "", onclick: () => { if (x.mine != null && x.gid != null) openScheduleBox(x.gid); } }, h("td", {}, x.n), h("td", {}, x.home ? "vs" : "@"), h("td", { class: "l" }, h("div", { class: "pcell" }, logoEl(identOf(x.opp)), shortTeam(x.opp))), h("td", { class: x.win ? "pm-pos" : "pm-neg" }, x.mine == null ? "–" : x.win ? "W" : "L"), h("td", {}, x.mine == null ? "" : `${x.mine}-${x.theirs}`),
    h("td", { class: "l top-scorer" }, x.top ? h("div", { class: "pcell" }, faceEl(x.top.player), h("span", {}, x.top.player, h("b", { class: "muted" }, ` ${x.top.pts} pts`))) : "")));
  const up = (SE.upcoming || []).map((x, i) => h("tr", { class: `upcoming ${i === 0 ? "next" : ""}` }, h("td", {}, g.length + i + 1), h("td", {}, x.home ? "vs" : "@"), h("td", { class: "l" }, h("div", { class: "pcell" }, logoEl(identOf(x.opp)), shortTeam(x.opp))), h("td", { class: "muted" }, i === 0 ? "NEXT" : "–"), h("td", {}, ""), h("td", {}, "")));
  const list = SE.team ? simpleTable(h("tr", {}, ...["#", "", "Opponent", "Result", "Score", "Top scorer"].map((x, i) => h("th", { class: i === 2 || i === 5 ? "l" : "" }, x))), [...played, ...(up.length ? [h("tr", { class: "sep" }, h("td", { class: "l", colspan: 6 }, `Upcoming · ${up.length} game${up.length === 1 ? "" : "s"} left`))] : []), ...up]) : h("div", { class: "empty" }, "Choose a team to see its schedule and results.");
  return h("div", {}, h("div", { class: "filters" }, sel, SE.team ? h("span", { class: "muted" }, `${w}-${g.length - w} so far · click a game for its box score${up.length ? ` · ${up.length} to go` : ""}`) : null), list);
}
async function loadSchedule() {
  if (!SE.team) { renderSeasonBody(); return; }
  const sd = await api.get(`/api/season/schedule?team=${encodeURIComponent(SE.team)}`);
  SE.sched = sd.games; SE.upcoming = sd.upcoming || [];
  renderSeasonBody();
}
const HV = { view: "Season highs (every stat)", stat: "PTS", team: "All Teams", box: null };
async function loadHighs() {
  const q = new URLSearchParams({ view: HV.view, stat: HV.stat, team: HV.team });
  SE.highs = await api.get(`/api/season/highs?${q}`);
  renderSeasonBody();
}
async function openGameBox(gid, focusPlayer, focusTeam) {
  const d = await api.get(`/api/season/box?gid=${encodeURIComponent(gid)}`);
  if (d.error) { toast(d.error, "err"); return; }
  HV.box = { ...d, focusPlayer, focusTeam };
  renderSeasonBody();
}
// the full box score both Highs and Schedule open: every player by points, a totals row per team
function fullBox(d, focus = {}) {
  const pct = (m, a) => (a ? (100 * m / a).toFixed(1) : "0.0");
  const ts = (pts, fga, fta) => { const dn = 2 * (fga + 0.44 * fta); return dn ? (100 * pts / dn).toFixed(1) : "0.0"; };
  const head = ["Player", "POS", "ST", "MIN", "PTS", "REB", "AST", "STL", "BLK", "TOV", "ORB", "DRB", "PF", "+/-", "FG", "FGA", "FG%", "3P", "3PA", "3P%", "2P", "2PA", "2P%", "eFG%", "FT", "FTA", "FT%", "TS%"];
  // makes, attempts and % in their own columns (Basketball-Reference layout), twos split out, then eFG%
  const shoot = (x) => [x.fgm, x.fga, pct(x.fgm, x.fga), x.tpm, x.tpa, pct(x.tpm, x.tpa), x.fgm - x.tpm, x.fga - x.tpa, pct(x.fgm - x.tpm, x.fga - x.tpa),
    x.fga ? (100 * (x.fgm + 0.5 * x.tpm) / x.fga).toFixed(1) : "0.0", x.ftm, x.fta, pct(x.ftm, x.fta)].map((v) => h("td", {}, v));
  return h("div", { class: "fullbox" }, d.teams.map((t) => {
    const T = { pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, tov: 0, oreb: 0, dreb: 0, pf: 0, fgm: 0, fga: 0, tpm: 0, tpa: 0, ftm: 0, fta: 0, min: 0 };
    const body = t.players.map((p) => {
      Object.keys(T).forEach((k) => { T[k] += p[k] || 0; });
      const hot = focus.player === p.name && focus.team === t.name;
      return h("tr", { class: hot ? "focus" : "" }, h("td", { class: "l" }, h("div", { class: "pcell" }, faceEl(p.name), h("span", { class: "pname" }, p.name))), h("td", {}, p.pos), h("td", {}, p.st ? "★" : ""), h("td", {}, p.min.toFixed(1)), h("td", { class: "pts" }, p.pts), h("td", {}, p.reb), h("td", {}, p.ast),
        h("td", {}, p.stl), h("td", {}, p.blk), h("td", {}, p.tov), h("td", {}, p.oreb), h("td", {}, p.dreb), h("td", {}, p.pf), h("td", {}, p.pm > 0 ? `+${p.pm}` : p.pm),
        ...shoot(p), h("td", {}, ts(p.pts, p.fga, p.fta)));
    });
    body.push(h("tr", { class: "totals" }, h("td", { class: "l" }, "TEAM TOTALS"), h("td", {}), h("td", {}), h("td", {}, T.min.toFixed(0)), h("td", {}, T.pts), h("td", {}, T.reb), h("td", {}, T.ast), h("td", {}, T.stl), h("td", {}, T.blk), h("td", {}, T.tov), h("td", {}, T.oreb), h("td", {}, T.dreb), h("td", {}, T.pf), h("td", {}),
      ...shoot(T), h("td", {}, ts(T.pts, T.fga, T.fta))));
    const extras = Object.entries(t.extras || {});
    return h("div", { class: "fullbox-team" }, h("div", { class: "court-team-head", style: { "--c": t.color } }, logoEl(t), t.short, h("span", { class: "tot" }, `${t.score}`)),
      h("div", { class: "table-wrap" }, h("table", { class: "stats" }, h("thead", {}, h("tr", {}, head.map((x, i) => h("th", { class: i === 0 ? "l" : "" }, x)))), h("tbody", {}, body))),
      extras.length ? h("div", { class: "muted", style: { padding: "6px 10px" } }, extras.map(([k, v]) => `${k}: ${v}`).join("  ·  ")) : null);
  }));
}
function renderHighsTab() {
  if (HV.box) {
    const b = HV.box;
    return h("div", {}, h("div", { class: "filters" }, h("button", { class: "btn", onclick: () => { HV.box = null; renderSeasonBody(); } }, "‹ Back to highs"),
      h("b", {}, b.teams.map((t) => `${t.short} ${t.score}`).join("  –  ")), h("span", { class: "muted" }, `(team game ${b.game})`),
      b.order != null ? h("button", { class: "btn", onclick: () => startSpecial("Replay season game", { order: b.order }) }, "Replay this game") : null),
      fullBox(b, { player: b.focusPlayer, team: b.focusTeam }));
  }
  const hs = SE.highs;
  if (!hs) { loadHighs(); return h("div", { class: "empty" }, "Loading highs…"); }
  if (!hs.rows.length) return h("div", { class: "empty" }, "Season highs will appear here after Season mode.");
  const set = (k) => (e) => { HV[k] = e.target.value; loadHighs(); };
  const sel = (label, value, opts) => h("label", { class: "fsel" }, h("span", { class: "muted" }, label), h("select", { onchange: set(label === "View" ? "view" : label === "Stat" ? "stat" : "team") }, opts.map((o) => h("option", { value: o.v ?? o, selected: (o.v ?? o) === value }, o.t ?? o))));
  const filters = h("div", { class: "filters" }, sel("View", HV.view, hs.views), HV.view !== hs.views[0] ? sel("Stat", HV.stat, hs.stats) : null,
    sel("Team", HV.team, [{ v: "All Teams", t: "All Teams" }, ...hs.teams.map((t) => ({ v: t, t: identOf(t).short }))]), h("span", { class: "muted" }, "click a row for the box score" + (hs.note ? ` · ${hs.note}` : (HV.view === hs.views[0] ? " · FG% needs 20+ attempts, 3P% needs 10+" : ""))));
  const cols = ["Record", "Player", "Team", "Opponent", "Gm", "Result", "MIN", "PTS", "GmSc", "REB", "AST", "STL", "BLK", "TOV", "PF", "FG", "3P", "FT", "+/-"];
  const rows = hs.rows.map((r) => h("tr", { class: "pl-row", onclick: () => openGameBox(r.gid, r.player, r.team) },
    h("td", { class: "l" }, h("b", { style: { color: "var(--accent-2)" } }, r.label)), h("td", { class: "l" }, h("div", { class: "pcell" }, faceEl(r.player), h("span", { class: "pname" }, r.player))),
    h("td", { class: "l" }, h("div", { class: "tcell" }, logoEl(r), h("span", {}, r.short))), h("td", { class: "l" }, r.opp), h("td", {}, r.game), h("td", {}, r.result), h("td", {}, r.min),
    h("td", { class: "pts" }, r.pts), h("td", {}, r.gmsc ?? "–"), h("td", {}, r.reb), h("td", {}, r.ast), h("td", {}, r.stl), h("td", {}, r.blk), h("td", {}, r.tov), h("td", {}, r.pf), h("td", {}, r.fg), h("td", {}, r.tp), h("td", {}, r.ft), h("td", {}, r.pm > 0 ? `+${r.pm}` : r.pm)));
  return h("div", {}, filters, h("div", { class: "table-wrap tall" }, h("table", { class: "stats avg" }, h("thead", {}, h("tr", {}, cols.map((c, i) => h("th", { class: i < 4 ? "l" : "" }, c)))), h("tbody", {}, rows))));
}
const RC = { team: "", data: null, box: null, hl: null };
async function loadRecap() {
  RC.data = await api.get(`/api/season/recap?team=${encodeURIComponent(RC.team)}`);
  RC.team = RC.data.team || RC.team;
  renderSeasonBody();
}
// a recap game's full box score, opened in place (Back returns to the recap)
async function openRecapBox(gid, player) {
  if (gid == null) { toast("No box score saved for that game.", "err"); return; }
  const d = await api.get(`/api/season/box?gid=${encodeURIComponent(gid)}`);
  if (d.error) { toast(d.error, "err"); return; }
  RC.box = { ...d, focusPlayer: player || null };
  renderSeasonBody();
}
function renderRecapTab() {
  if (RC.box) {
    const b = RC.box;
    return h("div", {}, h("div", { class: "filters" }, h("button", { class: "btn", onclick: () => { RC.box = null; renderSeasonBody(); } }, "‹ Back to recap"),
      h("b", {}, b.teams.map((t) => `${t.short} ${t.score}`).join("  –  ")), b.game != null ? h("span", { class: "muted" }, `(team game ${b.game})`) : null,
      b.order != null ? h("button", { class: "btn", onclick: () => startSpecial("Replay season game", { order: b.order }) }, "Replay this game") : null),
      fullBox(b, { player: b.focusPlayer, team: RC.team }));
  }
  const d = RC.data;
  if (!d) { loadRecap(); return h("div", { class: "empty" }, "Loading recap…"); }
  if (!d.lines.length) return h("div", { class: "empty" }, "Team season recaps appear after a regular season has been simulated.");
  const sel = h("select", { onchange: (e) => { RC.team = e.target.value; RC.hl = null; loadRecap(); } }, d.teams.map((t) => h("option", { value: t.name, selected: t.name === d.team }, `${t.year} ${t.short}`)));
  const filters = h("div", { class: "filters" }, h("label", { class: "fsel" }, h("span", { class: "muted" }, "Team"), sel), h("span", { class: "muted" }, "click a game, a streak or a big night to open it"));
  const r = d.recap;
  if (!r) return h("div", {}, filters, h("div", { class: "recap" }, d.lines.map(([tag, text]) => h("div", { class: `rc-line ${tag}` }, text || " "))));
  const id = identOf(d.team);
  const wl = ([w, l]) => `${w}-${l}`;
  const pct = r.wins / Math.max(1, r.wins + r.losses);
  const margin = r.pf - r.pa;
  const tile = (k, v, cls = "") => h("div", { class: "tile" }, h("div", { class: "k" }, k), h("div", { class: `v ${cls}` }, v));
  const head = h("div", { class: "rc-head" }, logoEl(id, "rc-logo"),
    h("div", {}, h("div", { class: "rc-team" }, `${id.year || ""} ${id.short || d.team}`), h("div", { class: "rc-record" }, `${r.wins}-${r.losses}`, h("span", { class: "muted" }, `  ${pct.toFixed(3).replace(/^0/, "")}`))));
  const tiles = h("div", { class: "rc-tiles" }, tile("Points for", r.pf.toFixed(1)), tile("Points against", r.pa.toFixed(1)),
    tile("Avg margin", `${margin >= 0 ? "+" : "−"}${Math.abs(margin).toFixed(1)}`, margin >= 0 ? "pm-pos" : "pm-neg"), tile("Last 10", wl(r.last10)),
    ...Object.entries(r.splits).map(([k, v]) => tile(k, wl(v))));
  // every game as a W / L chip; a selected streak or stretch lights up its games
  const inHl = (n) => RC.hl && n >= RC.hl[0] && n <= RC.hl[1];
  const chips = h("div", { class: "rc-games" }, r.games.map((g) => h("button", {
    class: `rc-game ${g.win ? "w" : "l"} ${inHl(g.n) ? "hl" : ""} ${RC.hl && !inHl(g.n) ? "dim" : ""}`,
    title: `Game ${g.n}: ${g.win ? "W" : "L"} ${g.pf}-${g.pa} ${g.home ? "vs" : "at"} ${g.opp_short} · open the box score`,
    onclick: () => openRecapBox(g.gid) },
    h("span", { class: "n" }, g.n), h("b", {}, g.win ? "W" : "L"), h("span", { class: "s" }, `${g.pf}-${g.pa}`), h("span", { class: "o" }, `${g.home ? "" : "@"}${g.opp_short}`))));
  const card = (title, sub, cls, onclick, active) => h("button", { class: `rc-card ${cls} ${active ? "on" : ""}`, onclick }, h("div", { class: "k" }, title), h("div", { class: "v" }, sub));
  const streaks = h("div", { class: "rc-cards" }, r.streaks.map((s) => card(s.label, `${s.text} · games ${s.from}-${s.to}`, s.good ? "good" : "bad",
    () => { RC.hl = RC.hl && RC.hl[0] === s.from && RC.hl[1] === s.to ? null : [s.from, s.to]; renderSeasonBody(); }, RC.hl && RC.hl[0] === s.from && RC.hl[1] === s.to)));
  const extremes = h("div", { class: "rc-cards" }, r.extremes.map((e) => card(e.label, `${e.margin > 0 ? "+" : ""}${e.margin} ${e.home ? "vs" : "at"} ${e.opp_short}, ${e.pf}-${e.pa} · game ${e.n}`,
    e.margin > 0 ? "good" : "bad", () => openRecapBox(e.gid))));
  const best = r.best_games.length ? h("div", { class: "table-wrap" }, h("table", { class: "stats" },
    h("thead", {}, h("tr", {}, ["Player", "PTS", "REB", "AST", "Opponent", "Game", ""].map((c, i) => h("th", { class: i === 0 || i === 4 ? "l" : "" }, c)))),
    h("tbody", {}, r.best_games.map((g) => h("tr", { class: "pl-row", title: "Open this game's box score", onclick: () => openRecapBox(g.gid, g.player) },
      h("td", { class: "l" }, h("div", { class: "pcell" }, faceEl(g.player), h("span", { class: "pname" }, g.player))), h("td", { class: "pts" }, g.pts), h("td", {}, g.reb), h("td", {}, g.ast),
      h("td", { class: "l" }, g.opp_short), h("td", {}, g.game ?? "–"), h("td", {}, h("span", { class: "muted" }, "Box score ›"))))))) : null;
  const sub = (t, note) => h("div", { class: "rc-sub" }, h("h4", {}, t), note ? h("span", { class: "muted" }, note) : null);
  return h("div", {}, filters, h("div", { class: "recap rc-ui" }, head, tiles,
    sub("Game by game", RC.hl ? `games ${RC.hl[0]}-${RC.hl[1]} highlighted · click the streak again to clear` : "click a game for its box score"), chips,
    sub("Streaks and stretches", "click one to light up its games"), streaks,
    sub("Extremes", "click for the box score"), extremes,
    best ? sub("Best individual games", "click for the box score") : null, best));
}

function renderShotsTab() {
  const box = h("div", { class: "sh-scope" }, h("div", { class: "filters sh-filters" }), h("div", { class: "sh-table" }, h("div", { class: "empty" }, "Loading shots…")));
  if (SH.data) queueMicrotask(renderShots2); else loadShots2().catch((e) => toast(e.message, "err"));
  return box;
}

function renderSeasonBody() {
  const view = { standings: renderStandings, races: renderRaces, players: renderPlayers, advanced: renderAdvancedTab, teams: renderTeamsTab, schedule: renderScheduleTab, highs: renderHighsTab, recap: renderRecapTab, shots: renderShotsTab }[SE.tab]();
  $("#seasonBody").replaceChildren(view);
}

// ───────────────────────── playoffs bracket ─────────────────────────
const BR = { data: null, view: "tree", selected: null, game: null };
const identOf = (name) => (S.meta?.teams.find((t) => t.name === name)) || { name, short: (name || "").replace(/^\d{4} /, ""), initials: "TM", color: "#334155" };

async function refreshBracket() {
  BR.data = await api.get("/api/bracket");
  renderBracket();
}

function brTeam(name, wins, winner) {
  const t = identOf(name);
  const seed = BR.data?.teams?.[name]?.seed;
  const cls = winner ? (winner === name ? "win" : "lose") : "";
  return h("div", { class: `br-team ${cls}`, style: { "--c": t.color } }, h("span", { class: "seed" }, seed ?? ""), logoEl(t), h("span", { class: "nm" }, t.short), wins != null ? h("span", { class: "w" }, wins) : null);
}
function seriesFor(a, b) {
  const sr = BR.data?.series || {};
  return sr[`${a}|${b}`] || sr[`${b}|${a}`] || null;
}
function brCard([a, b, winner], extra = "") {
  const sr = seriesFor(a, b);
  const wa = sr ? (sr.a === a ? sr.wins_a : sr.wins_b) : null, wb = sr ? (sr.a === a ? sr.wins_b : sr.wins_a) : null;
  const key = `${a}|${b}`;
  const note = sr ? (sr.winner ? `${identOf(sr.winner).initials} won ${Math.max(sr.wins_a, sr.wins_b)}-${Math.min(sr.wins_a, sr.wins_b)}` : (sr.wins_a || sr.wins_b ? `Game ${sr.wins_a + sr.wins_b + 1} next` : "")) : "";
  return h("div", { class: `br-card ${extra} ${BR.selected === key ? "sel" : ""}`, onclick: () => { BR.selected = key; BR.game = null; renderBracket(); } },
    brTeam(a, wa, winner), brTeam(b, wb, winner), note ? h("div", { class: "br-note" }, note) : null);
}
function renderTree() {
  const d = BR.data || {};
  const rounds = d.rounds || {};
  if (!rounds.East) return h("div", { class: "empty" }, d.play_in ? "The play-in is running. The bracket fills in after it." : "The bracket appears when the playoffs start.");
  const E = rounds.East || {}, W = rounds.West || {}, F = rounds.Finals || {};
  const finals = Object.values(F)[0] || [];
  const pairs = (list, side) => {
    const out = [];
    for (let i = 0; i < (list || []).length; i += 2) out.push(h("div", { class: "br-pair" }, (list.slice(i, i + 2)).map((s) => brCard(s))));
    return h("div", { class: "br-stack" }, out);
  };
  const solo = (list, side) => h("div", { class: "br-stack" }, h("div", { class: `br-solo ${side}` }, (list || []).map((s) => brCard(s))));
  const col = (title, body, cls = "") => h("div", { class: `br-col ${cls}` }, h("h4", {}, title), body);
  const champ = d.champion ? h("div", { class: "br-champ" }, h("div", { class: "muted" }, "CHAMPIONS"), h("div", { class: "t" }, identOf(d.champion).short),
    d.finals_mvp ? h("div", { class: "muted" }, `Finals MVP: ${typeof d.finals_mvp === "string" ? d.finals_mvp : `${d.finals_mvp.player || d.finals_mvp.name || ""}${d.finals_mvp.line ? " · " + d.finals_mvp.line : ""}`}`) : null) : null;
  const center = h("div", { class: "br-col br-finals-col a-f" }, h("h4", {}, Object.keys(F)[0] || "NBA Finals"), h("div", { class: "br-trophy" }, "🏆"), finals.map((s) => brCard(s, "final")));
  return h("div", {}, champ, h("div", { class: "bracket-wrap" }, h("div", { class: "bracket" },
    col("East · 1st round", pairs(E["First Round"], "east"), "a-e1"), col("East · semis", pairs(E["Semifinals"], "east"), "a-e2"), col("East · finals", solo(E["Conference Finals"], "east"), "a-e3"),
    center,
    col("West · finals", solo(W["Conference Finals"], "west"), "west a-w3"), col("West · semis", pairs(W["Semifinals"], "west"), "west a-w2"), col("West · 1st round", pairs(W["First Round"], "west"), "west a-w1"))));
}
function piCard(g, note, conf, label) {
  const sel = BR.pi && BR.pi[0] === conf && BR.pi[1] === label;
  return h("div", { class: `br-card ${sel ? "sel" : ""}`, onclick: () => { BR.pi = [conf, label]; renderBracket(); } }, brTeam(g.a, g.score_a, g.winner), brTeam(g.b, g.score_b, g.winner), (note || g.boxes) ? h("div", { class: "br-note" }, [note, g.boxes ? "click for box score" : ""].filter(Boolean).join(" · ")) : null);
}
function renderPlayIn() {
  const pi = BR.data?.play_in;
  if (!pi) return h("div", { class: "empty" }, "This season has no play-in.");
  const confs = Object.entries(pi).map(([conf, g]) => {
    const g78 = g["7v8"], g910 = g["9v10"], g8 = g["8seed"];
    const seedLine = (n, who) => h("div", { class: "pi-seed" }, h("span", { class: "n" }, n), who ? [logoEl(identOf(who)), h("b", {}, identOf(who).short)] : h("span", { class: "muted" }, "TBD"));
    return h("div", { class: "pi-conf" }, h("h3", {}, `${conf} play-in`),
      h("div", { class: "pi-grid" },
        h("div", { class: "br-col" }, h("h4", {}, "Round 1"), h("div", { class: "br-stack" }, h("div", { class: "br-pair" },
          g78 ? piCard(g78, g78.winner ? `${identOf(g78.winner).initials} take the 7 seed` : "Winner gets the 7 seed", conf, "7v8") : null,
          g910 ? piCard(g910, g910.winner ? `${identOf(g910.winner === g910.a ? g910.b : g910.a).initials} eliminated` : "Loser eliminated", conf, "9v10") : null))),
        h("div", { class: "br-col" }, h("h4", {}, "8 seed game"), h("div", { class: "br-stack" }, h("div", { class: "br-solo east" }, g8 ? piCard(g8, g8.winner ? `${identOf(g8.winner).initials} take the 8 seed` : "", conf, "8seed") : h("div", { class: "muted", style: { padding: "10px" } }, "Loser of 7v8 vs winner of 9v10")))),
        h("div", { class: "br-col" }, h("h4", {}, "Advance"), h("div", { class: "br-stack", style: { justifyContent: "center", gap: "10px" } },
          seedLine(7, g78?.winner), seedLine(8, g8?.winner)))));
  });
  return h("div", { class: "pi-wrap" }, confs);
}
// box score tables for one game: [{name, score, players:[...]}]
function bracketBoxTables(boxes) {
  return h("div", { class: "conf-grid" }, boxes.map((tm) => h("div", { "data-pteam": tm.name }, h("h3", {}, `${identOf(tm.name).short} · ${tm.score}`),
    h("div", { class: "table-wrap" }, h("table", { class: "stats" },
      h("thead", {}, h("tr", {}, h("th", { class: "l" }, "Player"), ...["MIN", "PTS", "REB", "AST", "STL", "BLK", "TO", "FG", "3PT", "FT", "+/-"].map((x) => h("th", {}, x)))),
      h("tbody", {}, (tm.players || []).map((p) => h("tr", { class: p.st ? "" : "bench" }, h("td", { class: "l" }, h("div", { class: "pcell" }, faceEl(p.name), h("span", { class: "pname" }, p.name))),
        h("td", {}, (p.min ?? 0).toFixed(1)), h("td", { class: "pts" }, p.pts), h("td", {}, p.reb), h("td", {}, p.ast), h("td", {}, p.stl), h("td", {}, p.blk), h("td", {}, p.tov),
        h("td", {}, `${p.fgm}-${p.fga}`), h("td", {}, `${p.tpm}-${p.tpa}`), h("td", {}, `${p.ftm}-${p.fta}`), h("td", {}, p.pm)))))))));
}
// per-game player averages over the whole series, one table per team (the Tk "series averages")
function seriesAverages(sr) {
  const f1 = (v) => (v || 0).toFixed(1);
  const pct = (m, a) => (a ? (100 * m / a).toFixed(1) : "0.0");
  const cols = ["GP", "MIN", "PTS", "REB", "AST", "STL", "BLK", "TOV", "FG", "FGA", "FG%", "3P", "3PA", "3P%", "2P", "2PA", "2P%", "eFG%", "FT", "FTA", "FT%", "TS%", "+/-"];
  return h("div", { class: "conf-grid" }, Object.entries(sr.totals || {}).map(([team, players]) => {
    const rows = Object.entries(players).filter(([, s]) => s.games).sort((x, y) => (y[1].pts / y[1].games) - (x[1].pts / x[1].games));
    const body = rows.map(([name, s]) => {
      const g = s.games, ts = 2 * (s.fga + 0.44 * s.fta);
      return h("tr", {}, h("td", { class: "l" }, h("div", { class: "pcell" }, faceEl(name), h("span", { class: "pname" }, name))), h("td", {}, g), h("td", {}, f1(s.minutes / 60 / g)), h("td", { class: "pts" }, f1(s.pts / g)), h("td", {}, f1(s.reb / g)), h("td", {}, f1(s.ast / g)),
        h("td", {}, f1(s.stl / g)), h("td", {}, f1(s.blk / g)), h("td", {}, f1(s.tov / g)), ...[f1(s.fgm / g), f1(s.fga / g), pct(s.fgm, s.fga), f1(s.tpm / g), f1(s.tpa / g), pct(s.tpm, s.tpa),
          f1((s.fgm - s.tpm) / g), f1((s.fga - s.tpa) / g), pct(s.fgm - s.tpm, s.fga - s.tpa), s.fga ? (100 * (s.fgm + 0.5 * s.tpm) / s.fga).toFixed(1) : "0.0",
          f1(s.ftm / g), f1(s.fta / g), pct(s.ftm, s.fta)].map((v) => h("td", {}, v)),
        h("td", {}, ts ? (100 * s.pts / ts).toFixed(1) : "0.0"), h("td", {}, (s.plus_minus / g >= 0 ? "+" : "") + f1(s.plus_minus / g)));
    });
    return h("div", { "data-pteam": team }, h("h3", {}, `${identOf(team).short} · series averages`),
      h("div", { class: "table-wrap" }, h("table", { class: "stats" }, h("thead", {}, h("tr", {}, h("th", { class: "l" }, "Player"), ...cols.map((c) => h("th", {}, c)))), h("tbody", {}, body))));
  }));
}
function renderSeriesDetail() {
  const root = $("#seriesDetail");
  if (BR.view === "playin") {
    const pi = BR.data?.play_in, g = pi && BR.pi && pi[BR.pi[0]]?.[BR.pi[1]];
    if (!g || !g.boxes) { root.replaceChildren(); return; }
    root.replaceChildren(h("div", { class: "series-detail" }, h("div", { class: "panel-head" }, h("h2", {}, `${identOf(g.a).short} vs ${identOf(g.b).short}`), h("span", { class: "muted" }, `${BR.pi[0]} play-in · ${BR.pi[1].replace("v", " vs ")}`),
      g.replay ? h("button", { class: "btn", onclick: () => startSpecial("Replay playoff game", { key: g.replay }) }, "Replay this game") : null), bracketBoxTables(g.boxes)));
    return;
  }
  const key = BR.selected;
  if (!key || BR.view !== "tree") { root.replaceChildren(); return; }
  const [a, b] = key.split("|");
  const sr = seriesFor(a, b);
  if (!sr) { root.replaceChildren(); return; }
  const A = identOf(sr.a), B = identOf(sr.b);
  const games = h("div", { class: "series-games" },
    h("div", { class: `sg avg ${BR.avg ? "on" : ""}`, onclick: () => { BR.avg = !BR.avg; BR.game = null; renderSeriesDetail(); } }, "Series averages"),
    (sr.games || []).map(([n, sa, sb, home]) =>
      h("div", { class: `sg ${!BR.avg && BR.game === n ? "on" : ""}`, onclick: () => { BR.avg = false; BR.game = n; renderSeriesDetail(); } }, `G${n} `, h("b", {}, `${sa}-${sb}`), ` · ${identOf(home).initials}`)));
  const head = h("div", { class: "panel-head" }, h("h2", {}, `${A.short} vs ${B.short}`), h("span", { class: "muted" }, sr.winner ? `${identOf(sr.winner).short} won ${Math.max(sr.wins_a, sr.wins_b)}-${Math.min(sr.wins_a, sr.wins_b)}` : `${sr.wins_a}-${sr.wins_b}`));
  const boxes = sr.boxes?.[BR.game];
  const replayKey = !BR.avg && (sr.replay?.[BR.game] || sr.replay?.[String(BR.game)]);
  const replayBtn = replayKey ? h("div", { class: "filters" }, h("button", { class: "btn", onclick: () => startSpecial("Replay playoff game", { key: replayKey }) }, `Replay Game ${BR.game}`)) : null;
  const body = BR.avg ? seriesAverages(sr) : boxes ? h("div", {}, replayBtn, bracketBoxTables(boxes)) : h("div", { class: "muted" }, "Pick a game for its box score, or Series averages for the whole series.");
  root.replaceChildren(h("div", { class: "series-detail" }, head, games, body));
}
function renderBracket() {
  // rebuilding the DOM on every finished game would snap the bracket back to its left edge: keep the scroll position
  const wrap = $("#bracketBody .bracket-wrap");
  const left = wrap ? wrap.scrollLeft : 0, top = window.scrollY;
  $("#bracketBody").replaceChildren(BR.view === "tree" ? renderTree() : renderPlayIn());
  const nw = $("#bracketBody .bracket-wrap");
  if (nw && left) nw.scrollLeft = left;
  if (window.scrollY !== top) window.scrollTo(0, top);
  renderSeriesDetail();
}
let bracketTimer = null;
function scheduleBracket() { if (bracketTimer) return; bracketTimer = setTimeout(() => { bracketTimer = null; refreshBracket(); }, 700); }

// ───────────────────────── teams & players ─────────────────────────
const CD = { team: null, data: null, sel: 0, picker: null };
const ratingColor = (v) => v >= 90 ? "#22c55e" : v >= 80 ? "#84cc16" : v >= 70 ? "#f5a524" : v >= 55 ? "#fb923c" : "#f43f5e";

async function loadRoster(name) {
  CD.team = name; CD.sel = 0;
  CD.data = await api.get(`/api/roster?team=${encodeURIComponent(name)}`);
  renderRoster(); renderPlayerCard();
}
function renderRoster() {
  const d = CD.data;
  if (!d?.players) return;
  $("#rosterList").replaceChildren(...d.players.map((p, i) => h("div", { class: `roster-row ${i === CD.sel ? "on" : ""}`, onclick: () => { CD.sel = i; renderRoster(); renderPlayerCard(); } },
    h("span", { class: "pos" }, p.pos), faceEl(p.name), h("div", {}, h("div", { class: "pname" }, p.name, p.rookie ? h("span", { class: "tag rk" }, "R") : null), h("div", { class: "muted" }, `${p.archetype || ""}`)),
    h("span", { class: "ovr", style: { color: ratingColor(p.ovr || 0) } }, p.ovr ?? "–"))));
}
function renderPlayerCard() {
  const d = CD.data, p = d?.players?.[CD.sel];
  const root = $("#playerCard");
  if (!p) { root.replaceChildren(h("div", { class: "empty" }, "Pick a team, then a player.")); return; }
  const face = h("div", { class: "pcard-face", style: { "--c": d.team.color } }, (p.name.split(" ")[0]?.[0] || "") + (p.name.split(" ").slice(-1)[0]?.[0] || ""));
  withImage(face, `/media/headshot?name=${encodeURIComponent(p.name)}`);
  const ft = Math.floor(p.height / 12), inch = p.height % 12;
  root.replaceChildren(
    h("div", { class: "pcard-head" }, face,
      h("div", {}, h("div", { class: "pcard-name" }, p.name), h("div", { class: "pcard-sub" }, `${d.team.short} · ${p.pos}${p.height ? ` · ${ft}'${inch}"` : ""}${p.archetype ? ` · ${p.archetype}` : ""}`),
        badgeChips(p.badges, [p.rookie ? h("span", { class: "badge", style: { background: "rgba(167,139,250,.15)", color: "#c4b5fd", borderColor: "rgba(167,139,250,.35)" } }, "Rookie") : null])),
      h("div", { class: "pcard-ovr" }, h("div", { class: "n" }, p.ovr ?? "–"), h("small", {}, "Overall"))),
    h("div", { class: "rating-groups" }, p.groups.map((g) => h("div", {}, h("h3", {}, g.title), g.items.map((it) => h("div", { class: "rbar" },
      h("span", {}, it.label), h("div", { class: "track" }, h("div", { class: "fill", style: { width: `${it.value}%`, background: ratingColor(it.value) } })), h("span", { class: "val" }, it.value)))))));
}

// ───────────────────────── in-game views: player card, shot chart, quarters, compare ─────────────────────────
const GV = { qtr: "1", pc: { team: null, name: null, quarter: "all", game: "live" }, shot: [ "Team", "Team" ], comp: { a: [null, null], b: [null, null], data: null } };
S.plays = [];
let gvTimer = null;
function scheduleGameViews() {
  if (gvTimer) return;
  gvTimer = setTimeout(() => { gvTimer = null; refreshGameViews(); }, 1200);
}
function refreshGameViews() {
  const active = $(".view.active")?.id;
  if (active === "view-qtr") loadQuarters();
  else if (active === "view-pcard") loadPlayerCard();
  else if (active === "view-shots") loadShots();
}
const pct1 = (m, a) => (a ? (100 * m / a).toFixed(1) : "–");

// ---- quarters
async function loadQuarters() {
  const d = await api.get("/api/game/quarters");
  const tabs = $("#qtrTabs");
  if (!d.teams.length) { $("#qtrBody").replaceChildren(h("div", { class: "empty" }, "Quarter box scores appear once a game is going.")); return; }
  const have = [...new Set(d.teams.flatMap((t) => Object.keys(t.periods)))].map(Number).sort((x, y) => x - y);
  const label = (n) => (n <= 4 ? `Q${n}` : n === 5 ? "OT" : `OT${n - 4}`);
  tabs.replaceChildren(...have.map((n) => h("button", { class: String(n) === GV.qtr ? "on" : "", onclick: () => { GV.qtr = String(n); loadQuarters(); } }, label(n))));
  if (!have.includes(Number(GV.qtr))) GV.qtr = String(have[have.length - 1]);
  const blocks = d.teams.map((t) => {
    const per = t.periods[GV.qtr];
    if (!per) return h("div", {}, h("h3", {}, t.short), h("div", { class: "muted" }, "Not played yet."));
    const tm = per.team;
    const rows = t.roster.map((p) => ({ p, r: per.players[p.name] })).filter((x) => x.r && (x.r.minutes > 0 || x.r.pts || x.r.reb || x.r.ast || x.r.fga || x.r.tov));
    const head = ["MIN", "PTS", "REB", "AST", "STL", "BLK", "TO", "OREB", "DREB", "PF", "+/-", "FG", "FGA", "FG%", "3P", "3PA", "3P%", "2P", "2PA", "2P%", "eFG%", "FT", "FTA", "FT%", "TS%"];
    const pc = (m, a) => (a ? (100 * m / a).toFixed(1) : "–");
    const row = ({ p, r }) => {
      const tsd = 2 * (r.fga + 0.44 * r.fta);
      return h("tr", {}, h("td", { class: "l" }, h("div", { class: "pcell" }, h("span", { class: "slot" }, p.pos), h("span", { class: "pname" }, p.name))),
        h("td", {}, (r.minutes / 60).toFixed(1)), h("td", { class: "pts" }, r.pts), h("td", {}, r.reb), h("td", {}, r.ast), h("td", {}, r.stl), h("td", {}, r.blk), h("td", {}, r.tov),
        h("td", {}, r.oreb), h("td", {}, r.dreb), h("td", {}, r.pf), h("td", {}, r.plus_minus > 0 ? `+${r.plus_minus}` : r.plus_minus),
        ...[r.fgm, r.fga, pc(r.fgm, r.fga), r.tpm, r.tpa, pc(r.tpm, r.tpa), r.fgm - r.tpm, r.fga - r.tpa, pc(r.fgm - r.tpm, r.fga - r.tpa),
          r.fga ? (100 * (r.fgm + 0.5 * r.tpm) / r.fga).toFixed(1) : "–", r.ftm, r.fta, pc(r.ftm, r.fta)].map((v) => h("td", {}, v)),
        h("td", {}, tsd ? (100 * r.pts / tsd).toFixed(1) : "–"));
    };
    return h("div", {}, h("div", { class: "court-team-head", style: { "--c": t.color, borderRadius: "10px" } }, logoEl(t), t.short,
      h("span", { class: "tot" }, `${tm.score} pts · ${tm.reb} reb · ${tm.ast} ast · FG ${tm.fgm}-${tm.fga} · 3PT ${tm.tpm}-${tm.tpa} · paint ${tm.points_paint} · fast break ${tm.fastbreak_pts}`)),
      h("div", { class: "table-wrap" }, h("table", { class: "stats" }, h("thead", {}, h("tr", {}, h("th", { class: "l" }, "Player"), ...head.map((x) => h("th", {}, x)))), h("tbody", {}, rows.map(row)))));
  });
  $("#qtrBody").replaceChildren(h("div", { style: { display: "grid", gap: "18px", gridTemplateColumns: "minmax(0, 1fr)" } }, blocks));
}

// ---- player card
const zoneOfShot = (z) => (z === "dunk" || z === "rim" ? "rim" : z === "three" ? "three" : z === "post" || z === "post_fade" ? "post" : "mid");   // post fades count as post shots, like the box score
const BOX_Q_KEYS = ["min", "pts", "reb", "ast", "stl", "blk", "tov", "oreb", "dreb", "pf", "pm", "fgm", "fga", "tpm", "tpa", "ftm", "fta"];
function cardFromSnapshot(snap, teamName, playerName, shots = [], quarter = "all") {
  const team = snap?.teams?.find((t) => t.name === teamName);
  const opp = snap?.teams?.find((t) => t.name !== teamName);
  const p = team?.box?.find((row) => row.name === playerName);
  if (!team || !p) return null;
  const inQ = (e) => quarter === "all" || (quarter === "OT" ? e.period >= 5 : e.period === Number(quarter));
  const mine = shots.filter((e) => e.player === playerName && inQ(e));
  // an earlier game's box keeps each player's quarter split (q: period -> values in BOX_Q_KEYS order): the tiles follow the quarter
  const split = quarter !== "all" && p.q ? Object.entries(p.q).filter(([per]) => quarter === "OT" ? Number(per) >= 5 : Number(per) === Number(quarter)) : null;
  let line = p;
  if (split) {
    line = { ...p };
    BOX_Q_KEYS.forEach((k, i) => { line[k] = split.reduce((sum, [, v]) => sum + (v[i] || 0), 0); });
    line.min = +line.min.toFixed(1);
  }
  const tsd = 2 * (line.fga + .44 * line.fta);
  return { team, opp, score: [team.score, opp?.score || 0], player: { ...line, ts: tsd ? +(100 * line.pts / tsd).toFixed(1) : null },
    archetype: "", badges: [], past: true, quarterLine: !!split,
    shots: mine.reduce((z, e) => { const k = zoneOfShot(e.zone); z[k][1]++; if (e.made) z[k][0]++; return z; }, { rim: [0, 0], mid: [0, 0], three: [0, 0], post: [0, 0] }),
    by_quarter: Object.entries(shots.filter((e) => e.player === playerName).reduce((q, e) => { if (e.made) q[e.period] = (q[e.period] || 0) + (e.zone === "three" ? 3 : 2); else q[e.period] = q[e.period] || 0; return q; }, {})).map(([k, v]) => ({ period: Number(k), pts: v })).sort((a, b) => a.period - b.period), defended: null };
}

// one chart colour for every team and every chart (radars, sparklines), so they always match and always show on the dark panels
const CHART_COLOR = "#f5a524";
const chartColor = () => CHART_COLOR;
// ---- Player card visuals: radar, shot-diet donut, personal shot map, quarter sparkline, count-up tiles, hot/cold badge, hover tilt
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp01 = (x) => Math.max(0, Math.min(1, x));
function pcRadar(p, color) {
  const mins = Math.max(p.min || 0, 1), per = (v) => (v / mins) * 36;   // everything per 36 so a short stint is not an empty shape
  const axes = [["SCR", clamp01(per(p.pts) / 32)], ["REB", clamp01(per(p.reb) / 12)], ["PLY", clamp01(per(p.ast) / 9)], ["DEF", clamp01(per(p.stl + p.blk) / 4)],
    ["EFF", p.ts ? clamp01((p.ts - 45) / 25) : 0], ["SHT", p.fga ? clamp01((100 * p.fgm / p.fga - 30) / 30) : 0]];
  const R = 74, C = 100, pt = (i, f) => { const a = -Math.PI / 2 + (i * 2 * Math.PI) / axes.length; return [C + R * f * Math.cos(a), C + R * f * Math.sin(a)]; };
  const ring = (f) => axes.map((_, i) => pt(i, f).map((v) => v.toFixed(1)).join(",")).join(" ");
  const shape = axes.map(([, v], i) => pt(i, Math.max(v, 0.04)).map((x) => x.toFixed(1)).join(",")).join(" ");
  const svg = svgEl("svg", { viewBox: "0 0 200 200", class: "pc-radar" });
  svg.innerHTML = [0.33, 0.66, 1].map((f) => `<polygon points="${ring(f)}" class="rg"/>`).join("")
    + axes.map((_, i) => { const [x, y] = pt(i, 1); return `<line x1="${C}" y1="${C}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" class="rg"/>`; }).join("")
    + `<polygon points="${shape}" class="rs" style="--c:${color}"/>`
    + axes.map(([l], i) => { const [x, y] = pt(i, 1.2); return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" class="rl" text-anchor="middle" dominant-baseline="middle">${l}</text>`; }).join("");
  return svg;
}
function pcDonut(z) {
  const parts = [["Rim", z.rim, "var(--green)"], ["Mid", z.mid, "var(--accent)"], ["3PT", z.three, "#60a5fa"], ["Post", z.post, "#c084fc"]].map(([l, v, c]) => [l, ((v && v[1]) || 0), c]);
  const total = parts.reduce((a, b) => a + b[1], 0), r = 42, circ = 2 * Math.PI * r;
  const svg = svgEl("svg", { viewBox: "0 0 120 120", class: "pc-donut" });
  let off = 0, html = `<circle cx="60" cy="60" r="${r}" class="dn-bg"/>`;
  if (total) for (const [, n, c] of parts) { if (!n) continue; const len = (n / total) * circ; html += `<circle cx="60" cy="60" r="${r}" class="dn-seg" stroke="${c}" stroke-dasharray="${len.toFixed(1)} ${(circ - len).toFixed(1)}" stroke-dashoffset="${(-off).toFixed(1)}" transform="rotate(-90 60 60)"/>`; off += len; }
  html += `<text x="60" y="58" text-anchor="middle" class="dn-n">${total}</text><text x="60" y="73" text-anchor="middle" class="dn-l">shots</text>`;
  svg.innerHTML = html;
  const legend = h("div", { class: "dn-legend" }, parts.map(([l, n, c]) => h("span", {}, h("i", { style: { background: c } }), `${l} ${total ? Math.round((100 * n) / total) : 0}%`)));
  return h("div", { class: "pc-donut-wrap" }, svg, legend);
}
// ---- styled hover tooltip (replaces the browser's plain title box): any element with setTip() shows it
// what a shot is called in the hover card; a midrange jumper the engine placed (and the play-by-play named) says where it came from
// about 3 in 10 of the shots tagged "elbow" are taken from the middle of the free-throw line: decided from the shot itself, so the chart dot and the label agree
const isFtLineShot = (ev) => ev?.loc === "elbow" && ev?.dist !== "long" && ((hashStr(String(ev.player || "")) ^ Math.imul((ev.n || 0) + 7, 40503)) >>> 0) % 100 < 30;
const shotZoneName = (z, ev) => (z === "rim" && ev?.dist === "float" ? "floater" : z === "mid" && isFtLineShot(ev) ? "free-throw line jumper" : z === "mid" && ["base", "elbow", "wing"].includes(ev?.loc) ? { base: "baseline jumper", elbow: "elbow jumper", wing: "wing jumper" }[ev.loc]
  : { three: "three", mid: "midrange jumper", rim: "layup", dunk: "dunk", post: "post shot", post_fade: "post fade" }[z] || z || "shot");
function shotWhen(ev) {
  const clk = Number(ev.clock), per = Number(ev.period);
  return `${per >= 5 ? (per === 5 ? "OT" : `OT${per - 4}`) : per ? `Q${per}` : ""} ${Number.isFinite(clk) && ev.clock !== "" && ev.clock != null ? `${Math.floor(clk / 60)}:${String(Math.floor(clk % 60)).padStart(2, "0")}` : ""}`.trim();
}
function setTip(el, title, lines = [], kind = "") {
  el.setAttribute("data-tip", JSON.stringify([title, lines.filter(Boolean), kind]));
}
(() => {
  let box = null;
  const show = (el, e) => {
    let t; try { t = JSON.parse(el.getAttribute("data-tip")); } catch { return; }
    if (!box) { box = document.createElement("div"); box.className = "ui-tip"; document.body.append(box); }
    const [title, lines, kind] = t;
    box.className = `ui-tip ${kind || ""}`;
    box.replaceChildren(h("div", { class: "ui-tip-t" }, kind ? h("i", {}) : null, title), ...lines.map((l) => h("div", { class: "ui-tip-l" }, l)));
    box.style.display = "block"; move(e);
  };
  const move = (e) => {
    if (!box || box.style.display !== "block") return;
    const r = box.getBoundingClientRect(), pad = 14;
    let x = e.clientX + pad, y = e.clientY + pad;
    if (x + r.width > innerWidth - 8) x = e.clientX - r.width - pad;
    if (y + r.height > innerHeight - 8) y = e.clientY - r.height - pad;
    box.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
  };
  let anchor = null;
  const hide = () => { if (box) box.style.display = "none"; anchor = null; };
  document.addEventListener("pointerover", (e) => { const el = e.target.closest?.("[data-tip]"); if (el) { anchor = el; show(el, e); } });
  // still over a marker but the card is hidden (a live redraw swapped the marker, or something scrolled): bring it back
  document.addEventListener("pointermove", (e) => {
    const el = e.target.closest?.("[data-tip]");
    if (el && (el !== anchor || box?.style.display !== "block")) { anchor = el; show(el, e); } else move(e);
  }, { passive: true });
  document.addEventListener("pointerout", (e) => { const el = e.target.closest?.("[data-tip]"); if (el && !el.contains(e.relatedTarget)) hide(); });
  // only a scroll that moves the hovered marker hides the card (the play-by-play feed scrolls itself all game long)
  document.addEventListener("scroll", (e) => { if (anchor && (e.target === document || e.target.contains?.(anchor))) hide(); }, true);
})();

function pcShotMap(name, teamName, quarter, shots) {
  const mine = shots.filter((e) => e.player === name && (quarter === "all" || (quarter === "OT" ? e.period >= 5 : e.period === Number(quarter))));
  const side = mine.length ? teamSide(mine[0].team) : teamSide(teamName);   // he shoots at one basket: show just that half of the floor
  const svg = svgEl("svg", { viewBox: `${side ? 470 : 20} 52 510 536`, class: "court-svg shot-map pc-map" });
  svg.innerHTML = courtLines();
  const g = svgEl("g", { class: "dots" }); svg.append(g);
  for (const ev of mine) {
    const [x, y] = shotSpot(ev, teamSide(ev.team));
    const d = svgEl("g", { transform: `translate(${x.toFixed(1)} ${y.toFixed(1)})`, class: `shot ${ev.made ? "make" : "miss"}` });
    d.append(svgEl("circle", { r: 9, class: "hit" }));   // the whole marker answers the hover, not just its outline
    if (ev.made) d.append(svgEl("circle", { r: 6, class: "ring" })); else d.append(svgEl("path", { d: "M-4.5 -4.5 L4.5 4.5 M4.5 -4.5 L-4.5 4.5", class: "x" }));
    setTip(d, ev.player, [`${ev.made ? "Made" : "Missed"} ${shotZoneName(ev.zone, ev)}`, ev.when || shotWhen(ev)], ev.made ? "make" : "miss");
    g.append(d);
  }
  const made = mine.filter((e) => e.made).length;
  return h("div", { class: "pc-map-wrap" }, svg, h("div", { class: "pc-map-foot" }, h("span", {}, h("b", {}, `${made}/${mine.length}`), " FG"), h("span", { class: "lg make" }, "◯ make"), h("span", { class: "lg miss" }, "✕ miss")));
}
function pcSpark(byQ, color) {
  if (!byQ?.length) return null;
  const W = 220, H = 56, max = Math.max(4, ...byQ.map((q) => q.pts)), step = byQ.length > 1 ? (W - 20) / (byQ.length - 1) : 0;
  const pts = byQ.map((q, i) => [10 + i * step, H - 10 - (q.pts / max) * (H - 24)]);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "pc-spark" });
  svg.innerHTML = `<polyline points="${pts.map((p) => p.join(",")).join(" ")}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`
    + pts.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="3.5" fill="${color}"/><text x="${x}" y="${y - 7}" text-anchor="middle" class="sp-v">${byQ[i].pts}</text>`).join("");
  return h("div", {}, svg, h("div", { class: "sp-lbl" }, byQ.map((q) => h("span", {}, q.period > 4 ? "OT" : `Q${q.period}`))));
}
function countUp(el, to, fmt = (v) => String(Math.round(v))) {
  const key = el.dataset.k, prev = Number(S.pcPrev?.[key]);
  if (reduceMotion() || !Number.isFinite(to) || !Number.isFinite(prev) || prev === to) { el.textContent = fmt(to); return; }
  const t0 = performance.now(), dur = 600;
  const step = (now) => { const f = clamp01((now - t0) / dur); el.textContent = fmt(prev + (to - prev) * (1 - Math.pow(1 - f, 3))); if (f < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function pcTilt(card) {
  if (reduceMotion()) return;
  card.addEventListener("pointermove", (e) => { const r = card.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5; card.style.transform = `perspective(900px) rotateX(${(-y * 3).toFixed(2)}deg) rotateY(${(x * 4).toFixed(2)}deg)`; });
  card.addEventListener("pointerleave", () => { card.style.transform = ""; });
}

async function loadPlayerCard() {
  let list = await api.get("/api/game/players");
  const pick = $("#pcardPick");
  // "Sim series" / "Sim all playoffs" run the games quietly, so the server has no live teams to list. The page still holds the last live
  // state and every finished game's box score: build the player list from those instead of showing an empty card.
  const lastSnap = S.gameSnapshots.size ? S.gameSnapshots.get(Math.max(...S.gameSnapshots.keys())) : null;
  const offline = !list.length;
  if (offline) {
    const src = S.live || lastSnap;
    list = (src?.teams || []).map((t) => ({ team: t.name, short: t.short, players: (t.box || []).map((r) => r.name) }));
  }
  if (!list.length) { $("#pcardBody").replaceChildren(h("div", { class: "empty" }, "Start a game, then pick a player.")); return; }
  if (!GV.pc.team || !list.some((t) => t.team === GV.pc.team)) GV.pc.team = list[0].team;
  const roster = list.find((t) => t.team === GV.pc.team).players;
  if (!roster.includes(GV.pc.name)) GV.pc.name = roster[0];
  // earlier games are offered only if this player actually played in one of them (his team was in it and he got on the floor)
  const playedGames = [...S.gameSnapshots.keys()].sort((a, b) => b - a).filter((n) => {
    const row = S.gameSnapshots.get(n)?.teams?.find((t) => t.name === GV.pc.team)?.box?.find((r) => r.name === GV.pc.name);
    return !!row;   // every earlier game his team was in; one he sat out is marked DNP
  });
  // Playoffs: every game of this team's series comes from the bracket (it keeps a box score for each one, including games simmed quietly),
  // numbered as the series numbers them. The page's own counter runs across every game it has watched, so it is not used here.
  if (!BR.data) { try { BR.data = await api.get("/api/bracket"); } catch { BR.data = {}; } }
  const liveTeams = list.map((t) => t.team);
  const liveSeries = liveTeams.length === 2 ? seriesFor(liveTeams[0], liveTeams[1]) : null;
  const seriesGames = [];
  if (liveSeries || Object.keys(BR.data?.series || {}).length) {
    // only the series being played now; earlier rounds live in the player pop-up's Games tab
    const mySeries = Object.entries(BR.data?.series || {}).filter(([, sr]) => (liveSeries ? sr === liveSeries : false) && (sr.a === GV.pc.team || sr.b === GV.pc.team));
    const liveSig = (S.live?.teams || []).map((t) => `${t.name}:${t.score}`).sort().join("|");
    for (const [key, sr] of mySeries) {
      const opp = sr.a === GV.pc.team ? sr.b : sr.a;
      for (const [n] of [...(sr.games || [])].reverse()) {
        const boxes = sr.boxes?.[n] || sr.boxes?.[String(n)];
        const mine = boxes?.find((t) => t.name === GV.pc.team), other = boxes?.find((t) => t.name !== GV.pc.team);
        if (!mine || !mine.players?.some((r) => r.name === GV.pc.name)) continue;
        if (sr.winner && n === sr.games.length && liveSig && liveSig === boxes.map((t) => `${t.name}:${t.score}`).sort().join("|")) continue;   // the finished live game is already "Live"
        const row = mine.players.find((r) => r.name === GV.pc.name);
        const dnp = !((row.min || 0) > 0 || (row.fga || 0) > 0 || (row.pts || 0) > 0);
        const label = `${sr === liveSeries ? "" : `vs ${identOf(opp).short} · `}Game ${n} · ${mine.score}-${other?.score ?? 0}${dnp ? " · DNP" : ""}`;
        seriesGames.push({ value: `b:${key}:${n}`, label, boxes });
      }
    }
  }
  const inSeries = seriesGames.length > 0 || !!liveSeries;
  const validPast = inSeries ? seriesGames.some((g) => g.value === GV.pc.game) : playedGames.includes(Number(GV.pc.game));
  if (GV.pc.game !== "live" && !validPast) GV.pc.game = "live";
  const liveNo = liveSeries ? (liveSeries.games || []).length + (liveSeries.winner ? 0 : 1) : S.gameNo;
  // a bracket box score as a page snapshot; its shots come from the page's own copy of that game when the page watched it
  const bracketGame = (g) => {
    const snap = { teams: g.boxes.map((tm) => { const id = identOf(tm.name); return { ...id, name: tm.name, score: tm.score, box: (tm.players || []).map((r) => ({ ...r, listed: r.listed || r.pos || "" })) }; }) };
    const sig = (v) => (v?.teams || []).map((t) => `${t.name}:${t.score}`).sort().join("|");
    const seen = [...S.gameSnapshots.keys()].find((n) => sig(S.gameSnapshots.get(n)) === sig(snap));
    return [snap, seen != null ? (S.gameShots.get(seen) || []) : [], seen];
  };
  pick.replaceChildren(
    h("select", { onchange: (e) => { GV.pc.team = e.target.value; GV.pc.name = null; loadPlayerCard(); } }, list.map((t) => h("option", { value: t.team, selected: t.team === GV.pc.team }, t.short))),
    h("select", { onchange: (e) => { GV.pc.name = e.target.value; loadPlayerCard(); } }, roster.map((n) => h("option", { value: n, selected: n === GV.pc.name }, n))),
    h("select", { onchange: (e) => { GV.pc.game = e.target.value; loadPlayerCard(); } },
      h("option", { value: "live", selected: GV.pc.game === "live" }, `Live · Game ${liveNo}`),
      inSeries ? seriesGames.map((g) => h("option", { value: g.value, selected: GV.pc.game === g.value }, g.label)) : playedGames.map((n) => { const snap = S.gameSnapshots.get(n), mine = snap.teams.find((t) => t.name === GV.pc.team), opp = snap.teams.find((t) => t.name !== GV.pc.team), row = mine.box.find((r) => r.name === GV.pc.name), dnp = !((row.min || 0) > 0 || (row.fga || 0) > 0 || (row.pts || 0) > 0);
        return h("option", { value: String(n), selected: GV.pc.game === String(n) }, `Game ${n} · vs ${opp?.short || "?"} · ${mine.score}-${opp?.score ?? 0}${dnp ? " · DNP" : ""}`); })),
    h("div", { class: "seg small" }, ["all", "1", "2", "3", "4", "OT"].map((q) => h("button", { class: GV.pc.quarter === q ? "on" : "", onclick: () => { GV.pc.quarter = q; loadPlayerCard(); } }, q === "all" ? "All plays" : q === "OT" ? "OT" : `Q${q}`))));
  const d = GV.pc.game === "live" && offline
    ? (S.live ? cardFromSnapshot(S.live, GV.pc.team, GV.pc.name, S.shots, GV.pc.quarter) : cardFromSnapshot(lastSnap, GV.pc.team, GV.pc.name, S.gameShots.get(Math.max(...S.gameSnapshots.keys())) || [], GV.pc.quarter))
    : GV.pc.game === "live"
    ? await api.get(`/api/game/card?team=${encodeURIComponent(GV.pc.team)}&name=${encodeURIComponent(GV.pc.name)}&quarter=${GV.pc.quarter}`)
    : String(GV.pc.game).startsWith("b:")
    ? (() => { const [snap, shots] = bracketGame(seriesGames.find((g) => g.value === GV.pc.game)); return cardFromSnapshot(snap, GV.pc.team, GV.pc.name, shots, GV.pc.quarter); })()
    : cardFromSnapshot(S.gameSnapshots.get(Number(GV.pc.game)), GV.pc.team, GV.pc.name, S.gameShots.get(Number(GV.pc.game)) || [], GV.pc.quarter);
  if (!d) { $("#pcardBody").replaceChildren(h("div", { class: "empty" }, "That player was not in this game.")); return; }
  if (d.error) { $("#pcardBody").replaceChildren(h("div", { class: "empty" }, d.error)); return; }
  const p = d.player;
  const face = h("div", { class: "pcard-face", style: { "--c": d.team.color } }, p.name.split(" ").map((w) => w[0]).slice(0, 2).join(""));
  withImage(face, `/media/headshot?name=${encodeURIComponent(p.name)}`);
  const numTiles = [];   // plain numbers count up from their previous value on the next refresh
  const tile = (k, v) => { const vEl = h("div", { class: `v${String(v).length > 6 ? " frac" : ""}`, "data-k": k }, v); if (typeof v === "number") numTiles.push([vEl, v]); return h("div", { class: "tile" }, h("div", { class: "k" }, k), vEl); };
  const form = GV.pc.game === "live" && GV.pc.quarter === "all" ? shotForm(p.name) : "";
  const zoneBox = (title, z, dist) => h("div", {}, h("h3", { style: { margin: "14px 0 8px", fontSize: "12px", letterSpacing: ".14em", textTransform: "uppercase", color: "var(--accent-2)" } }, title),
    h("div", { class: "zone-row" }, [["Rim", z.rim, "rim"], ["Mid", z.mid, "mid"], ["3PT", z.three, "three"], ["Post", z.post, "post"]].map(([lbl, v, key]) => zoneCard(lbl, v, key))), dist ? distRow({ dist }) : null);
  const qmatch = (pb) => GV.pc.quarter === "all" || String(periodIndex(pb.period) + 1) === GV.pc.quarter || (GV.pc.quarter === "OT" && periodIndex(pb.period) >= 4);
  const chosenBracket = String(GV.pc.game).startsWith("b:") ? bracketGame(seriesGames.find((g) => g.value === GV.pc.game)) : null;
  const chosenGame = GV.pc.game === "live" ? S.gameNo : chosenBracket ? chosenBracket[2] : Number(GV.pc.game);
  const qLabel = GV.pc.quarter === "all" ? "game" : GV.pc.quarter === "OT" ? "overtime" : `Q${GV.pc.quarter}`;
  const pastGame = GV.pc.game !== "live";
  const gameLabel = chosenBracket ? `Game ${String(GV.pc.game).split(":").pop()}` : pastGame ? `Game ${GV.pc.game}` : `Game ${liveNo}`;
  const qNote = GV.pc.quarter !== "all" && pastGame && !d.quarterLine ? h("div", { class: "muted", style: { margin: "6px 0" } }, "The stat tiles show this earlier game's full line; the shot map, shot diet and points chart follow the quarter.") : null;
  const plays = S.goodPlays.filter((pb) => pb.game === chosenGame && pb.text.includes(p.name) && qmatch(pb)).slice(0, 40);
  const cardShots = GV.pc.game === "live" ? S.shots : chosenBracket ? chosenBracket[1] : (S.gameShots.get(Number(GV.pc.game)) || []);
  $("#pcardBody").replaceChildren(
    h("div", { class: "pcard-head", style: { "--c": d.team.color } }, face, h("div", {}, h("div", { class: "pcard-name" }, p.name, p.rookie ? h("span", { class: "tag rk" }, "R") : null,
      form ? h("span", { class: `form ${form}`, style: { fontSize: "18px" } }, form === "hot" ? "🔥" : "🧊") : null),
      h("div", { class: "pcard-sub" }, `${d.team.short} · ${p.listed}${d.archetype ? ` · ${d.archetype}` : ""} · ${p.on ? "on the floor" : "bench"}`),
      badgeChips(d.badges)),
      h("div", { class: "pcard-ovr" }, h("div", { class: "scope" }, qLabel), h("div", { class: "n" }, `${p.pts}`), h("div", { class: "unit" }, "PTS"),
        h("div", { class: "line2" }, h("span", {}, h("b", {}, p.reb), " REB"), h("span", {}, h("b", {}, p.ast), " AST"), h("span", {}, h("b", {}, p.stl), " STL"), h("span", {}, h("b", {}, p.blk), " BLK")))),
    qNote || [],
    h("div", { class: "stat-tiles" }, tile("MIN", p.min.toFixed(1)), tile("PTS", p.pts), tile("REB", p.reb), tile("AST", p.ast), tile("STL", p.stl), tile("BLK", p.blk), tile("TO", p.tov), tile("PF", p.pf),
      tile("+/-", p.pm > 0 ? `+${p.pm}` : String(p.pm)), tile("FG", `${p.fgm}/${p.fga}`), tile("3PT", `${p.tpm}/${p.tpa}`), tile("FT", `${p.ftm}/${p.fta}`), tile("FG%", pct1(p.fgm, p.fga)), tile("TS%", p.ts ?? "–")),
    h("div", { class: "pc-viz" },
      h("div", { class: "pc-panel" }, h("h4", {}, "Impact"), pcRadar(p, chartColor(d.team))),
      h("div", { class: "pc-panel" }, h("h4", {}, `Shot diet · ${qLabel}`), pcDonut(d.shots)),
      h("div", { class: "pc-panel" }, h("h4", {}, pastGame ? "Field-goal points by quarter" : "Points by quarter"), pcSpark(d.by_quarter, chartColor(d.team)) || h("div", { class: "muted" }, "–"))),
    h("div", { class: "pc-panel", style: { marginTop: "12px" } }, h("h4", {}, `Shot map · ${gameLabel} · ${qLabel}`), pcShotMap(p.name, GV.pc.team, GV.pc.quarter, cardShots)),
    h("div", { class: "conf-grid" }, zoneBox(d.scope === "quarter" ? `Shot diet · ${qLabel}` : "Shot diet", d.shots,
      // by distance: measured from where each of his dots sits on the shot map (same shots, same quarter filter)
      distanceBands(cardShots.filter((e) => e.player === p.name && (GV.pc.quarter === "all" || (GV.pc.quarter === "OT" ? e.period >= 5 : e.period === Number(GV.pc.quarter)))), (ev) => shotSpot(ev, 0))), d.defended ? zoneBox(d.scope === "quarter" ? "Shots defended · full game" : "Shots defended", d.defended) : null),
    h("h3", { style: { margin: "18px 0 6px", fontSize: "12px", letterSpacing: ".14em", textTransform: "uppercase", color: "var(--accent-2)" } }, `Positive plays · ${p.name}`),
    h("div", { class: "pc-plays" }, plays.length ? plays.map((pb) => h("div", { class: "ev score" }, h("div", { class: "rail", style: { background: "var(--line-strong)" } }, ""), h("div", {}, h("span", { class: "sc" }, `${pb.period} ${pb.clock} · ${pb.score}`), pb.text))) : h("div", { class: "muted" }, "No plays logged yet for this selection.")));
  pcAfterRender(numTiles);
}
function pcAfterRender(numTiles) {
  const cur = {};
  for (const [el, v] of numTiles) { countUp(el, v); cur[el.dataset.k] = v; }
  S.pcPrev = cur;
  const head = $("#pcardBody .pcard-head"); if (head) pcTilt(head);
}
function zoneClass(key, made, att) {
  if (!att) return "none";
  const pct = 100 * made / att;
  const elite = { rim: 65, mid: 55, three: 42, post: 55 }[key];   // purple: elite tier
  if (elite != null && pct > elite) return "elite";
  if (key === "three") return pct > 36 ? "good" : "ok";   // threes: green above 36% (40%+ included), yellow below
  const [hi, lo] = key === "rim" ? [50, 40] : key === "mid" ? [40, 30] : key === "post" ? [48, 38] : [42, 33];
  return pct > hi ? "good" : pct >= lo ? "ok" : "bad";
}
// Basketball-Reference's distance bands, measured off the shot chart: each dot's distance from the rim (10 chart units = 1 ft); threes are 3P.
// The shot chart and these cards always agree because they use the same drawn positions.
function distanceBands(events, spot) {
  const bands = [["0-3 ft", 0, 0], ["3-10 ft", 0, 0], ["10-16 ft", 0, 0], ["16 ft-3P", 0, 0], ["3P", 0, 0]];
  for (const ev of events) {
    if (ev.extra) continue;   // a missed heave is not a field-goal attempt
    let i = 4;
    if (ev.zone !== "three") {
      const [x, y] = spot(ev), ft = Math.hypot(x - SC_GEO.HX, y - SC_GEO.CY) / 10;
      i = ft < 3 ? 0 : ft < 10 ? 1 : ft < 16 ? 2 : 3;
    }
    bands[i][2]++; if (ev.made) bands[i][1]++;
  }
  return bands;
}
// his shots by distance, in Basketball-Reference's bands (0-3 ft, 3-10 ft, 10-16 ft, 16 ft-3P, 3P)
function distRow(z) {
  if (!z || !Array.isArray(z.dist) || !z.dist.some((r) => r[2] > 0)) return null;
  const key = { "0-3 ft": "rim", "3-10 ft": "post", "10-16 ft": "mid", "16 ft-3P": "mid", "3P": "three" };
  return h("div", {}, h("div", { class: "muted", style: { fontSize: "12px", margin: "12px 0 6px", letterSpacing: ".08em", textTransform: "uppercase" } }, "By distance"),
    h("div", { class: "zone-row" }, z.dist.map(([lbl, m, a]) => zoneCard(lbl, [m, a], key[lbl]))));
}
function zoneCard(label, v, key) {
  const [m, a] = v || [0, 0];
  return h("div", { class: `zone ${zoneClass(key, m, a)}` }, h("div", { class: "z" }, label), h("div", { class: "n" }, `${m}/${a}`), h("div", { class: "p" }, a ? `${(100 * m / a).toFixed(0)}%` : "–"));
}

// ---- shot chart
async function loadShots() {
  const d = await api.get("/api/game/shots");
  if (!d.teams.length) { $("#shotBody").replaceChildren(h("div", { class: "empty" }, "The shot chart fills in as the game goes.")); return; }
  $("#shotPick").replaceChildren(...d.teams.map((t, i) => h("select", { onchange: (e) => { GV.shot[i] = e.target.value; loadShots(); } },
    h("option", { value: "Team" }, `${t.short} · whole team`), Object.keys(t.players).map((n) => h("option", { value: n, selected: n === GV.shot[i] }, n)))));
  // NBA court at 10px per foot: 94 x 50 ft, basket 5.25 ft from the baseline, 3-pt arc 23.75 ft, lane 16 x 19 ft.
  const W = 1000, H = 600, X0 = 30, Y0 = 70, CW = 940, CH = 500, CY = Y0 + CH / 2;
  const line = 'stroke="#c9d3e6" stroke-opacity=".55" stroke-width="2" fill="none"';
  const half = (t, i, flip) => {
    const own = GV.shot[i] !== "Team" && t.players[GV.shot[i]];
    const subj = own ? t.players[GV.shot[i]] : t.team;
    const name = own ? GV.shot[i] : "Whole team";
    const X = (v) => (flip ? W - v : v);
    const hoopX = X0 + 52.5, arcX = X0 + 142;
    const card = (cx, cy, label, v, key) => {
      const [m, a2] = v;
      const cls = zoneClass(key, m, a2);
      const col = { good: "#22c55e", ok: "#f5a524", bad: "#f43f5e", none: "#64748b" }[cls];
      return `<g transform="translate(${X(cx) - 50},${cy - 32})"><rect width="100" height="64" rx="12" fill="#0e1830"/><rect width="100" height="64" rx="12" fill="${col}" fill-opacity=".26" stroke="${col}" stroke-width="2"/>
        <text x="50" y="19" text-anchor="middle" fill="#e8edf6" font-size="12" font-weight="800" letter-spacing="1.4">${label}</text>
        <text x="50" y="40" text-anchor="middle" fill="#fff" font-size="19" font-weight="800">${m}/${a2}</text>
        <text x="50" y="56" text-anchor="middle" fill="#cbd5e1" font-size="12">${a2 ? Math.round(100 * m / a2) + "%" : "–"}</text></g>`;
    };
    const anchor = flip ? "end" : "start";
    return `<g>
      <path d="M ${X(X0)} ${Y0 + 30} L ${X(arcX)} ${Y0 + 30} A 237.5 237.5 0 0 ${flip ? 0 : 1} ${X(arcX)} ${Y0 + CH - 30} L ${X(X0)} ${Y0 + CH - 30}" ${line}/>
      <rect x="${flip ? W - (X0 + 190) : X0}" y="${CY - 80}" width="190" height="160" ${line}/>
      <path d="M ${X(X0 + 190)} ${CY - 60} A 60 60 0 0 ${flip ? 0 : 1} ${X(X0 + 190)} ${CY + 60}" ${line}/>
      <path d="M ${X(X0 + 190)} ${CY - 60} A 60 60 0 0 ${flip ? 1 : 0} ${X(X0 + 190)} ${CY + 60}" ${line} stroke-dasharray="6 6"/>
      <path d="M ${X(hoopX)} ${CY - 40} A 40 40 0 0 ${flip ? 0 : 1} ${X(hoopX)} ${CY + 40}" ${line}/>
      <line x1="${X(X0 + 40)}" y1="${CY - 30}" x2="${X(X0 + 40)}" y2="${CY + 30}" stroke="#e8edf6" stroke-width="3"/>
      <circle cx="${X(hoopX)}" cy="${CY}" r="7.5" stroke="#f5a524" stroke-width="3" fill="none"/>
      ${card(X0 + 150, CY, "RIM", subj.rim, "rim")}
      ${card(X0 + 175, Y0 + 125, "MID", subj.mid, "mid")}
      ${card(X0 + 335, CY, "3PT", subj.three, "three")}
      <text x="${X(X0)}" y="34" text-anchor="${anchor}" fill="${t.color}" font-size="22" font-weight="800">${t.short}</text>
      <text x="${X(X0)}" y="56" text-anchor="${anchor}" fill="#a7b2c5" font-size="13">${name}</text></g>`;
  };
  const svg = `<svg class="court-svg" viewBox="0 0 ${W} ${H}">
    <rect x="${X0}" y="${Y0}" width="${CW}" height="${CH}" rx="6" fill="#13203a" stroke="#c9d3e6" stroke-opacity=".6" stroke-width="2.5"/>
    <line x1="${W / 2}" y1="${Y0}" x2="${W / 2}" y2="${Y0 + CH}" ${line}/><circle cx="${W / 2}" cy="${CY}" r="60" ${line}/>
    ${half(d.teams[0], 0, false)}${half(d.teams[1], 1, true)}</svg>`;
  $("#shotBody").innerHTML = svg;
}

// ---- compare
const COMPARE_ROWS = [
  ["Games", (s) => s.games, null], ["Minutes / game", (s, g) => s.minutes / 60 / g, "hi"], ["Points / game", (s, g) => s.pts / g, "hi"], ["Rebounds / game", (s, g) => s.reb / g, "hi"],
  ["Assists / game", (s, g) => s.ast / g, "hi"], ["Steals / game", (s, g) => s.stl / g, "hi"], ["Blocks / game", (s, g) => s.blk / g, "hi"], ["Turnovers / game", (s, g) => s.tov / g, "lo"],
  ["FG%", (s) => 100 * s.fgm / Math.max(1, s.fga), "hi"], ["3P%", (s) => 100 * s.tpm / Math.max(1, s.tpa), "hi"], ["FT%", (s) => 100 * s.ftm / Math.max(1, s.fta), "hi"],
  ["eFG%", (s) => 100 * (s.fgm + 0.5 * s.tpm) / Math.max(1, s.fga), "hi"], ["TS%", (s) => 100 * s.pts / Math.max(1, 2 * (s.fga + 0.44 * s.fta)), "hi"],
  ["Points / 36", (s) => 36 * s.pts / Math.max(1, s.minutes / 60), "hi"], ["Rebounds / 36", (s) => 36 * s.reb / Math.max(1, s.minutes / 60), "hi"], ["Assists / 36", (s) => 36 * s.ast / Math.max(1, s.minutes / 60), "hi"],
  ["Stocks / 36", (s) => 36 * (s.stl + s.blk) / Math.max(1, s.minutes / 60), "hi"], ["AST / TOV", (s) => s.ast / Math.max(1, s.tov), "hi"], ["Plus-minus / game", (s, g) => s.plus_minus / g, "hi"],
];
async function loadCompare() {
  const d = await api.get("/api/compare");
  GV.comp.data = d;
  const teams = Object.keys(d.teams).sort();
  if (!teams.length) { $("#compBody").replaceChildren(h("div", { class: "empty" }, "Pick two players once games have been played.")); return; }
  $("#compSource").textContent = `Uses the ${d.source} totals`;
  for (const [i, side] of ["a", "b"].entries()) {
    const c = GV.comp[side];
    if (!c[0] || !d.teams[c[0]]) c[0] = teams[Math.min(i, teams.length - 1)];
    const roster = Object.keys(d.teams[c[0]].players).sort((x, y) => d.teams[c[0]].players[y].minutes - d.teams[c[0]].players[x].minutes);
    if (!c[1] || !roster.includes(c[1])) c[1] = roster[0];
  }
  renderCompare2();
}
function renderCompare2() {
  const d = GV.comp.data;
  const teams = Object.keys(d.teams).sort();
  const pick = $("#compPick");
  const selectors = ["a", "b"].map((side) => {
    const c = GV.comp[side];
    const roster = Object.keys(d.teams[c[0]].players).sort((x, y) => d.teams[c[0]].players[y].minutes - d.teams[c[0]].players[x].minutes);
    return [h("select", { onchange: (e) => { c[0] = e.target.value; c[1] = null; loadCompare(); } }, teams.map((t) => h("option", { value: t, selected: t === c[0] }, d.teams[t].short + ` (${t.slice(0, 4)})`))),
      h("select", { onchange: (e) => { c[1] = e.target.value; renderCompare2(); } }, roster.map((n) => h("option", { value: n, selected: n === c[1] }, n)))];
  });
  pick.replaceChildren(...selectors[0], h("span", { class: "muted", style: { alignSelf: "center" } }, "vs"), ...selectors[1]);
  const sa = d.teams[GV.comp.a[0]].players[GV.comp.a[1]], sb = d.teams[GV.comp.b[0]].players[GV.comp.b[1]];
  const ga = Math.max(1, sa.games), gb = Math.max(1, sb.games);
  const body = COMPARE_ROWS.map(([label, fn, dir]) => {
    const va = fn(sa, ga), vb = fn(sb, gb);
    const better = dir === "hi" ? (va > vb ? 0 : vb > va ? 1 : -1) : dir === "lo" ? (va < vb ? 0 : vb < va ? 1 : -1) : -1;
    const f = (v) => (Number.isInteger(v) ? v : v.toFixed(label === "AST / TOV" ? 2 : 1));
    return h("tr", {}, h("td", {}, label), h("td", { class: better === 0 ? "better" : "" }, f(va)), h("td", { class: better === 1 ? "better" : "" }, f(vb)));
  });
  $("#compBody").replaceChildren(h("div", { class: "table-wrap" }, h("table", { class: "stats cmp-table" },
    h("thead", {}, h("tr", {}, h("th", {}, "Stat"), h("th", {}, GV.comp.a[1]), h("th", {}, GV.comp.b[1]))), h("tbody", {}, body))),
    // under each player: the league radar, shot diet, zones and shot chart (same panels as the player pop-up)
    h("div", { class: "pc-viz cmp-maps", style: { marginTop: "14px", alignItems: "start" } }, ["a", "b"].map((side) => {
      const [team, name] = GV.comp[side], col = h("div", {}, h("div", { class: "muted" }, "Loading…"));
      const src = d.source === "season" ? "Season" : d.source === "series" ? "Series" : "Live";
      api.get(`/api/stats/player?source=${src}&team=${encodeURIComponent(team)}&name=${encodeURIComponent(name)}`).then((det) => {
        if (GV.comp[side][1] !== name) return;
        if (det.error) { col.replaceChildren(h("div", { class: "muted" }, det.error)); return; }
        col.replaceChildren(h("h3", { class: "cmp-name", style: { margin: "0 0 -6px" } }, name), insightsBox(det, chartColor(identOf(team)), (g) => api.get(`/api/stats/player?source=${src}&team=${encodeURIComponent(team)}&name=${encodeURIComponent(name)}&group=${g}`)));
      }).catch(() => col.replaceChildren(h("div", { class: "muted" }, "Could not load.")));
      return col;
    })));
}

// ───────────────────────── Tk-equivalent coach and mode tools ─────────────────────────
const CO = { team: 0, out: null };
async function loadCoach() {
  const d = await api.get("/api/coach");
  if (!d.active) {
    $("#coachTeams").replaceChildren(); $("#coachFloor").replaceChildren(); $("#coachBench").replaceChildren();
    $("#coachStatus").textContent = "Start a live game to use substitutions and adjustments."; return;
  }
  if (!d.teams[CO.team]) CO.team = 0;
  $("#coachTeams").replaceChildren(...d.teams.map((t, i) => h("button", { class: i === CO.team ? "on" : "", onclick: () => { CO.team = i; CO.out = null; renderCoach(d); } }, t.team.short)));
  renderCoach(d);
}
async function coachDo(body) {
  try { await api.post("/api/coach", { team: CO.team, ...body }); await loadCoach(); }
  catch (err) { toast(err.message, "err"); }
}
function renderCoach(d) {
  const t = d.teams[CO.team]; if (!t) return;
  const opp = d.teams[1 - CO.team];
  const queued = new Map(t.queued.map((x) => [x.out, x.in]));
  $("#coachStatus").textContent = `${t.timeouts} timeouts${t.timeoutOpen ? " · timeout open" : ""} · ${t.offense.replaceAll("_", " ")} offense · ${t.defense.replaceAll("_", " ")} defense${t.focus ? ` · help toward ${t.focus}` : ""}`;
  // schemes, picked directly (they used to only cycle)
  const sel = (label, options, value, onchange) => h("label", { class: "fsel" }, h("span", { class: "muted" }, label), h("select", { onchange: (e) => onchange(e.target.value) }, options.map((o) => h("option", { value: o.value, selected: o.value === value }, o.label))));
  const focusOpts = [{ value: "", label: "No extra help" }, ...(opp?.floor || []).concat(opp?.bench || []).map((p) => ({ value: p.name, label: p.name }))];
  $("#coachPlan").replaceChildren(
    sel("Offense", d.offenseOptions, t.offenseSet, (v) => coachDo({ action: "setoffense", value: v })),
    sel("Defense", d.defenseOptions, t.defenseSet, (v) => coachDo({ action: "setdefense", value: v })),
    sel("Help toward", focusOpts, t.focus || "", (v) => coachDo({ action: "setfocus", value: v })));
  // players: click-to-sub or drag a bench player onto a floor player (or the other way round)
  const subNow = (out, inn) => coachDo({ action: "sub", out, in: inn });
  const card = (p, floor) => {
    const c = h("button", { class: `coach-card ${floor && CO.out === p.name ? "on" : ""} ${p.out ? "fouled" : ""}`, draggable: "true",
      onclick: async () => {
        if (floor) { CO.out = CO.out === p.name ? null : p.name; renderCoach(d); return; }
        if (!CO.out) { toast("Select the player going out first."); return; }
        const out = CO.out; CO.out = null; subNow(out, p.name);
      },
      ondragstart: (e) => { e.dataTransfer.setData("text/plain", JSON.stringify({ name: p.name, floor })); e.dataTransfer.effectAllowed = "move"; },
      ondragover: (e) => { e.preventDefault(); c.classList.add("drop"); }, ondragleave: () => c.classList.remove("drop"),
      ondrop: (e) => { e.preventDefault(); c.classList.remove("drop"); try { const src = JSON.parse(e.dataTransfer.getData("text/plain")); if (src.floor === floor || src.name === p.name) return; floor ? subNow(p.name, src.name) : subNow(src.name, p.name); } catch (_) {} } },
      faceEl(p.name), h("span", { class: "nm" }, p.name),
      h("span", { class: "line" }, `${p.pos} · ${p.min} min · ${p.pts} pts · ${p.pf} PF${p.stint ? ` · stint ${p.stint}` : ""}${queued.get(p.name) ? ` · OUT → ${queued.get(p.name)}` : ""}`),
      p.energy != null ? h("span", { class: "energy", title: `Energy ${p.energy}%` }, h("i", { style: { width: `${Math.max(4, Math.min(100, (p.energy - 85) / 15 * 100))}%`, background: p.energy >= 98 ? "var(--green)" : p.energy >= 93 ? "var(--accent)" : "var(--red)" } })) : null);
    return c;
  };
  $("#coachFloor").replaceChildren(...t.floor.map((p) => card(p, true)));
  $("#coachBench").replaceChildren(...t.bench.map((p) => card(p, false)));
  // matchups: who guards whom and the coverage
  const defenders = [{ value: "", label: "Coach auto" }, ...t.floor.concat(t.bench).map((p) => ({ value: p.name, label: p.name }))];
  const rows = (t.matchups || []).map((m) => h("tr", { class: m.onFloor ? "" : "bench" },
    h("td", { class: "l" }, h("div", { class: "pcell" }, faceEl(m.target), h("span", { class: "pname" }, m.target), h("span", { class: "muted" }, `${m.pos}${m.onFloor ? "" : " · bench"}`))),
    h("td", {}, h("select", { onchange: (e) => coachDo({ action: "matchup", target: m.target, defender: e.target.value }) }, defenders.map((o) => h("option", { value: o.value, selected: o.value === m.defender }, o.value === "" && m.auto ? `Coach auto (${m.auto})` : o.label)))),
    h("td", {}, h("select", { onchange: (e) => coachDo({ action: "matchup", target: m.target, coverage: e.target.value }) }, d.coverageOptions.map((o) => h("option", { value: o.value, selected: o.value === m.coverage }, o.label))))));
  $("#coachLines").replaceChildren((t.lineups || []).length ? h("table", { class: "stats" }, h("thead", {}, h("tr", {}, h("th", {}, "+/-"), h("th", {}, "MIN"), h("th", {}, "PF"), h("th", {}, "PA"), h("th", { class: "l" }, "Lineup"))),
    h("tbody", {}, t.lineups.map((l) => h("tr", {}, h("td", { class: l.pm > 0 ? "pm-pos" : l.pm < 0 ? "pm-neg" : "" }, l.pm > 0 ? `+${l.pm}` : l.pm), h("td", {}, l.min), h("td", {}, l.pf), h("td", {}, l.pa), h("td", { class: "l" }, l.players.join(" / ")))))) : h("div", { class: "empty" }, "Lineup plus-minus appears once the game gets going."));
  $("#coachMatch").replaceChildren(rows.length ? h("table", { class: "stats" }, h("thead", {}, h("tr", {}, h("th", { class: "l" }, "Opposing player"), h("th", {}, "Primary defender"), h("th", {}, "Coverage"))), h("tbody", {}, rows)) : h("div", { class: "empty" }, "Matchups appear once the game starts."));
}

// ───────────────────────── Lineups: the Tk Coach tab's sliders ─────────────────────────
// Drag a player up or down to set the rotation (slots 1-5 start at PG, SG, SF, PF, C; 6 is the sixth man...). Each minutes slider moves only
// its own player and the team has 240 minutes in all: once they are handed out a slider cannot go higher, so slide someone else down first.
// Usage sliders set how much of the offense a player carries (CUSTOM); Auto gives it back to the game. Changes save by themselves.
const LU = { order: [], minutes: {}, usage: {}, custom: {}, roster: {}, sig: "", team: "", lineup: null, timer: null, note: "", drag: null, busy: false };
const LU_SLOTS = ["1  PG", "2  SG", "3  SF", "4  PF", "5  C", "6th man", "7th", "8th", "9th", "10th", "11th", "12th", "13th", "14th", "15th"];
const LU_POS = ["PG", "SG", "SF", "PF", "C"];
const luTotal = () => Object.values(LU.minutes).reduce((x, y) => x + y, 0);
// split `total` minutes over the players in proportion to `weights`, each between low and high, as whole numbers that add up exactly
function luSpread(total, weights, low = 0, high = 44) {
  const names = Object.keys(weights); if (!names.length) return {};
  total = Math.max(low * names.length, Math.min(high * names.length, Math.round(total)));
  const share = Object.fromEntries(names.map((n) => [n, Math.max(weights[n], 0)]));
  if (Object.values(share).reduce((x, y) => x + y, 0) <= 0) names.forEach((n) => { share[n] = 1; });
  const fixed = {}; let free = [...names], alloc = {};
  for (let k = 0; k < names.length + 2; k++) {
    const remaining = total - Object.values(fixed).reduce((x, y) => x + y, 0), ws = free.reduce((x, n) => x + share[n], 0);
    alloc = Object.fromEntries(free.map((n) => [n, ws > 0 ? remaining * share[n] / ws : remaining / free.length]));
    const over = free.filter((n) => alloc[n] > high), under = free.filter((n) => alloc[n] < low);
    if (!over.length && !under.length) break;
    over.forEach((n) => { fixed[n] = high; }); under.forEach((n) => { fixed[n] = low; });
    free = free.filter((n) => !(n in fixed)); if (!free.length) break;
  }
  const values = { ...fixed, ...Object.fromEntries(free.filter((n) => n in alloc).map((n) => [n, alloc[n]])) };
  const floors = Object.fromEntries(names.map((n) => [n, Math.floor(values[n])]));
  let left = total - Object.values(floors).reduce((x, y) => x + y, 0);
  for (const n of [...names].sort((x, y) => (values[y] - floors[y]) - (values[x] - floors[x]))) { if (left <= 0) break; if (floors[n] < high) { floors[n]++; left--; } }
  return floors;
}
async function loadLineup(force = false) {
  const d = await api.get("/api/fantasy"), root = $("#lineupBody");
  if (!d.active) { root.replaceChildren(h("div", { class: "empty" }, d.message)); return; }
  const names = d.userRoster.map((p) => p.name), sig = [...names].sort().join("|");
  LU.roster = Object.fromEntries(d.userRoster.map((p) => [p.name, p])); LU.team = d.userTeam; LU.lineup = d.lineup;
  names.forEach((n) => { LU.usage[n] = Math.round(((d.usage?.[n]?.usage) ?? 0.2) * 100); LU.custom[n] = !!d.usage?.[n]?.custom; });
  if (force || sig !== LU.sig || !LU.order.length) {   // rebuild when the roster changed (a trade) or on Reload; otherwise leave the user's edits alone
    LU.sig = sig;
    const saved = (d.lineup.rotation || []).filter((n) => names.includes(n));
    if (saved.length === names.length) LU.order = saved;
    else {
      const slotOf = Object.fromEntries(LU_POS.map((x, i) => [x, i]));
      const starters = [...d.lineup.starters].sort((x, y) => (slotOf[d.lineup.positions[x]] ?? 2) - (slotOf[d.lineup.positions[y]] ?? 2));
      LU.order = [...starters, ...names.filter((n) => !starters.includes(n)).sort((x, y) => (d.lineup.minutes[y] || 0) - (d.lineup.minutes[x] || 0))];
    }
    LU.minutes = luSpread(240, Object.fromEntries(names.map((n) => [n, d.lineup.minutes[n] || 0])));
  }
  renderLineup();
}
function luUpdateTotal() {
  const el = $("#luTotal"); if (!el) return;
  const total = luTotal(), left = 240 - total;
  el.textContent = `Minutes: ${total} / 240     ${left === 0 ? "all handed out" : `${left} left to hand out (slide someone down to free more)`}`;
  el.style.color = total === 240 ? "#4ade80" : "#f87171";
}
function luScheduleApply() { clearTimeout(LU.timer); LU.timer = setTimeout(luApply, 700); }   // saved a moment after the last change
async function luApply() {
  if (!LU.order.length) return;
  const positions = {}; LU.order.forEach((n, i) => { positions[n] = i < 5 ? LU_POS[i] : LU.roster[n].pos; });
  const short = 240 - luTotal();
  try {
    const r = await api.post("/api/fantasy/lineup", { starters: LU.order.slice(0, 5), positions, minutes: short === 0 ? LU.minutes : {}, rotation: LU.order });
    LU.note = (r.effective_order != null ? `Saved. It applies from game ${r.effective_order + 1} on (games already played or handed out keep the old lineup).` : "Saved. It applies to your next games.")
      + (short === 0 ? "" : `  Minutes are not saved yet: ${short} still to hand out so they add up to 240.`);
  } catch (e) { LU.note = e.message || "Could not apply that."; }
  const el = $("#luNote"); if (el) el.textContent = LU.note;
  const nx = $("#luNext"); if (nx) { try { const d = await api.get("/api/fantasy"); nx.textContent = "Your next game starts: " + d.lineup.starters.map((n) => `${d.lineup.positions[n] || ""} ${n}`).join(", "); } catch (_) {} }
}
async function luUsage(name, value) {   // a number (percent) sets it by hand, null gives it back to the game
  const positions = {}; LU.order.forEach((n, i) => { positions[n] = i < 5 ? LU_POS[i] : LU.roster[n].pos; });
  try {
    await api.post("/api/fantasy/lineup", { starters: LU.order.slice(0, 5), positions, minutes: 240 - luTotal() === 0 ? LU.minutes : {}, rotation: LU.order, usage: { [name]: value == null ? null : value / 100 } });
    LU.note = value == null ? `${name}'s usage is back to automatic.` : `${name}'s usage is set to ${value}%; the others share what is left.`;
  } catch (e) { LU.note = e.message || "Could not set that."; }
  await loadLineup(); const el = $("#luNote"); if (el) el.textContent = LU.note;
}
function renderLineup() {
  const root = $("#lineupBody");
  const slider = (min, max, val, oninput, onchange) => h("input", { type: "range", min, max, step: 1, value: val, class: "lu-slider", oninput, onchange });
  const rows = LU.order.map((n, i) => {
    const p = LU.roster[n], starter = i < 5;
    const label = h("b", { class: "lu-min" }, String(LU.minutes[n]));
    const range = slider(0, 44, LU.minutes[n], (e) => {
      const others = luTotal() - LU.minutes[n], room = Math.max(0, 240 - others), v = Math.max(0, Math.min(44, room, Number(e.target.value)));
      if (v !== Number(e.target.value)) e.target.value = v;
      LU.minutes[n] = v; label.textContent = String(v); luUpdateTotal();
    }, luScheduleApply);
    return h("div", { class: `lu-row ${starter ? "starter" : ""} ${i === 5 ? "after-five" : ""}`, draggable: "true", "data-name": n,
      ondragstart: (e) => { LU.drag = n; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", n); e.currentTarget.classList.add("dragging"); },
      ondragend: (e) => { e.currentTarget.classList.remove("dragging"); LU.drag = null; },
      ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add("over"); }, ondragleave: (e) => e.currentTarget.classList.remove("over"),
      ondrop: (e) => { e.preventDefault(); const from = LU.drag; if (!from || from === n) return; const rest = LU.order.filter((x) => x !== from); rest.splice(LU.order.indexOf(n), 0, from); LU.order = rest; renderLineup(); luScheduleApply(); } },
      h("span", { class: "lu-slot" }, LU_SLOTS[i] || `${i + 1}th`), h("span", { class: "lu-grip" }, "☰"), faceEl(n), h("span", { class: "lu-nm" }, n), h("span", { class: "muted lu-pos" }, p.pos),
      h("b", { class: "lu-ovr", style: { color: ratingColor(p.ovr || 0) } }, p.ovr), range, label);
  });
  const usageRows = LU.order.map((n) => {
    const pct = h("b", { class: "lu-min" }, `${LU.usage[n]}%`);
    const status = h("span", { class: `lu-status ${LU.custom[n] ? "custom" : ""}` }, LU.custom[n] ? "CUSTOM" : "AUTO");
    const range = slider(4, 50, LU.usage[n], (e) => { LU.usage[n] = Number(e.target.value); pct.textContent = `${LU.usage[n]}%`; }, (e) => luUsage(n, Number(e.target.value)));
    return h("div", { class: "lu-row usage" }, h("span", { class: "lu-nm wide" }, n), status, range, pct, h("button", { class: "btn small", onclick: () => luUsage(n, null) }, "Auto"));
  });
  root.replaceChildren(
    h("h3", { class: "lu-h" }, `Coach: ${LU.team}`),
    h("p", { class: "muted" }, "Drag a player up or down to set your rotation.  Slots 1-5 start the game at PG, SG, SF, PF and C; 6 is your sixth man, 7 the next off the bench.  Each slider sets one player's minutes and moves only that player.  The team has 240 minutes: once they are all handed out a slider can't go higher, so slide someone else down first.  Changes save by themselves and apply from the next game day (minutes save once all 240 are handed out)."),
    h("div", { class: "lu-list" }, rows),
    h("div", { class: "lu-foot" }, h("b", { id: "luTotal" }), h("span", { id: "luNote", class: "lu-note" }, LU.note)),
    h("div", { id: "luNext", class: "muted", style: { margin: "6px 0 18px" } }, LU.lineup ? "Your next game starts: " + LU.lineup.starters.map((n) => `${LU.lineup.positions[n] || ""} ${n}`).join(", ") : ""),
    h("h3", { class: "lu-h" }, "Shot usage"),
    h("p", { class: "muted" }, "How much of the offense each player carries. The game sets it from his ratings and the players around him: add a star and everyone else's usage drops, play a thin roster and your scorers' rises. Slide a player to set his usage yourself (CUSTOM); press Auto to give it back. A player you trade starts fresh on his new team. Shot tendencies are not changed."),
    h("div", { class: "lu-list" }, usageRows));
  luUpdateTotal();
}
async function saveLineup(reset = false) {
  if (reset) { await api.post("/api/fantasy/lineup", { reset: true }); LU.note = "Back to the automatic starters, positions and minutes."; await loadLineup(true); const el = $("#luNote"); if (el) el.textContent = LU.note; return; }
  clearTimeout(LU.timer); await luApply();
}

// ratings shown beside every player in the draft and trade screens (the Tk draft board's columns)
const RATE_COLS = [["3PT", "3PT"], ["MID", "MID"], ["RIM", "RIM"], ["PLAY", "PLAY"], ["PERIM D", "PD"], ["INT D", "ID"]];
const RATE_GROUPS = [["Scoring", ["3PT", "MID", "RIM", "DUNK", "FT"]], ["Playmaking", ["PLAY", "HANDLE", "USAGE"]], ["Defense", ["PERIM D", "INT D", "STL", "BLK"]], ["Rebounding", ["OREB", "DREB"]]];
const fmtHt = (n) => (n ? `${Math.floor(n / 12)}'${n % 12}"` : "");
function ratingDetail(p) {
  return h("div", { class: "pl-detail" },
    h("div", { class: "pl-meta" }, [fmtHt(p.ht), p.arch, p.team].filter(Boolean).join(" · "), (p.badges || []).length ? badgeChips(p.badges) : null),
    h("div", { class: "rating-groups" }, RATE_GROUPS.map(([title, keys]) => h("div", {}, h("h3", {}, title), keys.map((k) => h("div", { class: "rbar" },
      h("span", {}, k), h("div", { class: "track" }, h("div", { class: "fill", style: { width: `${p.r[k]}%`, background: ratingColor(p.r[k]) } })), h("span", { class: "val" }, p.r[k])))))));
}
// one table of players: sortable columns, click a row for the full rating card. `action` adds a button/checkbox column.
function playerTable(players, { id, action, sortKey = "ovr", extra = [] } = {}) {
  const st = (playerTable.state[id] ||= { sort: sortKey, dir: -1, open: null, q: "" });
  const val = (p, k) => (k === "ovr" ? p.ovr : k === "name" ? p.name : k === "pos" ? p.pos : k === "minutes" ? (p.minutes ?? -1) : (p.r?.[k] ?? 0));
  let rows = players.filter((p) => !st.q || p.name.toLowerCase().includes(st.q));
  rows = rows.sort((x, y) => (typeof val(x, st.sort) === "string" ? st.dir * -val(x, st.sort).localeCompare(val(y, st.sort)) : st.dir * (val(x, st.sort) - val(y, st.sort))));
  const redraw = () => { const t = $("#" + id); if (t) t.replaceWith(playerTable(players, { id, action, sortKey, extra })); };
  const th = (label, key, cls = "") => h("th", { class: `sortable ${cls} ${st.sort === key ? "sorted" : ""}`, onclick: () => { st.dir = st.sort === key ? -st.dir : (key === "name" || key === "pos" ? 1 : -1); st.sort = key; redraw(); } }, label, st.sort === key ? (st.dir < 0 ? " ▾" : " ▴") : "");
  const body = [];
  for (const p of rows) {
    const open = st.open === p.name;
    body.push(h("tr", { class: `pl-row ${open ? "open" : ""}`, onclick: (e) => { if (e.target.closest("button,input,label")) return; st.open = open ? null : p.name; redraw(); } },
      h("td", {}, h("span", { class: "pos" }, p.pos)), h("td", { class: "l" }, h("div", { class: "pcell" }, faceEl(p.name), h("div", {}, h("div", { class: "pname" }, p.name), h("div", { class: "muted" }, p.team || "")))),
      h("td", {}, h("b", { style: { color: ratingColor(p.ovr || 0) } }, p.ovr)), ...RATE_COLS.map(([k]) => h("td", { style: { color: ratingColor(p.r[k]) } }, p.r[k])),
      ...extra.map(([, f]) => h("td", {}, f(p))), action ? h("td", {}, action(p)) : null));
    if (open) body.push(h("tr", { class: "pl-expand" }, h("td", { colspan: 9 + extra.length }, ratingDetail(p))));
  }
  return h("div", { id, class: "pl-table-wrap" },
    h("div", { class: "filters" }, h("input", { placeholder: "Search player…", value: st.q, oninput: (e) => { st.q = e.target.value.toLowerCase(); const pos = e.target.selectionStart; redraw(); const i = $(`#${id} input`); i.focus(); i.setSelectionRange(pos, pos); } }),
      h("span", { class: "muted" }, `${rows.length} players · click a column to sort, click a player for the full ratings`)),
    h("div", { class: "table-wrap" }, h("table", { class: "stats pl-table" }, h("thead", {}, h("tr", {}, th("POS", "pos"), th("Player", "name", "l"), th("OVR", "ovr"), ...RATE_COLS.map(([k, l]) => th(l, k)), ...extra.map(([l, , k]) => th(l, k || "ovr")), action ? h("th", {}, "") : null)), h("tbody", {}, body))));
}
playerTable.state = {};

function lineupPanel(roster, title = "Your lineup") {
  const starters = roster.filter((p) => p.starter), bench = roster.filter((p) => !p.starter);
  const row = (p) => h("div", { class: "lu-row" }, h("span", { class: "pos" }, p.pos), faceEl(p.name), h("div", { class: "lu-name" }, h("b", {}, p.name), h("span", { class: "muted" }, p.minutes != null ? `${p.minutes} min` : (p.arch || ""))), h("b", { style: { color: ratingColor(p.ovr || 0) } }, p.ovr));
  return h("div", { class: "lineup-panel" }, h("h3", {}, title), starters.length ? [h("div", { class: "muted lu-h" }, "Starters"), ...starters.map(row)] : null,
    bench.length ? [h("div", { class: "muted lu-h" }, starters.length ? "Bench" : `Roster (${bench.length})`), ...bench.map(row)] : null,
    !roster.length ? h("div", { class: "empty" }, "No players yet.") : null);
}

// The Draft tab polls once a second; it only redraws when something changed (a pick, a new prompt, a version choice), and keeps the
// scroll position when it does -- redrawing the whole board every second made clicks miss and threw the player list back to the top.
let DRAFT_SIG = "";
function draftScrollers() {
  return [document.scrollingElement, ...document.querySelectorAll("#view-draft, #view-draft .table-wrap, #view-draft .stx-wrap, main, .main, .content")].filter(Boolean);
}
async function loadDraft(force = false) {
  const d = await api.get("/api/draft"), root = $("#draftBoard");
  const pl = d.prompt?.players || [];
  const sig = JSON.stringify([d.active, d.prompt?.kind, d.prompt?.title, d.prompt?.message, pl.length, pl.slice(0, 5).map((x) => x.key), d.state?.log?.length,
    d.state?.on_clock, d.state?.round, (d.roster || []).length, DRAFT_VER]);
  if (!force && sig === DRAFT_SIG && root.childElementCount) return;
  DRAFT_SIG = sig;
  const keep = draftScrollers().map((el) => [el, el.scrollTop]);
  requestAnimationFrame(() => keep.forEach(([el, y]) => { if (el.isConnected) el.scrollTop = y; }));
  const mine = d.roster || [];
  const picks = d.state?.log ? d.state.log.slice(-10).reverse() : [];
  const side = h("div", { class: "draft-side" }, lineupPanel(mine, `Your roster (${mine.length})`),
    picks.length ? h("div", { class: "lineup-panel" }, h("h3", {}, "Recent picks"), picks.map((x) => h("div", { class: `pick-row ${x.user ? "mine" : ""}` }, h("span", { class: "pick-no" }, `#${x.overall}`), h("div", { class: "pick-main" }, h("b", {}, x.player), h("span", { class: "muted" }, `${x.team.replace(/^\d{4} /, "")} · ${x.pos}`)), h("b", {}, x.ovr)))) : null);
  if (!d.active) { root.replaceChildren(h("div", { class: "draft-layout" }, h("div", {}, h("div", { class: "empty" }, d.state?.on_clock ? `${d.state.on_clock} are picking…` : "Start a draft to open the board.")), mine.length ? side : null)); return; }
  const p = d.prompt;
  if (p.kind === "option") { root.replaceChildren(h("div", { class: "draft-layout" }, h("div", {}, h("h3", {}, p.title), p.message ? h("p", { class: "muted" }, p.message) : null, h("div", { class: "action-row" }, p.options.map((x) => h("button", { class: "btn", onclick: () => chooseDraft(x) }, x)))), side)); return; }
  const st = d.state || {};
  root.replaceChildren(h("div", { class: "draft-layout" }, h("div", {},
    h("div", { class: "panel-head" }, h("h3", {}, `${p.title}${st.round ? ` · round ${st.round} of ${st.rounds}, pick ${st.pick_in_round}` : ""}`), h("button", { class: "btn", onclick: () => chooseDraft("__auto__") }, "Auto-draft the rest")),
    playerTable(p.players.map(draftRowWithVersion), { id: "draftPool", action: (pl) => h("div", { class: "draft-act" },
      pl.versions && pl.versions.length ? draftVersionSelect(pl) : null,
      h("button", { class: "btn", onclick: () => chooseDraft(pl._vkey || pl.key) }, "Draft")) })), side));
}
// a player with several seasons in the pool: pick which one; the row (overall, ratings, team) shows the chosen season
const DRAFT_VER = {};   // player key -> chosen version key
function draftRowWithVersion(pl) {
  if (!pl.versions || !pl.versions.length) return pl;
  const vk = DRAFT_VER[pl.key];
  const v = vk && pl.versions.find((x) => x.vkey === vk);
  return v ? { ...pl, ...v, key: pl.key, versions: pl.versions, _vkey: v.vkey } : pl;
}
function draftVersionSelect(pl) {
  const sel = h("select", { class: "bld-in draft-ver", title: "Which season of him to draft", onclick: (e) => e.stopPropagation() },
    pl.versions.map((v) => h("option", { value: v.vkey }, `${v.team || "?"} · ${v.ovr}`)));
  sel.value = pl._vkey || pl.versions.reduce((best, v) => (v.ovr > best.ovr ? v : best), pl.versions[0]).vkey;
  if (!pl._vkey) { const shown = pl.versions.find((v) => v.team === pl.team && v.ovr === pl.ovr); if (shown) sel.value = shown.vkey; }
  sel.addEventListener("change", () => { DRAFT_VER[pl.key] = sel.value; loadDraft(); });
  return sel;
}
async function chooseDraft(value) { try { await api.post("/api/draft", { value }); setTimeout(loadDraft, 250); } catch (e) { toast(e.message, "err"); } }

// ───────────────────────── trades: the Tk trade window ─────────────────────────
// Click players on either side to pick them (click again to un-pick, as many as you like), press Propose, and the AI answers: it accepts a
// deal that helps its rotation, explains a refusal, and sometimes counters. Plus the trade block and the two Trade Finder searches.
const TR = { team: "", data: null, give: new Set(), get: new Set(), counter: null, resp: null, card: [null, null] };
async function loadTrades() {
  const d = await api.get(`/api/trade/state?team=${encodeURIComponent(TR.team)}`);
  const root = $("#tradeBody");
  if (!d.active) { root.replaceChildren(h("div", { class: "empty" }, d.message)); return; }
  const pre = window.__tradePreset;
  if (pre && pre.team !== d.partner && d.teams.includes(pre.team)) { TR.team = pre.team; window.__tradePreset = pre; return loadTrades(); }
  window.__tradePreset = null;
  if (TR.team !== d.partner) { TR.team = d.partner; TR.give.clear(); TR.get.clear(); TR.counter = null; TR.card = [null, null]; }
  TR.data = d;
  const have = (list, set) => { for (const n of [...set]) if (!list.some((p) => p.name === n)) set.delete(n); };
  have(d.mine, TR.give); have(d.theirs, TR.get);
  if (pre) {
    TR.give = new Set(pre.give.filter((n) => d.mine.some((p) => p.name === n))); TR.get = new Set(pre.get.filter((n) => d.theirs.some((p) => p.name === n)));
    TR.resp = { tag: "counter", headline: `${pre.team} offered this deal.`, lines: ["Edit the players on either side and press Propose to see their answer."] };
  } else if (!TR.resp) TR.resp = { tag: "counter", headline: "Pick players on both sides.", lines: ["The AI accepts a deal that helps its rotation, explains a refusal, and sometimes counters a close one."] };
  renderTrades();
}
function trPlayerCard(p) {
  if (!p) return h("div", { class: "muted" }, "Click a player to see his ratings and season stats.");
  const r = p.r, f1 = (v) => v.toFixed(1);
  const form = p.form ? `  (${p.form > 0 ? "+" : ""}${p.form} this season)` : "";
  const shift = Object.entries(p.shift || {}).map(([k, v]) => `${k.replace("_rating", "")} ${v > 0 ? "+" : ""}${v}`).join("  ");
  const s = p.season;
  return h("div", { class: "tr-card" }, h("div", { class: "tr-card-h" }, `${p.name}  |  ${p.pos}  |  OVR ${p.ovr}${form}${p.ht ? `  |  ${fmtHt(p.ht)}` : ""}`),
    h("div", {}, `Shooting: 3PT ${r["3PT"]}  Mid ${r["MID"]}  Rim ${r["RIM"]}  Dunk ${r["DUNK"]}  FT ${r["FT"]}      Playmaking ${r["PLAY"]}  Handle ${r["HANDLE"]}`),
    shift ? h("div", { class: "muted" }, `Form this season: ${shift}`) : null,
    h("div", {}, `Defense: Perimeter ${r["PERIM D"]}  Interior ${r["INT D"]}  Steal ${p.r2.STL}  Block ${p.r2.BLK}      Rebounding: Off ${r["OREB"]}  Def ${r["DREB"]}      Clutch ${p.r2.CLUTCH}`),
    h("div", { class: "muted" }, s ? `Season: ${s.gp} GP  ${f1(s.mpg)} MPG  ${f1(s.pts)} PTS  ${f1(s.reb)} REB  ${f1(s.ast)} AST  ${f1(s.stl)} STL  ${f1(s.blk)} BLK  ${f1(s.tov)} TOV   FG ${f1(s.fg)}%  3P ${f1(s.tp)}%  FT ${f1(s.ft)}%  TS ${f1(s.ts)}%` : "Season: no games played yet."));
}
function renderTrades() {
  const d = TR.data, root = $("#tradeBody");
  const toggle = (set, side, name) => { set.has(name) ? set.delete(name) : set.add(name); TR.card[side] = name; TR.counter = TR.counter && null; renderTrades(); };
  const list = (rows, set, side) => h("div", { class: "tr-list" }, rows.map((p) => h("div", { class: `tr-row ${set.has(p.name) ? "sel" : ""}`, onclick: () => toggle(set, side, p.name) },
    h("span", { class: "pos" }, p.pos), faceEl(p.name), h("span", { class: "tr-name" }, p.name), p.blocked ? h("span", { class: "tr-block" }, "BLOCK") : null, h("b", { style: { color: ratingColor(p.ovr || 0) } }, p.ovr))));
  const cardOf = (rows, side) => trPlayerCard(rows.find((p) => p.name === TR.card[side]));
  const sel = h("select", { onchange: (e) => { TR.team = e.target.value; TR.resp = { tag: "counter", headline: "Pick players on both sides.", lines: [] }; loadTrades(); } }, d.teams.map((t) => h("option", { value: t, selected: t === d.partner }, t)));
  const give = [...TR.give], get = [...TR.get];
  const resp = TR.resp;
  const deadline = d.deadlinePassed ? "The trade deadline has passed: no more trades this season." : d.deadline ? `Trade deadline: game ${d.deadline} of the season.` : "";
  root.replaceChildren(
    h("div", { class: "tr-top" }, h("label", { class: "fsel" }, h("span", { class: "muted" }, "Trade with"), sel),
      h("button", { class: "btn", onclick: () => trFinder("shop") }, "Find offers for my players"), h("button", { class: "btn", onclick: () => trFinder("ask") }, "What would it take?"), h("button", { class: "btn", onclick: trBlock }, "Trade block"),
      h("span", { class: "muted" }, "Click players to pick them (click again to un-pick); pick as many as you like on either side, then press Propose. " + deadline)),
    h("div", { class: "tr-cols" }, h("div", {}, h("h3", {}, `${d.userTeam} (you)`), list(d.mine, TR.give, 0), cardOf(d.mine, 0)),
      h("div", {}, h("h3", {}, d.partner), list(d.theirs, TR.get, 1), cardOf(d.theirs, 1))),
    h("div", { class: "muted tr-sum" }, `You send (${give.length}): ${give.join(", ") || "-"}      You get (${get.length}): ${get.join(", ") || "-"}`),
    h("div", { class: `tr-resp ${resp.tag}` }, h("div", { class: "head" }, resp.headline), (resp.lines || []).map((l) => h("div", { class: "line" }, `- ${l}`))),
    h("div", { class: "tr-actions" }, h("button", { class: "btn primary", onclick: () => trPropose(null) }, "Propose trade"),
      TR.counter ? h("button", { class: "btn", onclick: () => trPropose(TR.counter) }, "Accept counter-offer") : null,
      d.log.length ? h("span", { class: "muted" }, "Trades so far: " + d.log.map((t) => `${t.user_gives.join(", ")} to ${t.ai_team} for ${t.ai_gives.join(", ")}`).join("; ")) : null));
}
async function trPropose(counter) {
  const give = counter ? counter.user_gives : [...TR.give], get = counter ? counter.ai_gives : [...TR.get];
  if (!give.length && !get.length) { TR.resp = { tag: "counter", headline: "Pick players on both sides.", lines: ["Choose who you send and who you want, then press Propose."] }; renderTrades(); return; }
  let r;
  try { r = await api.post("/api/fantasy/trade", { action: "propose", team: TR.team, userGives: give, aiGives: get, allowCounter: !counter }); }
  catch (e) { TR.resp = { tag: "reject", headline: "The trade could not be completed.", lines: [e.message] }; renderTrades(); return; }
  TR.counter = null;
  if (r.decision === "accept") {
    if (!r.done) { TR.resp = { tag: "reject", headline: "The trade could not be completed.", lines: [r.error || "Unknown error. If the season is running, pause it first."] }; renderTrades(); return; }
    TR.give.clear(); TR.get.clear(); TR.card = [null, null];
    TR.resp = { tag: "accept", headline: counter ? "Deal. We accept." : r.headline, lines: [...(counter ? [] : r.reasons), `Trade completed: you send ${give.join(", ")} and receive ${get.join(", ")}.`] };
    toast(r.effective_order != null ? `Trade done. Your new roster plays from game ${r.effective_order + 1} on.` : "Trade done.", "ok");
    await loadTrades(); return;
  }
  if (r.decision === "counter") { TR.counter = r.counter; TR.resp = { tag: "counter", headline: r.headline, lines: r.reasons }; }
  else TR.resp = { tag: "reject", headline: counter ? "That counter is no longer available." : r.headline, lines: r.reasons };
  renderTrades();
}
async function trBlock() {
  const names = [...TR.give];
  if (!names.length) { TR.resp = { tag: "counter", headline: "Trade block", lines: ["Select your players on the left, then press Trade block to protect them (or to take them off the block)."] }; renderTrades(); return; }
  const r = await api.post("/api/fantasy/trade", { action: "block", players: names });
  TR.resp = { tag: "counter", headline: "Trade block updated.", lines: ["On the block: " + (r.block.length ? r.block.sort().join(", ") : "nobody."), "Players on the block are protected: the finder never asks for them and the AI teams never ask for them in an offer or counter-offer."] };
  await loadTrades();
}
async function trFinder(mode) {
  const names = mode === "shop" ? [...TR.give] : [...TR.get];
  if (!names.length) { TR.resp = { tag: "counter", headline: "Trade Finder", lines: [mode === "shop" ? "Select the player (or players) on your side that you want to shop, then press Find offers." : "Select the player (or players) you want from the other team (right side), then press What would it take?"] }; renderTrades(); return; }
  const r = await api.post("/api/fantasy/trade", mode === "shop" ? { action: "find", userGives: names } : { action: "ask", team: TR.team, aiGives: names });
  const heading = mode === "shop" ? `What teams would give for: ${names.join(", ")}` : `What it would take to get ${names.join(", ")} from ${TR.team}`;
  const empty = mode === "shop" ? "No team would make an offer you would want for them right now." : "They would not make that deal for any package of your players that works for the roster limits." + (TR.data.block.length ? " (Players on your trade block are never asked for: take some off the block to see more.)" : "");
  let sort = "Best for my team", picked = 0;
  const sorters = { "Best for my team": (o) => -o.gain, "Best fit": (o) => [-o.fit_score, -o.gain], "Best player": (o) => [-o.best_ovr, -o.gain] };
  const cmp = (x, y) => { const a = [].concat(sorters[sort](x)), b = [].concat(sorters[sort](y)); for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
  const close = () => document.getElementById("finderModal")?.remove();
  const draw = () => {
    close();
    const offers = [...r.offers].sort(cmp);
    const chosen = offers[picked] || offers[0];
    const take = async (negotiate) => {
      if (!chosen) return;
      close();
      if (negotiate) { window.__tradePreset = { team: chosen.ai_team, give: chosen.user_gives, get: chosen.ai_gives }; TR.team = chosen.ai_team; await loadTrades(); return; }
      TR.team = chosen.ai_team; await loadTrades();
      const res = await api.post("/api/fantasy/trade", { action: "propose", team: chosen.ai_team, userGives: chosen.user_gives, aiGives: chosen.ai_gives, allowCounter: false });
      if (res.decision !== "accept" || !res.done) { TR.resp = { tag: "reject", headline: "That offer is no longer available (the rosters have changed).", lines: res.reasons || [res.error].filter(Boolean) }; renderTrades(); return; }
      TR.resp = { tag: "accept", headline: "Deal. We accept.", lines: [`Trade completed: you send ${chosen.user_gives.join(", ")} and receive ${chosen.ai_gives.join(", ")}.`] };
      toast("Trade done.", "ok"); await loadTrades();
    };
    document.body.append(h("div", { id: "finderModal", class: "tm-backdrop", onclick: (e) => { if (e.target.id === "finderModal") close(); } }, h("div", { class: "tm-box wide" },
      h("h2", {}, "Trade Finder"), h("p", { class: "muted" }, heading),
      h("div", { class: "filters" }, h("label", { class: "fsel" }, h("span", { class: "muted" }, "Sort by"), h("select", { onchange: (e) => { sort = e.target.value; picked = 0; draw(); } }, Object.keys(sorters).map((k) => h("option", { value: k, selected: k === sort }, k))))),
      h("p", { class: "muted", style: { fontSize: "12px" } }, "Every deal here is one that team would accept. Rotation = change to your top-ten value; fit = what the deal adds (+) or costs (-) your lineup."),
      offers.length ? h("div", { class: "table-wrap", style: { maxHeight: "340px" } }, h("table", { class: "stats" }, h("thead", {}, h("tr", {}, ["Team", mode === "shop" ? "You would get" : "You would send", "Rotation", "Fit"].map((x, i) => h("th", { class: i < 2 || i === 3 ? "l" : "" }, x)))),
        h("tbody", {}, offers.map((o, i) => h("tr", { class: `pl-row ${i === picked ? "open" : ""}`, onclick: () => { picked = i; draw(); }, ondblclick: () => { picked = i; take(false); } },
          h("td", { class: "l" }, o.ai_team), h("td", { class: "l" }, o.detail.join(", ")), h("td", {}, `${o.user_change * 100 >= 0 ? "+" : ""}${(o.user_change * 100).toFixed(1)}%`), h("td", { class: "l" }, o.fit || "-")))))) : h("div", { class: "empty" }, empty),
      h("div", { class: "tm-actions" }, offers.length ? h("button", { class: "btn primary", onclick: () => take(false) }, "Make this trade") : null, offers.length ? h("button", { class: "btn", onclick: () => take(true) }, "Negotiate") : null, h("button", { class: "btn", onclick: close }, "Close")))));
  };
  draw();
}

const customSelected=new Set();
function renderCustomTeams(){ const root=$("#customTeams"); root.replaceChildren(...S.meta.teams.map((t)=>h("label",{class:"team-check"},h("input",{type:"checkbox",checked:customSelected.has(t.name),onchange:(e)=>{e.target.checked?customSelected.add(t.name):customSelected.delete(t.name);$("#customCount").textContent=`${customSelected.size} teams selected`;}}),logoEl(t),h("span",{},t.name)))); $("#customCount").textContent=`${customSelected.size} teams selected`; }
async function startSpecial(mode,options={}){ try{await api.post("/api/start",{mode,teamA:S.teamA,teamB:S.teamB,rules:S.rules,options});}catch(e){toast(e.message,"err");} }

async function fillOnePlayers(side){ const team=$("#oneTeam"+side).value,d=await api.get(`/api/roster?team=${encodeURIComponent(team)}`),sel=$("#onePlayer"+side); sel.replaceChildren(...d.players.map((p)=>h("option",{value:p.name},`${p.name} · ${p.pos} · ${p.ovr}`))); }
// a player's last name for tight spots: a suffix (Jr., Sr., II, III, IV) is skipped, so "Walter Clayton Jr." is "Clayton"
function lastNameOf(n) {
  const parts = String(n || "").trim().split(/\s+/);
  while (parts.length > 1 && /^(jr\.?|sr\.?|ii|iii|iv|v)$/i.test(parts[parts.length - 1])) parts.pop();
  return parts[parts.length - 1] || n;
}
function broadcastText(e){ const names=Object.entries(e).filter(([k])=>k!=="kind").map(([k,v])=>`${k.replaceAll("_"," ")}: ${v}`).join(" · "); return names||"Live game event"; }
async function loadBroadcast(){ const d=await api.get("/api/broadcast"),root=$("#broadcastBody"),follow=root.scrollHeight-root.scrollTop-root.clientHeight<60; root.replaceChildren(...(d.events.length?d.events.map((e)=>h("div",{class:"broadcast-event"},h("span",{class:"kind"},e.kind),h("span",{},broadcastText(e)))):[h("div",{class:"empty"},"Broadcast events appear once a game starts.")])); if(follow)root.scrollTop=root.scrollHeight; }

// Tables retain their scroll position and update only when the data changes.
let statsData = null, statsTimer = null, statsSignature = "", statsRequest = 0;
let statsSort = {column: -1, direction: 1};
// While a season (or a game) is running the stats refresh on their own. A refresh rebuilds the controls, so it waits while you are
// using one (a dropdown open, a box being typed in) and runs at most every few seconds, instead of resetting your pick or cursor.
const statsBusy = () => { const a = document.activeElement; return !!(a && $("#view-stats").contains(a) && /^(SELECT|INPUT|TEXTAREA)$/.test(a.tagName)); };
function scheduleStats() {
  if (!$("#view-stats").classList.contains("active") || statsTimer) return;
  statsTimer = setTimeout(() => {
    statsTimer = null;
    if (statsBusy()) { scheduleStats(); return; }   // try again once you are done with the control
    loadStats().catch(e => toast(e.message,"err"));
  }, S.active ? 3000 : 700);
}
async function loadStats() {
  const request = ++statsRequest;
  const query = new URLSearchParams({kind:$("#statsKind").value,source:$("#statsSource").value,team:$("#statsTeam").value,quarter:$("#statsQuarter").value});
  const data = await api.get(`/api/stats?${query}`);
  if(request !== statsRequest) return;
  for (const [id, options, selected] of [["statsSource",data.sources.length ? data.sources : ["Live"],data.source],["statsTeam",["All teams",...data.teams],$("#statsTeam").value]]) {
    const select = $("#"+id);
    if(JSON.stringify([...select.options].map(o=>o.value)) !== JSON.stringify(options)) select.replaceChildren(...options.map(v=>h("option",{value:v},v)));
    select.value = options.includes(selected) ? selected : options[0];
  }
  $("#statsQuarterLabel").hidden = $("#statsKind").value !== "shots";
  const signature = JSON.stringify(data);
  statsData=data;
  if(signature !== statsSignature) {statsSignature=signature; renderStats();}
}
// ---- Tk-style stats table: team groups, rank by, "rank all players", minimum games. Used by the Stats tab and Season > Advanced.
const STX = {};   // per-table state, keyed by the root element id
const numOf = (v) => {
  if (typeof v === "number") return v;
  if (v == null || v === "—" || v === "") return -1e9;
  const s = String(v);
  const m = s.includes("·") ? s.match(/\/(\d+)/) : s.match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[1] !== undefined && s.includes("·") ? m[1] : m[0]) : -1e9;
};
// ---- team card pop-up from the standings: record, per-game numbers, league percentile radar, latest games with box scores, schedule button
async function openTeamCard(team) {
  window.__ppAt = performance.now();
  document.querySelector(".pp-back")?.remove();
  const close = () => { back.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const body = h("div", { class: "pp-body" }, h("div", { class: "empty" }, "Loading…"));
  const back = h("div", { class: "pp-back", onclick: (e) => { if (e.target === back) close(); } }, h("div", { class: "pp-card", role: "dialog" }, h("button", { class: "pp-x", onclick: close, title: "Close" }, "✕"), body));
  document.body.append(back); document.addEventListener("keydown", onKey);
  let d;
  try { d = await api.get(`/api/team/card?team=${encodeURIComponent(team)}`); } catch { d = { error: "Could not load that team." }; }
  if (d.error) { body.replaceChildren(h("div", { class: "empty" }, d.error)); return; }
  const id = identOf(team), st = (SE.data?.standings || []).find((r) => r.team === team);
  const tile = (k, v) => h("div", { class: "tile" }, h("div", { class: "k" }, k), h("div", { class: "v" }, v ?? "–"));
  const pg = d.per_game, fmt = (v) => (v == null ? "–" : v);
  const goSchedule = () => {
    close(); SE.team = team; SE.sbox = null;
    $('#nav .nav-item[data-view="season"]').click();
    $('#seasonTabs button[data-v="schedule"]')?.click();
    loadSchedule();
  };
  const showBox = async (gid) => {
    const b = await api.get(`/api/season/box?gid=${encodeURIComponent(gid)}`);
    if (b.error) { toast(b.error, "err"); return; }
    body.replaceChildren(h("div", { class: "filters" }, h("button", { class: "btn", onclick: render }, `‹ Back to ${id.short || team}`),
      h("b", {}, b.teams.map((t) => `${t.short} ${t.score}`).join("  –  ")), b.order != null ? h("button", { class: "btn", onclick: () => { close(); startSpecial("Replay season game", { order: b.order }); } }, "Replay this game") : null), fullBox(b, { focusTeam: team }));
  };
  const render = () => {
    const rows = d.recent.map((x) => h("tr", { class: "clickable", title: "Click for the box score", onclick: () => showBox(x.gid) },
      h("td", { class: "l" }, h("span", { class: `wl ${x.win ? "w" : "l"}` }, x.win ? "W" : "L")), h("td", { class: "l" }, `${x.home ? "vs" : "@"} ${shortTeam(identOf(x.opp).short || x.opp)}`), h("td", {}, `${x.mine}-${x.theirs}`)));
    body.replaceChildren(
      h("div", { class: "pcard-head", style: { "--c": id.color || "#64748b" } }, logoEl(id, "xl"), h("div", {}, h("div", { class: "pcard-name" }, `${id.year ? id.year + " " : ""}${id.short || team}`),
        h("div", { class: "pcard-sub" }, `${st ? `${st.wins}-${st.losses}` : `${d.wins}-${d.losses}`}${st?.conference ? ` · ${st.conference}` : ""} · ${d.games} games`)),
        h("div", { style: { marginLeft: "auto" } }, h("button", { class: "btn", onclick: goSchedule }, "View schedule ›"))),
      h("div", { class: "stat-tiles" }, tile("PPG", fmt(pg.pts)), tile("OPP PPG", fmt(pg.opp_pts)), tile("RPG", fmt(pg.reb)), tile("APG", fmt(pg.ast)), tile("SPG", fmt(pg.stl)), tile("BPG", fmt(pg.blk)), tile("TOV", fmt(pg.tov)),
        tile("FG%", fmt(pg.fgp)), tile("3P%", fmt(pg.tpp)), tile("FT%", fmt(pg.ftp))),
      h("div", { class: "pc-viz", style: { gridTemplateColumns: "1.4fr 1fr", marginTop: "12px" } },
        h("div", { class: "pc-panel" }, h("h4", {}, "Compared to the league"), h("div", { class: "muted", style: { fontSize: "12.5px", margin: "-2px 0 6px" } }, `Per game, ranked among the ${d.pool} teams (1st = best). A longer spoke is always better: for defense (points allowed) and turnovers, fewer is a longer spoke.`), percentileRadar(d.ranks, chartColor())),
        h("div", { class: "pc-panel" }, h("h4", {}, "Latest games"), d.recent.length ? h("table", { class: "stats" }, h("tbody", {}, rows)) : h("div", { class: "muted" }, "No games played yet."), h("div", { class: "muted", style: { fontSize: "12px", marginTop: "8px" } }, "Click a game for its box score"),
          d.upcoming?.length ? h("div", {}, h("h4", { style: { marginTop: "14px" } }, "Next up"), h("table", { class: "stats" }, h("tbody", {}, d.upcoming.map((x, i) => h("tr", { class: i === 0 ? "upcoming next" : "upcoming" }, h("td", { class: "l" }, `${x.home ? "vs" : "@"} ${shortTeam(identOf(x.opp).short || x.opp)}`), h("td", { class: "muted" }, `Game ${x.game}`)))))) : null)),
      ...(d.insights ? teamInsights(d.insights, id, team) : []),
      d.four_factors ? fourFactorsPanel(d.four_factors) : null,
      d.lineups ? lineupsPanel(d.lineups) : null,
      d.assist_net ? h("div", { class: "pc-panel", style: { marginTop: "12px" } }, h("h4", {}, "Assist network"),
        h("div", { class: "muted", style: { fontSize: "12.5px", margin: "-2px 0 6px" } }, "Row = the passer, column = the scorer: how many times he assisted him this season."),
        h("div", { class: "table-wrap" }, h("table", { class: "stats" },
          h("thead", {}, h("tr", {}, h("th", { class: "l" }, "Passer \\ scorer"), d.assist_net.names.map((n) => h("th", { title: n }, lastNameOf(n))))),
          h("tbody", {}, d.assist_net.names.map((p) => {
            const row = d.assist_net.grid[p] || {}, mx = Math.max(1, ...Object.values(d.assist_net.grid).flatMap((r) => Object.values(r)));
            return h("tr", {}, h("td", { class: "l", style: { whiteSpace: "nowrap" } }, p), d.assist_net.names.map((s2) => s2 === p ? h("td", { class: "muted" }, "·")
              : h("td", { style: { background: row[s2] ? `rgba(245,165,36,${(0.08 + 0.5 * row[s2] / mx).toFixed(2)})` : "" } }, row[s2] || "")));
          }))))) : null,
      h("div", { class: "pc-panel", style: { marginTop: "12px" } }, h("h4", {}, "Roster"),
        (d.roster || []).length ? h("div", { class: "table-wrap" }, h("table", { class: "stats tc-roster" },
          h("thead", {}, h("tr", {}, ["Player", "Pos", "OVR", "Ht", "Archetype", "GP", "MIN", "PTS", "REB", "AST"].map((c, i) => h("th", { class: i === 0 || i === 4 ? "l" : "" }, c)))),
          h("tbody", {}, d.roster.map((p) => h("tr", { class: "pl-row", title: "Open his stats", onclick: () => openStatsPlayer(team, p.name, d.roster.some((x) => x.games) ? "Season" : "Live") },
            h("td", { class: "l", style: { whiteSpace: "nowrap" } }, h("div", { class: "pcell" }, faceEl(p.name), p.name, p.rookie ? h("span", { class: "muted", style: { fontSize: "11px", marginLeft: "6px" } }, "R") : null)),
            h("td", {}, p.pos), h("td", { style: { color: ratingColor(p.ovr || 0), fontWeight: 700 } }, p.ovr ?? "–"), h("td", {}, fmtHt(p.height)),
            h("td", { class: "l muted" }, p.archetype || ""), h("td", {}, p.games || "–"),
            ...(p.per ? [p.per.minutes, p.per.pts, p.per.reb, p.per.ast].map((v, i) => h("td", { class: i === 1 ? "pts" : "" }, Number(v).toFixed(1))) : [h("td", { colspan: 4, class: "muted" }, "–")]))))))
          : h("div", { class: "muted" }, "No roster.")));
  };
  render();
}

// the team pop-up's deeper panels: advanced radars ranked against the other teams, the team's shot diet and zones, and its whole shot chart
function teamInsights(t, id, team) {
  const color = chartColor(id);
  const distBox = h("div", {});   // filled by the shot chart: his shots by distance, measured from where each dot sits
  const zoneRow = h("div", {}, h("div", { class: "zone-row" }, [["Rim", t.shots.rim, "rim"], ["Mid", t.shots.mid, "mid"], ["3PT", t.shots.three, "three"], ["Post", t.shots.post, "post"]].map(([l, v, k]) => zoneCard(l, v, k))), distBox);
  const hasZones = Object.values(t.shots).some((z) => z[1] > 0);
  const sub = (txt) => h("div", { class: "muted", style: { fontSize: "12.5px", margin: "-2px 0 6px" } }, txt);
  return [
    ...(t.adv_groups || []).filter((g) => g.ranks.some((r) => r.pct != null)).map((g) => h("div", { class: "pc-panel", style: { marginTop: "12px" } },
      h("h4", {}, `${g.title} · against the other ${t.pool - 1} teams`), sub(`${g.desc} A longer spoke is always better: for stats where lower is better (defensive rating, turnovers, opponent shooting) a lower number makes a longer spoke. The rank in brackets counts 1st as best.`), percentileRadar(g.ranks, color))),
    hasZones ? h("div", { class: "pc-viz", style: { marginTop: "12px" } }, h("div", { class: "pc-panel" }, h("h4", {}, "Shot diet"), pcDonut(t.shots)), h("div", { class: "pc-panel" }, h("h4", {}, "By zone"), zoneRow)) : null,
    hasZones && t.zone_ranks?.length ? h("div", { class: "pc-panel", style: { marginTop: "12px" } }, h("h4", {}, "Shot zones · against the other teams"),
      sub("For the rim, midrange, three and post: how well the team shoots it (FG%) and how often (shots a game), ranked among the teams."), percentileRadar(t.zone_ranks, color)) : null,
    hasZones ? h("div", { class: "pc-panel", style: { marginTop: "12px" } }, h("h4", {}, `Team shot chart · ${t.source}`),
      seasonShotChart(id.short || team, t.shots, t.zone_avg, "league", { three: t.three_split, mid: t.mid_split, dist: t.dist_split, fine: t.fine, fineAvg: t.fine_avg, distBox })) : null,
  ].filter(Boolean);   // replaceChildren would print a skipped panel as "null"
}

// ---- player pop-up from the Stats tables: totals / per game, and where he ranks against the league (percentile radar)
const ordinal = (n) => { const v = n % 100; return `${n}${(v >= 11 && v <= 13) ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th")}`; };
function percentileRadar(ranks, color) {
  const N = ranks.length, C = 340, R = 170, W = 680, H = 560, CY = 280;
  const pt = (i, f) => { const a = -Math.PI / 2 + (i * 2 * Math.PI) / N; return [C + R * f * Math.cos(a), CY + R * f * Math.sin(a)]; };
  const shape = ranks.map((r, i) => pt(i, Math.max(0.03, (r.pct ?? 0) / 100)).map((v) => v.toFixed(1)).join(",")).join(" ");
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "pct-radar" });
  let html = `<circle cx="${C}" cy="${CY}" r="${R}" class="pr-outer"/><circle cx="${C}" cy="${CY}" r="${R * 0.5}" class="pr-mid"/>`
    + ranks.map((_, i) => { const [x, y] = pt(i, 1); return `<line x1="${C}" y1="${C}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" class="pr-spoke"/>`; }).join("")
    + `<polygon points="${shape}" class="pr-shape" style="--c:${color}"/>`
    + ranks.map((r, i) => { const [x, y] = pt(i, Math.max(0.03, (r.pct ?? 0) / 100)); return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="6" class="pr-dot" style="--c:${color}"/>`; }).join("")
    + `<text x="${C + 6}" y="${CY - R * 0.5 + 14}" class="pr-tick">50%</text><text x="${C + 6}" y="${CY - R + 14}" class="pr-tick">100%</text>`;
  ranks.forEach((r, i) => {
    const [x, y] = pt(i, 1.2), anchor = Math.abs(x - C) < 14 ? "middle" : x < C ? "end" : "start";
    html += `<text x="${x.toFixed(1)}" y="${(y - 4).toFixed(1)}" text-anchor="${anchor}" class="pr-lbl">${r.label}</text><text x="${x.toFixed(1)}" y="${(y + 12).toFixed(1)}" text-anchor="${anchor}" class="pr-pct">${r.pct == null ? "n/a" : r.rank ? (r.rank === 1 ? "(leader)" : `(${ordinal(r.rank)} of ${r.of})`) : (r.pct >= 99 ? "(leader)" : `(${ordinal(r.pct)})`)} · ${r.value ?? "–"}</text>`;
  });
  svg.innerHTML = html;
  return svg;
}
// a player's whole-season shot chart for the pop-up: his zone totals (made/attempted) become that many dots placed inside each zone.
// Three views on a drawn half court: the shots themselves, a heat map, and a zone map coloured by how his FG% compares with the league
// (or with his position group when "Relative to position" is on).
function proCourt() {
  const lc = 'stroke="#9db0d3" stroke-opacity=".62" stroke-width="2" fill="none" stroke-linecap="round"';
  return `<defs><linearGradient id="pcFloor" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#16294a"/><stop offset="1" stop-color="#0e1a31"/></linearGradient>
      <radialGradient id="pcGlow" cx="0.14" cy="0.5" r="0.7"><stop offset="0" stop-color="#2b4a80" stop-opacity=".35"/><stop offset="1" stop-color="#2b4a80" stop-opacity="0"/></radialGradient></defs>
    <rect x="30" y="70" width="470" height="500" rx="10" fill="url(#pcFloor)"/><rect x="30" y="70" width="470" height="500" rx="10" fill="url(#pcGlow)"/>
    <rect x="30" y="240" width="190" height="160" fill="#f5a524" fill-opacity=".07"/>
    <path d="M500 70 H40 Q30 70 30 80 V560 Q30 570 40 570 H500" ${lc}/>
    <path d="M30 100 H172 A237.5 237.5 0 0 1 172 540 H30" ${lc}/>
    <rect x="30" y="240" width="190" height="160" ${lc}/>
    <path d="M220 260 A60 60 0 0 1 220 380" ${lc}/><path class="decor" d="M220 260 A60 60 0 0 0 220 380" ${lc} stroke-dasharray="5 7" stroke-opacity=".4"/>
    <path d="M82.5 280 A40 40 0 0 1 82.5 360" ${lc}/>
    <path d="M500 70 V570" ${lc} stroke-dasharray="3 8" stroke-opacity=".35"/>
    ${[260, 276, 292].map((x) => `<path class="decor" d="M${x} 232 v8 M${x} 400 v8" ${lc} stroke-opacity=".4"/>`).join("")}
    <g class="hoop"><line x1="70" y1="290" x2="70" y2="350" stroke="#e8edf6" stroke-width="3.5" stroke-linecap="round"/><circle cx="82.5" cy="320" r="7.5" stroke="#f5a524" stroke-width="3" fill="none"/></g>`;
}
const PC_ZONES = [["rim", "Rim"], ["mid", "Midrange"], ["three", "3-pt"], ["post", "Post"]];
function seasonShotChart(name, zones, avg, vs, split) {
  const uid = `pc${Math.random().toString(36).slice(2, 8)}`;
  const events = [];
  let n = 0;
  for (const [key] of PC_ZONES) {
    const [made, att] = zones[key] || [0, 0];
    for (let i = 0; i < att; i++) events.push({ player: name, zone: key, made: i < made, n: n++, team: "" });
  }
  if (split) {   // give his shots their real locations and sides: so many left / right corner and wing threes, baseline / wing jumpers on each side, elbow, top, deep
    const tag = (zone, parts) => {
      const list = events.filter((e) => e.zone === zone && !e.extra), made = list.filter((e) => e.made), miss = list.filter((e) => !e.made);
      for (const [loc, side, [m, a]] of parts) {
        made.splice(0, m).forEach((e) => { e.loc = loc; if (side) e.side = side; });
        miss.splice(0, Math.max(0, a - m)).forEach((e) => { e.loc = loc; if (side) e.side = side; });
      }
    };
    const t = split.three || {}, m2 = split.mid || {}, z = [0, 0];
    const sided = (o, name, loc) => (o[`${name}_L`] || o[`${name}_R`]) ? [[loc, "L", o[`${name}_L`] || z], [loc, "R", o[`${name}_R`] || z]] : [[loc, null, o[name] || z]];
    // heaves (near half court) and heat checks (28-35 ft) are part of the deep count; they get their own spots
    // only made heaves are in the deep count (a missed heave is not a field-goal attempt; it is only in the heave count)
    const sub = (k, i) => (t[k]?.[i] || 0);
    const deepRest = t.deep ? [Math.max(0, t.deep[0] - sub("heave", 0) - sub("heatcheck", 0) - sub("logo", 0)), Math.max(0, t.deep[1] - sub("heave", 0) - sub("heatcheck", 1) - sub("logo", 1))] : z;
    // missed heaves are not in his 3PA: they are extra dots, drawn at half court
    for (let i = 0; i < Math.max(0, sub("heave", 1) - sub("heave", 0)); i++) events.push({ player: name, zone: "three", made: false, n: n++, team: "", loc: "heave", extra: true });
    tag("three", [...sided(t, "corner", "corner"), ["heave", null, [sub("heave", 0), sub("heave", 0)]], ["heatcheck", null, t.heatcheck || z], ["logo", null, t.logo || z], ["deep", null, deepRest], ...sided(t, "wing", "wing"), ["top", null, t.top || z]]);
    tag("mid", [...sided(m2, "base", "base"), ["elbow", null, m2.elbow || z], ...sided(m2, "wing", "wing")]);
    // how far out: so many of his paint shots were floaters and so many jumpers long twos (made ones first, like the location split)
    const d = split.dist || {};
    const far = (zone, key, farTag, nearTag) => {
      const [m, a] = d[key] || [0, 0];
      if (!a) return;
      const list = events.filter((e) => e.zone === zone), made = list.filter((e) => e.made), miss = list.filter((e) => !e.made);
      // spread evenly through the list (which is grouped by spot), so every spot gets its share -- not all the long twos on the baseline
      const spread = (arr, k) => arr.forEach((e, i) => { e.dist = Math.floor((i + 1) * k / arr.length) > Math.floor(i * k / arr.length) ? farTag : nearTag; });
      spread(made, Math.min(m, made.length)); spread(miss, Math.min(Math.max(0, a - m), miss.length));
    };
    far("rim", "rim_float", "float", "close"); far("mid", "mid_long", "long", "short");
  }
  const total = events.length, state = { view: "shots" };
  if (split?.distBox) split.distBox.replaceChildren(distRow({ dist: distanceBands(events, (ev) => shotSpot(ev, 0, true)) }) || "");
  const svg = svgEl("svg", { viewBox: "20 60 490 520", class: "court-svg pc-map pro" });
  svg.innerHTML = proCourt();
  const under = svgEl("g"), heat = svgEl("g", { class: "heat" }), dots = svgEl("g", { class: "dots" }), zoneG = svgEl("g", { class: "zonemap" });
  svg.children[1].after(under); under.append(zoneG, heat); svg.append(dots);
  const side0 = () => 0;
  // Twelve zones like an NBA hotspot chart, drawn with the basket at the top: restricted area, paint, elbow, two mid wings, two baselines, two corner threes,
  // two wing threes and the top of the key. A zone's FG% is counted from the X's and O's drawn in the Shots view; red = hot, grey = about average, blue = cold
  // against the league (or his position group). Hover a zone for the exact numbers.
  const HOT = "#d92d27", AVG = "#8c8676", COLD = "#2f45e0", NONE = "#2a3347";
  const zsvg = svgEl("svg", { viewBox: "-8 -8 516 486", class: "court-svg pc-map pro zhot", style: "display:none" });
  const zoneStats = () => {
    const st = { ra: [0, 0], paint: [0, 0], elbow: [0, 0], top3: [0, 0] };
    for (const k of ["mid_wing", "baseline", "corner3", "wing3"]) { st[`${k}_L`] = [0, 0]; st[`${k}_R`] = [0, 0]; }
    for (const ev of events) {
      const [x, y] = shotSpot(ev, 0, true), key = shotZoneOf(ev, x, y);
      if (!key) continue;
      st[key][1]++; if (ev.made) st[key][0]++;
    }
    return st;
  };
  const paintZones = () => {
    const st = zoneStats(), fa = split?.fineAvg || {};
    const info = (key) => {
      const [m, a] = st[key], pct = a ? 100 * m / a : null, av = fa[key.replace(/_[LR]$/, "")]?.pct;   // each side is its own count; the benchmark is the league / position average for that spot
      return { m, a, pct, diff: pct != null && av != null ? pct - av : null };
    };
    const pt = (R, a) => `${(250 + R * Math.sin(a)).toFixed(1)} ${(52.5 + R * Math.cos(a)).toFixed(1)}`;
    const wedge = (a0, a1) => `M250 52.5 L${pt(700, a0)} A700 700 0 ${Math.abs(a1 - a0) > Math.PI ? 1 : 0} ${a1 > a0 ? 0 : 1} ${pt(700, a1)} Z`;
    const inner = "M30 0 V142.1 A237.5 237.5 0 0 0 470 142.1 V0 Z", lane = "M170 0 H330 V190 H170 Z", ra = "M210 52.5 a40 40 0 1 0 80 0 a40 40 0 1 0 -80 0 Z";
    zsvg.innerHTML = `<defs><clipPath id="${uid}m"><path clip-rule="evenodd" d="${inner} ${lane}"/></clipPath><clipPath id="${uid}t"><path clip-rule="evenodd" d="M0 0 H500 V470 H0 Z ${inner}"/></clipPath></defs>`;
    const zone = (d, key, clip, title, evenodd = true) => {
      const { m, a, pct, diff } = info(key);
      const fill = !a ? NONE : diff == null ? AVG : diff >= 3.5 ? HOT : diff <= -3.5 ? COLD : AVG;
      const el = svgEl("path", { d, fill, "fill-rule": evenodd ? "evenodd" : "nonzero", stroke: "#fff", "stroke-width": 3, "stroke-linejoin": "round", ...(clip ? { "clip-path": `url(#${uid}${clip})` } : {}) });
      setTip(el, title, [a ? `${m} of ${a} · ${pct.toFixed(1)}%` : "No shots", diff == null ? "" : `${diff >= 0 ? "+" : "−"}${Math.abs(diff).toFixed(1)} vs ${vs}`], !a || diff == null ? "" : diff >= 3.5 ? "make" : diff <= -3.5 ? "miss" : "");
      return el;
    };
    const S = [-1, 1], sd = (s) => (s < 0 ? "L" : "R"), out = [];
    out.push(zone(wedge(-0.4, 0.4), "top3", "t", "Top of the key three"));
    for (const s of S) out.push(zone(wedge(s * 0.4, s * 1.18), `wing3_${sd(s)}`, "t", "Wing three"));
    out.push(zone("M0 0 H30 V142.1 L0 154.5 Z", "corner3_L", null, "Left corner three"), zone("M500 0 H470 V142.1 L500 154.5 Z", "corner3_R", null, "Right corner three"));
    out.push(zone(wedge(-0.62, 0.62), "elbow", "m", "Elbow / free-throw line"));
    for (const s of S) out.push(zone(wedge(s * 0.62, s * 1.25), `mid_wing_${sd(s)}`, "m", "Mid-range wing"), zone(wedge(s * 1.25, s * 3.1), `baseline_${sd(s)}`, "m", "Baseline jumper"));
    out.push(zone(`${lane} ${ra}`, "paint", null, "Paint"), zone(ra, "ra", null, "Restricted area", false));
    const frame = svgEl("rect", { x: 0, y: 0, width: 500, height: 470, fill: "none", stroke: "#fff", "stroke-width": 4 });
    const ft = svgEl("path", { d: "M190 190 A60 60 0 0 0 310 190", fill: "none", stroke: "#fff", "stroke-width": 2, "stroke-opacity": ".5", "stroke-dasharray": "5 6" });
    // readout: the FG% in a small tabular face, then a tiny ▲ / ▼ with how far he is above or below the average (the league's, or his position group's if that is picked)
    const label = (x, y, key, size, withDiff = true, rotate = false) => {
      const { a, pct, diff } = info(key), g = svgEl("g", { "text-anchor": "middle", class: "zl-g" });
      if (rotate) {   // a thin corner strip: the whole readout on one line, turned to run along it
        const t = svgEl("text", { x, y, "font-size": size, "dominant-baseline": "central", class: "zl-pct", transform: `rotate(-90 ${x} ${y})` });
        t.textContent = a ? `${pct.toFixed(0)}%${diff != null ? `  ${diff >= 0 ? "▲ +" : "▼ −"}${Math.abs(diff).toFixed(1)}%` : ""}` : "–"; g.append(t); return g;
      }
      const t = svgEl("text", { x, y: withDiff && diff != null ? y - size * 0.32 : y, "font-size": size, "dominant-baseline": "central", class: "zl-pct" });
      t.textContent = a ? `${pct.toFixed(0)}%` : "–"; g.append(t);
      if (withDiff && diff != null && a) {
        const d = svgEl("text", { x, y: y + size * 0.62, "font-size": Math.max(8.5, size * 0.58), "dominant-baseline": "central", class: "zl-delta" });
        d.textContent = `${diff >= 0 ? "▲ +" : "▼ −"}${Math.abs(diff).toFixed(1)}%`; g.append(d);
      }
      return g;
    };
    const labels = [label(250, 66, "ra", 14), label(250, 138, "paint", 15), label(250, 238, "elbow", 16), label(250, 325, "top3", 17)];
    // mid wing sits at the middle of its wedge (~0.97 rad, r 175) and the baseline readout up in the corner pocket, both well clear of the zone lines
    for (const s of S) labels.push(label(250 + s * 144, 152, `mid_wing_${sd(s)}`, 16), label(250 + s * 150, 42, `baseline_${sd(s)}`, 15), label(250 + s * 190, 238, `wing3_${sd(s)}`, 16), label(250 + s * 235, 72, `corner3_${sd(s)}`, 10, true, true));
    const arc = svgEl("path", { d: "M30 0 V142.1 A237.5 237.5 0 0 0 470 142.1 V0", fill: "none", stroke: "#fff", "stroke-width": 3, "stroke-linejoin": "round" });   // the three-point line, the same white and weight as every other line
    zsvg.append(...out, ft, arc, frame, ...labels);
  };
  const paint = () => {
    dots.replaceChildren(); heat.replaceChildren(); zoneG.replaceChildren();
    legend.style.display = state.view === "zones" ? "flex" : "none";
    svg.style.display = state.view === "zones" ? "none" : ""; zsvg.style.display = state.view === "zones" ? "" : "none";
    if (state.view === "heat") { heat.append(heatImage(events, side0)); return; }
    if (state.view === "zones") { zsvg.replaceChildren(); paintZones(); return; }
    // every shot gets its own small mark (a 500-shot midrange is 500 marks): a ring for a make, an X for a miss; misses go down first so makes sit on top.
    // The glow is one soft filter per group, not one per mark.
    const missG = svgEl("g", { class: "g-miss" }), makeG = svgEl("g", { class: "g-make" });
    for (const ev of events) {
      if (ev.made) continue;
      const [x, y] = shotSpot(ev, 0, true);
      missG.append(svgEl("path", { d: `M${(x - 2.8).toFixed(1)} ${(y - 2.8).toFixed(1)} l5.6 5.6 m0 -5.6 l-5.6 5.6`, class: "sd-miss" }));
    }
    for (const ev of events) {
      if (!ev.made) continue;
      const [x, y] = shotSpot(ev, 0, true);
      makeG.append(svgEl("circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: 3.3, class: "sd-make" }));
    }
    dots.append(missG, makeG);
  };
  const made = events.filter((e) => e.made).length;
  const tabs = h("div", { class: "seg small pc-tabs" }, [["shots", "Shots"], ["heat", "Heat map"], ["zones", `Zones vs ${vs}`]].map(([k, l]) => h("button", { class: state.view === k ? "on" : "", onclick: (e) => {
    state.view = k; tabs.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === e.currentTarget)); paint();
  } }, l)));
  const legend = h("div", { class: "pc-zlegend zl3", style: { display: "none" } }, h("span", {}, h("b", { style: { background: COLD } }), "cold"), h("span", {}, h("b", { style: { background: AVG } }), `about ${vs === "league" ? "league" : "position"} average`), h("span", {}, h("b", { style: { background: HOT } }), "hot"));
  paint();
  return h("div", { class: "pc-map-wrap" }, tabs, svg, zsvg, legend,
    h("div", { class: "pc-map-foot" }, h("span", {}, h("b", {}, `${made}/${total}`), " FG", h("span", { class: "muted" }, ` · ${total ? (100 * made / total).toFixed(1) : "–"}%`)), h("span", { class: "lg make" }, "● make"), h("span", { class: "lg miss" }, "✕ miss")),
    h("div", { class: "muted", style: { fontSize: "12px", textAlign: "center", marginTop: "4px" } }, "Built from the zone totals: each shot sits somewhere inside its zone"));
}
// the panels plus a "compare to" switch: everyone, or only guards / forwards / centers (every radar re-ranks him against that group)
function insightsBox(first, color, fetchGroup) {
  const box = h("div", {}); let grp = first.group || "all";
  const mine = first.position;   // "guards" | "forwards" | "centers" ("" when his position is unknown)
  const paint = (det) => {
    const options = [["all", "Everyone"], ...(mine ? [[mine, "Relative to position"]] : [])];   // only his own position group is offered: a guard vs all guards (PG and SG), a forward vs all forwards (SF and PF)
    const seg = h("div", { class: "seg small" }, options.map(([k, l]) => h("button", { class: grp === k ? "on" : "", onclick: async () => {
      grp = k; box.style.opacity = ".55";
      try { paint(await fetchGroup(k)); } catch { /* keep the current graphs */ } finally { box.style.opacity = ""; }
    } }, l)));
    box.replaceChildren(h("div", { class: "ins-float" }, h("span", { class: "muted" }, "Compare to"), seg), ...playerInsights(det, color).filter(Boolean));
  };
  paint(first);
  return box;
}
function playerInsights(d, color) {
  const cmpLbl = !d.group || d.group === "all" ? "the league" : `other ${d.group}`;
  const distBox = h("div", {});   // filled by the shot chart: his shots by distance, measured from where each dot sits
  const zoneRow = h("div", {}, h("div", { class: "zone-row" }, [["Rim", d.shots.rim, "rim"], ["Mid", d.shots.mid, "mid"], ["3PT", d.shots.three, "three"], ["Post", d.shots.post, "post"]].map(([l, v, k]) => zoneCard(l, v, k))), distBox);
  const hasZones = Object.values(d.shots).some((z) => z[1] > 0);
  return [
    h("div", { class: "pc-panel", style: { marginTop: "14px" } }, h("h4", {}, `Compared to ${cmpLbl}`),
      h("div", { class: "muted", style: { fontSize: "12.5px", margin: "-2px 0 6px" } }, `Per game, against the ${d.pool} ${d.group && d.group !== "all" ? d.group : "players"} with at least ${d.min_gp} game${d.min_gp === 1 ? "" : "s"}. The higher the percentile, the better he compares.`),
      percentileRadar(d.ranks, color)),
    // the advanced stats, one radar per theme (impact / scoring & efficiency / defense, rebounding & playmaking)
    ...(d.adv_groups || []).filter((g) => g.ranks.some((r) => r.pct != null)).map((g) => h("div", { class: "pc-panel", style: { marginTop: "12px" } }, h("h4", {}, `${g.title} · compared to ${cmpLbl}`),
      h("div", { class: "muted", style: { fontSize: "12.5px", margin: "-2px 0 6px" } }, g.desc), percentileRadar(g.ranks, color))),
    hasZones ? h("div", { class: "pc-viz", style: { marginTop: "12px" } }, h("div", { class: "pc-panel" }, h("h4", {}, "Shot diet"), pcDonut(d.shots)), h("div", { class: "pc-panel" }, h("h4", {}, "By zone"), zoneRow)) : null,
    hasZones && d.zone_ranks?.length ? h("div", { class: "pc-panel", style: { marginTop: "12px" } }, h("h4", {}, `Shot zones · compared to ${cmpLbl}`),
      h("div", { class: "muted", style: { fontSize: "12.5px", margin: "-2px 0 6px" } }, "For the rim, midrange, three and post: how well he shoots it (FG%) and how often he shoots it (shots a game), ranked against the other players. A zone he barely uses shows 0 for FG%."),
      percentileRadar(d.zone_ranks, color)) : null,
    hasZones ? h("div", { class: "pc-panel", style: { marginTop: "12px" } }, h("h4", {}, `Shot chart · ${d.source}`), seasonShotChart(d.name, d.shots, d.zone_avg, !d.group || d.group === "all" ? "league" : d.group, { three: d.three_split, mid: d.mid_split, dist: d.dist_split, fine: d.fine, fineAvg: d.fine_avg, distBox })) : null,
  ];
}

// ---- ratings editor: the player's ratings straight from his team file; Save writes them back into that file
const RE = { team: null, name: null, roster: [], picker: null, all: false };
function loadRatingsView() {
  if (!RE.picker) {
    RE.picker = makePicker($("#reTeamPick"), (t) => { if (t.extra) { RE.all = t.extra; } else { RE.all = false; RE.team = t.name; } RE.name = null; loadReRoster(); },
      [{ key: "all", label: "All teams", sub: "NBA" }, { key: "all+oly", label: "All teams + Olympics", sub: "every player" }]);
    $("#reSearch").addEventListener("input", renderReRoster);
  }
  if (!RE.team && S.meta?.teams?.length) {
    const t = S.meta.teams.find((x) => x.name === S.teamA) || S.meta.teams[0];
    RE.picker.set(t); RE.team = t.name; loadReRoster();
  }
}
async function loadReRoster() {
  $("#reSearch").placeholder = RE.all ? "Search every player…" : "Filter players…";
  $("#reRoster").replaceChildren(h("div", { class: "empty" }, RE.all ? "Loading every team…" : "Loading…"));
  const d = await api.get(RE.all ? "/api/roster/all" : `/api/roster?team=${encodeURIComponent(RE.team)}`);
  const isOlympic = (p) => p.olympic || /olympic|dream team|redeem team/i.test(p.team || "");
  RE.roster = (d.players || []).filter((p) => RE.all !== "all" || !isOlympic(p)).map((p) => ({ ...p, team: p.team || RE.team }));
  renderReRoster();
  if (!RE.name && RE.roster.length) openRatingsEditor(RE.roster[0].team, RE.roster[0].name);
}
const RE_MAX_ROWS = 250;   // the All teams list is long; show the top rows and let the search narrow it
function renderReRoster() {
  const q = ($("#reSearch").value || "").trim().toLowerCase();
  const hits = RE.roster.filter((p) => !q || p.name.toLowerCase().includes(q) || (RE.all && (p.team || "").toLowerCase().includes(q)));
  const rows = hits.slice(0, RE_MAX_ROWS).map((p) =>
    h("button", { class: `re-player ${p.name === RE.name && p.team === RE.team ? "on" : ""}`, onclick: () => openRatingsEditor(p.team, p.name) },
      faceEl(p.name),
      h("span", { class: "re-pname" }, p.name, RE.all ? h("span", { class: "re-pteam muted" }, `${p.teamYear || ""} ${p.teamShort || p.team}`.trim()) : null),
      h("span", { class: "muted" }, p.pos || ""), h("b", { class: "re-povr" }, p.ovr != null ? Math.round(p.ovr) : "–")));
  if (hits.length > RE_MAX_ROWS) rows.push(h("div", { class: "empty" }, `Showing the top ${RE_MAX_ROWS} of ${hits.length}. Search to find anyone else.`));
  if (!hits.length) rows.push(h("div", { class: "empty" }, "No player matches."));
  $("#reRoster").replaceChildren(...rows);
}
async function openRatingsEditor(team, name) {
  RE.team = team; RE.name = name; renderReRoster();
  const body = $("#reBody");
  body.replaceChildren(h("div", { class: "empty" }, "Loading…"));
  let d;
  try { d = await api.get(`/api/ratings/player?team=${encodeURIComponent(team)}&name=${encodeURIComponent(name)}`); } catch { d = { error: "Could not load his ratings." }; }
  if (d.error) { body.replaceChildren(h("div", { class: "empty" }, d.error)); return; }
  const orig = { ...d.values }, cur = { ...d.values };
  const id = identOf(team);
  const ovr = h("div", { class: "re-ovr" }, d.overall), delta = h("div", { class: "re-delta muted" }, "");
  const status = h("div", { class: "re-status muted" }, `Saves to ${d.file} (${d.function})`);
  let base = d.overall, timer = null;
  const archEl = h("div", { class: "re-arch", title: "Worked out from his ratings; it changes as the ratings do" }, d.archetype || "");
  const earnedEl = h("div", { class: "re-badges", title: "Every badge he plays with at these ratings; they change as the ratings do" }, badgeChips(d.earned || []));
  const changes = () => Object.fromEntries(Object.keys(cur).filter((k) => JSON.stringify(cur[k]) !== JSON.stringify(orig[k])).map((k) => [k, cur[k]]));
  const refreshCount = () => { const n = Object.keys(changes()).length; saveBtn.disabled = !n; saveBtn.textContent = n ? `Save ${n} change${n === 1 ? "" : "s"}` : "Save"; };
  const preview = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const r = await api.post("/api/ratings/preview", { team, name, changes: changes() });
        if (r.error) { status.textContent = r.error; return; }
        ovr.textContent = r.overall; if (r.archetype) archEl.textContent = r.archetype; if (r.earned) earnedEl.replaceChildren(badgeChips(r.earned));
        const dv = r.overall - base; delta.textContent = dv ? `${dv > 0 ? "+" : ""}${dv} from ${base}` : "";
        delta.className = `re-delta ${dv > 0 ? "up" : dv < 0 ? "down" : "muted"}`;
      } catch (err) { status.textContent = err.message; }
    }, 220);
  };
  const committed = d.original || null;
  const fallbacks = new Set(d.fallbacks || []);
  const field = (f) => {
    const v = cur[f.key];
    let row, apply = null;
    const differsFromCommitted = () => committed && f.key in committed && JSON.stringify(cur[f.key]) !== JSON.stringify(committed[f.key]);
    const unsaved = () => JSON.stringify(cur[f.key]) !== JSON.stringify(orig[f.key]);
    const target = () => (unsaved() ? orig[f.key] : committed?.[f.key]);   // first click undoes the unsaved change; on a saved edit it goes back to the original
    const revert = h("button", { class: "re-revert", type: "button", title: "", onclick: () => { if (apply) apply(target()); } }, "↺");
    const mark = (r) => {
      r.classList.toggle("changed", JSON.stringify(cur[f.key]) !== JSON.stringify(orig[f.key]));
      const off = unsaved() || differsFromCommitted();
      revert.classList.toggle("show", !!off);
      if (off) { const c = target(); revert.title = `${unsaved() ? "Undo this change" : "Back to the original"}: ${typeof c === "number" && c <= 1 && f.kind === "unit" ? Math.round(c * 100) : Array.isArray(c) ? c.join(", ") || "none" : c}`; }
    };
    const set = (val) => { cur[f.key] = val; mark(row); refreshCount(); preview(); };
    if (f.kind === "unit") {
      // shown and edited as 0-100; the file keeps 0-1 (a value you do not touch is never rewritten)
      const shown = (x) => (x == null ? "–" : Math.round(x * 100));
      const num = h("input", { type: "number", min: 0, max: 100, step: 1, value: v == null ? "" : shown(v), placeholder: "–", class: "re-num", title: v == null ? "Not set in the file: the engine works it out" : "Click to type a value" });
      const rng = h("input", { type: "range", min: 0, max: 100, step: 1, value: v == null ? 0 : shown(v) });
      const neutral = /tendency/.test(f.key) || ["usage", "foul_rate"].includes(f.key);   // how often he does something is not good or bad: one calm colour
      const colourOf = (x) => (neutral ? "#60a5fa" : ratingColor(x));
      const tint = (x) => { num.style.color = x == null ? "" : colourOf(x); rng.style.setProperty("--fill", `${x ?? 0}%`); rng.style.setProperty("--tint", x == null ? "#64748b" : colourOf(x)); };
      tint(v == null ? null : shown(v));
      rng.addEventListener("input", () => { num.value = rng.value; tint(Number(rng.value)); set(Number(rng.value) / 100); });
      num.addEventListener("change", () => { const x = Math.max(0, Math.min(100, Math.round(Number(num.value) || 0))); num.value = x; rng.value = x; tint(x); set(x / 100); });
      apply = (val) => { const x = val == null ? 0 : Math.round(val * 100); num.value = val == null ? "" : x; rng.value = x; tint(val == null ? null : x); set(val); };
      row = h("div", { class: "re-row" }, h("span", { class: `re-lbl ${fallbacks.has(f.key) ? "re-fb" : ""}`, title: fallbacks.has(f.key) ? "Not set in his team entry: this is the engine's fallback value he plays with" : "" }, f.label), rng, num);
    } else if (f.kind === "int") {
      const num = h("input", { type: "number", min: 60, max: 96, step: 1, value: v ?? "", class: "re-num" });
      const ft = h("span", { class: "muted re-ft" }, v ? `${Math.floor(v / 12)}'${v % 12}"` : "");
      num.addEventListener("change", () => { const x = Math.round(Number(num.value)); ft.textContent = `${Math.floor(x / 12)}'${x % 12}"`; set(x); });
      apply = (val) => { num.value = val; ft.textContent = `${Math.floor(val / 12)}'${val % 12}"`; set(val); };
      row = h("div", { class: "re-row" }, h("span", { class: "re-lbl" }, f.label), ft, num);
    } else if (f.kind === "pos") {
      // one pill per position; the lit one is his position
      const POS = ["PG", "SG", "SF", "PF", "C"];
      const pills = POS.map((p) => h("button", { type: "button", class: `re-pill ${p === v ? "on" : ""}`, onclick: () => apply(p) }, p));
      apply = (val) => { pills.forEach((b) => b.classList.toggle("on", b.textContent === val)); set(val); RE.syncOther?.(val); };
      row = h("div", { class: "re-row" }, h("span", { class: "re-lbl" }, f.label), h("div", { class: "re-pills re-wide" }, pills));
    } else if (f.kind === "positions") {
      // the other positions he can play: toggle any number; his own position is greyed out
      const POS = ["PG", "SG", "SF", "PF", "C"];
      const have = new Set(v || []);
      const pills = POS.map((p) => h("button", { type: "button", class: `re-pill multi ${have.has(p) ? "on" : ""}`, onclick: () => { have.has(p) ? have.delete(p) : have.add(p); paint(); set(POS.filter((x) => have.has(x))); } }, p));
      const paint = () => pills.forEach((b) => { const p = b.textContent; b.classList.toggle("on", have.has(p)); b.disabled = p === cur.position; b.title = b.disabled ? "His main position" : ""; });
      RE.syncOther = () => paint();
      paint();
      apply = (val) => { have.clear(); (val || []).forEach((p) => have.add(p)); paint(); set(POS.filter((x) => have.has(x))); };
      row = h("div", { class: "re-row" }, h("span", { class: "re-lbl" }, f.label), h("div", { class: "re-pills re-wide" }, pills));
    } else if (f.kind === "bool") {
      // an on/off switch
      const cb = h("input", { type: "checkbox", checked: !!v, onchange: (e) => set(e.target.checked) });
      apply = (val) => { cb.checked = !!val; set(!!val); };
      row = h("div", { class: "re-row" }, h("span", { class: "re-lbl" }, f.label), h("label", { class: "re-switch re-wide" }, cb, h("span", { class: "re-knob" }), h("span", { class: "re-sw-txt muted" }, "")));
    } else {
      const txt = h("input", { type: "text", value: v ?? "", class: "re-text", onchange: (e) => set(e.target.value) });
      apply = (val) => { txt.value = val ?? ""; set(val); };
      row = h("div", { class: "re-row" }, h("span", { class: "re-lbl" }, f.label), txt);
    }
    row.append(revert); mark(row);
    return row;
  };
  const saveBtn = h("button", { class: "btn primary", disabled: true, onclick: async () => {
    saveBtn.disabled = true; status.textContent = "Saving…";
    try {
      const r = await api.post("/api/ratings/save", { team, name, changes: changes() });
      if (r.error) { status.textContent = r.error; refreshCount(); return; }
      Object.assign(orig, r.values); Object.assign(cur, r.values); base = r.overall; ovr.textContent = r.overall; delta.textContent = ""; if (r.archetype) archEl.textContent = r.archetype; if (r.earned) earnedEl.replaceChildren(badgeChips(r.earned));
      body.querySelectorAll(".re-row.changed").forEach((x) => x.classList.remove("changed"));
      status.textContent = r.message; toast(r.message, "ok"); refreshCount();
      const row = RE.roster.find((p) => p.name === name && p.team === team); if (row) { row.ovr = r.overall; renderReRoster(); }
    } catch (err) { status.textContent = err.message; refreshCount(); }
  } }, "Save");
  const resetBtn = h("button", { class: "btn", onclick: () => openRatingsEditor(team, name) }, "Undo changes");
  const originalBtn = h("button", { class: "btn", disabled: !d.original, title: d.original ? "Put this player back to how he was before the ratings editor changed him" : "He has not been changed in the ratings editor (edits made in the team file by hand are never reset)", onclick: async () => {
    if (!confirm(`Reset ${name} to how he was before the ratings editor changed him? Only this player changes, and hand edits to the file are kept.`)) return;
    try {
      const r = await api.post("/api/ratings/reset", { team, name });
      toast(r.message, "ok");
      const row = RE.roster.find((p) => p.name === name && p.team === team); if (row && r.overall != null) row.ovr = r.overall;
      openRatingsEditor(team, name);
    } catch (err) { status.textContent = err.message; }
  } }, "Reset player");
  const backBtn = h("button", { class: "btn", onclick: () => openStatsPlayer(team, name, "auto") }, "Stats");
  const face = h("div", { class: "pcard-face", style: { "--c": id.color || "#64748b" } }, name.split(" ").map((w) => w[0]).slice(0, 2).join(""));
  withImage(face, `/media/headshot?name=${encodeURIComponent(name)}`);
  body.replaceChildren(
    h("div", { class: "pcard-head", style: { "--c": id.color || "#64748b" } }, face,
      h("div", {}, h("div", { class: "pcard-name" }, name), h("div", { class: "pcard-sub" }, `${id.year ? id.year + " " : ""}${id.short || team} · ratings editor`), archEl, earnedEl),
      h("div", { class: "re-ovr-box" }, h("div", { class: "muted", style: { fontSize: "11px", letterSpacing: ".1em" } }, "OVERALL"), ovr, delta)),
    h("div", { class: "re-groups" }, d.groups.map((g) => h("div", { class: "pc-panel re-group" }, h("h4", {}, g.title), g.fields.map(field)))),
    h("div", { class: "re-actions" }, backBtn, resetBtn, originalBtn, h("div", { style: { flex: "1" } }), status, saveBtn));
  refreshCount();
}
// the player pop-up's defense panel: the shots he defended (his man, or the help he gave), FG% allowed by zone against the league,
// forced turnovers, and the players he guarded most
function defenseBox(d) {
  const df = d.defense;
  if (!df || !df.att) return null;
  const tile = (k, v, sub) => h("div", { class: "tile" }, h("div", { class: "k" }, k), h("div", { class: "v" }, v), sub ? h("div", { class: "muted", style: { fontSize: "11px", marginTop: "2px" } }, sub) : null);
  const vsLg = (p, lg) => (p == null || lg == null ? "" : `${p <= lg ? "" : "+"}${(p - lg).toFixed(1)} vs league ${lg}%`);
  const cls = (p, lg) => (p == null || lg == null ? "" : p <= lg - 1 ? "pm-pos" : p >= lg + 1 ? "pm-neg" : "");
  const pg = d.per_game || {};
  return h("div", { class: "pc-panel", style: { marginTop: "12px" } },
    h("h4", {}, "Defense"),
    h("div", { class: "muted", style: { fontSize: "12.5px", margin: "-2px 0 8px" } }, "Shots he defended: the man he guarded, or as the help defender who contested. Lower FG% allowed is better."),
    h("div", { class: "stat-tiles" },
      tile("DEFENDED", `${df.made}/${df.att}`, `${df.per_game} shots a game`),
      tile("FG% ALLOWED", df.pct != null ? `${df.pct}%` : "–", vsLg(df.pct, df.league)),
      tile("RANK", df.rank ? `${df.rank} of ${df.of}` : "–", "FG% allowed, 1 = best"),
      tile("PTS ALLOWED", df.pts_allowed, "a game, on shots he defended"),
      tile("FORCED TO", df.forced_tov, `${df.forced_tov_pg} a game`),
      tile("STL", Number(pg.stl || 0).toFixed(1), "a game"), tile("BLK", Number(pg.blk || 0).toFixed(1), "a game")),
    h("div", { class: "table-wrap", style: { marginTop: "10px" } }, h("table", { class: "stats" },
      h("thead", {}, h("tr", {}, ["Zone", "Defended", "A game", "FG% allowed", "League"].map((c, i) => h("th", { class: i === 0 ? "l" : "" }, c)))),
      h("tbody", {}, df.zones.filter((z) => z.att).map((z) => h("tr", {},
        h("td", { class: "l" }, z.zone), h("td", {}, `${z.made}/${z.att}`), h("td", {}, z.per_game),
        h("td", { class: cls(z.pct, z.league) }, z.pct != null ? `${z.pct}%` : "–"), h("td", { class: "muted" }, z.league != null ? `${z.league}%` : "–")))))),
    df.matchups.length ? h("div", { style: { marginTop: "10px" } }, h("div", { class: "muted", style: { fontSize: "12px", margin: "0 0 4px" } }, "Players he guarded most"),
      h("div", { class: "table-wrap" }, h("table", { class: "stats" },
        h("thead", {}, h("tr", {}, ["Player", "Shots", "FG%", "Points", "Forced TO"].map((c, i) => h("th", { class: i === 0 ? "l" : "" }, c)))),
        h("tbody", {}, df.matchups.map((m) => h("tr", {},
          h("td", { class: "l" }, h("div", { class: "pcell" }, faceEl(m.name), m.name)), h("td", {}, `${m.made}/${m.att}`),
          h("td", { class: cls(m.pct, df.league) }, `${m.pct}%`), h("td", {}, m.pts), h("td", {}, m.tov))))))) : null);
}
// the player's season form: a chip (hot / warm / steady / cool / cold / slumping) and what it does to him
function ppFormLine(f) {
  if (!f || !f.label) return null;
  const pct = (v) => `${v > 0 ? "+" : ""}${(100 * v).toFixed(1)}%`;
  const eff = (v) => `${Math.abs(100 * v).toFixed(1)}% ${v >= 0 ? "better" : "worse"} than expected`;
  const vsNorm = (v) => `${Math.abs(100 * v).toFixed(1)}% ${v >= 0 ? "above" : "below"} his norm`;
  const bits = [`recent games: ${vsNorm(f.pct || 0)}`, `last month: ${vsNorm(f.month_pct || 0)}`, `season: shots falling ${eff(f.season_pct || 0)} (${f.games} games)`];
  if (f.rating) bits.push(`rating ${pct(f.rating)}`);
  if (f.slump) bits.push(`slumping ${f.slump_games} game${f.slump_games === 1 ? "" : "s"}`);
  if (f.replaced_by) bits.push(`lost his start to ${f.replaced_by}`);
  if (f.starting_for) bits.push(`starting in place of ${f.starting_for}`);
  return h("div", { class: "pcard-sub", style: { marginTop: "4px" } }, "Form", h("span", { class: `form-chip ${f.label}` }, f.label), h("span", { class: "muted", style: { marginLeft: "8px" } }, bits.join(" · ")));
}
async function openStatsPlayer(team, name, source, startTab = "stats") {
  window.__ppAt = performance.now();
  document.querySelector(".pp-back")?.remove();
  const close = () => { back.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const body = h("div", { class: "pp-body" }, h("div", { class: "empty" }, "Loading…"));
  const back = h("div", { class: "pp-back", onclick: (e) => { if (e.target === back) close(); } }, h("div", { class: "pp-card", role: "dialog" }, h("button", { class: "pp-x", onclick: close, title: "Close" }, "✕"), body));
  document.body.append(back); document.addEventListener("keydown", onKey);
  let d;
  try { d = await api.get(`/api/stats/player?source=${encodeURIComponent(source || "Live")}&team=${encodeURIComponent(team)}&name=${encodeURIComponent(name)}`); } catch { d = { error: "Could not load that player." }; }
  if (d.error) { body.replaceChildren(h("div", { class: "empty" }, d.error)); return; }
  team = d.team || team;
  const id = identOf(team), color = chartColor(id);
  let mode = "pg";
  // Season / Playoffs / Series / Live: every set of stats this player has
  const srcSeg = (d.sources || []).length > 1 ? h("div", { class: "seg small", style: { marginTop: "8px" } }, d.sources.map((s2) => h("button", { class: s2 === d.source ? "on" : "", onclick: () => openStatsPlayer(team, name, s2, startTab) }, s2))) : null;
  const tiles = h("div", {});
  const pct1v = (m, a) => (a ? (100 * m / a).toFixed(1) : "–");
  const paint = () => {
    const src = mode === "pg" ? d.per_game : d.totals, t = d.totals;
    const tile = (k, v) => h("div", { class: "tile" }, h("div", { class: "k" }, k), h("div", { class: `v${String(v).length > 6 ? " frac" : ""}` }, v));
    const f = (v) => (mode === "pg" ? Number(v).toFixed(1) : String(v));
    const pm = src.plus_minus, tsd = 2 * (t.fga + 0.44 * t.fta);
    tiles.replaceChildren(
      h("div", { class: "stat-tiles" }, tile("MIN", f(src.minutes)), tile("PTS", f(src.pts)), tile("REB", f(src.reb)), tile("AST", f(src.ast)), tile("STL", f(src.stl)), tile("BLK", f(src.blk)), tile("TO", f(src.tov)), tile("PF", f(src.pf)), tile("+/-", `${pm > 0 ? "+" : ""}${mode === "pg" ? Number(pm).toFixed(1) : pm}`),
        tile("OREB", f(src.oreb)), tile("DREB", f(src.dreb)),
        tile("FG", `${src.fgm}/${src.fga}`), tile("3PT", `${src.tpm}/${src.tpa}`), tile("FT", `${src.ftm}/${src.fta}`),
        tile("FG%", pct1v(t.fgm, t.fga)), tile("3P%", pct1v(t.tpm, t.tpa)), tile("FT%", pct1v(t.ftm, t.fta)), tile("TS%", tsd ? (100 * t.pts / tsd).toFixed(1) : "–")));
  };
  const face = h("div", { class: "pcard-face", style: { "--c": color } }, name.split(" ").map((w) => w[0]).slice(0, 2).join(""));
  withImage(face, `/media/headshot?name=${encodeURIComponent(name)}`);
  const seg = h("div", { class: "seg small" }, [["pg", "Per game"], ["tot", "Totals"]].map(([k, l]) => h("button", { class: mode === k ? "on" : "", onclick: (e) => { mode = k; $$(".pp-body .seg button").forEach((b) => b.classList.toggle("on", b === e.currentTarget)); paint(); } }, l)));
  paint();
  const statsView = h("div", {}, tiles,
    insightsBox(d, color, (g) => api.get(`/api/stats/player?source=${encodeURIComponent(source || "Live")}&team=${encodeURIComponent(team)}&name=${encodeURIComponent(name)}&group=${g}`)));
  const gamesView = h("div", { class: "pp-games" }), highsView = h("div", { class: "pp-games" }), playsView = ppPlayTypes(d);
  const offenseView = h("div", { class: "pp-games" }), defenseView = h("div", { class: "pp-games" });
  const splitsView = h("div", { class: "pp-games" }), compareView = h("div", { class: "pp-games" });
  const tabs = h("div", { class: "seg pp-tabs" }, [["stats", "Stats"], ["offense", "Offense"], ["defense", "Defense"], ["splits", "Splits"], ["plays", "Play types"], ["highs", "Highs"], ["games", "Game log"], ["compare", "Compare"]].map(([v, l]) => h("button", { "data-v": v, onclick: () => show(v) }, l)));
  const show = (v, openItem = null, filter = null) => {
    statsView.hidden = v !== "stats"; gamesView.hidden = v !== "games"; highsView.hidden = v !== "highs"; playsView.hidden = v !== "plays"; seg.hidden = v !== "stats";
    offenseView.hidden = v !== "offense"; defenseView.hidden = v !== "defense"; splitsView.hidden = v !== "splits"; compareView.hidden = v !== "compare";
    if (v === "splits" && !splitsView.childElementCount) ppSplits(splitsView, d, d.source || source, (f) => show("games", null, f));
    if (v === "compare" && !compareView.childElementCount) ppCompare(compareView, d, d.source || source);
    if ((v === "offense" && !offenseView.childElementCount) || (v === "defense" && !defenseView.childElementCount)) ppLinks(offenseView, defenseView, d, d.source || source);
    tabs.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
    if (v === "games" && (openItem || filter || !gamesView.childElementCount || gamesView.dataset.filtered)) ppGameLog(gamesView, team, d.name, openItem, filter);
    if (v === "highs" && !highsView.childElementCount) ppHighs(highsView, team, d.name, (it) => show("games", it));
  };
  body.replaceChildren(
    h("div", { class: "pcard-head", style: { "--c": color } }, face, h("div", {}, h("div", { class: "pcard-name" }, d.name), h("div", { class: "pcard-sub" }, `${id.year ? id.year + " " : ""}${id.short || team} · ${d.games} game${d.games === 1 ? "" : "s"} · ${d.source}`), ppFormLine(d.form), srcSeg), h("div", { style: { marginLeft: "auto" } }, seg)),
    tabs, statsView, offenseView, defenseView, splitsView, playsView, highsView, gamesView, compareView);
  show(startTab === "playtypes" ? "plays" : "stats");
}
// The player pop-up's Offense and Defense tabs: who he set up and who set him up, who guarded him and whom he guarded -- each overall and by
// region (paint, post, mid, three) -- plus a name search that shows one teammate's or opponent's whole split with him
const PP_REGIONS = [["all", "All"], ["paint", "Paint"], ["post", "Post"], ["mid", "Mid"], ["three", "3PT"]];
async function ppLinks(offView, defView, d, source) {
  [offView, defView].forEach((v) => v.replaceChildren(h("div", { class: "empty" }, "Loading…")));
  let L;
  try { L = await api.get(`/api/stats/player_links?source=${encodeURIComponent(source || "Live")}&team=${encodeURIComponent(d.team)}&name=${encodeURIComponent(d.name)}`); } catch { L = { error: "Could not load." }; }
  if (L.error) { [offView, defView].forEach((v) => v.replaceChildren(h("div", { class: "empty" }, L.error))); return; }
  const sub = (t) => h("h4", { class: "pp-sub", style: { marginTop: "16px" } }, t);
  const note = (t) => h("div", { class: "muted", style: { fontSize: "12px", margin: "-2px 0 6px" } }, t);
  const pct = (m, a) => (a ? `${(100 * m / a).toFixed(1)}%` : "–");
  const person = (nm) => h("div", { class: "pcell" }, faceEl(nm), nm);
  // a top list with region chips: rows(region) -> [[name, ...cells]]
  const regionList = (title, blurb, heads, rows) => {
    let reg = "all";
    const body = h("div", {});
    const paint = () => {
      const r = rows(reg).slice(0, 10);
      body.replaceChildren(r.length ? h("div", { class: "table-wrap" }, h("table", { class: "stats" }, h("thead", {}, h("tr", {}, heads.map((c, i) => h("th", { class: i === 0 ? "l" : "" }, c)))),
        h("tbody", {}, r.map(([nm, ...cells]) => h("tr", {}, h("td", { class: "l" }, person(nm)), ...cells.map((c) => h("td", {}, c))))))) : h("div", { class: "muted" }, "None in this region."));
    };
    const chips = h("div", { class: "seg small", style: { margin: "4px 0 6px" } }, PP_REGIONS.map(([k, l]) => h("button", { class: k === reg ? "on" : "", onclick: (e) => { reg = k; chips.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === e.currentTarget)); paint(); } }, l)));
    paint();
    return h("div", {}, sub(title), blurb ? note(blurb) : null, chips, body);
  };
  const count = (map, reg) => Object.entries(map).map(([nm, v]) => [nm, v[reg] || 0]).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]);
  const shotsIn = (map, reg) => Object.entries(map).map(([nm, v]) => [nm, v[reg] || [0, 0]]).filter(([, x]) => x[1] > 0).sort((a, b) => b[1][1] - a[1][1]);
  const regNote = L.regions_tracked ? "" : "Splits by region are recorded for games played from now on; the All column also covers earlier games.";
  // search: a teammate shows the passing between them by region, an opponent shows the defense between them by region
  const searchBox = (mode) => {
    const names = mode === "off" ? [...new Set([...L.mates, ...Object.keys(L.guarded_by)])] : Object.keys(L.guarded);
    const listId = `pp-names-${mode}-${Math.random().toString(36).slice(2, 7)}`;
    const out = h("div", {});
    const input = h("input", { class: "bld-in", list: listId, placeholder: mode === "off" ? "Type a teammate or a defender…" : "Type a player he guarded…", style: { width: "100%", maxWidth: "340px" } });
    const render = () => {
      const q = input.value.trim().toLowerCase();
      const nm = names.find((n) => n.toLowerCase() === q) || names.find((n) => n.toLowerCase().includes(q));
      if (!q || !nm) { out.replaceChildren(q ? h("div", { class: "muted" }, "No one by that name in his games.") : ""); return; }
      const rows = [];
      if (mode === "off" && L.mates.includes(nm)) {
        rows.push(["He assisted " + nm, ...PP_REGIONS.map(([k]) => (L.ast_to[nm] || {})[k] || 0)]);
        rows.push([nm + " assisted him", ...PP_REGIONS.map(([k]) => (L.ast_by[nm] || {})[k] || 0)]);
      }
      const g = mode === "off" ? L.guarded_by[nm] : L.guarded[nm];
      if (g) rows.push([mode === "off" ? `${nm} guarding him` : `Him guarding ${nm}`, ...PP_REGIONS.map(([k]) => (g[k] && g[k][1] ? `${g[k][0]}/${g[k][1]} · ${pct(g[k][0], g[k][1])}` : "–"))]);
      out.replaceChildren(h("div", { style: { marginTop: "8px" } }, person(nm)), rows.length ? h("div", { class: "table-wrap", style: { marginTop: "6px" } }, h("table", { class: "stats" },
        h("thead", {}, h("tr", {}, ["", ...PP_REGIONS.map(([, l]) => l)].map((c, i) => h("th", { class: i === 0 ? "l" : "" }, c)))),
        h("tbody", {}, rows.map(([lab, ...cells]) => h("tr", {}, h("td", { class: "l" }, lab), ...cells.map((c) => h("td", {}, c))))))) : h("div", { class: "muted" }, "Nothing between them yet."));
    };
    input.addEventListener("input", render);
    return h("div", {}, sub("Search a player"), note(mode === "off" ? "A teammate: the assists between them by region. A defender: how he did guarding him (made / shots)." : "Anyone he guarded: made / shots by region."),
      input, h("datalist", { id: listId }, names.map((n) => h("option", { value: n }))), out);
  };
  const regLabel = { paint: "Paint", post: "Post", mid: "Mid", three: "3PT" };
  // one row per position (PG ... C): share of the shots, then made / shots and FG% overall and in each region
  const positionTable = (title, blurb, byPos, lgPos = {}) => {
    const rows = Object.entries(byPos || {});
    if (!rows.length) return h("div", {}, sub(title), h("div", { class: "muted" }, "No matchups recorded yet."));
    const total = rows.reduce((t, [, v]) => t + (v.all?.[1] || 0), 0);
    const cell = (x, lg) => (x && x[1] ? h("td", { style: { whiteSpace: "nowrap" } }, `${x[0]}/${x[1]} `, h("span", { class: "muted" }, `(${pct(x[0], x[1])})`),
      lg && lg[1] ? h("div", { class: "muted", style: { fontSize: "11px" } }, `lg ${pct(lg[0], lg[1])}`) : null) : h("td", { class: "muted" }, "–"));
    return h("div", {}, sub(title), note(blurb), h("div", { class: "table-wrap" }, h("table", { class: "stats" },
      h("thead", {}, h("tr", {}, ["Position", "Share", "All", "Paint", "Post", "Mid", "3PT"].map((c, i) => h("th", { class: i === 0 ? "l" : "" }, c)))),
      h("tbody", {}, rows.map(([pos, v]) => h("tr", {}, h("td", { class: "l" }, h("b", {}, pos)),
        h("td", {}, total ? `${(100 * (v.all?.[1] || 0) / total).toFixed(1)}%` : "–"),
        ...["all", "paint", "post", "mid", "three"].map((r) => cell(v[r], (lgPos[pos] || {})[r]))))))));
  };
  // a value with the league average under it; higherBetter: true colours it (null = style only, no colour)
  const vsLeague = (v, lgv, unit, higherBetter) => {
    if (v == null) return h("td", {}, "–");
    const diff = lgv == null ? null : v - lgv;
    const cls = higherBetter == null || diff == null ? "" : Math.abs(diff) < (unit === "%" ? 1 : 0.03) ? "" : (diff > 0) === higherBetter ? "pm-pos" : "pm-neg";
    return h("td", { class: cls }, `${v}${unit}`, lgv != null ? h("div", { class: "muted", style: { fontSize: "11px", fontWeight: 400 } }, `lg ${lgv}${unit}`) : null);
  };
  offView.replaceChildren(
    h("h4", { class: "pp-sub" }, "His shots by region"),
    h("div", { class: "table-wrap" }, h("table", { class: "stats" },
      h("thead", {}, h("tr", {}, ["Region", "FG", "FG%", "A game", "Share", "Pts / shot", "Makes assisted"].map((c, i) => h("th", { class: i === 0 ? "l" : "" }, c)))),
      h("tbody", {}, L.shot_regions.map((r) => h("tr", {}, h("td", { class: "l" }, regLabel[r.region]), h("td", {}, `${r.made}/${r.att}`),
        vsLeague(r.pct, r.lg_pct, "%", true), h("td", {}, r.per_game), vsLeague(r.share, r.lg_share, "%", null),
        vsLeague(r.pts_per_shot, r.lg_pts_per_shot, "", true), vsLeague(r.assisted_pct, r.lg_assisted_pct, "%", null)))))),
    note("Small line under each number: the league average on the same shots. Green = better than the league, red = worse (share and assisted are just style). Makes assisted: the share of his made shots in that region that came off a teammate's assist; the rest he created himself."),
    ...touchTable((L.extras || {}).touch_track, { sub, note }),
    regionList("Who he assisted the most", regNote, ["Teammate", "Assists"], (reg) => count(L.ast_to, reg)),
    ...passToTable(L.pass_to, { sub, note, person }),
    regionList("Who assisted him the most", regNote, ["Teammate", "Assists"], (reg) => count(L.ast_by, reg)),
    positionTable("Which positions guarded him", "His shots with a defender of each position on him: made / shots and FG% in each region; share = how much of his shots that position defended. Small line: how the whole league shot against that position there.", L.guarded_by_pos, L.lg_def_pos),
    regionList("Who guarded him the most", "Shots he took with that player defending.", ["Defender", "Made", "Shots", "FG%"], (reg) => shotsIn(L.guarded_by, reg).map(([nm, x]) => [nm, x[0], x[1], pct(x[0], x[1])])),
    searchBox("off"), ...offenseExtras(L.extras || {}, L.games || 1, { sub, note, pct, person, regLabel }));
  defView.replaceChildren(defenseBox(d) || h("div", { class: "muted" }, "No defensive shots recorded yet."),
    positionTable("Which positions he guarded", "Shots by the players he defended, grouped by their position: made / shots and FG% allowed in each region; share = how much of his defended shots came against that position. Small line: how that position shot league-wide there.", L.guarded_pos, L.lg_shooter_pos),
    regionList("Who he guarded the most", "Shots taken by the player he was defending.", ["Player", "Made", "Shots", "FG% allowed"], (reg) => shotsIn(L.guarded, reg).map(([nm, x]) => [nm, x[0], x[1], pct(x[0], x[1])])),
    searchBox("def"), ...defenseExtras(L.extras || {}, L.games || 1, { sub, note, pct, person, regLabel }));
}
const PP_R4 = ["paint", "post", "mid", "three"];
// ---- Splits tab: home / away, wins / losses, by month, by opponent, streaks, milestones, the season trend, quarters, shot clock, rebounding
async function ppSplits(root, d, source, openGames = null) {
  root.replaceChildren(h("div", { class: "empty" }, "Loading…"));
  let S2;
  try { S2 = await api.get(`/api/stats/player_splits?source=${encodeURIComponent(source || "Season")}&team=${encodeURIComponent(d.team)}&name=${encodeURIComponent(d.name)}`); } catch { S2 = null; }
  if (!S2) { root.replaceChildren(h("div", { class: "empty" }, "Could not load.")); return; }
  const sub = (t) => h("h4", { class: "pp-sub", style: { marginTop: "16px" } }, t);
  const note = (t) => h("div", { class: "muted", style: { fontSize: "12px", margin: "-2px 0 6px" } }, t);
  const heads = ["", "GP", "MIN", "PTS", "REB", "AST", "STL", "BLK", "TOV", "FG%", "3P%", "FT%", "+/-"];
  const lineRow = (lab, l) => [lab, l.gp, l.min, l.pts, l.reb, l.ast, l.stl, l.blk, l.tov, l.fg ?? "–", l.tp ?? "–", l.ft ?? "–", l.pm > 0 ? `+${l.pm}` : l.pm];
  const out = [];
  // a row's games -> the game log, showing just those games (preview = only say whether the row has any)
  const go = (key, title) => (ri, preview) => {
    const ids = S2.games_of?.[key] || [];
    if (preview) return ids.length > 0 && !!openGames;
    if (ids.length && openGames) openGames({ title, games: ids });
  };
  const rowGo = (list, keyOf, titleOf) => (ri, preview) => go(keyOf(list[ri]), titleOf(list[ri]))(ri, preview);
  if (!S2.has_log) out.push(h("div", { class: "muted" }, "Game splits, opponents, streaks and the trend come from the regular-season game log; they appear after a season is played."));
  if (S2.splits.length) out.push(h("h4", { class: "pp-sub" }, "Home / away and wins / losses"), ppTable(heads, S2.splits.map(([l, x]) => lineRow(l, x)), rowGo(S2.splits, ([l]) => `split:${l}`, ([l]) => l)));
  if (S2.months.length) out.push(sub("By month"), ppTable(heads, S2.months.map(([l, x]) => lineRow(l, x)), rowGo(S2.months, ([l]) => `month:${l}`, ([l]) => l)));
  if (S2.trend.length > 4) {
    const W = 680, H = 170, pad = 28, n = S2.trend.length, roll = (k) => S2.trend.map((_, i) => { const w = S2.trend.slice(Math.max(0, i - 9), i + 1); return w.reduce((t, g) => t + (g[k] || 0), 0) / w.length; });
    const series = [["pts", "#f5a524", "PTS"], ["reb", "#60a5fa", "REB"], ["ast", "#4ade80", "AST"]];
    const mx = Math.max(1, ...series.flatMap(([k]) => roll(k)));
    const path = (vals) => vals.map((v, i) => `${i ? "L" : "M"}${(pad + (W - 2 * pad) * i / Math.max(1, n - 1)).toFixed(1)},${(H - pad - (H - 2 * pad) * v / mx).toFixed(1)}`).join(" ");
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, style: "width:100%;max-width:720px" });
    svg.innerHTML = `<line x1="${pad}" y1="${H - pad}" x2="${W - pad}" y2="${H - pad}" stroke="rgba(148,163,184,.3)"/>` +
      series.map(([k, c]) => `<path d="${path(roll(k))}" fill="none" stroke="${c}" stroke-width="2.4"/>`).join("") +
      `<text x="${pad}" y="${pad - 10}" fill="#94a3b8" font-size="12">${mx.toFixed(0)}</text><text x="${pad}" y="${H - 8}" fill="#94a3b8" font-size="12">game 1</text><text x="${W - pad}" y="${H - 8}" fill="#94a3b8" font-size="12" text-anchor="end">game ${S2.trend[n - 1].game}</text>`;
    out.push(sub("Season trend"), note("Rolling 10-game averages."), h("div", { style: { display: "flex", gap: "14px", fontSize: "12.5px", margin: "0 0 4px" } }, series.map(([, c, l]) => h("span", { style: { color: c, fontWeight: 700 } }, `— ${l}`))), svg);
  }
  if (S2.streaks.length && S2.has_log) out.push(sub("Longest streaks"), ppTable(["Streak", "Games in a row"], S2.streaks, rowGo(S2.streaks, ([l]) => `streak:${l}`, ([l, n]) => `Longest streak · ${l} (${n} in a row)`)));
  if (S2.milestones.length && S2.has_log) out.push(sub("Milestones"), ppTable(["Milestone", "Games"], S2.milestones, rowGo(S2.milestones, ([l]) => `ms:${l}`, ([l]) => l)));
  if (S2.opponents.length) out.push(sub("Against each team"), ppTable(["Opponent", ...heads.slice(1)], S2.opponents.map(([o, x]) => lineRow(shortTeam(identOf(o).short || o), x)),
    rowGo(S2.opponents, ([o]) => `opp:${o}`, ([o]) => `vs ${shortTeam(identOf(o).short || o)}`)));
  if (S2.quarters.length) out.push(sub("By quarter"), note("Per game, in the quarters he played."), ppTable(["Quarter", "GP", "MIN", "PTS", "FGA", "FG%", "REB", "AST"], S2.quarters.map(([q, x]) => [q, x.gp, x.min, x.pts, x.fga, x.fg ?? "–", x.reb, x.ast])));
  out.push(sub("By shot clock"), note("Half-court shots by how much of the shot clock was used: early 0-7 s, middle 8-15, late 16+. Transition / other = fast breaks, putbacks and dead-ball sets."));
  out.push(S2.clock.length ? ppTable(["Clock", "FG", "FG%", "Pts / shot"], S2.clock.map(([k, v]) => [k, `${v.fgm || 0}/${v.fga || 0}`, v.fga ? `${(100 * (v.fgm || 0) / v.fga).toFixed(1)}%` : "–", v.fga ? ((v.pts || 0) / v.fga).toFixed(2) : "–"])) : h("div", { class: "muted" }, "Recorded for games played from now on."));
  const rb = S2.rebounding || {}, rt = (rb.contested || 0) + (rb.uncontested || 0);
  out.push(sub("Rebounding"), note("Contested = a real rebounder on the other team was in the fight for it."));
  out.push(rt ? ppTable(["Contested", "Uncontested", "Contested share"], [[rb.contested, rb.uncontested, `${(100 * rb.contested / rt).toFixed(1)}%`]]) : h("div", { class: "muted" }, "Recorded for games played from now on."));
  const ch = rb.chances || {};
  if ((ch.o_ch || 0) + (ch.d_ch || 0)) {
    const g = rb.games || 1, row = (label, c, w) => [label, c || 0, ((c || 0) / g).toFixed(1), w || 0, c ? `${(100 * (w || 0) / c).toFixed(1)}%` : "–"];
    out.push(h("div", { class: "muted", style: { fontSize: "12px", margin: "10px 0 4px" } }, "Rebound chances: misses where he was close enough to get it (like NBA tracking's within a few feet). Chance % = how many of those he came down with."),
      ppTable(["", "Chances", "A game", "Rebounds", "Chance %"], [row("Offensive", ch.o_ch, ch.o_won), row("Defensive", ch.d_ch, ch.d_won), row("Total", (ch.o_ch || 0) + (ch.d_ch || 0), (ch.o_won || 0) + (ch.d_won || 0))]));
  }
  const over = Object.entries(rb.over || {}).sort((a, b) => b[1] - a[1]).slice(0, 8);
  if (over.length) out.push(h("div", { class: "muted", style: { fontSize: "12px", margin: "8px 0 4px" } }, "Who he out-rebounded most"), ppTable(["Player", "Boards won"], over.map(([n2, c]) => [h("div", { class: "pcell" }, faceEl(n2), n2), c])));
  root.replaceChildren(...out);
}
// ---- Compare tab: type any player in the same games and see the two side by side
async function ppCompare(root, d, source) {
  root.replaceChildren(h("div", { class: "empty" }, "Loading…"));
  let names = [];
  try { names = (await api.get(`/api/stats/names?source=${encodeURIComponent(source || "Season")}`)).names || []; } catch { names = []; }
  const listId = `pp-cmp-${Math.random().toString(36).slice(2, 7)}`;
  const label = (r) => `${r.name} — ${shortTeam(identOf(r.team).short || r.team)}${/^\d{4} /.test(r.team) ? ` (${r.team.slice(0, 4)})` : ""}`;
  const input = h("input", { class: "bld-in", list: listId, placeholder: "Type a player to compare…", style: { width: "100%", maxWidth: "380px" } });
  const out = h("div", { style: { marginTop: "10px" } });
  const metric = (x) => {
    const pg = x.per_game || {}, t = x.totals || {}, tsd = 2 * ((t.fga || 0) + 0.44 * (t.fta || 0));
    return [["Games", x.games], ["Minutes", pg.minutes], ["Points", pg.pts], ["Rebounds", pg.reb], ["Assists", pg.ast], ["Steals", pg.stl], ["Blocks", pg.blk], ["Turnovers", pg.tov],
      ["FG%", t.fga ? +(100 * t.fgm / t.fga).toFixed(1) : null], ["3P%", t.tpa ? +(100 * t.tpm / t.tpa).toFixed(1) : null], ["FT%", t.fta ? +(100 * t.ftm / t.fta).toFixed(1) : null],
      ["TS%", tsd ? +(100 * t.pts / tsd).toFixed(1) : null], ["3PA", pg.tpa], ["FTA", pg.fta], ["+/-", pg.plus_minus]];
  };
  const lowerBetter = new Set(["Turnovers"]);
  const go = async () => {
    const q = input.value.trim().toLowerCase();
    const pick = names.find((r) => label(r).toLowerCase() === q) || names.find((r) => r.name.toLowerCase() === q) || names.find((r) => label(r).toLowerCase().includes(q));
    if (!q || !pick) { out.replaceChildren(q ? h("div", { class: "muted" }, "No player by that name in these games.") : ""); return; }
    let o;
    try { o = await api.get(`/api/stats/player?source=${encodeURIComponent(source || "Season")}&team=${encodeURIComponent(pick.team)}&name=${encodeURIComponent(pick.name)}`); } catch { o = { error: "Could not load." }; }
    if (o.error) { out.replaceChildren(h("div", { class: "muted" }, o.error)); return; }
    const A = metric(d), B = metric(o);
    out.replaceChildren(h("div", { class: "table-wrap" }, h("table", { class: "stats" },
      h("thead", {}, h("tr", {}, h("th", { class: "l" }, ""), h("th", {}, h("div", { class: "pcell", style: { justifyContent: "flex-end" } }, faceEl(d.name), d.name)), h("th", {}, h("div", { class: "pcell", style: { justifyContent: "flex-end" } }, faceEl(o.name), o.name)))),
      h("tbody", {}, A.map(([k, va], i) => {
        const vb = B[i][1], num = typeof va === "number" && typeof vb === "number" && k !== "Games" && k !== "Minutes";
        const better = num && va !== vb ? ((va > vb) !== lowerBetter.has(k) ? 0 : 1) : -1;
        return h("tr", {}, h("td", { class: "l" }, k), h("td", { class: better === 0 ? "pm-pos" : "" }, va ?? "–"), h("td", { class: better === 1 ? "pm-pos" : "" }, vb ?? "–"));
      })))));
  };
  input.addEventListener("change", go);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  root.replaceChildren(h("h4", { class: "pp-sub" }, "Compare with another player"), h("div", { class: "muted", style: { fontSize: "12px", margin: "-2px 0 6px" } }, "Per game, same set of games (season / playoffs). Green = the better number."),
    input, h("datalist", { id: listId }, names.filter((r) => !(r.name === d.name && r.team === d.team)).map((r) => h("option", { value: label(r) }))), out);
}
// onRow(i): a click on row i (rows become clickable); a row onRow returns false for stays plain
const ppTable = (heads, rows, onRow = null) => h("div", { class: "table-wrap" }, h("table", { class: "stats" },
  h("thead", {}, h("tr", {}, heads.map((c, i) => h("th", { class: i === 0 ? "l" : "" }, c)))),
  h("tbody", {}, rows.map((r, ri) => {
    const click = onRow && onRow(ri, true) !== false;
    return h("tr", click ? { class: "pl-row", title: "Show these games in the game log", onclick: () => onRow(ri) } : {},
      r.map((c, i) => (c instanceof Node ? (c.tagName === "TD" ? c : h("td", { class: i === 0 ? "l" : "" }, c)) : h("td", { class: i === 0 ? "l" : "" }, c ?? "–"))));
  }))));
const ppNameList = (map, cols, U, limit = 8) => {
  const rows = Object.entries(map || {}).sort((a, b) => b[1] - a[1]).slice(0, limit);
  return rows.length ? ppTable(cols, rows.map(([nm, c]) => [U.person(nm), c])) : h("div", { class: "muted" }, "None yet.");
};
const ppVs = (v, lg, unit, higher) => {   // a number with the league under it, green / red when it is clearly better / worse
  if (v == null) return h("td", {}, "–");
  const d = lg == null ? null : v - lg;
  const cls = higher == null || d == null || Math.abs(d) < (unit === "%" ? 1 : 0.03) ? "" : (d > 0) === higher ? "pm-pos" : "pm-neg";
  return h("td", { class: cls }, `${v}${unit}`, lg != null ? h("div", { class: "muted", style: { fontSize: "11px", fontWeight: 400 } }, `lg ${lg}${unit}`) : null);
};
const ppRate = (m, a) => (a ? +(100 * m / a).toFixed(1) : null);
function offenseExtras(X, games, U) {
  const out = [];
  const none = (t) => h("div", { class: "muted" }, t || "Recorded for games played from now on.");
  // open vs contested
  const sq = X.sq_r || {}, lsq = X.lg_sq_r || {};
  out.push(U.sub("Open vs contested shooting"), U.note("Open = a clean look; contested = a hand in his face. FG% with the league on the same shots."));
  out.push(Object.keys(sq).length ? ppTable(["Region", "Open", "Open FG%", "Contested", "Contested FG%"], PP_R4.filter((r) => sq[r]).map((r) => {
    const x = sq[r], l = lsq[r] || {};
    return [U.regLabel[r], `${x.open_m || 0}/${x.open_a || 0}`, ppVs(ppRate(x.open_m || 0, x.open_a || 0), ppRate(l.open_m || 0, l.open_a || 0), "%", true),
      `${x.contested_m || 0}/${x.contested_a || 0}`, ppVs(ppRate(x.contested_m || 0, x.contested_a || 0), ppRate(l.contested_m || 0, l.contested_a || 0), "%", true)];
  })) : none());
  // shot-making vs expected
  const xp = X.xp_r || {}, lxp = X.lg_xp_r || {};
  const per100 = (z) => (z && z.n ? +((100 * ((z.pts || 0) - (z.exp || 0))) / z.n).toFixed(1) : null);
  out.push(U.sub("Shot-making vs expected"), U.note("Expected = what his shots were worth from how hard they were (the engine's make chance x the shot's value). +/- per 100 shots above zero = he made tougher shots than expected."));
  out.push(Object.keys(xp).length ? ppTable(["Region", "Shots", "Expected pts / shot", "Actual pts / shot", "+/- per 100 shots"], PP_R4.filter((r) => xp[r] && xp[r].n).map((r) => {
    const z = xp[r];
    return [U.regLabel[r], z.n, (z.exp / z.n).toFixed(2), ((z.pts || 0) / z.n).toFixed(2), ppVs(per100(z), per100(lxp[r]), "", true)];
  })) : none());
  // creation
  const c = X.creation || {};
  const tile = (k, v, sub) => h("div", { class: "tile" }, h("div", { class: "k" }, k), h("div", { class: "v" }, v), sub ? h("div", { class: "muted", style: { fontSize: "11px" } }, sub) : null);
  out.push(U.sub("Points created"), U.note("His own points plus the points his assists set up."),
    h("div", { class: "stat-tiles" }, tile("PTS", (c.pts / games).toFixed(1), "a game"), tile("AST", (c.ast / games).toFixed(1), "a game"),
      tile("PTS FROM AST", c.ast_pts ? (c.ast_pts / games).toFixed(1) : "–", c.ast_pts ? "a game" : "new games only"),
      tile("TOTAL CREATED", c.ast_pts ? ((c.pts + c.ast_pts) / games).toFixed(1) : "–", "a game")));
  // clutch vs overall
  const cl = X.clutch || {}, ov = X.overall || {};
  const per36 = (v, sec) => (sec ? (36 * 60 * v / sec).toFixed(1) : "–");
  out.push(U.sub("Clutch vs overall"), U.note("Clutch = last five minutes of the 4th or overtime with the score within five. This table is per 36 minutes so the two compare; the plain totals are below."));
  out.push(cl.sec ? ppTable(["", "Minutes", "PTS / 36", "FG%", "3P%", "FT%", "AST / 36", "TOV / 36", "+/- / 36"], [
    ["Overall", (ov.minutes / 60).toFixed(0), per36(ov.pts, ov.minutes), `${ppRate(ov.fgm, ov.fga) ?? "–"}%`, `${ppRate(ov.tpm, ov.tpa) ?? "–"}%`, `${ppRate(ov.ftm, ov.fta) ?? "–"}%`, per36(ov.ast, ov.minutes), per36(ov.tov, ov.minutes), per36(ov.plus_minus, ov.minutes)],
    ["Clutch", (cl.sec / 60).toFixed(0), per36(cl.pts || 0, cl.sec), `${ppRate(cl.fgm || 0, cl.fga || 0) ?? "–"}%`, `${ppRate(cl.tpm || 0, cl.tpa || 0) ?? "–"}%`, `${ppRate(cl.ftm || 0, cl.fta || 0) ?? "–"}%`, per36(cl.ast || 0, cl.sec), per36(cl.tov || 0, cl.sec), per36(cl.pm || 0, cl.sec)],
  ]) : none("No clutch minutes yet."));
  // the plain clutch numbers: season totals and a game
  if (cl.sec) {
    const sh = (m, a) => `${m || 0}-${a || 0}`;
    const avgRow = (label, n) => {
      const pg = (v) => ((v || 0) / n).toFixed(1);
      return [label, (cl.sec / 60 / n).toFixed(1), pg(cl.pts), `${pg(cl.fgm)}-${pg(cl.fga)}`, `${pg(cl.tpm)}-${pg(cl.tpa)}`, `${pg(cl.ftm)}-${pg(cl.fta)}`, cl.reb != null ? pg(cl.reb) : "–", pg(cl.ast), cl.stl != null ? pg(cl.stl) : "–", cl.blk != null ? pg(cl.blk) : "–", pg(cl.tov), pg(cl.pm)];
    };
    const cg = cl.games || 0;
    out.push(h("div", { class: "muted", style: { fontSize: "12px", margin: "10px 0 4px" } },
      cg ? `Clutch totals (not per 36). Clutch games: ${cg} of ${games} (${Math.round((100 * cg) / Math.max(1, games))}%)` : "Clutch totals (not per 36). Clutch-game count starts with newly simmed games."));
    out.push(ppTable(["", "Minutes", "PTS", "FGM-FGA", "3PM-3PA", "FTM-FTA", "REB", "AST", "STL", "BLK", "TOV", "+/-"], [
      ["Season total", (cl.sec / 60).toFixed(0), cl.pts || 0, sh(cl.fgm, cl.fga), sh(cl.tpm, cl.tpa), sh(cl.ftm, cl.fta), cl.reb ?? "–", cl.ast || 0, cl.stl ?? "–", cl.blk ?? "–", cl.tov || 0, cl.pm || 0],
      ...(cg ? [avgRow("Per clutch game", cg)] : []),
    ]));
  }
  // turnovers
  out.push(U.sub("Turnovers"), U.note("How he lost it, and who took it from him."));
  const tk = Object.entries(X.tov_kind || {}).sort((a, b) => b[1] - a[1]);
  out.push(tk.length ? ppTable(["Type", "Total", "A game"], tk.map(([k, v]) => [k, v, (v / games).toFixed(1)])) : none());
  out.push(h("div", { class: "muted", style: { fontSize: "12px", margin: "8px 0 4px" } }, "Who stole it from him"), ppNameList(X.stolen_by, ["Defender", "Steals"], U));
  // fouls drawn
  const fd = X.fd_r || {}, a1 = X.and1_r || {};
  out.push(U.sub("Fouls drawn"), U.note("Shooting fouls he drew and and-ones, by region, and who fouled him most."));
  out.push(Object.keys(fd).length ? ppTable(["Region", "Fouls drawn", "A game", "And-ones"], PP_R4.filter((r) => fd[r] || a1[r]).map((r) => [U.regLabel[r], fd[r] || 0, ((fd[r] || 0) / games).toFixed(1), a1[r] || 0])) : none());
  out.push(h("div", { class: "muted", style: { fontSize: "12px", margin: "8px 0 4px" } }, "Who fouled him most"), ppNameList(X.fouled_by, ["Defender", "Fouls"], U));
  out.push(h("div", { class: "muted", style: { fontSize: "12px", margin: "8px 0 4px" } }, "Who blocked him most"), ppNameList(X.blocked_by, ["Defender", "Blocks"], U));
  return out;
}
// touches and drives, NBA tracking style
function touchTable(T, U) {
  if (!T || !T.touches) return [];
  return [U.sub("Touches and drives"),
    U.note("Touches = half-court trips where he had the ball. Drives = his drives that ended in his own shot plus the ones he kicked out of. Paint and elbow = shots he took there."),
    h("div", { class: "table-wrap" }, h("table", { class: "stats" },
      h("thead", {}, h("tr", {}, ["Touches", "Pts / touch", "Drives", "Drive FG%", "Drive pts / shot", "Kick-outs off drives", "Paint shots", "Elbow shots"].map((c) => h("th", {}, c)))),
      h("tbody", {}, h("tr", {}, h("td", {}, `${T.touches_g} a game`), h("td", {}, T.pts_per_touch ?? "–"), h("td", {}, `${T.drives_g} a game`), h("td", {}, T.drive_fg == null ? "–" : `${T.drive_fg}%`),
        h("td", {}, T.drive_pps ?? "–"), h("td", {}, `${T.drive_kicks_g} a game`), h("td", {}, `${T.paint_g} a game`), h("td", {}, `${T.elbow_g} a game`)))))];
}
// teammates' shots off his passes, made or missed: how efficient each one is off him, with that teammate's own overall numbers under it
function passToTable(rows, U) {
  if (!rows || !rows.length) return [U.sub("Teammates off his passes"), h("div", { class: "muted" }, "Recorded for games played from now on.")];
  const vs = (v, all, unit, digits) => {
    const d = all == null ? null : v - all;
    const cls = d == null || Math.abs(d) < (unit === "%" ? 2 : 0.05) ? "" : d > 0 ? "pm-pos" : "pm-neg";
    return h("td", { class: cls }, `${v.toFixed(digits)}${unit}`, all != null ? h("div", { class: "muted", style: { fontSize: "11px", fontWeight: 400 } }, `overall ${all.toFixed(digits)}${unit}`) : null);
  };
  return [U.sub("Teammates off his passes"),
    U.note("Every shot a teammate took right off his pass, made or missed. Every assist is one of the makes. Small line: that teammate's own numbers on all his shots. Green = he shoots better off this passer."),
    h("div", { class: "table-wrap" }, h("table", { class: "stats" },
      h("thead", {}, h("tr", {}, ["Teammate", "Shots", "FG", "FG%", "3P", "3P%", "PTS", "Pts / shot", "AST"].map((c, i) => h("th", { class: i === 0 ? "l" : "" }, c)))),
      h("tbody", {}, rows.map((r) => h("tr", {}, h("td", { class: "l" }, U.person ? U.person(r.name) : r.name), h("td", {}, r.fga), h("td", {}, `${r.fgm}/${r.fga}`),
        vs(r.fgp, r.all_fgp, "%", 1), h("td", {}, r.tpa ? `${r.tpm || 0}/${r.tpa}` : "–"), r.tpp == null ? h("td", {}, "–") : vs(r.tpp, r.all_tpp, "%", 1),
        h("td", {}, r.pts), vs(r.pps, r.all_pps, "", 2), h("td", {}, r.ast))))))];
}
function defenseExtras(X, games, U) {
  const out = [];
  const T = X.def_track;
  if (T && T.contests) {   // contests, rim protection and deflections, NBA tracking style
    const vs = (v, lg) => h("td", { class: v == null || lg == null ? "" : v <= lg - 2 ? "pm-pos" : v >= lg + 2 ? "pm-neg" : "" }, v == null ? "–" : `${v}%`,
      lg != null ? h("div", { class: "muted", style: { fontSize: "11px", fontWeight: 400 } }, `lg ${lg}%`) : null);
    out.push(U.sub("Defensive tracking"), U.note("Contests = shots he defended. Rim protection = shots at the rim (layups and dunks) with him defending: lower FG% allowed is better (green). Deflections = passes he tipped plus his steals."));
    out.push(h("div", { class: "table-wrap" }, h("table", { class: "stats" },
      h("thead", {}, h("tr", {}, ["Contests", "A game", "FG% allowed", "Rim shots defended", "A game", "Rim FG% allowed", "Deflections", "A game"].map((c) => h("th", {}, c)))),
      h("tbody", {}, h("tr", {}, h("td", {}, T.contests), h("td", {}, T.contests_g), vs(T.fg_allowed, T.lg_fg_allowed), h("td", {}, T.rim_att), h("td", {}, T.rim_g),
        vs(T.rim_allowed, T.lg_rim_allowed), h("td", {}, T.deflections), h("td", {}, T.defl_g))))));
  }
  const none = (t) => h("div", { class: "muted" }, t || "Recorded for games played from now on.");
  const hd = X.help_def || {}, lh = X.lg_help_def || {};
  out.push(U.sub("On his man vs as the help"), U.note("Primary = shots by the player he was assigned to; help = shots he contested off someone else. FG% allowed, league under it."));
  out.push(Object.keys(hd).length ? ppTable(["Role", "Made / shots", "FG% allowed"], ["primary", "help"].filter((k) => hd[k]).map((k) =>
    [k === "primary" ? "On his man" : "As the help", `${hd[k].m || 0}/${hd[k].a || 0}`, ppVs(ppRate(hd[k].m || 0, hd[k].a || 0), ppRate((lh[k] || {}).m || 0, (lh[k] || {}).a || 0), "%", false)])) : none());
  const mp = X.matchup_poss || {};
  out.push(U.sub("Matchup possessions"), U.note("Every time a player he defended shot or turned it over: points allowed per one of those possessions (lower is better)."));
  out.push(mp.poss ? ppTable(["Possessions", "Points allowed", "Forced turnovers", "Points / possession"], [[mp.poss, mp.pts, mp.tov, ppVs(mp.ppp, mp.lg_ppp, "", false)]]) : none("No matchups yet."));
  out.push(U.sub("Steals: who he picked off"), ppNameList(X.stl_on, ["Player", "Steals"], U));
  const br = X.blk_r || {};
  out.push(U.sub("Blocks"), U.note("Who he blocked most, and where."), Object.keys(br).length ? ppTable(["Region", "Blocks", "A game"], PP_R4.filter((r) => br[r]).map((r) => [U.regLabel[r], br[r], (br[r] / games).toFixed(1)])) : none(),
    h("div", { style: { marginTop: "6px" } }), ppNameList(X.blk_on, ["Player", "Blocks"], U));
  out.push(U.sub("Shooting fouls he committed, on whom"), ppNameList(X.fouls_on, ["Player", "Fouls"], U));
  return out;
}
// The player pop-up's Play types tab: every play type he uses, how often and how well, next to the league on the same play
function ppPlayTypes(d) {
  const pt = d.play_types;
  if (!pt || !pt.total) return h("div", { class: "pp-games" }, h("div", { class: "empty" }, "No play-type data for these games. It is recorded for games played since the analytics update."));
  const fin = d.finish_types;
  const cr = d.play_created;
  // Points (his own shots) or Pts created (every play he finished, his passes for an assist included)
  const wrap = h("div", { class: "pp-games" });
  const pointsView = () => [
    h("h4", { class: "pp-sub" }, "Play types · what play set the shot up"),
    ppBreakdownTable(pt, "Play type", `most-used play first. An isolation that ends in a drive counts here as Isolation.${d.finish_by_play && Object.keys(d.finish_by_play).length ? " Click a play type to see how those shots finished." : ""}`,
      { sub: d.finish_by_play || {} }),
    fin && fin.total ? h("h4", { class: "pp-sub", style: { marginTop: "18px" } }, "How his shots finished · whatever the play") : null,
    fin && fin.total ? ppBreakdownTable(fin, "Finish", `every shot once, by how it ended: the same iso drive counts here as Drive.${pt.total > fin.total ? ` ${pt.total - fin.total} of his ${pt.total} shots are from games played before finishes were recorded, so this table counts ${fin.total}.` : ""}`) : h("div", { class: "muted", style: { marginTop: "14px" } }, "Shot finishes are recorded for games played from now on.")];
  const createdView = () => [
    h("h4", { class: "pp-sub" }, "Points created · every play he finished, with a shot or an assist"),
    cr && cr.total && cr.assists ? ppCreatedTable(cr, d.games || 0, d.mate_overall || {}) : h("div", { class: "muted" }, "Assists by play type are recorded for games played from now on.")];
  const show = (mode) => {
    const seg = h("div", { class: "seg small", style: { marginBottom: "10px" } }, [["points", "Points"], ["created", "Pts created"]].map(([k, label]) =>
      h("button", { class: k === mode ? "on" : "", onclick: () => show(k) }, label)));
    wrap.replaceChildren(seg, ...(mode === "created" ? createdView() : pointsView()));
  };
  show("points");
  return wrap;
}
// Pts created by play type: plays = his shots + his assists on that play, points = his field-goal points + the points off his assists
function ppCreatedTable(cr, games = 0, mateAll = {}) {
  const used = cr.rows.filter((r) => r.plays).sort((a, b) => b.plays - a.plays);
  const maxFreq = Math.max(...used.map((r) => r.freq || 0), 1);
  const detail = cr.detail || {};
  const vsCell = (mine, lg) => { const dv = mine != null && lg != null ? mine - lg : null;
    return h("td", { class: dv == null ? "" : dv >= 0.05 ? "pm-pos" : dv <= -0.05 ? "pm-neg" : "" }, dv == null ? "–" : `${dv >= 0 ? "+" : "−"}${Math.abs(dv).toFixed(2)}`); };
  const bar = (freq, max) => h("div", { class: "pt-bar" }, h("span", { style: { width: `${(100 * (freq || 0) / max).toFixed(0)}%` } }), h("b", {}, `${(freq ?? 0).toFixed(1)}%`));
  const open = new Set();
  // his number off this passer, with the teammate's own overall under it: green = better off him, red = worse
  const mateVs = (v, all, unit, digits) => {
    if (v == null) return h("td", {}, "–");
    const d = all == null ? null : v - all;
    const cls = d == null || Math.abs(d) < (unit === "%" ? 2 : 0.05) ? "" : d > 0 ? "pm-pos" : "pm-neg";
    return h("td", { class: cls }, `${v.toFixed(digits)}${unit}`, all != null ? h("div", { class: "muted", style: { fontSize: "11px", fontWeight: 400 } }, `overall ${all.toFixed(digits)}${unit}`) : null);
  };
  // a play type's assists, opened under its row: who he set up on that play, most assists first, and the points off them
  const subTable = (r, dt) => {
    const tot = dt.to.reduce((x, t) => x + t[1], 0);
    return h("div", {},
      h("div", { class: "pp-sub", style: { margin: "4px 2px 6px", fontSize: "13px" } }, `Who he assisted on ${r.label.toLowerCase()} · ${tot} assist${tot === 1 ? "" : "s"}`),
      h("div", { class: "table-wrap" }, h("table", { class: "stats" },
        h("thead", {}, h("tr", {}, ["Teammate", "Share of these assists", "AST", "PTS off them", "A game", "Shots off his passes", "FG%", "3P", "3P%", "Pts / shot"].map((c, i) => h("th", { class: i < 2 ? "l" : "" }, c)))),
        h("tbody", {}, dt.to.map(([name, ast, pts, fga = 0, fgm = 0, spts = 0, tpa = 0, tpm = 0]) => h("tr", {}, h("td", { class: "l" }, h("div", { class: "pcell" }, faceEl(name), h("span", { class: "pname" }, name))),
          h("td", { class: "l" }, bar(tot ? 100 * ast / tot : 0, tot ? Math.max(1, 100 * dt.to[0][1] / tot) : 1)), h("td", {}, ast), h("td", {}, pts), h("td", {}, games ? (ast / games).toFixed(1) : "–"),
          h("td", {}, fga ? `${fgm}/${fga}` : "–"), mateVs(fga ? 100 * fgm / fga : null, (mateAll[name] || [])[0], "%", 1),
          h("td", {}, tpa ? `${tpm}/${tpa}` : "–"), mateVs(tpa ? 100 * tpm / tpa : null, (mateAll[name] || [])[2] ?? null, "%", 1), mateVs(fga ? spts / fga : null, (mateAll[name] || [])[1], "", 2)))))),
      h("div", { class: "muted", style: { fontSize: "12px", margin: "6px 2px 0" } }, "Shots off his passes: every shot that teammate took right off his pass on this play, made or missed; every assist is one of the makes. Small line: that teammate's own numbers on all his shots; green = he shoots better off this passer on this play, red = worse (recorded for games played from now on)."));
  };
  const toggle = (r, tr) => {
    const next = tr.nextElementSibling;
    if (open.has(r.key)) { open.delete(r.key); if (next && next.classList.contains("pt-sub-row")) next.remove(); }
    else { open.add(r.key); tr.after(h("tr", { class: "pt-sub-row" }, h("td", { colspan: 12, style: { padding: "6px 0 14px 18px" } }, h("div", { class: "pt-sub-fit" }, subTable(r, detail[r.key]))))); }
    tr.firstChild.textContent = `${open.has(r.key) ? "▾" : "▸"} ${r.label}`;
  };
  const row = (r) => {
    const dt = detail[r.key] && detail[r.key].to && detail[r.key].to.length ? detail[r.key] : null;
    const tr = h("tr", dt ? { class: "clickable", title: `Who he assisted on ${r.label.toLowerCase()}`, onclick: () => toggle(r, tr) } : {},
      h("td", { class: "l" }, dt ? `▸ ${r.label}` : r.label), h("td", { class: "l" }, bar(r.freq, maxFreq)),
      h("td", {}, r.shots), h("td", {}, r.ast), h("td", {}, r.plays), h("td", {}, r.own), h("td", {}, r.ast_pts), h("td", {}, r.pts),
      h("td", { class: "pts" }, r.ppp == null ? "–" : r.ppp.toFixed(2)), h("td", { class: "muted" }, r.league_ppp == null ? "–" : r.league_ppp.toFixed(2)),
      vsCell(r.ppp, r.league_ppp), h("td", { class: "muted" }, r.league_freq == null ? "–" : `${r.league_freq.toFixed(1)}%`));
    return tr;
  };
  const sum = (k) => used.reduce((a, r) => a + (r[k] || 0), 0);
  const total = h("tr", { class: "team-row" }, h("td", { class: "l" }, h("b", {}, "Total")), h("td", { class: "l" }, ""),
    h("td", {}, sum("shots")), h("td", {}, sum("ast")), h("td", {}, cr.total), h("td", {}, sum("own")), h("td", {}, sum("ast_pts")), h("td", {}, cr.pts ?? sum("pts")),
    h("td", { class: "pts" }, cr.ppp == null ? "–" : cr.ppp.toFixed(2)), h("td", { class: "muted" }, cr.league_ppp == null ? "–" : cr.league_ppp.toFixed(2)),
    vsCell(cr.ppp, cr.league_ppp), h("td", { class: "muted" }, "100%"));
  return h("div", {},
    h("div", { class: "muted", style: { margin: "2px 2px 10px", fontSize: "12.5px" } }, `${cr.total} plays (${cr.total - cr.assists} shots, ${cr.assists} assists) · ${cr.ppp != null ? cr.ppp.toFixed(2) : "–"} points per play${cr.league_ppp != null ? ` (league ${cr.league_ppp.toFixed(2)})` : ""}. An assist counts under the play he ran: a kick-out off his drive is Off the dribble, a pass to his screener is Pick & roll, an entry pass to a teammate who then makes his own play (iso, post-up, move off the dribble) is a set play. Click a play type to see who he assisted on it. PPP is points per play (free throws not included); green / red = better / worse than the league.`),
    h("div", { class: "table-wrap" }, h("table", { class: "stats" },
      h("thead", {}, h("tr", {}, ["Play type", "Share of his plays", "Shots", "AST", "Plays", "His PTS", "AST PTS", "PTS created", "PPP", "League PPP", "vs league", "League share"].map((c, i) => h("th", { class: i < 2 ? "l" : "" }, c)))),
      h("tbody", {}, ...used.map(row), total))));
}

// one breakdown table (play types or finishes): share bar, makes / attempts, points per shot and the league on the same row
// opts.sub: {row key: breakdown} -- clicking that row opens its breakdown (how that play type's shots finished) right under it
function ppBreakdownTable(pt, firstCol, blurb, opts = {}) {
  const sub = opts.sub || {};
  const open = new Set();
  const used = pt.rows.filter((r) => r.fga).sort((a, b) => b.fga - a.fga);
  const maxFreq = Math.max(...used.map((r) => r.freq || 0), 1);
  const diff = (r) => (r.pps != null && r.league_pps != null ? r.pps - r.league_pps : null);
  const row = (r) => {
    const dv = diff(r);
    const fb = sub[r.key];
    const tr = h("tr", fb ? { class: "clickable", title: `How his ${r.label.toLowerCase()} shots finished`, onclick: () => toggle(r, fb, tr) } : {},
      h("td", { class: "l" }, fb ? `${open.has(r.key) ? "▾" : "▸"} ${r.label}` : r.label),
      h("td", { class: "l" }, h("div", { class: "pt-bar" }, h("span", { style: { width: `${(100 * (r.freq || 0) / maxFreq).toFixed(0)}%` } }), h("b", {}, `${(r.freq ?? 0).toFixed(1)}%`))),
      h("td", {}, r.fgm), h("td", {}, r.fga), h("td", {}, r.fgp == null ? "–" : r.fgp.toFixed(1)), h("td", {}, r.pts),
      h("td", { class: "pts" }, r.pps == null ? "–" : r.pps.toFixed(2)), h("td", { class: "muted" }, r.league_pps == null ? "–" : r.league_pps.toFixed(2)),
      h("td", { class: dv == null ? "" : dv >= 0.05 ? "pm-pos" : dv <= -0.05 ? "pm-neg" : "" }, dv == null ? "–" : `${dv >= 0 ? "+" : "−"}${Math.abs(dv).toFixed(2)}`),
      h("td", { class: "muted" }, r.league_freq == null ? "–" : `${r.league_freq.toFixed(1)}%`));
    return tr;
  };
  // the play's finishes as a nested table in a full-width row under it; league numbers are the league's shots on the same play
  const toggle = (r, fb, tr) => {
    const next = tr.nextElementSibling;
    if (open.has(r.key)) { open.delete(r.key); if (next && next.classList.contains("pt-sub-row")) next.remove(); }
    else {
      open.add(r.key);
      tr.after(h("tr", { class: "pt-sub-row" }, h("td", { colspan: 10, style: { padding: "6px 0 14px 18px" } }, h("div", { class: "pt-sub-fit" },
        h("div", { class: "pp-sub", style: { margin: "4px 2px 2px", fontSize: "13px" } }, `How his ${r.label.toLowerCase()} shots finished`),
        ppBreakdownTable(fb, "Finish", `his ${r.label.toLowerCase()} shots only, by how they ended. League = the league's ${r.label.toLowerCase()} shots.`)))));
    }
    tr.firstChild.textContent = `${open.has(r.key) ? "▾" : "▸"} ${r.label}`;
  };
  const totPts = used.reduce((a, r) => a + r.pts, 0);
  return h("div", {},
    h("div", { class: "muted", style: { margin: "2px 2px 10px", fontSize: "12.5px" } }, `${pt.total} shots · ${(totPts / pt.total).toFixed(2)} points per shot · ${blurb} PPS is points per shot (free throws not included); green / red = better / worse than the league.`),
    h("div", { class: "table-wrap" }, h("table", { class: "stats" },
      h("thead", {}, h("tr", {}, [firstCol, "Share of his shots", "FGM", "FGA", "FG%", "PTS", "PPS", "League PPS", "vs league", "League share"].map((c, i) => h("th", { class: i < 2 ? "l" : "" }, c)))),
      h("tbody", {}, used.map(row)))));
}
// The player pop-up's Games tab: every game he played (playoff series from the bracket, the regular season from the season log, any other game
// this page watched), newest first. Clicking one shows his player card for that game.
// an opponent's short name; a mixed-year season can pit the 2027 Spurs against the 2014 Spurs, so the year stays whenever it is not his own team's
function oppShort(nm, team) {
  const o = identOf(nm || ""), me = identOf(team || "");
  if (!o.short) return nm || "";
  return o.year && (o.year !== me.year || o.short === me.short) ? `${o.year} ${o.short}` : o.short;
}
// Game Score (John Hollinger): one number for a game. ~10 is an average game, 40 a great one.
function gameScore(r) {
  const reb = r.reb || 0, oreb = r.oreb ?? Math.round(reb * 0.25), dreb = r.dreb ?? reb - oreb;
  return (r.pts || 0) + 0.4 * (r.fgm || 0) - 0.7 * (r.fga || 0) - 0.4 * ((r.fta || 0) - (r.ftm || 0)) + 0.7 * oreb + 0.3 * dreb
    + (r.stl || 0) + 0.7 * (r.ast || 0) + 0.7 * (r.blk || 0) - 0.4 * (r.pf || 0) - (r.tov || 0);
}
// His regular season as a line chart: the 10-game rolling average of points, Game Score or TS%, game by game
function rollingForm(items, team, name) {
  const games = (items || []).map((it) => ({ g: Number(it.game), r: it.snap.teams.find((t) => t.name === team)?.box.find((x) => x.name === name) }))
    .filter((x) => x.r && ((x.r.min || 0) > 0 || (x.r.fga || 0) > 0)).sort((a, b) => a.g - b.g);
  if (games.length < 5) return null;
  const stats = {
    PTS: { get: (r) => r.pts || 0, fmt: (v) => v.toFixed(1) },
    GmSc: { get: gameScore, fmt: (v) => v.toFixed(1) },
    "TS%": { agg: (rs) => { const p = rs.reduce((a, r) => a + (r.pts || 0), 0), t = rs.reduce((a, r) => a + 2 * ((r.fga || 0) + 0.44 * (r.fta || 0)), 0); return t ? 100 * p / t : 0; }, fmt: (v) => `${v.toFixed(1)}%` },
  };
  const N = 10;
  let pick = "PTS";
  const wrap = h("div", { class: "pc-panel", style: { marginBottom: "12px" } });
  const draw = () => {
    const st = stats[pick];
    const vals = games.map((_, i) => {
      const win = games.slice(Math.max(0, i - N + 1), i + 1).map((x) => x.r);
      return st.agg ? st.agg(win) : win.reduce((a, r) => a + st.get(r), 0) / win.length;
    });
    const single = games.map((x) => (st.agg ? st.agg([x.r]) : st.get(x.r)));
    const season = st.agg ? st.agg(games.map((x) => x.r)) : single.reduce((a, b) => a + b, 0) / single.length;
    const W = 640, H = 170, L = 34, R = 10, T = 12, B = 22;
    const lo = Math.min(...vals, season) * 0.9, hi = Math.max(...vals, season) * 1.06 || 1;
    const x = (i) => L + (games.length > 1 ? (i / (games.length - 1)) * (W - L - R) : 0), y = (v) => T + (1 - (v - lo) / (hi - lo || 1)) * (H - T - B);
    const line = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "form-chart", style: "width:100%;height:auto" });
    const color = chartColor(identOf(team));
    const ticks = [lo, (lo + hi) / 2, hi];
    svg.innerHTML = ticks.map((t) => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" class="fc-grid"/><text x="${L - 4}" y="${y(t) + 4}" text-anchor="end" class="fc-ax">${st.fmt(t).replace(".0", "")}</text>`).join("")
      + `<line x1="${L}" x2="${W - R}" y1="${y(season)}" y2="${y(season)}" class="fc-avg"/>`
      + `<polyline points="${line}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round"/>`
      + games.map((gm, i) => `<circle cx="${x(i)}" cy="${y(vals[i])}" r="6" fill="transparent"><title>Game ${gm.g}: ${st.fmt(single[i])} this game · ${st.fmt(vals[i])} over the last ${Math.min(N, i + 1)}</title></circle>`).join("")
      + `<text x="${L}" y="${H - 4}" class="fc-ax">Game ${games[0].g}</text><text x="${W - R}" y="${H - 4}" text-anchor="end" class="fc-ax">Game ${games[games.length - 1].g}</text>`;
    const best = vals.indexOf(Math.max(...vals)), worst = vals.indexOf(Math.min(...vals));
    wrap.replaceChildren(
      h("div", { style: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } }, h("h4", { style: { margin: 0 } }, "Form · 10-game rolling average"),
        h("div", { class: "seg small" }, Object.keys(stats).map((k) => h("button", { class: k === pick ? "on" : "", onclick: () => { pick = k; draw(); } }, k)))),
      svg,
      h("div", { class: "muted", style: { fontSize: "12px" } }, `Season ${st.fmt(season)} (dashed line) · hottest stretch ${st.fmt(vals[best])} ending game ${games[best].g} · coldest ${st.fmt(vals[worst])} ending game ${games[worst].g}. Hover the line for each game.`));
  };
  draw();
  return wrap;
}
async function ppCollectGames(team, name) {
  let season = [];
  try { BR.data = await api.get("/api/bracket"); } catch { BR.data = BR.data || {}; }
  try { season = (await api.get(`/api/season/player_games?team=${encodeURIComponent(team)}&name=${encodeURIComponent(name)}`)).games || []; } catch { season = []; }
  const sig = (teams) => (teams || []).map((t) => `${t.name}:${t.score}`).sort().join("|");
  const snapOf = (boxes) => ({ teams: boxes.map((tm) => ({ ...identOf(tm.name), name: tm.name, score: tm.score, box: (tm.players || []).map((r) => ({ ...r, listed: r.listed || r.pos || "" })) })) });
  const pageGame = (snap) => [...S.gameSnapshots.keys()].find((n) => sig(S.gameSnapshots.get(n)?.teams) === sig(snap.teams));
  const shortOf = (nm) => oppShort(nm, team);
  const groups = [], used = new Set();
  for (const [, sr] of Object.entries(BR.data?.series || {}).reverse()) {
    if (sr.a !== team && sr.b !== team) continue;
    const opp = sr.a === team ? sr.b : sr.a, items = [];
    for (const [n] of [...(sr.games || [])].reverse()) {
      const boxes = sr.boxes?.[n] || sr.boxes?.[String(n)];
      if (!boxes?.find((t) => t.name === team)?.players?.some((r) => r.name === name)) continue;
      const snap = snapOf(boxes), seen = pageGame(snap);
      if (seen != null) used.add(seen);
      items.push({ label: `Game ${n}`, snap, shots: seen != null ? S.gameShots.get(seen) || [] : [] });
    }
    const w = (sr.games || []).filter(([, sa, sb]) => (sr.a === team ? sa > sb : sb > sa)).length, l = (sr.games || []).length - w;
    const res = sr.winner ? ` · ${sr.winner === team ? "won" : "lost"} ${Math.max(w, l)}-${Math.min(w, l)}` : ` · ${w}-${l}`;
    if (items.length) groups.push([`Playoffs · vs ${shortOf(opp)}${res}`, items]);
  }
  const other = [...S.gameSnapshots.keys()].sort((a, b) => b - a)
    .filter((n) => !used.has(n) && S.gameSnapshots.get(n)?.teams?.find((t) => t.name === team)?.box?.some((r) => r.name === name));
  if (other.length) groups.push(["Watched games", other.map((n) => ({ label: `Game ${n}`, snap: S.gameSnapshots.get(n), shots: S.gameShots.get(n) || [] }))]);
  if (season.length) groups.push(["Regular season", season.map((g) => ({ label: `Game ${g.game}`, gid: g.gid, game: g.game,
    snap: { teams: [{ ...identOf(g.team), name: g.team, score: g.mine, box: [{ ...g.row, listed: g.row.pos || "" }] }, { ...identOf(g.opp), name: g.opp, score: g.theirs, box: [] }] }, shots: [] }))]);
  return groups;
}
async function ppGameLog(root, team, name, openItem = null, filter = null) {
  root.replaceChildren(h("div", { class: "empty" }, "Loading games…"));
  let groups = await ppCollectGames(team, name);
  if (filter) {   // from a Splits row: just those regular-season games
    const want = new Set(filter.games.map(Number));
    groups = groups.filter(([t]) => t.startsWith("Regular")).map(([t, items]) => [`${filter.title} · ${items.filter((it) => want.has(Number(it.game))).length} games`, items.filter((it) => want.has(Number(it.game)))]).filter(([, items]) => items.length);
    root.dataset.filtered = "1";
  } else delete root.dataset.filtered;
  const shortOf = (nm) => oppShort(nm, team);
  if (!groups.length) { root.replaceChildren(h("div", { class: "empty" }, "No games for this player yet.")); return; }
  const row = (it) => {
    const mine = it.snap.teams.find((t) => t.name === team), opp = it.snap.teams.find((t) => t.name !== team), r = mine.box.find((x) => x.name === name);
    const dnp = !((r.min || 0) > 0 || (r.fga || 0) > 0 || (r.pts || 0) > 0), win = mine.score > (opp?.score ?? 0);
    const cells = dnp ? [h("td", { class: "muted", colspan: 13 }, "DNP")]
      : [h("td", {}, Number(r.min || 0).toFixed(1)), h("td", { class: "pts" }, r.pts), h("td", {}, r.reb), h("td", {}, r.ast), h("td", {}, r.stl), h("td", {}, r.blk), h("td", {}, r.tov ?? 0),
         h("td", {}, `${r.fgm}/${r.fga}`), h("td", {}, `${r.tpm}/${r.tpa}`), h("td", {}, `${r.ftm ?? 0}/${r.fta ?? 0}`), h("td", {}, r.pm > 0 ? `+${r.pm}` : String(r.pm ?? "")),
         h("td", { title: "Game Score (Hollinger)" }, gameScore(r).toFixed(1)),
         h("td", { class: r.wpa == null ? "muted" : r.wpa >= 10 ? "pm-pos" : r.wpa <= -10 ? "pm-neg" : "", title: "Win probability added: how much he moved his team's chance to win, in percentage points" }, r.wpa == null ? "–" : `${r.wpa > 0 ? "+" : ""}${Number(r.wpa).toFixed(1)}`)];
    return h("tr", { class: "pl-row", title: "Open his card for this game", onclick: () => card(it) },
      h("td", { class: "l" }, it.label), h("td", { class: "l" }, h("div", { class: "pcell" }, logoEl(identOf(opp?.name || "")), shortOf(opp?.name))),
      h("td", { class: win ? "pm-pos" : "pm-neg" }, `${win ? "W" : "L"} ${mine.score}-${opp?.score ?? 0}`), ...cells,
      h("td", {}, h("button", { class: "btn small", title: "Both teams' full box score for this game", onclick: (e) => { e.stopPropagation(); showBox(it); } }, "Box score")));
  };
  const head = h("tr", {}, ["Game", "Opponent", "Result", "MIN", "PTS", "REB", "AST", "STL", "BLK", "TO", "FG", "3P", "FT", "+/-", "GmSc", "WPA", ""].map((c, i) => h("th", { class: i < 2 ? "l" : "", title: c === "GmSc" ? "Game Score: one number for the whole game (Hollinger). About 10 is an average game, 40 is a great one." : undefined }, c)));
  const back = filter ? h("div", { class: "filters" }, h("button", { class: "btn", onclick: () => ppGameLog(root, team, name) }, "‹ All games")) : null;
  const seasonItems = (groups.find(([t]) => t.startsWith("Regular")) || [null, []])[1];
  const form = !filter ? rollingForm(seasonItems, team, name) : null;
  const list = () => root.replaceChildren(...(back ? [back] : []), ...(form ? [form] : []), ...(groups.length ? groups.map(([title, items]) => h("div", { class: "pp-group" }, h("h4", {}, title),
    h("div", { class: "table-wrap" }, h("table", { class: "stats" }, h("thead", {}, head.cloneNode(true)), h("tbody", {}, items.map(row)))))) : [h("div", { class: "empty" }, "No games.")]));
  // both teams' full box score: a regular-season game comes from the season box score (its snapshot only holds his own line);
  // playoff and watched games already carry both teams' full boxes
  async function showBox(it) {
    let b;
    if (it.gid != null) {
      b = await api.get(`/api/season/box?gid=${encodeURIComponent(it.gid)}`);
      if (b.error) { toast(b.error, "err"); return; }
    } else {
      b = { teams: it.snap.teams.map((t) => ({ ...identOf(t.name), name: t.name, score: t.score,
        players: (t.box || []).map((r) => ({ ...r, pos: r.pos || r.listed || "", min: Number(r.min || 0), st: !!(r.st ?? r.starter) })) })) };
    }
    root.replaceChildren(h("div", { class: "filters" }, h("button", { class: "btn", onclick: list }, filter ? `‹ Back to ${filter.title}` : "‹ Back to game log"),
      h("b", {}, `${it.label} · ${b.teams.map((t) => `${t.short || shortOf(t.name)} ${t.score}`).join("  –  ")}`)), fullBox(b, { player: name, team }));
  }
  const card = (it) => {
    // a season game keeps its shots with its box score: fetch them once, then draw the card again with the map
    if (it.gid != null && !it.shots.length && !it._shotsTried) {
      it._shotsTried = true;
      api.get(`/api/season/box?gid=${encodeURIComponent(it.gid)}`).then((b) => { if (b && b.shots && b.shots.length) { it.shots = b.shots; card(it); } }).catch(() => {});
    }
    const c = cardFromSnapshot(it.snap, team, name, it.shots), p = c.player;
    const tile = (k, v) => h("div", { class: "tile" }, h("div", { class: "k" }, k), h("div", { class: `v${String(v).length > 6 ? " frac" : ""}` }, v));
    const hasShots = it.shots.some((e) => e.player === name);
    root.replaceChildren(
      h("div", { class: "filters" }, h("button", { class: "btn", onclick: list }, "‹ All games"),
        h("b", {}, `${it.label} · ${c.team.short || team} ${c.score[0]} – ${c.score[1]} ${shortOf(c.opp?.name)}`)),
      h("div", { class: "stat-tiles" }, tile("MIN", Number(p.min || 0).toFixed(1)), tile("PTS", p.pts), tile("REB", p.reb), tile("AST", p.ast), tile("STL", p.stl), tile("BLK", p.blk),
        tile("TO", p.tov), tile("PF", p.pf ?? 0), tile("+/-", p.pm > 0 ? `+${p.pm}` : String(p.pm ?? 0)), tile("FG", `${p.fgm}/${p.fga}`), tile("3PT", `${p.tpm}/${p.tpa}`),
        tile("FT", `${p.ftm}/${p.fta}`), tile("FG%", pct1(p.fgm, p.fga)), tile("TS%", p.ts ?? "–")),
      h("div", { class: "pc-viz" },
        h("div", { class: "pc-panel" }, h("h4", {}, "Impact"), pcRadar(p, chartColor(c.team))),
        hasShots ? h("div", { class: "pc-panel" }, h("h4", {}, "Shot diet"), pcDonut(c.shots)) : null,
        hasShots ? h("div", { class: "pc-panel" }, h("h4", {}, "Field-goal points by quarter"), pcSpark(c.by_quarter, chartColor(c.team)) || h("div", { class: "muted" }, "–")) : null),
      hasShots ? h("div", { class: "pc-panel", style: { marginTop: "12px" } }, h("h4", {}, `Shot map · ${it.label}`), pcShotMap(name, team, "all", it.shots))
        : h("div", { class: "muted", style: { marginTop: "10px" } }, it.gid != null ? "Season shot maps are recorded for games simmed from now on." : "The shot map is only kept for games this page watched."));
  };
  if (openItem) card(openItem); else list();
}
// The player pop-up's Highs tab: his best game in every stat, regular season and playoffs separately. Click a high to open that game.
async function ppHighs(root, team, name, openGame) {
  root.replaceChildren(h("div", { class: "empty" }, "Loading highs…"));
  const groups = await ppCollectGames(team, name);
  const shortOf = (nm) => oppShort(nm, team);
  const STATS = [["Game Score", (r) => Math.round(gameScore(r) * 10) / 10], ["Points", (r) => r.pts], ["Rebounds", (r) => r.reb], ["Assists", (r) => r.ast], ["Steals", (r) => r.stl], ["Blocks", (r) => r.blk],
    ["Offensive rebounds", (r) => r.oreb], ["Field goals made", (r) => r.fgm], ["Field-goal attempts", (r) => r.fga], ["Threes made", (r) => r.tpm],
    ["Three attempts", (r) => r.tpa], ["Free throws made", (r) => r.ftm], ["Minutes", (r) => Number(r.min || 0)], ["Plus / minus", (r) => r.pm],
    ["Turnovers", (r) => r.tov]];
  const buckets = [["Regular season", []], ["Playoffs", []], ["Other games", []]];
  for (const [title, items] of groups) {
    const b = title.startsWith("Regular") ? buckets[0][1] : title.startsWith("Playoffs") ? buckets[1][1] : buckets[2][1];
    for (const it of items) {
      const r = it.snap.teams.find((t) => t.name === team)?.box.find((x) => x.name === name);
      if (r && ((r.min || 0) > 0 || (r.fga || 0) > 0)) b.push({ it, r });
    }
  }
  const panels = buckets.filter(([, list]) => list.length).map(([title, list]) => {
    const rows = STATS.map(([label, fn]) => {
      let best = null;
      for (const g of list) { const v = fn(g.r); if (v != null && (best == null || v > best.v)) best = { v, g }; }
      if (!best) return null;
      const ties = list.filter((g) => fn(g.r) === best.v).length;
      const mine = best.g.it.snap.teams.find((t) => t.name === team), opp = best.g.it.snap.teams.find((t) => t.name !== team);
      const won = mine.score > (opp?.score ?? 0);
      const val = label === "Minutes" ? best.v.toFixed(1) : label === "Plus / minus" && best.v > 0 ? `+${best.v}` : best.v;
      return h("tr", { class: "pl-row", title: "Open this game", onclick: () => openGame(best.g.it) },
        h("td", { class: "l" }, label), h("td", { class: "pts" }, val),
        h("td", { class: "l" }, h("div", { class: "pcell" }, logoEl(identOf(opp?.name || "")), `${best.g.it.label} vs ${shortOf(opp?.name)}`)),
        h("td", { class: won ? "pm-pos" : "pm-neg" }, `${won ? "W" : "L"} ${mine.score}-${opp?.score ?? 0}`),
        h("td", { class: "muted" }, ties > 1 ? `${ties} times` : ""),
        h("td", {}, h("button", { class: "btn small", title: "Both teams' full box score for this game", onclick: (e) => { e.stopPropagation(); showBox(best.g.it); } }, "Box score")));
    }).filter(Boolean);
    return h("div", { class: "pp-group" }, h("h4", {}, `${title} highs · ${list.length} game${list.length === 1 ? "" : "s"}`),
      h("div", { class: "table-wrap" }, h("table", { class: "stats" },
        h("thead", {}, h("tr", {}, ["Stat", "High", "Game", "Result", "", ""].map((c, i) => h("th", { class: i === 0 || i === 2 ? "l" : "" }, c)))), h("tbody", {}, rows))));
  });
  const list = () => root.replaceChildren(...(panels.length ? panels : [h("div", { class: "empty" }, "No games for this player yet.")]));
  // a high's whole game: a regular-season game comes from the season box score (its snapshot only holds his own line); playoff and
  // watched games already carry both teams' full boxes
  async function showBox(it) {
    let b;
    if (it.gid != null) {
      b = await api.get(`/api/season/box?gid=${encodeURIComponent(it.gid)}`);
      if (b.error) { toast(b.error, "err"); return; }
    } else {
      b = { teams: it.snap.teams.map((t) => ({ ...identOf(t.name), name: t.name, score: t.score,
        players: (t.box || []).map((r) => ({ ...r, pos: r.pos || r.listed || "", min: Number(r.min || 0), st: !!(r.st ?? r.starter) })) })) };
    }
    root.replaceChildren(h("div", { class: "filters" }, h("button", { class: "btn", onclick: list }, "‹ Back to highs"),
      h("b", {}, `${it.label} · ${b.teams.map((t) => `${t.short || shortOf(t.name)} ${t.score}`).join("  –  ")}`)), fullBox(b, { player: name, team }));
  }
  list();
}

// Dean Oliver's four factors on offense and defense, with pace and the ratings: rank among the teams and the league average
const ordSuf = (n) => (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");
function fourFactorsPanel(ff) {
  const cell = (x, unit = "") => x ? h("td", { class: x.rank == null ? "" : x.rank <= Math.ceil(x.of / 3) ? "pm-pos" : x.rank > x.of - Math.ceil(x.of / 3) ? "pm-neg" : "" },
    `${x.value}${unit}`, x.rank != null ? h("div", { class: "muted", style: { fontSize: "11px", fontWeight: 400 } }, `${x.rank}${ordSuf(x.rank)} · lg ${x.league}${unit}`) : null) : h("td", {}, "–");
  const rows = [["Shooting (eFG%)", "off_efg", "def_efg", "%"], ["Turnovers (TOV%)", "off_tov", "def_tov", "%"], ["Offensive rebounding (ORB% / opp. ORB% as DRB%)", "off_orb", "def_drb", "%"], ["Free throws (FT per FGA)", "off_ftr", "def_ftr", "%"]];
  const tile = (k, x, unit = "") => h("div", { class: "tile" }, h("div", { class: "k" }, k), h("div", { class: "v" }, x ? `${k === "Net rating" && x.value > 0 ? "+" : ""}${x.value}${unit}` : "–"),
    x?.rank != null ? h("div", { class: "muted", style: { fontSize: "11px" } }, `rank ${x.rank} of ${x.of} · lg ${x.league}`) : x ? h("div", { class: "muted", style: { fontSize: "11px" } }, `lg ${x.league}`) : null);
  return h("div", { class: "pc-panel", style: { marginTop: "12px" } }, h("h4", {}, "Four factors"),
    h("div", { class: "muted", style: { fontSize: "12.5px", margin: "-2px 0 6px" } }, "How games are won (Dean Oliver): shooting, taking care of the ball, offensive rebounds and getting to the line, on offense and on defense. Green = top third of the league, red = bottom third. Ratings are points per 100 possessions."),
    h("div", { class: "stat-tiles", style: { marginBottom: "10px" } }, tile("Pace", ff.pace), tile("Off rating", ff.ortg), tile("Def rating", ff.drtg), tile("Net rating", ff.net)),
    h("div", { class: "table-wrap" }, h("table", { class: "stats" },
      h("thead", {}, h("tr", {}, ["Factor", "Offense", "Defense"].map((c, i) => h("th", { class: i === 0 ? "l" : "" }, c)))),
      h("tbody", {}, rows.map(([label, o, dk, unit]) => h("tr", {}, h("td", { class: "l" }, label), cell(ff[o], unit), cell(ff[dk], unit)))))));
}
// the team's lineups: five-man units, three-man combos and two-man pairings, filtered to the ones with / without a player
function lineupsPanel(L) {
  const st = { with: "", without: "" };
  const body = h("div", {});
  const pick = (label, key) => h("label", { class: "fsel" }, h("span", { class: "muted" }, label),
    h("select", { onchange: (e) => { st[key] = e.target.value; draw(); } }, ["", ...(L.players || [])].map((n) => h("option", { value: n }, n || "Anyone"))));
  const keep = (u) => (!st.with || u.players.includes(st.with)) && (!st.without || !u.players.includes(st.without));
  const draw = () => {
    const f = (L.fives || []).filter(keep), t = (L.trios || []).filter(keep), p = (L.pairs || []).filter(keep);
    const none = h("div", { class: "muted", style: { margin: "6px 2px" } }, "No units with that filter.");
    body.replaceChildren(
      f.length ? lineupTable("Five-man unit", f.slice(0, st.with || st.without ? 60 : 12), (u) => u.players.map(lastNameOf).join(" · ")) : none,
      h("div", { style: { marginTop: "10px" } }, t.length ? lineupTable("Three-man combo", t.slice(0, 20), (u) => u.players.map(lastNameOf).join(" · ")) : none),
      h("div", { style: { marginTop: "10px" } }, p.length ? lineupTable("Two-man pairing", p.slice(0, 20), (u) => u.players.join(" + ")) : none));
  };
  draw();
  return h("div", { class: "pc-panel", style: { marginTop: "12px" } }, h("h4", {}, "Lineups"),
    h("div", { class: "muted", style: { fontSize: "12.5px", margin: "-2px 0 6px" } }, `Most-used five-man units (${L.min_poss}+ possessions together), three-man combos (150+) and two-man pairings (100+): points scored and allowed per 100 possessions. Pick a player to see only the units with him, or without him. Click a header to rank.`),
    h("div", { class: "filters" }, pick("With", "with"), pick("Without", "without")), body);
}
// a lineup table (five-man units or two-man pairings) whose headers sort it: click a header to rank by it, again to flip the order
function lineupTable(firstCol, units, nameOf) {
  const keys = [null, "poss", "off", "def", "net"];
  let sort = { k: null, dir: -1 };
  const wrap = h("div", { class: "table-wrap" });
  const draw = () => {
    const list = [...units];
    if (sort.k) list.sort((a, b) => sort.dir * ((a[sort.k] ?? 0) - (b[sort.k] ?? 0)));
    else if (sort.dir === 1) list.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    const head = h("tr", {}, [firstCol, "Poss", "Off", "Def", "Net"].map((c, i) => h("th", {
      class: `sortable ${i === 0 ? "l" : ""} ${(sort.k === keys[i] && (i > 0 || sort.dir === 1)) ? "sorted" : ""}`,
      title: i === 3 ? "Points allowed per 100 possessions: first click ranks the best defense (lowest) first" : "Click to rank by this",
      onclick: () => {
        const k = keys[i];
        if (sort.k === k && (k || sort.dir === 1)) sort.dir = -sort.dir;
        else sort = { k, dir: k === "def" ? 1 : k ? -1 : 1 };   // defense: lower is better, so it starts lowest first; names start A-Z
        draw();
      } }, c, (sort.k === keys[i] && (i > 0 || sort.dir === 1)) ? (sort.dir < 0 ? " ▾" : " ▴") : "")));
    const body = list.map((u) => h("tr", {}, h("td", { class: "l" }, nameOf(u)), h("td", {}, u.poss), h("td", {}, u.off), h("td", {}, u.def),
      h("td", { class: u.net > 0 ? "pm-pos" : u.net < 0 ? "pm-neg" : "" }, u.net > 0 ? `+${u.net}` : u.net)));
    wrap.replaceChildren(h("table", { class: "stats" }, h("thead", {}, head), h("tbody", {}, body)));
  };
  draw();
  return wrap;
}
// averages keep one decimal even when they land on a whole number (JSON turns 12.0 into 12); counts such as games played stay whole
const COUNT_COLS = new Set(["GP", "G", "GS", "Gm", "W", "L", "Rank", "#"]);
const avgCell = (v, col) => (v == null ? "—" : typeof v === "number" && Number.isInteger(v) && !COUNT_COLS.has(col) ? v.toFixed(1) : v);
function renderStatsInto(root, data, opts = {}) {
  const st = (STX[root.id] ||= { rank: "Team order", flat: false, minGp: null, minMpg: null, minShots: 0, search: "", sort: { column: -1, direction: -1 } });
  if (data.reports) { root.replaceChildren(...Object.entries(data.reports).map(([title, text]) => h("details", {}, h("summary", {}, title.replaceAll("_", " ")), h("pre", {}, text)))); return; }
  const cols = data.columns || [];
  const colSig = cols.join("|");
  if (st.colSig !== colSig) { st.colSig = colSig; st.rank = "Team order"; st.flat = false; st.sort = { column: -1, direction: -1 }; }   // a different table: start from team order
  const hasPlayer = cols[1] === "Player";
  if (!hasPlayer) {   // awards etc.: plain table
    root.replaceChildren(data.rows.length ? h("table", { class: "stats" }, h("thead", {}, h("tr", {}, cols.map((c) => h("th", {}, c)))), h("tbody", {}, data.rows.map((r) => h("tr", {}, r.map((v) => h("td", {}, v ?? "—")))))) : h("div", { class: "empty" }, "Nothing here yet."));
    return;
  }
  const rerender = () => renderStatsInto(root, data, opts);
  const LABEL_COLS = ["Opponent", "Play type", "To", "Top play"];   // text columns: never a "rank by" choice
  const isPair = (i) => data.rows.some((r) => typeof r[i] === "string" && r[i].includes("·"));
  const hasPps = (i) => data.rows.some((r) => typeof r[i] === "string" && r[i].includes("PPS"));
  const hasPpp = (i) => data.rows.some((r) => typeof r[i] === "string" && r[i].includes("PPP"));   // "pts · plays · PPP" cells (points created)
  const rankCols = cols.slice(2).filter((c) => !LABEL_COLS.includes(c))
    .flatMap((c) => { const i = cols.indexOf(c); return isPair(i) ? (hasPpp(i) ? ["plays", "points created", "PPP (efficiency)", "assists"] : ["attempts", "makes", "FG%", ...(hasPps(i) ? ["PPS (efficiency)"] : [])]).map((m) => `${c} · ${m}`) : [c]; });
  const maxGp = Math.max(1, ...(data.gp || [1]));
  // qualifiers, NBA-style: 65 of 82 games (scaled to games played) and 15 minutes a game; for short sets (a game, a series) nobody is cut.
  // The defaults only apply to rankings (Rank by, a sorted column, one list); the team view lists full rosters unless you type a minimum.
  const defGp = maxGp >= 10 ? Math.round((65 / 82) * maxGp) : 0, defMpg = maxGp >= 10 ? 15 : 0;
  const hasMpg = Array.isArray(data.mpg) && data.mpg.length === data.rows.length;
  const playsMode = data.kind === "playcreated";
  const shotsColIdx = cols.indexOf(playsMode ? "Plays" : "Shots");
  const hasShotFilter = shotsColIdx >= 0 || cols.some((c, i) => i >= 2 && isPair(i));   // play-type style tables: made/attempts cells or a Shots total
  const ranked = st.flat || st.rank !== "Team order" || st.sort.column >= 0;
  const needGp = st.minGp ?? (ranked ? defGp : 0), needMpg = hasMpg && !hasShotFilter ? (st.minMpg ?? (ranked ? defMpg : 0)) : 0;
  // Play types: his own shots (Points) or every play he finished, his assists included (Pts created)
  const ptToggle = ["playtypes", "playcreated"].includes(data.kind) ? h("div", { class: "seg small", style: { alignSelf: "center" } },
    [["playtypes", "Points"], ["playcreated", "Pts created"]].map(([k, label]) => h("button", { class: data.kind === k ? "on" : "", title: k === "playtypes" ? "His own shots on each play type" : "Every play he finished on each play type: his shots plus his passes for an assist, and the points from both",
      onclick: () => { if (data.kind !== k) { $("#statsKind").value = k; $("#statsKind").dispatchEvent(new Event("change", { bubbles: true })); } } }, label))) : null;
  const controls = h("div", { class: "stx-controls" }, ptToggle,
    h("label", {}, h("span", {}, "Find"), h("input", { type: "search", placeholder: "Player name", value: st.search, oninput: (e) => { st.search = e.target.value.toLowerCase(); const pos = e.target.selectionStart; rerender(); const i = $(`#${root.id} .stx-controls input[type=search]`); i.focus(); i.setSelectionRange(pos, pos); } })),
    h("label", {}, h("span", {}, "Rank by"), h("select", { onchange: (e) => { st.rank = e.target.value; st.sort = { column: -1, direction: -1 }; rerender(); } }, ["Team order", ...rankCols].map((c) => h("option", { value: c, selected: c === st.rank }, c)))),
    h("label", { title: `Default ${defGp}: the NBA's 65 of 82 games, scaled to ${maxGp} games. Applies to rankings; the team view shows everyone unless you set it.` },
      h("span", {}, "Min games"), h("input", { type: "number", min: 0, max: maxGp, value: st.minGp ?? defGp, onchange: (e) => { st.minGp = Math.max(0, Number(e.target.value) || 0); rerender(); } })),
    hasMpg && !hasShotFilter ? h("label", { title: "Minutes per game. Default 15. Applies to rankings; the team view shows everyone unless you set it." },
      h("span", {}, "Min minutes"), h("input", { type: "number", min: 0, max: 48, value: st.minMpg ?? defMpg, onchange: (e) => { st.minMpg = Math.max(0, Number(e.target.value) || 0); rerender(); } })) : null,
    hasShotFilter ? h("label", { title: "Players with fewer shots drop out. Ranking or sorting by a play type counts his attempts in that play type; otherwise his total shots." },
      h("span", {}, playsMode ? "Min plays" : "Min shots"), h("input", { type: "number", min: 0, value: st.minShots, onchange: (e) => { st.minShots = Math.max(0, Number(e.target.value) || 0); rerender(); } })) : null,
    h("label", { class: "chk" }, h("input", { type: "checkbox", checked: st.flat, onchange: (e) => { st.flat = e.target.checked; rerender(); } }), h("span", {}, "One list (no team groups)")),
    h("span", { class: "stx-hint" }, `${maxGp > 1 ? `${maxGp} games played · ` : ""}${ranked && (needGp || needMpg) ? `ranked: ${[needGp ? `${needGp}+ games` : "", needMpg ? `${needMpg}+ min` : ""].filter(Boolean).join(", ")} · ` : ""}click a column to sort`));
  let items = data.rows.map((r, i) => ({ r, gp: data.gp?.[i] ?? maxGp, mpg: hasMpg ? data.mpg[i] : 48 }))
    .filter((x) => x.gp >= needGp && x.mpg >= needMpg && (!st.search || String(x.r[1]).toLowerCase().includes(st.search)));
  const pairRank = st.sort.column < 0 && st.rank.match(/^(.*) · (attempts|makes|FG%|PPS \(efficiency\)|plays|points created|PPP \(efficiency\)|assists)$/);
  const colIdx = st.sort.column >= 0 ? st.sort.column : (st.rank !== "Team order" ? cols.indexOf(pairRank ? pairRank[1] : st.rank) : -1);
  const dirn = st.sort.column >= 0 ? st.sort.direction : -1;
  // a "made/attempts · FG%" cell: rank by attempts, makes or FG% (FG% needs a real sample: 15% of the column's most attempts, at least 3)
  const pairParts = (v) => { const m = String(v ?? "").match(/(\d+)\/(\d+)/) || String(v ?? "").match(/(\d+) pts · (\d+) plays?/); return m ? [Number(m[1]), Number(m[2])] : [0, 0]; };
  // Min shots: his attempts in the play type being ranked or sorted (a made/attempts column), else his total shots
  const shotCountCol = colIdx >= 2 && isPair(colIdx) ? colIdx : shotsColIdx;
  if (hasShotFilter && st.minShots > 0 && shotCountCol >= 0) {
    const shotsOf = (r) => (shotCountCol === colIdx && isPair(colIdx) ? pairParts(r[shotCountCol])[1] : numOf(r[shotCountCol]));
    items = items.filter((x) => shotsOf(x.r) >= st.minShots);
  }
  const minAtt = pairRank ? Math.max(3, 0.15 * Math.max(0, ...items.map((x) => pairParts(x.r[colIdx])[1]))) : 0;
  const valOf = (v) => {
    if (!pairRank) return numOf(v);
    const [m, a] = pairParts(v);
    if (pairRank[2].startsWith("PPS") || pairRank[2].startsWith("PPP")) { const pp = String(v ?? "").match(/([\d.]+) PP[SP]/); return pp && a >= minAtt ? Number(pp[1]) : -1e9; }
    return pairRank[2] === "attempts" || pairRank[2] === "plays" ? a : pairRank[2] === "points created" || pairRank[2] === "makes" ? m : pairRank[2] === "assists" ? Number((String(v ?? "").match(/(\d+) ast/) || [0, 0])[1]) : (a >= minAtt ? m / a : -1e9);
  };
  const byCol = (a, b) => dirn * (valOf(a.r[colIdx]) - valOf(b.r[colIdx]));
  // team groups sort by minutes when there are minutes, else by the table's main count (TOTAL, FGA, AST, Shots)
  const defaultCol = Math.max(2, ["MPG", "MIN", "TOTAL", "FGA", "AST", "Shots"].map((c) => cols.indexOf(c)).find((i) => i >= 0) ?? 2);
  const flat = ranked;
  const showCol = (i) => i !== 0 || flat;
  const head = h("tr", {}, cols.map((label, i) => !showCol(i) ? null : h("th", { class: `sortable ${st.sort.column === i ? "sorted" : ""} ${i < 2 ? "l" : ""}`, onclick: () => { if (i === 0) { st.sort = { column: -1, direction: -1 }; st.rank = "Team order"; st.flat = false; } else st.sort = { column: i, direction: st.sort.column === i ? -st.sort.direction : (i === 1 ? 1 : -1) }; rerender(); } }, label, st.sort.column === i ? (st.sort.direction < 0 ? " ▾" : " ▴") : "")));
  const rowEl = (x, rank) => h("tr", { class: "clickable", title: data.open_tab ? "Click for his full breakdown" : "Click for full stats", onclick: () => openStatsPlayer(x.r[0], x.r[1], data.source, data.open_tab || "stats") }, x.r.map((v, i) => !showCol(i) ? null : h("td", { class: i < 2 ? "l" : "" }, i === 1 ? h("div", { class: "pcell" }, faceEl(v), h("span", { class: "pname" }, rank ? `${rank}. ${v}` : v))
    : i === 0 ? h("div", { class: "tcell" }, logoEl(identOf(v)), h("span", {}, identOf(v).short || v)) : (data.counts || []).includes(cols[i]) ? (v ?? "—") : avgCell(v, cols[i]))));
  const body = [];
  if (flat) {
    let list = [...items];
    if (colIdx >= 0) list.sort(byCol);
    list.forEach((x, i) => body.push(rowEl(x, st.rank !== "Team order" || st.sort.column >= 0 ? i + 1 : null)));
  } else {
    const by = new Map();
    items.forEach((x) => { (by.get(x.r[0]) || by.set(x.r[0], []).get(x.r[0])).push(x); });
    for (const [team, list] of by) {
      const id = identOf(team);
      body.push(h("tr", { class: "team-row" }, h("td", { colspan: cols.length - 1 }, h("div", { class: "tcell" }, logoEl(id), h("span", { class: "yr" }, id.year || ""), h("span", { class: "pname" }, id.short || team), h("span", { class: "muted" }, `${new Set(list.map((x) => x.r[1])).size} players`)))));
      (cols.length > 2 ? list.sort((a, b) => numOf(b.r[defaultCol]) - numOf(a.r[defaultCol])) : list).forEach((x) => body.push(rowEl(x, null)));   // a names-only table keeps the server's order
    }
  }
  const prev = root.querySelector(".stx-wrap");
  const left = prev ? prev.scrollLeft : 0, top = prev ? prev.scrollTop : 0;
  const wrap = h("div", { class: "table-wrap tall stx-wrap" }, body.length ? h("table", { class: "stats avg" }, h("thead", {}, head), h("tbody", {}, body)) : h("div", { class: "empty" }, "No stats for this selection yet. Start a game or choose another source."));
  root.replaceChildren(controls, ...(data.note ? [h("div", { class: "muted stx-note", style: { margin: "0 2px 8px", fontSize: "12.5px" } }, data.note)] : []), wrap);
  wrap.scrollLeft = left; wrap.scrollTop = top;
}
function renderStats() {
  if (!statsData) return;
  renderStatsInto($("#statsBody"), statsData);
}

// ───────────────────────── live shot map ─────────────────────────
// Every field-goal attempt arrives as a {"type":"shot"} event (shooter, zone, make or miss). The engine only knows the zone, so each dot is placed
// at a random point inside its zone, seeded by the shot's number so a reload draws the same map. Team A attacks the left basket, team B the right.
S.shots = [];
const SHOT_CHARTS = [];
const SC_GEO = { W: 1000, H: 600, X0: 30, Y0: 70, CW: 940, CH: 500, CY: 320, HX: 82.5 };
const hashStr = (s) => { let x = 2166136261; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); } return x >>> 0; };
const rng = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
function shotSpot(ev, side, spread = false) {
  const rnd = rng(hashStr(ev.player) ^ Math.imul(ev.n + 1, 2654435761));
  const { HX, CY, Y0, CH } = SC_GEO, HY = CY;
  const polar = (rMin, rMax, aMax) => { const r = rMin + (rMax - rMin) * Math.sqrt(rnd()), a = (rnd() * 2 - 1) * aMax; return [HX + r * Math.cos(a), HY + r * Math.sin(a)]; };
  let x, y;
  const z = ev.zone;
  // Inside the paint, like a real shot chart: a dense knot right at the rim, then floaters and short shots that thin out up the lane
  // toward the free-throw line, mostly inside the lane lines (10 units = 1 ft; the lane is 16 ft wide, the free-throw line 15 ft out).
  const inLane = (r0, span, curve, aMax, yMax) => {
    for (let k = 0; k < 14; k++) {
      const r = r0 + span * Math.pow(rnd(), curve), a = (rnd() * 2 - 1) * aMax;
      x = HX + r * Math.cos(a); y = HY + r * Math.sin(a);
      if (x >= 38 && Math.abs(y - HY) <= yMax) break;
    }
  };
  if (z === "dunk") inLane(0, 20, 1.3, 1.4, 60);
  else if (z === "rim") {
    // the engine says whether it was right at the rim (0-3 ft) or a floater / runner (3-10 ft+), from the player's real splits
    const q = ev.dist === "float" ? 0.8 : rnd() * 0.76;   // no distance tag: drawn at the cup like a layup (only a tagged floater goes up the lane)
    if (q < 0.6) inLane(3, 40, 1.9, 1.55, 70);   // at the basket: layups, putbacks, tips (within ~4 ft, most of them right at the rim)
    else if (q < 0.76) {                          // a dump-off or a big finishing along the edges: the baseline side of the lane and the blocks
      // in front of the backboard (it sits 4 ft off the baseline); only out wide, past the lane line, can a finish come from the baseline side
      const wide = rnd() < 0.25, dy = wide ? 80 + 22 * rnd() : 46 + 36 * rnd();
      x = wide ? 50 + 60 * rnd() : 78 + 70 * Math.pow(rnd(), 1.3); y = HY + (rnd() < 0.5 ? -1 : 1) * dy;
    }
    else inLane(42, 90, 1.5, 0.95, 88);           // a floater or short runner: about 4-13 ft, rarer the further out
  }
  else if (z === "post") inLane(35, 85, 1.3, 1.15, 96);   // post-ups and hooks: around the block, rarely past the lane lines
  else if (z === "post_fade") inLane(70, 80, 1.2, 1.35, 125);   // fadeaways off the block: 7-15 ft, the short corner to the edge of the lane
  else if (z === "three") {
    if (ev.loc === "deep" || ev.loc === "heatcheck" || ev.loc === "heave" || ev.loc === "logo") {
      // 10 units = 1 ft. A deep three is a Limitless-range look well behind the line (26-33 ft); a heat check can come from 28-35 ft;
      // only an end-of-quarter heave goes out near half court (38-44 ft, on its own half).
      // a top-tier Limitless shooter's logo three: 30-36 ft
      const [r0, span, curve, aMax] = ev.loc === "heave" ? [380, 60, 1, 0.5] : ev.loc === "heatcheck" ? [280, 70, 1.4, 0.9] : ev.loc === "logo" ? [300, 60, 1.2, 0.8] : [262, 70, 1.3, 1.0];
      for (let k = 0; k < 12; k++) { const r = r0 + span * Math.pow(rnd(), curve), a = (rnd() * 2 - 1) * aMax; x = HX + r * Math.cos(a); y = HY + r * Math.sin(a); if (y > Y0 + 12 && y < Y0 + CH - 12 && x < 492) break; }
    }
    else {
      // Every other three sits just behind the real line: the straight corner segment (to x = 172) or the arc, which meets it at about 1.18 rad.
      // Corner, wing and top share their edges, so the band has no gaps; a few untagged threes are 27-30 ft pull-ups.
      const BREAK = 1.18, sgn = ev.side === "L" ? -1 : ev.side === "R" ? 1 : rnd() < 0.5 ? -1 : 1;
      const kind = ev.loc === "corner" || ev.loc === "wing" || ev.loc === "top" ? ev.loc : (q => q < 0.2 ? "corner" : q < 0.62 ? "wing" : "top")(rnd());
      if (kind === "corner") { x = 34 + rnd() * 150; y = HY + sgn * (222 + rnd() * 24); }   // the corner runs to just past the break, so it meets the wing with no gap
      else {
        const far = !ev.loc && rnd() < 0.08, r = 240 + (far ? 30 + rnd() * 35 : 27 * Math.pow(rnd(), 1.3));
        const a = kind === "top" ? (rnd() * 2 - 1) * 0.42 : sgn * (0.42 + rnd() * (BREAK + 0.05 - 0.42));   // the wing reaches down to the break
        x = HX + r * Math.cos(a); y = HY + r * Math.sin(a);
        y = Math.max(Y0 + 4, Math.min(Y0 + CH - 4, y));
      }
    }
  } else if (z === "mid") {
    // Each midrange spot fills its whole slice of the floor, evenly: the elbow slice runs from the upper paint out to the arc, the wings from the
    // lane line to the arc, the baseline from beside the lane to the corner. No tight clusters and no empty bands between them.
    const side = ev.side === "L" ? -1 : ev.side === "R" ? 1 : rnd() < 0.5 ? -1 : 1, q = rnd(), want = ev.loc === "base" || ev.loc === "elbow" || ev.loc === "wing" ? ev.loc : q < 0.3 ? "base" : q < 0.5 ? "elbow" : "wing";
    const band = want === "elbow" ? [0, 0.62, 140, 234] : want === "wing" ? [0.62, 1.25, 90, 234] : [1.25, 1.95, 82, 234];
    if (ev.dist === "short") band[3] = Math.min(band[3], 172);                    // 10-16 ft jumper (a little slack so the bands meet)
    else if (ev.dist === "long") { band[2] = Math.max(band[2], 165); band[3] = 236; }   // 16 ft out to the arc
    if (ev.loc === "elbow" && ev.dist === "long") {
      // a long two from the top: straight out past the free-throw line, 17 ft to just inside the arc (was drawn at the elbow, leaving that band empty)
      const r = 172 + 62 * Math.sqrt(rnd()), a = (rnd() * 2 - 1) * 0.62;
      x = HX + r * Math.cos(a); y = HY + r * Math.sin(a);
    }
    else if (ev.loc === "elbow") {
      // A shot the engine tagged as an elbow jumper sits AT an elbow: the corner where the free-throw line meets the lane line (a few feet
      // around it, mostly just outside the lane), with an occasional one at the middle of the line. Not a wide slice out toward the arc.
      const ft = isFtLineShot(ev);   // the middle of the free-throw line, or one of the elbows (where the line meets the lane line)
      const dy = ft ? 62 * rnd() : 66 + 44 * rnd(), sgn = side;
      x = ft ? 222 + 46 * Math.pow(rnd(), 1.2) : 214 + 50 * Math.pow(rnd(), 1.3);
      y = HY + sgn * dy;
    }
    else for (let k = 0; k < 30; k++) {
      const a = (want === "elbow" ? (rnd() * 2 - 1) * band[1] : side * (band[0] + rnd() * (band[1] - band[0]))), r = want === "elbow" && ev.loc === "elbow" && ev.dist !== "long"
        ? band[2] + (band[3] - band[2]) * Math.pow(rnd(), 2.4)   // a free-throw-line jumper: bunched at the line, thinning out toward the arc (no empty band)
        : Math.sqrt(band[2] ** 2 + rnd() * (band[3] ** 2 - band[2] ** 2));
      x = HX + r * Math.cos(a); y = HY + r * Math.sin(a);
      const dyAbs = Math.abs(y - HY);
      if (x >= 36 && dyAbs <= 214 && !(x <= 222 && dyAbs <= 82)) break;   // on the floor, inside the three-point line, outside the paint (midrange is never in the lane)
    }
  } else { for (let k = 0; k < 10; k++) { [x, y] = polar(75, 225, 1.4); if (Math.abs(y - HY) <= 205) break; } }   // anything else: inside the arc
  return side ? [1000 - x, y] : [x, y];
}
// which of the twelve hotspot zones a placed shot is in (read off its drawn position, so the zone map always agrees with the X's and O's)
function shotZoneOf(ev, x, y) {
  const z = ev.zone;
  if (z === "rim" || z === "dunk") return Math.hypot(x - SC_GEO.HX, y - SC_GEO.CY) <= 40 ? "ra" : "paint";   // a floater or short pull-up away from the rim counts with the paint
  if (z === "post") return "paint";
  const dx = x - SC_GEO.HX, dy = y - SC_GEO.CY, ang = Math.atan2(Math.abs(dy), dx), side = ev.side || (dy > 0 ? "R" : "L");   // L = left of the basket as the zone map is drawn
  if (z === "mid" || z === "post_fade") {
    if (x <= 220 && Math.abs(dy) <= 80) return "paint";   // a short jumper or floater inside the lane counts with the paint
    return ang < 0.62 ? "elbow" : ang < 1.25 ? `mid_wing_${side}` : `baseline_${side}`;
  }
  if (z === "three") {
    if (ev.loc === "heave") return null;   // half-court heaves sit off the zone map
    if (x <= 172 && Math.abs(dy) > 220) return `corner3_${side}`;
    return ang < 0.42 ? "top3" : `wing3_${side}`;
  }
  return null;
}
function courtLines() {
  const { W, X0, Y0, CW, CH, CY, HX } = SC_GEO;
  const ln = 'stroke="#c9d3e6" stroke-opacity=".5" stroke-width="2" fill="none"';
  const half = (flip) => {
    const X = (v) => (flip ? W - v : v), arcX = X0 + 142;
    return `<path d="M ${X(X0)} ${Y0 + 30} L ${X(arcX)} ${Y0 + 30} A 237.5 237.5 0 0 ${flip ? 0 : 1} ${X(arcX)} ${Y0 + CH - 30} L ${X(X0)} ${Y0 + CH - 30}" ${ln}/>
      <rect x="${flip ? W - (X0 + 190) : X0}" y="${CY - 80}" width="190" height="160" ${ln}/>
      <path d="M ${X(X0 + 190)} ${CY - 60} A 60 60 0 0 ${flip ? 0 : 1} ${X(X0 + 190)} ${CY + 60}" ${ln}/>
      <path d="M ${X(HX)} ${CY - 40} A 40 40 0 0 ${flip ? 0 : 1} ${X(HX)} ${CY + 40}" ${ln}/>
      <line x1="${X(X0 + 40)}" y1="${CY - 30}" x2="${X(X0 + 40)}" y2="${CY + 30}" stroke="#e8edf6" stroke-width="3"/>
      <circle cx="${X(HX)}" cy="${CY}" r="7.5" stroke="#f5a524" stroke-width="3" fill="none"/>`;
  };
  return `<rect x="${X0}" y="${Y0}" width="${CW}" height="${CH}" rx="6" fill="#13203a" stroke="#c9d3e6" stroke-opacity=".6" stroke-width="2.5"/>
    <line x1="${W / 2}" y1="${Y0}" x2="${W / 2}" y2="${Y0 + CH}" ${ln}/><circle cx="${W / 2}" cy="${CY}" r="60" ${ln}/>${half(false)}${half(true)}`;
}
const NS = "http://www.w3.org/2000/svg";
const svgEl = (tag, attrs = {}) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
const teamSide = (name) => (S.identities?.[1]?.name === name ? 1 : 0);
// ---- heat map: gaussian density of shot locations drawn to a small canvas and stretched over the court (smooth, inferno colours)
const INFERNO = [[0, 0, 4], [31, 12, 72], [85, 15, 109], [136, 34, 106], [186, 54, 85], [227, 89, 51], [249, 140, 10], [249, 201, 50], [252, 255, 164]];
function infernoAt(t) {
  const f = clamp01(t) * (INFERNO.length - 1), i = Math.min(INFERNO.length - 2, Math.floor(f)), u = f - i;
  return INFERNO[i].map((c, k) => Math.round(c + (INFERNO[i + 1][k] - c) * u));
}
function heatImage(list, sideOf = (ev) => teamSide(ev.team)) {
  const { X0, Y0, CW, CH } = SC_GEO, CELL = 5, GW = Math.round(CW / CELL), GH = Math.round(CH / CELL), sig = 28 / CELL, rad = Math.ceil(sig * 3);
  const grid = new Float32Array(GW * GH);
  for (const ev of list) {
    const [x, y] = shotSpot(ev, sideOf(ev)), cx = (x - X0) / CELL, cy = (y - Y0) / CELL;
    for (let gy = Math.max(0, Math.floor(cy - rad)); gy <= Math.min(GH - 1, Math.ceil(cy + rad)); gy++)
      for (let gx = Math.max(0, Math.floor(cx - rad)); gx <= Math.min(GW - 1, Math.ceil(cx + rad)); gx++) grid[gy * GW + gx] += Math.exp(-((gx - cx) ** 2 + (gy - cy) ** 2) / (2 * sig * sig));
  }
  let max = 0; for (const v of grid) if (v > max) max = v;
  const cv = document.createElement("canvas"); cv.width = GW; cv.height = GH;
  const ctx = cv.getContext("2d"), img = ctx.createImageData(GW, GH);
  for (let i = 0; i < grid.length; i++) {
    const t = max ? Math.sqrt(grid[i] / max) : 0, [r, g, b] = infernoAt(t), o = i * 4;
    img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b; img.data[o + 3] = Math.round(255 * clamp01(t * 2.2) * 0.92);   // empty floor stays see-through
  }
  ctx.putImageData(img, 0, 0);
  return svgEl("image", { href: cv.toDataURL(), x: X0, y: Y0, width: CW, height: CH, preserveAspectRatio: "none", class: "heat-img" });
}
function mountShotChart(host, { big = false } = {}) {
  host = typeof host === "string" ? $(host) : host; if (!host) return;
  const st = { left: "all", right: "all", quarter: "all", result: "all", heat: false, drawn: 0, playersSig: "", game: "live" };
  // Earlier games of this matchup that the page watched keep their shots (S.gameShots), so the chart can show any of them.
  // In a series they are numbered as the series numbers them (from the bracket); otherwise by the page's own game count.
  const pairOf = (teams) => (teams || []).map((t) => t.name).sort().join("|");
  const pastGames = () => {
    const live = pairOf(S.live?.teams);
    if (!live) return [];
    const sr = (S.live?.teams || []).length === 2 ? seriesFor(S.live.teams[0].name, S.live.teams[1].name) : null;
    const sig = (teams) => (teams || []).map((t) => `${t.name}:${t.score}`).sort().join("|");
    return [...S.gameSnapshots.keys()].sort((a, b) => b - a).filter((n) => (S.gameShots.get(n) || []).length && pairOf(S.gameSnapshots.get(n)?.teams) === live).map((n) => {
      const snap = S.gameSnapshots.get(n);
      const hit = sr && (sr.games || []).find(([g]) => { const bx = sr.boxes?.[g] || sr.boxes?.[String(g)]; return bx && sig(bx) === sig(snap.teams); });
      const nick = (t) => (identOf(t.name).short || t.name).split(" ").pop();
      return { n, label: `Game ${hit ? hit[0] : n} · ${nick(snap.teams[0])} ${snap.teams[0].score} – ${snap.teams[1].score} ${nick(snap.teams[1])}`, snap };
    });
  };
  const pastSnap = () => (st.game === "live" ? null : S.gameSnapshots.get(st.game));
  const src = () => (st.game === "live" ? S.shots : S.gameShots.get(st.game) || []);
  const sideOf = (team) => { const snap = pastSnap(); return snap ? (snap.teams[1]?.name === team ? 1 : 0) : teamSide(team); };
  const identAt = (i) => { const snap = pastSnap(); return snap ? identOf(snap.teams[i]?.name) : S.identities?.[i]; };
  const svg = svgEl("svg", { viewBox: `0 0 ${SC_GEO.W} ${SC_GEO.H - 8}`, class: "court-svg shot-map" });
  svg.innerHTML = courtLines();
  const heat = svgEl("g", { class: "heat" }), dots = svgEl("g", { class: "dots" }); svg.append(dots); svg.insertBefore(heat, svg.firstChild.nextSibling ? svg.children[1] : null);
  const names = svgEl("g", { class: "court-names" }); svg.append(names);
  const sel = (key, opts) => h("select", { onchange: (e) => { st[key] = e.target.value; redraw(); } }, opts.map(([v, t]) => h("option", { value: v, selected: v === st[key] }, t)));
  const bar = h("div", { class: "filters sc-bar" });
  const statsL = h("div", { class: "sc-stats muted" }), statsR = h("div", { class: "sc-stats muted r" });
  const known = new Set(); let statsTimer = null;
  const scheduleStats = () => { if (statsTimer) return; statsTimer = setTimeout(() => { statsTimer = null; if (st.heat) redraw(); else updateStats(src().filter(passes)); }, 80); };   // once per burst, not once per shot
  const legend = h("div", { class: "sc-legend" }, h("span", { class: "lg make" }, "◯ make"), h("span", { class: "lg miss" }, "✕ miss"));
  host.replaceChildren(bar, svg, h("div", { class: "sc-foot" }, statsL, legend, statsR));
  const sidePick = (ev) => (sideOf(ev.team) ? st.right : st.left);
  const passes = (ev) => sidePick(ev) !== "none" && (sidePick(ev) === "all" || ev.player === sidePick(ev))
    && (st.quarter === "all" || (st.quarter === "OT" ? ev.period >= 5 : ev.period === Number(st.quarter))) && (st.result === "all" || (st.result === "make") === ev.made);
  function dot(ev, animate) {
    const [x, y] = shotSpot(ev, sideOf(ev.team));
    // the outer group holds the spot; the pop animation runs on the inner one (a CSS transform on the outer group would replace its
    // translate, drawing every new shot at the court's top-left corner until the animation ended)
    const g = svgEl("g", { transform: `translate(${x.toFixed(1)} ${y.toFixed(1)})`, class: `shot ${ev.made ? "make" : "miss"}${animate ? " fresh" : ""}` });
    const mk = svgEl("g", { class: "mark" });
    g.append(mk);
    mk.append(svgEl("circle", { r: 11, class: "hit" }));   // the whole marker answers the hover, not just its outline
    if (ev.made) { mk.append(svgEl("circle", { r: 8, class: "ring" })); if (animate) mk.append(svgEl("circle", { r: 8, class: "pulse" })); }
    else mk.append(svgEl("path", { d: "M-6 -6 L6 6 M6 -6 L-6 6", class: "x" }));
    if (animate) {
      const pts = ev.made ? (ev.zone === "three" ? "+3" : "+2") : "";
      if (pts) { const t = svgEl("text", { class: "floater", y: -12, "text-anchor": "middle" }); t.textContent = pts; g.append(t); setTimeout(() => t.remove(), 1500); }
      setTimeout(() => g.classList.remove("fresh"), 1400);
    }
    g.setAttribute("data-n", ev.n);
    const clk = Number(ev.clock), per = Number(ev.period);
    const when = `${per >= 5 ? (per === 5 ? "OT" : `OT${per - 4}`) : `Q${per || "?"}`} ${Number.isFinite(clk) ? `${Math.floor(clk / 60)}:${String(Math.floor(clk % 60)).padStart(2, "0")}` : ""}`.trim();
    const sc = Array.isArray(ev.score) ? ` · ${identAt(0)?.short || "A"} ${ev.score[0]} – ${ev.score[1]} ${identAt(1)?.short || "B"}` : "";
    const zoneName = shotZoneName(ev.zone, ev);
    setTip(g, ev.player, [`${ev.made ? "Made" : "Missed"} ${zoneName} · ${ev.when || when}`, sc.replace(/^ · /, "")], ev.made ? "make" : "miss");
    dots.querySelectorAll(".shot.latest").forEach((el) => el.classList.remove("latest"));
    g.classList.add("latest");
    dots.append(g);
    while (dots.childNodes.length > 420) dots.firstChild.remove();
  }
  // one line under each half of the court, for whatever that half is showing (the whole team or one player)
  function updateStats(list) {
    const fg = (arr) => `${arr.filter((e) => e.made).length}/${arr.length}`;
    const line = (arr, side) => {
      const pick = side ? st.right : st.left;
      if (pick === "none") return "";
      if (!arr.length) return "No shots yet.";
      const by = (z) => arr.filter((e) => e.zone === z || (z === "post" && e.zone === "post_fade"));   // post fades count as post shots, like the box score
      return `FG ${fg(arr)} · 3PT ${fg(by("three"))} · rim ${fg([...by("rim"), ...by("dunk")])} · mid ${fg(by("mid"))} · post ${fg(by("post"))}`;
    };
    statsL.textContent = line(list.filter((e) => !sideOf(e.team)), 0);
    statsR.textContent = line(list.filter((e) => sideOf(e.team)), 1);
  }
  function redraw() {
    dots.replaceChildren(); heat.replaceChildren();
    const list = src().filter(passes);
    if (st.heat) heat.append(heatImage(list));   // smooth shot-frequency map: hottest where the most shots are taken
    else for (const ev of list.slice(-420)) dot(ev, false);
    updateStats(list); st.drawn = src().length;
    known.clear(); src().forEach((e) => known.add(e.player));
  }
  function refreshControls() {
    const games = pastGames();
    if (st.game !== "live" && !games.some((g) => g.n === st.game)) st.game = "live";
    const roster = (side) => [...new Set(src().filter((e) => sideOf(e.team) === side).map((e) => e.player))].sort();
    const left = roster(0), right = roster(1);
    const sig = left.join("|") + "#" + right.join("|") + (S.identities?.[0]?.short || "") + "#" + games.map((g) => g.n).join(",") + "#" + st.game;
    if (sig === st.playersSig) return; st.playersSig = sig;
    if (!["all", "none"].includes(st.left) && !left.includes(st.left)) st.left = "all";
    if (!["all", "none"].includes(st.right) && !right.includes(st.right)) st.right = "all";
    const pick = (key, side, players) => {   // this half of the court: the whole team, one player, or nothing
      const nm = identAt(side)?.short || (side ? "Team B" : "Team A");
      return h("label", { class: "fsel sc-side" }, h("span", { class: "muted" }, side ? "Right side" : "Left side"),
        sel(key, [["all", `${nm} · whole team`], ...players.map((n) => [n, n]), ["none", `Hide ${nm}`]]));
    };
    const gamePick = games.length ? h("select", { class: "sc-game", onchange: (e) => { st.game = e.target.value === "live" ? "live" : Number(e.target.value); st.left = st.right = "all"; chart.redraw(); } },
      h("option", { value: "live", selected: st.game === "live" }, "Live game"), games.map((g) => h("option", { value: String(g.n), selected: st.game === g.n }, g.label))) : null;
    bar.replaceChildren(gamePick || [], pick("left", 0, left), pick("right", 1, right),
      sel("quarter", [["all", "All quarters"], ["1", "Q1"], ["2", "Q2"], ["3", "Q3"], ["4", "Q4"], ["OT", "OT"]]), sel("result", [["all", "Makes & misses"], ["make", "Makes"], ["miss", "Misses"]]),
      h("label", { class: "chk" }, h("input", { type: "checkbox", checked: st.heat, onchange: (e) => { st.heat = e.target.checked; redraw(); } }), " Heat map"));
    names.replaceChildren();
    [0, 1].forEach((i) => { const t = svgEl("text", { x: i ? 970 : 30, y: 50, "text-anchor": i ? "end" : "start", class: "court-team", fill: identAt(i)?.color || "#a7b2c5" }); t.textContent = identAt(i)?.short || ""; names.append(t); });
  }
  const chart = {
    add(ev, animate) {
      if (st.game !== "live") return;   // looking at an earlier game: the live shots wait until "Live game" is picked again
      if (!known.has(ev.player)) { known.add(ev.player); st.playersSig = ""; refreshControls(); }
      if (!st.heat && passes(ev)) dot(ev, animate);
      scheduleStats();
    },
    redraw() { st.playersSig = ""; refreshControls(); redraw(); },
  };
  SHOT_CHARTS.push(chart); refreshControls(); redraw();
  return chart;
}
function addShot(ev, animate) {
  S.shots.push(ev); if (S.shots.length > 3000) S.shots.shift();
  if (ev.made && animate) S.recentScores[ev.player] = { pts: ev.zone === "three" ? 3 : 2, at: performance.now() };
  const calm = animate && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  for (const c of SHOT_CHARTS) c.add(ev, calm);
}
const redrawShotCharts = () => SHOT_CHARTS.forEach((c) => c.redraw());

// ---- Shots tab (Tk): shot diet / defense diet / matchup defense
const SH = { mode: "Shot Diet", game: "All Games", quarter: "All Quarters", team: "All Teams", defender: "All Defenders", guarded: "All Guarded", rank: "Team order", rankStat: "Made", minAtt: "", minDef: "", source: "Season", data: null };
async function loadShots2() {
  const q = new URLSearchParams({ mode: SH.mode, game: SH.game, quarter: SH.quarter, team: SH.team, defender: SH.defender, guarded: SH.guarded, rank: SH.rank, rankStat: SH.rankStat, minAtt: SH.minAtt, minDef: SH.minDef, source: SH.source });
  SH.data = await api.get(`/api/shots?${q}`);
  if (SH.data.source) SH.source = SH.data.source;
  renderShots2();
}
function renderShots2() {
  const d = SH.data; if (!d) return;
  for (const scope of $$(".sh-scope")) paintShots(scope, d);
}
function paintShots(scope, d) {
  const filtersEl = scope.querySelector(".sh-filters"), tableEl = scope.querySelector(".sh-table");
  const sel = (label, key, opts, show = true) => !show ? null : h("label", { class: "fsel" }, h("span", { class: "muted" }, label),
    h("select", { onchange: (e) => { SH[key] = e.target.value; loadShots2(); } }, opts.map((o) => h("option", { value: o.v ?? o, selected: (o.v ?? o) === SH[key] }, o.t ?? o))));
  const rankable = SH.mode !== "Matchup Defense";
  filtersEl.replaceChildren(...[
    sel("Type", "mode", d.modes), sel("Game", "game", d.games), SH.mode === "Shot Diet" ? sel("Quarter", "quarter", ["All Quarters", "Q1", "Q2", "Q3", "Q4", "OT"]) : null,
    sel("Team", "team", [{ v: "All Teams", t: "All Teams" }, ...d.teams.map((t) => ({ v: t, t }))]),
    SH.mode === "Matchup Defense" ? sel("Defender", "defender", [{ v: "All Defenders", t: "All Defenders" }, ...d.defenders.map((t) => ({ v: t, t }))]) : null,
    SH.mode === "Matchup Defense" ? sel("Guarded", "guarded", [{ v: "All Guarded", t: "All Guarded" }, ...d.guarded.map((t) => ({ v: t, t }))]) : null,
    rankable ? sel("Rank by", "rank", ["Team order", ...d.rankKeys]) : null, rankable ? sel("Rank on", "rankStat", ["Made", "Attempted", "Percentage"]) : null,
    rankable ? h("label", { class: "fsel" }, h("span", { class: "muted" }, SH.mode === "Defense Diet" ? "Min defended (blank = auto)" : "Min att (blank = NBA min)"),
      h("input", { value: SH[SH.mode === "Defense Diet" ? "minDef" : "minAtt"], style: { width: "110px" }, placeholder: "auto", onchange: (e) => { SH[SH.mode === "Defense Diet" ? "minDef" : "minAtt"] = e.target.value; loadShots2(); } })) : null,
    sel("Show", "source", d.sources)].filter(Boolean));   // replaceChildren would print a null as the word "null"
  if (!d.rows.length) { tableEl.replaceChildren(h("div", { class: "empty" }, d.note || "Shot data appears once games are played.")); return; }
  const prev = tableEl.querySelector(".table-wrap"), left = prev?.scrollLeft || 0, top = prev?.scrollTop || 0;
  const wrap = h("div", { class: "table-wrap tall" }, h("table", { class: "stats avg" }, h("thead", {}, h("tr", {}, d.columns.map((c, i) => h("th", { class: i < (SH.mode === "Matchup Defense" ? 3 : 2) ? "l" : "" }, c)))),
    h("tbody", {}, d.rows.map((r) => h("tr", { class: `${r.kind === "team" ? "team-row" : ""} clickable`, title: r.kind === "team" ? "Click for the team card" : "Click for full stats",
      onclick: () => (r.kind === "team" ? openTeamCard(r.cells[0]) : openStatsPlayer(r.cells[0], String(r.cells[1]).replace(/^\d+\.\s*/, ""), SH.source || "Season")) },
      r.cells.map((c, i) => h("td", { class: i < (SH.mode === "Matchup Defense" ? 3 : 2) ? "l" : "" }, i === 0 ? (identOf(c).short ? `${identOf(c).year || ""} ${identOf(c).short}`.trim() : c)
        : i === 1 && r.kind !== "team" && c ? h("div", { class: "pcell" }, faceEl(String(c).replace(/^\d+\.\s*/, "")), h("span", { class: "pname" }, c)) : c)))))));
  tableEl.replaceChildren(wrap); wrap.scrollLeft = left; wrap.scrollTop = top;
}

// ───────────────────────── trade offers (the season pauses until you answer) ─────────────────────────
function showTradePrompt(pr) {
  document.getElementById("tradeModal")?.remove();
  if (!pr || !pr.kind) return;
  const respond = async (action) => {
    try {
      const r = await api.post("/api/trade/respond", { action });
      document.getElementById("tradeModal")?.remove();
      if (action === "negotiate" && r.preset) { window.__tradePreset = r.preset; $('#nav [data-view=draft]').click(); }
    } catch (e) { toast(e.message, "err"); }
  };
  const box = pr.kind === "deadline"
    ? h("div", { class: "tm-box" }, h("h2", {}, "Trade deadline"), h("p", { class: "muted" }, `Game ${pr.completed} of ${pr.total}. The season is paused for your last trades: after you resume, nothing can be traded this year.`),
        h("div", { class: "tm-actions" }, h("button", { class: "btn", onclick: () => { document.getElementById("tradeModal")?.remove(); window.__tradeWait = true; $('#nav [data-view=draft]').click(); } }, "Open the trade window"),
          h("button", { class: "btn primary", onclick: () => respond("resume") }, "Finish: resume the season")))
    : h("div", { class: "tm-box" }, h("div", { class: "tm-kicker" }, "Trade offer · the season is paused"), h("h2", {}, `${pr.ai_team} want ${(pr.user_gives || [])[0] || "a player"}`), h("p", { class: "muted" }, pr.pitch || ""),
        h("div", { class: "tm-deal" }, h("div", {}, h("div", { class: "muted" }, "You send"), (pr.send || pr.user_gives || []).map((x) => h("div", { class: "tm-p" }, x))),
          h("div", { class: "tm-arrow" }, "⇄"), h("div", {}, h("div", { class: "muted" }, "You receive"), (pr.receive || pr.ai_gives || []).map((x) => h("div", { class: "tm-p" }, x)))),
        h("p", { class: "muted" }, `Effect on your top-ten rotation value: ${pr.user_change >= 0 ? "+" : ""}${(100 * (pr.user_change || 0)).toFixed(1)}%`),
        h("div", { class: "tm-actions" }, h("button", { class: "btn primary", onclick: () => respond("accept") }, "Accept"), h("button", { class: "btn", onclick: () => respond("negotiate") }, "Negotiate"), h("button", { class: "btn", onclick: () => respond("reject") }, "Reject")),
        h("p", { class: "muted", style: { fontSize: "12px" } }, "Negotiate opens the trade screen with this deal filled in; the season stays paused until you press Resume."));
  document.body.append(h("div", { id: "tradeModal", class: "tm-backdrop" }, box));
}

// ───────────────────────── Create Team / Create Player / Edit Player (the Tk dialogs) ─────────────────────────
function bldModal(title, wide = true, onClose = null) {
  document.querySelector(".pp-back.bld")?.remove();
  const close = () => { try { onClose?.(); } catch { /* keep closing */ } back.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const status = h("span", { class: "bld-status" });
  const body = h("div", { class: "bld-body" });
  const card = h("div", { class: `pp-card bld-card${wide ? " wide" : ""}`, role: "dialog" }, h("button", { class: "pp-x", onclick: close, title: "Close" }, "✕"),
    h("div", { class: "bld-head" }, h("h2", {}, title), status), body);
  const back = h("div", { class: "pp-back bld", onclick: (e) => { if (e.target === back) close(); } }, card);
  document.body.append(back); document.addEventListener("keydown", onKey);
  return { body, close, setStatus: (t, kind = "") => { status.textContent = t; status.className = `bld-status ${kind}`; } };
}
function bldBusy() { if (S.active) { toast("Finish or clear the current sim first.", "err"); return true; } return false; }

// A half-built team is kept when the dialog closes (click outside, ✕, Close, Escape) and comes back next time it opens, even after a refresh.
const TEAM_DRAFT_KEY = "bld.teamDraft";
const readTeamDraft = () => { try { return JSON.parse(localStorage.getItem(TEAM_DRAFT_KEY) || "null"); } catch { return null; } };
const writeTeamDraft = (d) => { try { d ? localStorage.setItem(TEAM_DRAFT_KEY, JSON.stringify(d)) : localStorage.removeItem(TEAM_DRAFT_KEY); } catch { /* storage blocked */ } };
async function openTeamBuilder() {
  if (bldBusy()) return;
  const draft = readTeamDraft();
  const st = { pool: [], sel: -1, version: null, roster: draft?.roster || [], rsel: -1, hideCustom: !!draft?.hideCustom, search: draft?.search || "" };
  let created = false;
  // saved after every change (each player added, removed, moved or re-positioned, the name, the search), and again on close
  const saveDraft = () => { if (!created) writeTeamDraft({ name: nameIn.value, roster: st.roster, search: st.search, hideCustom: st.hideCustom }); };
  const m = bldModal("Create Custom Team", true, () => saveDraft());
  const customCount = S.meta.teams.filter((t) => t.custom).length;
  const nameIn = h("input", { class: "bld-in", value: draft?.name || `Custom Team ${customCount + 1}`, "aria-label": "Team name" });
  const searchIn = h("input", { class: "bld-in", type: "search", placeholder: "Search name, team or position", value: st.search });
  const hideBtn = h("button", { class: "btn", onclick: () => { st.hideCustom = !st.hideCustom; hideBtn.textContent = st.hideCustom ? "Show Custom Players" : "Hide Custom Players"; loadPool(); } }, st.hideCustom ? "Show Custom Players" : "Hide Custom Players");
  const versionSel = h("select", { class: "bld-in", onchange: () => { st.version = poolVersions().find((v) => v.id === versionSel.value) || null; preview(); } });
  const poolList = h("div", { class: "bld-list" }), rosterList = h("div", { class: "bld-list" });
  const previewBox = h("pre", { class: "bld-preview" }, "Select a player to view ratings.");
  const posSel = h("select", { class: "bld-in small", onchange: () => setPosition() }, ["PG", "SG", "SF", "PF", "C"].map((p) => h("option", { value: p }, p)));
  const poolVersions = () => st.pool[st.sel]?.versions || [];
  const ready = () => m.setStatus(`${st.roster.length} selected. First 5 are starters; move players and set positions before Create Team.`);

  const preview = async () => {
    if (!st.version) { previewBox.textContent = "Select a player to view ratings."; return; }
    const d = await api.get(`/api/builder/preview?id=${encodeURIComponent(st.version.id)}`);
    previewBox.textContent = d.text || "";
  };
  const pickPool = (i) => {
    st.sel = i;
    const vs = poolVersions();
    versionSel.replaceChildren(...vs.map((v) => h("option", { value: v.id }, v.label)));
    st.version = vs[0] || null;
    poolList.querySelectorAll(".bld-row").forEach((r, j) => r.classList.toggle("on", j === i));
    preview();
  };
  // every player in the pool (1,000+): rows are added 120 at a time as you scroll toward the bottom, so the list opens quickly
  let shown = 0;
  const poolRow = (p, i) => h("div", { class: `bld-row${i === st.sel ? " on" : ""}`, onclick: () => pickPool(i), ondblclick: () => { pickPool(i); add(); } },
    faceEl(p.name), h("span", { class: "nm" }, p.name), h("span", { class: "pos" }, p.pos), h("span", { class: "ovr" }, `OVR ${p.ovr}`), h("span", { class: "src" }, p.source));
  const morePool = () => {
    const next = Math.min(st.pool.length, shown + 120);
    poolList.querySelector(".bld-more")?.remove();
    for (let i = shown; i < next; i++) poolList.append(poolRow(st.pool[i], i));
    shown = next;
    if (shown < st.pool.length) poolList.append(h("div", { class: "bld-more muted" }, `Showing ${shown} of ${st.pool.length} · scroll for more`));
  };
  const renderPool = () => {
    poolList.replaceChildren(); shown = 0; poolList.scrollTop = 0;
    if (!st.pool.length) { poolList.append(h("div", { class: "empty" }, "No players match that search.")); return; }
    morePool();
  };
  poolList.addEventListener("scroll", () => { if (shown < st.pool.length && poolList.scrollTop + poolList.clientHeight > poolList.scrollHeight - 200) morePool(); });
  let searchTimer = null;
  const loadPool = async () => {
    const d = await api.get(`/api/builder/pool?search=${encodeURIComponent(st.search)}&hide=${st.hideCustom ? 1 : 0}`);
    st.pool = d.players || []; st.sel = -1; renderPool();
    if (st.pool.length) pickPool(0); else { versionSel.replaceChildren(); st.version = null; preview(); }
    m.setStatus(`${st.roster.length} selected. Pick 5-10 players; choose the version, then Add Player.`);
  };
  nameIn.addEventListener("input", saveDraft);
  hideBtn.addEventListener("click", saveDraft);
  searchIn.addEventListener("input", () => { st.search = searchIn.value; saveDraft(); clearTimeout(searchTimer); searchTimer = setTimeout(loadPool, 180); });

  // drag a roster row up or down to reorder (the first five start)
  let dragFrom = -1;
  const dropAt = (e, i) => { const r = e.currentTarget.getBoundingClientRect(); return e.clientY > r.top + r.height / 2 ? i + 1 : i; };
  const clearMarks = () => rosterList.querySelectorAll(".drop-before, .drop-after").forEach((el) => el.classList.remove("drop-before", "drop-after"));
  const renderRoster = () => {
    rosterList.replaceChildren(...st.roster.map((p, i) => h("div", { class: `bld-row${i === st.rsel ? " on" : ""}`, draggable: "true", title: "Drag to reorder",
      onclick: () => pickRoster(i), ondblclick: () => { pickRoster(i); remove(); },
      ondragstart: (e) => { dragFrom = i; e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", String(i)); } catch { /* old browsers */ } e.currentTarget.classList.add("dragging"); },
      ondragend: (e) => { e.currentTarget.classList.remove("dragging"); clearMarks(); dragFrom = -1; },
      ondragover: (e) => { if (dragFrom < 0) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; clearMarks(); e.currentTarget.classList.add(dropAt(e, i) > i ? "drop-after" : "drop-before"); },
      ondrop: (e) => {
        e.preventDefault(); clearMarks();
        if (dragFrom < 0) return;
        let to = dropAt(e, i);
        const [moved] = st.roster.splice(dragFrom, 1);
        if (to > dragFrom) to -= 1;
        st.roster.splice(to, 0, moved); st.rsel = to; dragFrom = -1; renderRoster();
        m.setStatus(`${moved.name} moved to #${to + 1}${to < 5 ? " (starter)" : " (bench)"}.`);
      } },
      h("span", { class: "idx" }, `${i + 1}.`), h("span", { class: `role ${i < 5 ? "st" : ""}` }, i < 5 ? "STARTER" : "BENCH"), faceEl(p.name),
      h("span", { class: "nm" }, p.name), h("span", { class: "pos" }, p.pos), h("span", { class: "ovr" }, `OVR ${p.ovr}`), h("span", { class: "src" }, p.source))));
    if (!st.roster.length) rosterList.append(h("div", { class: "empty" }, "Add 5-10 players. The first five start."));
    saveDraft();
  };
  const pickRoster = (i) => { st.rsel = i; posSel.value = st.roster[i]?.pos || "SF"; renderRoster(); };
  const add = () => {
    if (!st.version) { m.setStatus("Pick a player from the fantasy pool first.", "err"); return; }
    if (st.roster.length >= 10) { m.setStatus("Custom teams are capped at 10 players.", "err"); return; }
    const v = st.version;
    st.roster.push({ id: v.id, name: v.name, pos: v.pos, ovr: v.ovr, source: v.source });
    st.rsel = st.roster.length - 1; posSel.value = v.pos; renderRoster();
    m.setStatus(`${v.name} added. Move him into the first five to start, or change his position.`);
  };
  const remove = () => {
    if (st.rsel < 0 || !st.roster[st.rsel]) { m.setStatus("Pick a roster player to remove.", "err"); return; }
    st.roster.splice(st.rsel, 1); st.rsel = Math.min(st.rsel, st.roster.length - 1); renderRoster(); ready();
  };
  const move = (d) => {
    const i = st.rsel, j = Math.max(0, Math.min(st.roster.length - 1, i + d));
    if (i < 0 || i === j) return;
    [st.roster[i], st.roster[j]] = [st.roster[j], st.roster[i]]; st.rsel = j; renderRoster();
  };
  const setPosition = () => {
    const p = st.roster[st.rsel];
    if (!p) { m.setStatus("Pick a roster player before changing position.", "err"); return; }
    p.pos = posSel.value; renderRoster();
    m.setStatus(`${p.name} will play ${p.pos}. First five roster slots are starters.`);
  };
  const autoFill = async () => {
    const d = await api.get(`/api/builder/pool?search=&hide=0`);
    for (const p of d.players || []) {
      if (st.roster.length >= 10) break;
      if (st.roster.some((r) => r.name === p.name)) continue;
      const v = p.versions[0];
      st.roster.push({ id: v.id, name: v.name, pos: v.pos, ovr: v.ovr, source: v.source });
    }
    renderRoster(); ready();
  };
  const create = async () => {
    if (st.roster.length < 5) { m.setStatus("Pick at least 5 players before creating the team.", "err"); return; }
    try {
      const d = await api.post("/api/builder/team", { name: nameIn.value, players: st.roster.map((p) => ({ id: p.id, position: p.pos })) });
      S.meta = await api.get("/api/meta");
      const t = S.meta.teams.find((x) => x.name === d.name);
      if (t && S.pickers?.[0]) { S.pickers[0].set(t); S.teamA = t.name; }
      toast(`${d.name} is now available in the team dropdowns.`, "ok");
      created = true; writeTeamDraft(null);   // the team is made: start the next one fresh
      m.close();
    } catch (e) { m.setStatus(e.message, "err"); }
  };

  m.body.append(
    h("div", { class: "bld-row2" }, h("label", { class: "bld-lab" }, "Team Name"), nameIn),
    h("div", { class: "bld-cols" },
      h("div", {}, h("div", { class: "bld-sub" }, "Fantasy Pool"), h("div", { class: "bld-tools" }, searchIn, hideBtn), poolList),
      h("div", {}, h("div", { class: "bld-sub" }, "Your Custom Roster"), h("div", { class: "bld-tools" }, versionSel), rosterList)),
    previewBox,
    h("div", { class: "bld-actions" },
      h("button", { class: "btn", onclick: add }, "Add Player"), h("button", { class: "btn", onclick: remove }, "Remove"),
      h("button", { class: "btn", onclick: () => move(-1) }, "Move Up"), h("button", { class: "btn", onclick: () => move(1) }, "Move Down"),
      h("label", { class: "bld-lab" }, "Position"), posSel, h("button", { class: "btn", onclick: setPosition }, "Set Position"),
      h("button", { class: "btn", onclick: autoFill }, "Auto Fill 10"),
      h("span", { class: "grow" }), h("button", { class: "btn", onclick: m.close }, "Close"), h("button", { class: "btn primary", onclick: create }, "Create Team")));
  renderRoster();
  if (draft?.roster?.length) m.setStatus(`Picked up where you left off: ${draft.roster.length} player${draft.roster.length === 1 ? "" : "s"} on the roster.`);
  else m.setStatus("Loading the fantasy pool…");
  await loadPool();
  searchIn.focus();
}

async function openPlayerCreator(index = null) {
  if (bldBusy()) return;
  const meta = await api.get("/api/builder/meta");
  let form = null;
  if (index != null) {
    form = await api.get(`/api/builder/player?index=${index}`);
    if (form.error) { toast(form.error, "err"); return; }
  }
  const editing = form != null;
  const m = bldModal(editing ? "Edit Player" : "Create Player");
  m.setStatus(`Created players save to ${meta.path}`);
  const nameIn = h("input", { class: "bld-in", value: form?.name ?? "Custom Player" });
  const posSel = h("select", { class: "bld-in" }, meta.positions.map((p) => h("option", { value: p, selected: p === (form?.position ?? "SG") }, p)));
  const inputs = {};
  const cell = (label, el) => h("label", { class: "bld-field" }, h("span", {}, label), el);
  const grid = h("div", { class: "bld-grid" }, cell("Name", nameIn), cell("Position", posSel),
    ...meta.fields.map((f) => { inputs[f.key] = h("input", { class: "bld-in", type: "number", min: 0, max: 100, value: form?.values?.[f.key] ?? f.default }); return cell(f.label, inputs[f.key]); }));
  const feetSel = h("select", { class: "bld-in small" }, [5, 6, 7].map((n) => h("option", { value: n, selected: n === (form?.feet ?? 6) }, n)));
  const inchSel = h("select", { class: "bld-in small" }, [...Array(12).keys()].map((n) => h("option", { value: n, selected: n === (form?.inches ?? 6) }, n)));
  const badgeSel = h("select", { class: "bld-in" }, h("option", { value: "" }, "Pick a badge…"), meta.badges.map((b) => h("option", { value: b.code }, b.label)));
  const levelSel = h("select", { class: "bld-in" }, meta.levels.map((l) => h("option", { value: l }, l)));
  const chosenSel = h("select", { class: "bld-in" });
  const goSel = h("select", { class: "bld-in" }, meta.goTo.map((g) => h("option", { value: g.code, selected: g.code === (form?.goTo ?? "") }, g.label)));
  const previewBox = h("pre", { class: "bld-preview tall" }, "…");
  const badges = (form?.badges || []).map((b) => ({ ...b }));
  const labelOf = (code) => meta.badges.find((b) => b.code === code)?.label || code;
  const renderBadges = () => {
    const keep = chosenSel.value;
    chosenSel.replaceChildren(...(badges.length ? badges.map((b) => h("option", { value: b.code }, `${labelOf(b.code)} (${b.level})`)) : [h("option", { value: "" }, "No extra badges")]));
    if (badges.some((b) => b.code === keep)) chosenSel.value = keep;
  };
  const record = () => ({ index, name: nameIn.value, position: posSel.value, feet: Number(feetSel.value), inches: Number(inchSel.value), badges, goTo: goSel.value,
    values: Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value])) });
  let pvTimer = null;
  const preview = async () => {
    const r = await fetch("/api/builder/player/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(record()) });
    const d = await r.json().catch(() => ({}));
    previewBox.textContent = d.text || "Could not build that player. Check the name and ratings.";
    return d;
  };
  const later = () => { clearTimeout(pvTimer); pvTimer = setTimeout(preview, 250); };
  const addBadge = () => {
    const code = badgeSel.value;
    if (!code) return;
    const level = levelSel.value || "Bronze";
    const at = badges.findIndex((b) => b.code === code);
    if (at >= 0) badges.splice(at, 1);
    badges.push({ code, level }); renderBadges(); chosenSel.value = code;
    m.setStatus(`Added extra badge: ${labelOf(code)} (${level})`);
    badgeSel.value = ""; levelSel.value = "Bronze"; preview();
  };
  const removeBadge = () => {
    const at = badges.findIndex((b) => b.code === chosenSel.value);
    if (at < 0) { m.setStatus("Pick an extra badge to remove.", "err"); return; }
    const [b] = badges.splice(at, 1); renderBadges(); m.setStatus(`Removed extra badge: ${labelOf(b.code)} (${b.level})`); preview();
  };
  const clearBadges = () => { badges.length = 0; renderBadges(); m.setStatus("Cleared all extra badges."); preview(); };
  const save = async () => {
    try {
      const d = await api.post("/api/builder/player/save", record());
      m.setStatus(`${d.verb} ${d.name}. Reopen Create Team to see the updated pool.`, "ok");
      toast(`${d.verb} player: ${d.name}`, "ok");
      if (!editing) { index = null; }
    } catch (e) { m.setStatus(e.message, "err"); }
  };
  posSel.addEventListener("change", async () => { const d = await preview(); m.setStatus(`${posSel.value} secondary positions auto-set to ${d.secondary || "-"}.`); });
  goSel.addEventListener("change", () => { m.setStatus(`Go-to shot set to ${goSel.selectedOptions[0]?.textContent || "Auto"}.`); preview(); });
  badgeSel.addEventListener("change", addBadge);
  [nameIn, feetSel, inchSel, ...Object.values(inputs)].forEach((el) => el.addEventListener("input", later));
  [feetSel, inchSel].forEach((el) => el.addEventListener("change", later));
  m.body.append(grid,
    h("div", { class: "bld-grid extras" },
      cell("Height", h("div", { class: "bld-inline" }, feetSel, h("span", {}, "ft"), inchSel, h("span", {}, "in"))),
      cell("Go-To Shot", goSel), cell("Badge Level", levelSel), cell("Extra Badge", badgeSel), cell("Selected Extras", chosenSel)),
    previewBox,
    h("div", { class: "bld-actions" },
      h("button", { class: "btn", onclick: addBadge }, "Add Badge"), h("button", { class: "btn", onclick: removeBadge }, "Remove Badge"),
      h("button", { class: "btn", onclick: clearBadges }, "Clear Badges"), h("button", { class: "btn", onclick: preview }, "Preview Stats"),
      h("button", { class: "btn primary", onclick: save }, editing ? "Save Changes" : "Save Player"),
      h("span", { class: "grow" }), h("button", { class: "btn", onclick: m.close }, "Close")));
  renderBadges(); preview();
}

async function openPlayerEditPicker() {
  if (bldBusy()) return;
  const meta = await api.get("/api/builder/meta");
  if (!meta.players.length) { toast("No custom players yet. Use Create Player first.", "err"); return; }
  const m = bldModal("Edit Player", false);
  m.setStatus("Choose a custom player to edit");
  let sel = 0;
  const list = h("div", { class: "bld-list" });
  const render = () => list.replaceChildren(...meta.players.map((p, i) => h("div", { class: `bld-row${i === sel ? " on" : ""}`, onclick: () => { sel = i; render(); }, ondblclick: () => { sel = i; edit(); } },
    faceEl(p.name), h("span", { class: "nm" }, p.name), h("span", { class: "pos" }, p.pos))));
  const edit = () => { m.close(); openPlayerCreator(meta.players[sel].index); };
  m.body.append(list, h("div", { class: "bld-actions" }, h("button", { class: "btn primary", onclick: edit }, "Edit Selected"), h("span", { class: "grow" }), h("button", { class: "btn", onclick: m.close }, "Close")));
  render();
}

// ───────────────────────── boot ─────────────────────────
async function boot() {
  S.meta = await api.get("/api/meta");
  mountShotChart("#liveShotChart"); mountShotChart("#shotMapHost");
  const modeSel = $("#mode");
  // the year seasons live on the Modes screen as buttons now, so the dropdown stays short
  const YEAR_SEASON = /^(\d{4}) season/;
  for (const m of S.meta.modes) { if (YEAR_SEASON.test(m.name) || m.name === "Custom 16-team playoffs") continue; modeSel.append(h("option", { value: m.name, disabled: !m.ready }, m.ready ? m.name : `${m.name} (Tk app for now)`)); }
  // one dropdown of every full-season year, with a Run button
  const yearModes = S.meta.modes.filter((m) => YEAR_SEASON.test(m.name) && m.ready).sort((x, y) => x.name.localeCompare(y.name));
  const yearSel = h("select", { id: "seasonYearPick", "aria-label": "Season year" }, yearModes.map((m, i) => h("option", { value: m.name, selected: i === yearModes.length - 1 }, `${m.name.match(YEAR_SEASON)[1]} season`)));
  $("#seasonPresets").replaceChildren(yearSel, h("button", { class: "btn primary", onclick: () => startSpecial(yearSel.value) }, "Run season"));
  const pickTeams = async (kind) => {
    const d = await api.get("/api/teams/strength");
    let chosen;
    if (kind === "franchise") {   // the single best team-year of each franchise
      const seen = new Map();
      d.teams.forEach((t) => { if (!seen.has(t.franchise)) seen.set(t.franchise, t.name); });
      chosen = [...seen.values()].slice(0, 30);
    } else {
      // The strongest 30, but a franchise's near-duplicate seasons (2017 / 2018 / 2019 Warriors) count once: walking down the ranking, a team is skipped
      // when the same franchise already has a stronger pick within SIMILAR_YEARS. Far-apart eras of one franchise (1987 and 2001 Lakers) can both stay.
      const SIMILAR_YEARS = 3, picked = [];
      for (const t of d.teams) {
        const yr = parseInt(t.name, 10);
        if (picked.some((p) => p.franchise === t.franchise && Math.abs(p.yr - yr) <= SIMILAR_YEARS)) continue;
        picked.push({ name: t.name, franchise: t.franchise, yr });
        if (picked.length === 30) break;
      }
      chosen = picked.map((p) => p.name);
    }
    customSelected.clear(); chosen.forEach((n) => customSelected.add(n)); renderCustomTeams();
    toast(`${chosen.length} teams selected${kind === "franchise" ? " (the best team of each franchise)" : " (the 30 strongest, one per franchise era)"}. Press Run 30-team season to play them.`, "ok");
  };
  $("#strong30").addEventListener("click", () => pickTeams("top").catch((e) => toast(e.message, "err")));
  $("#bestPerFranchise").addEventListener("click", () => pickTeams("franchise").catch((e) => toast(e.message, "err")));
  const syncMode = () => {
    S.mode = modeSel.value;
    const seasonal = isSeasonMode(S.mode);
    $$("#setup .field.grow, #setup .vs").forEach((el) => { el.style.display = seasonal ? "none" : ""; });
    $("#start").lastChild.textContent = seasonal ? " Start season" : " Tip off";
  };
  modeSel.addEventListener("change", syncMode);

  $("#bldTeam")?.addEventListener("click", openTeamBuilder);
  $("#bldPlayer")?.addEventListener("click", () => openPlayerCreator());
  $("#bldEdit")?.addEventListener("click", openPlayerEditPicker);
  const pickA = makePicker($("#pickA"), (t) => { S.teamA = t.name; });
  const pickB = makePicker($("#pickB"), (t) => { S.teamB = t.name; });
  const preferred = S.meta.teams.filter((t) => t.year === "2027");
  const first = preferred[0] || S.meta.teams[0], second = preferred[1] || S.meta.teams[1];
  S.teamA = first.name; S.teamB = second.name;
  pickA.set(first); pickB.set(second);
  S.pickers = [pickA, pickB];
  CD.picker = makePicker($("#pickCards"), (t) => loadRoster(t.name));
  CD.picker.set(first);
  for (const sel of [$("#oneTeamA"), $("#oneTeamB")]) sel.append(...S.meta.teams.map((t)=>h("option",{value:t.name},t.name)));
  $("#oneTeamA").value=first.name; $("#oneTeamB").value=second.name;
  await fillOnePlayers("A"); await fillOnePlayers("B"); renderCustomTeams();

  $$("#rules button").forEach((b) => b.addEventListener("click", () => {
    $$("#rules button").forEach((x) => x.classList.toggle("on", x === b)); S.rules = b.dataset.v;
  }));
  $("#start").addEventListener("click", async () => {
    if(S.mode === "1-on-1") {$('#nav [data-view="one"]').click(); return;}
    if(S.mode.startsWith("Custom ")) {   // custom seasons / playoffs start from the team picker, not from here
      $('#nav [data-view="modes"]').click();
      toast(S.mode.startsWith("Custom season") ? "Pick 30 teams below (or Select strongest 30), then press Run 30-team season." : "Pick 16 teams below, then start the custom playoffs.", "ok");
      return;
    }
    if(S.mode.startsWith("Fantasy draft")) {$('#nav [data-view="draft"]').click();}
    try { await api.post("/api/start", { mode: S.mode, teamA: S.teamA, teamB: S.teamB, rules: S.rules }); }
    catch (err) { toast(err.message, "err"); }
  });
  $$("#seasonTabs button").forEach((b) => b.addEventListener("click", () => {
    $$("#seasonTabs button").forEach((x) => x.classList.toggle("on", x === b)); SE.tab = b.dataset.v; refreshSeason();
  }));
  $$("#brView button").forEach((b) => b.addEventListener("click", () => {
    $$("#brView button").forEach((x) => x.classList.toggle("on", x === b)); BR.view = b.dataset.v; renderBracket();
  }));
  $("#nextPost").addEventListener("click", async () => {
    try { await api.post("/api/start", { mode: "Next", teamA: "", teamB: "", rules: S.rules }); } catch (err) { toast(err.message, "err"); }
  });
  $("#pause").addEventListener("click", () => api.post("/api/control", { action: "pause" }).catch((e) => toast(e.message, "err")));
  const speeds = [0.5, 0.75, 1, 1.5, 2, 3, 5, 10, 20];
  const stepSpeed = (dir) => {
    let i = speeds.findIndex((s) => s >= S.speed - 1e-6); if (i < 0) i = speeds.length - 1;
    const next = speeds[Math.max(0, Math.min(speeds.length - 1, i + dir))];
    api.post("/api/control", { action: "speed", value: next }).catch((e) => toast(e.message, "err"));
  };
  $("#slower").addEventListener("click", () => stepSpeed(-1));
  $("#faster").addEventListener("click", () => stepSpeed(1));
  $$("[data-jump]").forEach((b) => b.addEventListener("click", () => api.post("/api/control", { action: "jump", value: b.dataset.jump }).catch((e) => toast(e.message, "err"))));
  $("#simPlayoffs").addEventListener("click", () => api.post("/api/control", { action: "simPlayoffs" }).catch((e) => toast(e.message, "err")));
  $("#pbpPop").addEventListener("click", () => pbpFloatOpen(!PF.open));
  try { if (JSON.parse(localStorage.getItem("pbpFloat") || "{}").open) pbpFloatOpen(true); } catch {}
  $("#simSeries").addEventListener("click", () => api.post("/api/control", { action: "simSeries" }).catch((e) => toast(e.message, "err")));
  $$('[data-coach]').forEach((b)=>b.addEventListener('click',async()=>{try{await api.post('/api/coach',{action:b.dataset.coach,team:CO.team});await loadCoach();}catch(e){toast(e.message,'err');}}));
  $("#lineupReload")?.addEventListener("click", () => loadLineup(true).catch((e) => toast(e.message, "err")));
  $("#lineupSave").addEventListener("click",()=>saveLineup(false).catch((e)=>toast(e.message,"err")));
  $("#lineupReset").addEventListener("click",()=>saveLineup(true).catch((e)=>toast(e.message,"err")));
  $$('[data-fantasy]').forEach((b)=>b.addEventListener('click',()=>startSpecial(b.dataset.fantasy==='2027'?'Fantasy draft: 2027 players (season + playoffs)':b.dataset.fantasy==='all'?'Fantasy draft: all-time (season + playoffs)':'Fantasy draft playoffs')));
  $("#tradeRefresh").addEventListener("click",loadTrades);
  $("#clearCustom").addEventListener("click",()=>{customSelected.clear();renderCustomTeams();});
  $("#customSeason").addEventListener("click",()=>startSpecial("Custom season (82 games)",{teams:[...customSelected]}));
  $("#olympics").addEventListener("click",()=>startSpecial("Olympic tournament"));
  $("#oneTeamA").addEventListener("change",()=>fillOnePlayers("A")); $("#oneTeamB").addEventListener("change",()=>fillOnePlayers("B"));
  $("#oneStart").addEventListener("click",()=>startSpecial("1-on-1",{teamA:$("#oneTeamA").value,playerA:$("#onePlayerA").value,teamB:$("#oneTeamB").value,playerB:$("#onePlayerB").value,target:11,winBy:2}));
  $$("#statsTabs button").forEach((b) => b.addEventListener("click", () => {
    $$("#statsTabs button").forEach((x) => x.classList.toggle("on", x === b));
    $("#statsKind").value = b.dataset.k; $("#statsKind").dispatchEvent(new Event("change", { bubbles: true }));
  }));
  $("#statsRefresh").addEventListener("click",()=>loadStats().catch(e=>toast(e.message,"err")));
  for(const id of ["statsKind","statsSource","statsTeam","statsQuarter"]) $("#"+id).addEventListener("change",(e)=>{e.target.blur();statsSignature="";statsSort.column=-1;loadStats().catch(e=>toast(e.message,"err"));});   // blur: a picked dropdown should not hold off the live refresh
  $("#statsSearch").addEventListener("input",renderStats);

  $$("#feedFilter button").forEach((b) => b.addEventListener("click", () => {
    $$("#feedFilter button").forEach((x) => x.classList.toggle("on", x === b)); S.feedFilter = b.dataset.v;
    $("#rawlog").classList.toggle("hidden", S.feedFilter !== "raw");
    syncLatestButton();
    $("#feed").classList.toggle("hidden", S.feedFilter === "raw");
    $$("#feed .ev").forEach((el) => el.dataset.kind && applyFeedFilter(el));
  }));
  $$("#boxTeam button").forEach((b) => b.addEventListener("click", () => {
    $$("#boxTeam button").forEach((x) => x.classList.toggle("on", x === b)); S.boxTeam = Number(b.dataset.v); renderBox();
  }));
  $("#boxGame")?.addEventListener("change", (e) => { S.boxGame = e.target.value === "live" ? "live" : Number(e.target.value); renderBox(); });
  $("#boxGame")?.addEventListener("focus", refreshBoxSeries);
  $$("#nav .nav-item[data-view]").forEach((b) => b.addEventListener("click", () => {
    $$("#nav .nav-item").forEach((x) => x.classList.toggle("active", x === b));
    $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${b.dataset.view}`));
    if (PF.el) PF.el.style.display = b.dataset.view === "draft" ? "none" : "";   // the pop-out play-by-play stays out of the way while drafting
    if (b.dataset.view === "box") { renderBox(); refreshBoxSeries(); }
    if (b.dataset.view === "flow") renderFlow("#flowBig", 420);
    if (b.dataset.view === "season") refreshSeason();
    if (b.dataset.view === "shottab") loadShots2().catch((e) => toast(e.message, "err"));
    if (b.dataset.view === "stats") loadStats().catch(e=>toast(e.message,"err"));
    if (b.dataset.view === "bracket") refreshBracket();
    if (b.dataset.view === "cards" && !CD.data) loadRoster(S.teamA);
    if (["qtr", "pcard", "shots"].includes(b.dataset.view)) refreshGameViews();
    if (b.dataset.view === "comp") loadCompare();
    if (b.dataset.view === "coach") loadCoach();
    if (b.dataset.view === "ratings") loadRatingsView();
    if (b.dataset.view === "lineup") loadLineup();
    if (b.dataset.view === "draft") { loadDraft(); loadTrades(); }
    if (b.dataset.view === "modes") renderCustomTeams();
    if (b.dataset.view === "broadcast") loadBroadcast();
  }));
  document.addEventListener("keydown", (e) => {
    if (e.target.matches("input, select, textarea")) return;
    if (e.code === "Space") { e.preventDefault(); $("#pause").click(); }
  });

  renderScoreboard(); renderCourt(); renderCompare(); renderFlow("#flowMini", 320);
  connect();
  setInterval(()=>{ const view=$(".view.active")?.id; if(view==="view-coach")loadCoach(); else if(view==="view-draft")loadDraft(); else if(view==="view-broadcast")loadBroadcast(); },1000);
}

boot().catch((err) => toast(`Could not load: ${err.message}`, "err"));

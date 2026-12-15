import { createStore, isCloud, DEFAULT_SETTINGS } from "./store.js?v=44";

const TYPES = {
  spot: { label: "景點", icon: "" },
  food: { label: "美食", icon: "" },
  expo: { label: "展覽", icon: "" },
  beauty: { label: "醫美", icon: "" },
};
const SUBS = {
  spot: ["購物", "歷史文化", "拍照打卡", "公園市集"],
};
const CATS = ["餐飲", "交通", "住宿", "門票", "購物", "醫美", "其他"];
const $ = (s) => document.querySelector(s);
const esc = (s = "") => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const krwFmt = (n) => "₩" + Math.round(n).toLocaleString();
const twdFmt = (n) => "NT$" + Math.round(n).toLocaleString();

const ls = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};

const state = {
  room: new URLSearchParams(location.search).get("room") || ls.get("kt:room") || "",
  me: ls.get("kt:me") === null ? null : Number(ls.get("kt:me")),
  tab: "list",
  type: "all",
  q: "",
  closed: new Set(),
  mine: false,
  exDate: "",
  exStatus: "all",
  sub: "",
  page: null,
  day: 1,
  data: { places: [], expenses: [], settings: { ...DEFAULT_SETTINGS } },
};
let store = null;

// ---------- 工具 ----------
const naverUrl = (p) => (p.url && /^https?:\/\//.test(p.url) ? p.url : `https://map.naver.com/p/search/${encodeURIComponent(p.name + (p.area ? " " + p.area : ""))}`);
const members = () => state.data.settings.members;
const nameOf = (i) => members()[i] ?? "?";
const votesOf = (p) => (p.votes || []).length;
const twdOf = (e) => (e.currency === "TWD" ? e.amount : e.krw * state.data.settings.rate);
const toKrw = (amount, cur) => (cur === "KRW" ? amount : amount / state.data.settings.rate);

function dayLabel(i) {
  const s = state.data.settings.startDate;
  if (!s) return `第 ${i} 天`;
  const d = new Date(s + "T00:00:00");
  d.setDate(d.getDate() + i - 1);
  return `D${i} · ${d.getMonth() + 1}/${d.getDate()}`;
}

// 每筆支出:除了付款人以外的分攤者,各自欠付款人一份。paid 記錄「已經還給付款人」的人。
const partsOf = (e) => (e.participants?.length ? e.participants : members().map((_, i) => i));
const debtsOf = (e) => partsOf(e).filter((p) => p !== e.payer).map((m) => ({ m, amt: twdOf(e) / partsOf(e).length }));
const paidOf = (e) => (e.settled ? new Set(debtsOf(e).map((d) => d.m)) : new Set(e.paid || []));
const isDone = (e) => { const p = paidOf(e); return debtsOf(e).every((d) => p.has(d.m)); };

// 兩兩對帳:每一對成員之間的未結金額(互相抵銷後),每一行都能對應回明細
function settlement() {
  const pairs = {};
  for (const e of state.data.expenses) {
    const paid = paidOf(e);
    for (const d of debtsOf(e)) {
      const a = d.m, b = e.payer, lo = Math.min(a, b), hi = Math.max(a, b), sg = a === lo ? 1 : -1;
      const r = (pairs[lo + "-" + hi] ||= { lo, hi, open: 0, done: 0, openN: 0, doneN: 0 });
      if (paid.has(a)) { r.done += sg * d.amt; r.doneN++; } else { r.open += sg * d.amt; r.openN++; }
    }
  }
  const open = [], done = [];
  for (const r of Object.values(pairs)) {
    if (r.openN) open.push({ from: r.open >= 0 ? r.lo : r.hi, to: r.open >= 0 ? r.hi : r.lo, amt: Math.abs(r.open), lo: r.lo, hi: r.hi });
    else if (Math.abs(r.done) >= 1) done.push({ from: r.done >= 0 ? r.lo : r.hi, to: r.done >= 0 ? r.hi : r.lo, amt: Math.abs(r.done), lo: r.lo, hi: r.hi });
  }
  open.sort((x, y) => y.amt - x.amt);
  done.sort((x, y) => y.amt - x.amt);
  return { open, done };
}

// 改變一批支出裡某些人的已付狀態;回傳復原用的函式
function setPaid(changes) {
  const prev = [];
  for (const [id, who, v] of changes) {
    const e = byId("expenses", id);
    if (!e) continue;
    prev.push([id, { paid: e.paid || [], settled: !!e.settled }]);
    const s = paidOf(e);
    who.forEach((m) => (v ? s.add(m) : s.delete(m)));
    store.update("expenses", id, { paid: [...s], settled: debtsOf(e).every((d) => s.has(d.m)) });
  }
  return () => prev.forEach(([id, p]) => store.update("expenses", id, p));
}

// ---------- 提示 ----------
let toastTimer = null;
function toast(msg, undo) {
  let t = $("#toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; t.setAttribute("role", "status"); document.body.append(t); }
  t.innerHTML = `<span>${esc(msg)}</span>${undo ? `<button data-a="undo">復原</button>` : ""}`;
  t.className = "show";
  t._undo = undo || null;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), undo ? 6000 : 2200);
}
function warn(sel, msg) {
  toast(msg);
  const el = $(sel);
  if (el) { el.focus(); el.classList.add("bad"); el.addEventListener("input", () => el.classList.remove("bad"), { once: true }); }
}

// ---------- 畫面 ----------
function render() {
  if (state.dragging) { state.pendingRender = true; return; }
  const app = $("#app");
  if (!state.room) return (app.innerHTML = gateRoom());
  if (state.me === null || state.me >= members().length) return (app.innerHTML = gateMe());
  if (state.data.error) return (app.innerHTML = `<div class="gate"><h1>連不上資料庫</h1><p class="meta">請檢查網路,或確認 Firebase 的規則設定。</p><div class="actions"><button class="btn pri" onclick="location.reload()">重新整理</button></div></div>`);
  if (state.data.ready === false) return (app.innerHTML = `<div class="gate"><p class="meta">載入中…</p></div>`);
  const PAGES = { trip: ["本次旅遊資訊", pageTrip], rank: ["大家感興趣的排名", pageRank], effort: ["心力小表", pageEffort] };
  const pg = PAGES[state.page];
  const body = pg ? pg[1]() : { list: viewList, plan: viewPlan, money: viewMoney, set: viewSettings }[state.tab]();
  const title = esc(state.data.settings.title || "Korea Trip");
  document.title = state.data.settings.title || "Korea Trip";
  app.innerHTML = `
    ${pg ? `<header class="top"><button class="back" data-a="back" aria-label="返回">${BACK}<span>返回</span></button><h1>${pg[0]}</h1><span style="width:56px"></span></header>`
         : `<header class="top home"><h1>${title}</h1><button class="me" data-a="openEffort" aria-label="心力小表">我是 ${esc(nameOf(state.me))}</button></header>`}
    ${isCloud ? "" : `<div class="banner">尚未連線雲端:目前的內容只存在這支手機,朋友看不到,也不會同步。</div>`}
    ${body}
    ${!pg && state.tab === "list" ? `<button class="fab" data-a="addPlace" aria-label="新增">新增</button>` : ""}
    ${!pg && state.tab === "money" ? `<button class="fab" data-a="addExpense" aria-label="記一筆">記一筆</button>` : ""}
    <nav class="tabs">
      ${[["list", "清單"], ["plan", "行程"], ["money", "記帳"], ["set", "設定"]].map(([k, l]) => `<button data-a="tab" data-v="${k}" class="${state.tab === k ? "on" : ""}">${l}</button>`).join("")}
    </nav>`;
}

function gateRoom() {
  return `<div class="gate"><h1>Korea Trip</h1><p class="meta">輸入邀請碼,進入你們共用的房間。<br>第一次使用的人,自己取一組、再告訴其他人就可以。</p>
    <input id="roomIn" placeholder="邀請碼,例如 seoul-xk29q" autocapitalize="off" autocomplete="off" enterkeyhint="go">
    <div class="actions"><button class="btn pri" data-a="enterRoom">進入</button></div></div>`;
}
function gateMe() {
  return `<div class="gate"><h1>你是哪一位?</h1><p class="meta">選擇後,愛心和記帳會記在你的名字下。之後可以點右上角切換。</p><div class="members">
    ${members().map((m, i) => `<button class="btn" data-a="pickMe" data-v="${i}">${esc(m)}</button>`).join("")}</div></div>`;
}

const HEART = `<svg class="heart" viewBox="0 0 24 24" width="16" height="16"><path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 5 6.4 5c2 0 3.7 1.1 5.6 3.2C13.900 6.100 15.600 5 17.600 5 21 5 23.100 8.400 21.600 11.800 19.500 16.400 12 21 12 21z"/></svg>`;
const BACK = `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const XICON = `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;
const sheetHead = (title) => `<div class="shead"><h3>${title}</h3><button class="x" data-a="close" aria-label="關閉">${XICON}</button></div>`;

const refLabel = (u) => {
  try {
    const h = new URL(u).hostname.replace(/^www\./, "");
    const map = [[/instagram/, "Instagram"], [/threads/, "Threads"], [/youtu/, "YouTube"], [/facebook|fb\./, "Facebook"], [/tiktok/, "TikTok"], [/xiaohongshu|xhslink/, "小紅書"], [/naver/, "Naver 部落格"]];
    return (map.find(([r]) => r.test(h)) || [0, h])[1];
  } catch { return "參考連結"; }
};
const extractUrl = (t) => (String(t).match(/https?:\/\/[^\s<>"'）)]+/i) || [""])[0];
const fixUrl = (u) => {
  const x = /\s/.test(u) ? extractUrl(u) || u.trim() : u;
  return x && !/^https?:\/\//i.test(x) ? "https://" + x : x;
};
function nameFromShare(t) {
  const lines = String(t).split(/\n/).map((l) => l.trim()).filter((l) => l && !/https?:\/\//i.test(l) && !/^\[.*\]$/.test(l));
  return lines[0] || "";
}

function placeCard(p, rank) {
  const t = TYPES[p.type] || TYPES.spot;
  const voted = (p.votes || []).includes(state.me);
  return `<div class="sw"><div class="card">
    <div class="row between"><h3>${rank ? `<span class="rankno">${rank}</span>` : ""}${esc(p.name)}</h3>
      <button class="heartbtn ${voted ? "on" : ""}" data-a="vote" data-id="${p.id}" aria-pressed="${voted}" aria-label="${voted ? "取消感興趣" : "我有興趣"}">${HEART}<span>${votesOf(p)}</span></button></div>
    <div class="meta"><span class="tag">${t.label}${p.sub ? " · " + esc(p.sub) : ""}</span> ${p.area ? esc(p.area) : ""}</div>
    ${p.note ? `<div class="note">${esc(p.note)}</div>` : ""}
    <div class="meta">${votesOf(p) ? "感興趣:" + (p.votes || []).map((v) => esc(nameOf(v))).join("、") : "還沒有人按愛心"}</div>
    <div class="row" style="margin-top:10px">
      <a class="btn sm pri" href="${esc(naverUrl(p))}" target="_blank" rel="noopener" style="text-decoration:none">前往 Naver Map</a>
      ${p.ref && /^https?:\/\//.test(p.ref) ? `<a class="btn sm" href="${esc(p.ref)}" target="_blank" rel="noopener" style="text-decoration:none">${esc(refLabel(p.ref))}</a>` : ""}
      <button class="btn sm push" data-a="editPlace" data-id="${p.id}">編輯</button></div></div></div>`;
}

function filteredPlaces() {
  const q = state.q.trim().toLowerCase();
  return state.data.places
    .filter((p) => state.type === "all" || p.type === state.type)
    .filter((p) => !state.sub || p.sub === state.sub)
    .filter((p) => !state.mine || p.by === state.me)
    .filter((p) => !q || [p.name, p.area, p.note, p.sub].some((x) => (x || "").toLowerCase().includes(q)))
    .sort((a, b) => b.createdAt - a.createdAt);
}
function listBody() {
  const ps = filteredPlaces();
  return ps.length ? ps.map((p) => placeCard(p)).join("") : (state.q ? `<div class="empty"><p>找不到「${esc(state.q)}」</p></div>` : state.mine ? `<div class="empty"><p><b>你還沒有新增過地點</b></p><p class="meta">你新增的地點會集中在這裡,方便自己回頭看。</p><button class="btn pri" data-a="addPlace">新增地點</button></div>` : `<div class="empty"><p><b>還沒有想去的地方</b></p><p class="meta">把想去的景點、美食、展覽、醫美加進來,大家按愛心,最多人想去的會排在上面。</p><button class="btn pri" data-a="addPlace">新增第一個地點</button></div>`);
}

function viewList() {
  const chip = (k, l) => `<button class="chip ${state.type === k ? "on" : ""}" data-a="type" data-v="${k}">${l}</button>`;
  const all = state.data.places;
  const st = state.data.settings;
  const rank = all.filter((p) => votesOf(p) > 0).sort((a, b) => votesOf(b) - votesOf(a)).slice(0, 3);
  const hero = `<div class="hero">
    <button class="blob b" data-a="openTrip">${tripSummary(st)}</button>
    <button class="blob o" data-a="openRank"><span class="lbl">大家感興趣的排名</span>
      ${rank.length ? `<div class="rank">${rank.map((p, i) => `<div class="rk"><span class="n">${i + 1}</span><span class="t">${esc(p.name)}</span><span class="c">${votesOf(p)}</span></div>`).join("")}</div>` : `<span class="sub" style="margin-top:auto">按愛心表示感興趣,排名就會出現</span>`}${rank.length ? `<span class="line" style="opacity:.75">點擊看完整排名</span>` : ""}</button></div>`;
  const mineN = all.filter((p) => p.by === state.me).length;
  const seg = "";
  return `${hero}${seg}<input id="q" class="search" type="search" placeholder="搜尋名稱、區域、備註" value="${esc(state.q)}">
    <div class="chips">${chip("all", "全部")}${Object.entries(TYPES).map(([k, t]) => chip(k, t.label)).join("")}</div>
    ${SUBS[state.type] ? `<div class="chips sub">${SUBS[state.type].map((x) => `<button class="chip ${state.sub === x ? "on" : ""}" data-a="subf" data-v="${x}">${x}</button>`).join("")}</div>` : ""}
    <label class="chk"><input type="checkbox" data-a="mine" ${state.mine ? "checked" : ""}><span>只顯示我的清單${mineN ? `(${mineN})` : ""}</span></label>
    <div id="plist">${listBody()}</div>`;
}

const folderRange = (f) => (f.start && f.end ? `${f.start} – ${f.end}` : f.start ? `${f.start} 開始` : f.end ? `到 ${f.end}` : "未設時間");

function folderCard(f) {
  const items = state.data.places.filter((p) => p.folder === f.id).sort((a, b) => (a.fo || 0) - (b.fo || 0));
  const closed = state.closed.has(f.id);
  const inner = (p) => `<div class="fin sortable" data-sid="${p.id}"><div class="row" style="align-items:flex-start;gap:10px"><button class="grip" data-grip aria-label="拖曳調整順序" title="拖曳調整順序"><i></i></button><div style="flex:1;min-width:0"><b>${esc(p.name)}</b><div class="meta">${(TYPES[p.type] || TYPES.spot).label}${p.sub ? " · " + esc(p.sub) : ""}</div></div></div>
      <div class="row" style="margin-top:8px;margin-left:34px"><a class="btn sm pri" href="${esc(naverUrl(p))}" target="_blank" rel="noopener" style="text-decoration:none">前往 Naver Map</a>
      <button class="btn sm push" data-a="unfolder" data-id="${p.id}">移除</button></div></div>`;
  return `<div class="card folder sortable" data-sid="${f.id}">
    <div class="row between"><div class="row" style="gap:10px;min-width:0"><button class="grip" data-grip aria-label="拖曳調整順序" title="拖曳調整順序"><i></i></button><div><span class="tag">資料夾</span><h3 style="margin-top:6px">${esc(f.title)}</h3></div></div>
      <button class="btn sm" data-a="toggleFolder" data-id="${f.id}">${closed ? "展開" : "收合"}</button></div>
    <div class="meta" style="margin-left:34px">${folderRange(f)} · ${items.length} 個地點</div>
    <div class="fbody">
    ${closed ? "" : items.length ? `<div class="slist" data-sort="folder" data-fid="${f.id}">${items.map(inner).join("")}</div>` : `<div class="meta" style="margin:10px 0 0">還沒有地點,按下方「加入地點」</div>`}
    <div class="foot"><button class="btn sm" data-a="pickPlaces" data-folder="${f.id}">加入地點</button><button class="btn sm push" data-a="editFolder" data-id="${f.id}">編輯</button></div></div></div>`;
}

// 行程順序:有手動排序(ord)的依 ord;還沒排過的(新加入)排在最後,依時間
const dayEntries = (d) => {
  const folders = (state.data.settings.folders || []).filter((f) => f.day === d).map((f) => ({ kind: "folder", id: f.id, o: f.ord, key: f.start || "99", html: folderCard(f) }));
  const loose = state.data.places.filter((p) => p.day == d && !p.folder).map((p) => ({ kind: "place", id: p.id, o: p.ord, key: p.time || "99", html: looseCard(p) }));
  return [...folders, ...loose].sort((a, b) => (a.o ?? Infinity) - (b.o ?? Infinity) || a.key.localeCompare(b.key));
};

function viewPlan() {
  const { days } = state.data.settings;
  if (state.day > days) state.day = 1;
  const d = state.day;
  const entries = dayEntries(d);
  const tabs = Array.from({ length: days }, (_, i) => `<button class="chip ${d === i + 1 ? "on" : ""}" data-a="day" data-v="${i + 1}">${dayLabel(i + 1)}</button>`).join("");
  return `<div class="chips">${tabs}</div>
    <div class="row between" style="margin-bottom:10px"><span class="meta">${entries.length} 個行程</span>
      <div class="row"><button class="btn sm" data-a="newFolder">新增資料夾</button><button class="btn sm pri" data-a="pickPlaces">從清單加入</button></div></div>
    ${entries.length > 1 ? `<div class="meta" style="margin:-2px 2px 12px">按住卡片左邊的點點,上下拖曳調整順序</div>` : ""}
    ${entries.length ? `<div class="slist" data-sort="day">${entries.map((e) => e.html).join("")}</div>` : (state.data.places.length ? `<div class="empty"><p><b>這天還沒有行程</b></p><p class="meta">從清單挑地點加進來,或建一個資料夾放同一區的店,例如「逛聖水洞」。</p><button class="btn pri" data-a="pickPlaces">從清單加入</button></div>` : `<div class="empty"><p><b>還沒有可以排的地點</b></p><p class="meta">先到清單新增想去的地方。</p><button class="btn pri" data-a="tab" data-v="list">前往清單</button></div>`)}`;
}

function looseCard(p) {
  return `<div class="card sortable" data-sid="${p.id}">
      <div class="row between"><div class="row" style="gap:10px;min-width:0"><button class="grip" data-grip aria-label="拖曳調整順序" title="拖曳調整順序"><i></i></button><h3>${esc(p.name)}</h3></div><input class="time" type="time" value="${p.time || ""}" data-a="time" data-id="${p.id}" aria-label="時間(選填)"></div>
      <div class="meta" style="margin-left:34px">${(TYPES[p.type] || TYPES.spot).label}${p.sub ? " · " + esc(p.sub) : ""}</div>
      <div class="row" style="margin-top:10px;margin-left:34px">
        <a class="btn sm pri" href="${esc(naverUrl(p))}" target="_blank" rel="noopener" style="text-decoration:none">前往 Naver Map</a>
        <button class="btn sm push" data-a="unplan" data-id="${p.id}">移出</button></div></div>`;
}

function folderForm(f = {}) {
  openModal(`${sheetHead(f.id ? "編輯資料夾" : "新增資料夾")}
    <label class="f">標題</label><input id="oTitle" value="${esc(f.title || "")}" placeholder="例如 逛聖水洞">
    <label class="f">開始時間(選填)</label><input id="oStart" type="time" value="${esc(f.start || "")}">
    <label class="f">結束時間(選填)</label><input id="oEnd" type="time" value="${esc(f.end || "")}">
    <div class="actions"><button class="btn pri" data-a="saveFolder" data-id="${f.id || ""}">${f.id ? "儲存變更" : "建立資料夾"}</button></div>
    ${f.id ? `<div class="actions" style="margin-top:8px"><button class="btn danger" data-a="delFolder" data-id="${f.id}">刪除整個資料夾(裡面的地點也會從行程移除)</button></div>` : ""}`);
  if (!f.id) $("#oTitle").focus();
}

const shortDate = (d) => (d ? d.slice(5).replace("-", "/") : "");
function expenseCard(e) {
  const r = state.data.settings.rate;
  const n = partsOf(e).length;
  const who = n === members().length ? "全員分攤" : `${n} 人分攤`;
  const isTwd = e.currency === "TWD";
  const main = isTwd ? twdFmt(e.amount) : krwFmt(e.amount);
  const alt = isTwd ? `≈ ${krwFmt(e.krw)}` : `≈ ${twdFmt(e.krw * r)}`;
  const per = isTwd ? twdFmt(e.amount / n) : krwFmt(e.amount / n);
  const ds = debtsOf(e), paid = paidOf(e), got = ds.filter((d) => paid.has(d.m)).length;
  const done = isDone(e);
  const status = !ds.length ? "" : done ? "已結清" : got ? `已結 ${got}/${ds.length} 人` : "";
  return `<div class="sw"><div class="card ${done ? "done" : ""}">
    <div class="row"><span class="tag">${esc(e.category || "其他")}</span><span class="meta" style="margin:0">${shortDate(e.date)}</span>${status ? `<span class="meta" style="margin:0 0 0 auto">${status}</span>` : ""}</div>
    <div class="exmain">
      <h3>${esc(e.title)}</h3>
      <div class="amt"><b>${main}</b><span class="meta">${alt}</span></div>
    </div>
    <div class="exdetail">
      <span>${esc(nameOf(e.payer))} 付</span><span>${who}・每人 ${per}</span>
    </div>
    ${ds.length ? `<div class="paywho"><span class="meta">還給 ${esc(nameOf(e.payer))}(點名字標記)</span><div class="pchips">${ds.map((d) => `<button class="pchip ${paid.has(d.m) ? "on" : ""}" data-a="paidOne" data-id="${e.id}" data-who="${d.m}" aria-pressed="${paid.has(d.m)}">${esc(nameOf(d.m))}</button>`).join("")}</div></div>` : ""}
    <div class="foot">${ds.length ? `<button class="btn sm" data-a="toggleSettled" data-id="${e.id}">${done ? "全部取消" : "全部結清"}</button>` : ""}<button class="btn sm push" data-a="editExpense" data-id="${e.id}">編輯</button></div></div></div>`;
}

function settleRow(t, checked) {
  const r = state.data.settings.rate;
  return `<label class="srow ${checked ? "done" : ""}"><input type="checkbox" class="sck" data-a="settlePair" data-lo="${t.lo}" data-hi="${t.hi}" ${checked ? "checked" : ""}>
    <span class="who">付給 ${esc(nameOf(t.to))}</span>
    <b>${t.amt < 1 ? "互相抵銷" : `${twdFmt(t.amt)} <span class="meta">(${krwFmt(t.amt / r)})</span>`}</b></label>`;
}
// 依「付款的人」分組,每組一個小標題,方便掃描自己要付給誰
function settleGroups(list, checked) {
  const g = new Map();
  list.forEach((t) => g.set(t.from, [...(g.get(t.from) || []), t]));
  return [...g].sort((x, y) => y[1].reduce((s, t) => s + t.amt, 0) - x[1].reduce((s, t) => s + t.amt, 0))
    .map(([from, ts]) => `<div class="sgrp"><div class="sname">${esc(nameOf(from))}${from === state.me ? '<span class="meta"> · 我</span>' : ""}</div>${ts.map((t) => settleRow(t, checked)).join("")}</div>`).join("");
}

function viewMoney() {
  const all = [...state.data.expenses].sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.createdAt - a.createdAt);
  let openSum = 0, doneSum = 0;
  for (const e of all) { const p = paidOf(e); debtsOf(e).forEach((d) => (p.has(d.m) ? (doneSum += d.amt) : (openSum += d.amt))); }
  const { open, done } = settlement();
  const r = state.data.settings.rate;
  const dates = [...new Set(all.map((e) => e.date).filter(Boolean))];
  if (state.exDate && !dates.includes(state.exDate)) state.exDate = "";
  const ex = all.filter((e) => (!state.exDate || e.date === state.exDate) && (state.exStatus === "all" || (state.exStatus === "open") === !isDone(e)));
  const sub = ex.reduce((s, e) => s + twdOf(e), 0);
  const chip = (cls, a, v, l) => `<button class="chip ${cls}" data-a="${a}" data-v="${v}">${l}</button>`;
  return `<div class="blob o wide"><span class="lbl">未結清</span><span class="num">${twdFmt(openSum)}</span><span class="sub">約 ${krwFmt(openSum / r)} · 匯率 1 韓元 = NT$${r}${doneSum >= 1 ? ` · 已結清 ${twdFmt(doneSum)}` : ""}</span></div>
    <h2>誰該付給誰</h2>
    <div class="card">
      ${open.length ? `<div class="meta" style="margin:0 0 4px">對方付完之後,勾選那一行就會標記完成</div>${settleGroups(open, false)}` : `<div class="meta">${all.length ? "目前沒有未結清的款項" : "還沒有支出"}</div>`}
      ${done.length ? `<div class="meta sdone-h">已結清</div>${settleGroups(done, true)}` : ""}
    </div>
    <h2>明細</h2>
    ${all.length ? `<div class="chips">${chip(!state.exDate ? "on" : "", "exDate", "", "全部日期")}${dates.map((d) => chip(state.exDate === d ? "on" : "", "exDate", d, shortDate(d))).join("")}</div>
    <div class="chips sub">${[["all", "全部"], ["open", "未結清"], ["done", "已結清"]].map(([k, l]) => chip(state.exStatus === k ? "on" : "", "exStatus", k, l)).join("")}</div>
    <div class="meta" style="margin:0 2px 10px">${ex.length} 筆 · ${twdFmt(sub)}</div>` : ""}
    ${ex.length ? ex.map(expenseCard).join("") : all.length ? `<div class="empty"><p class="meta">這個條件下沒有支出</p></div>` : `<div class="empty"><p><b>還沒有支出</b></p><p class="meta">記下每一筆花費,最後自動算出誰該付給誰。</p><button class="btn pri" data-a="addExpense">記第一筆</button></div>`}`;
}

const FLIGHT_FIELDS = [["airline", "航空公司", "text"], ["no", "航班編號", "text"], ["from", "出發機場", "text"], ["to", "抵達機場", "text"], ["dep", "出發時間", "datetime-local"], ["arr", "抵達時間", "datetime-local"]];

const WD = "日一二三四五六";
const tHM = (v) => (v ? v.slice(11, 16) : "--:--");
const tDate = (v) => (v ? `${v.slice(5, 7)}/${v.slice(8, 10)}(${WD[new Date(v).getDay()]})` : "");

function ticketCard(key, title, f = {}) {
  const has = f.airline || f.no || f.from || f.to || f.dep || f.arr;
  if (!has) return `<div class="card ticket empty-t"><div class="row between"><span class="tag">${title}</span></div>
    <div class="meta" style="margin:14px 0 4px">還沒填寫${title}機票</div>
    <div class="foot"><button class="btn sm push" data-a="editFlight" data-k="${key}">填寫</button></div></div>`;
  return `<div class="card ticket">
    <div class="row between"><span class="meta tk-top" style="margin:0">${esc([f.airline, f.no].filter(Boolean).join(" · "))}</span><span class="tag">${title}</span></div>
    <div class="tk-route">
      <div class="tk-end"><div class="tk-date">${tDate(f.dep)}</div><div class="tk-time">${tHM(f.dep)}</div><div class="tk-air">${esc(f.from || "")}</div></div>
      <div class="tk-line"><i></i></div>
      <div class="tk-end r"><div class="tk-date">${tDate(f.arr)}</div><div class="tk-time">${tHM(f.arr)}</div><div class="tk-air">${esc(f.to || "")}</div></div>
    </div>
    <div class="tk-perf"></div>
    <div class="foot"><button class="btn sm push" data-a="editFlight" data-k="${key}">編輯</button></div></div>`;
}

function flightForm(key) {
  const f = (state.data.settings.flights || {})[key] || {};
  openModal(`${sheetHead(key === "out" ? "編輯去程機票" : "編輯回程機票")}
    ${FLIGHT_FIELDS.map(([k, l, t]) => `<label class="f">${l}</label><input data-fl="${k}" type="${t}" value="${esc(f[k] || "")}">`).join("")}
    <div class="actions"><button class="btn pri" data-a="saveFlight" data-k="${key}">儲存</button></div>`);
}

function lodgingCard(l) {
  return `<div class="sw" data-del="lodgings" data-id="${l.id}"><div class="card">
    <h3>${esc(l.name)}</h3>
    <div class="meta">${esc(l.checkIn || "")}${l.checkIn || l.checkOut ? " → " : ""}${esc(l.checkOut || "")}</div>
    ${l.address ? `<div class="note">${esc(l.address)}</div>` : ""}
    ${l.booking || l.phone ? `<div class="meta">${l.booking ? "訂房編號 " + esc(l.booking) : ""}${l.booking && l.phone ? " · " : ""}${l.phone ? esc(l.phone) : ""}</div>` : ""}
    ${l.note ? `<div class="note">${esc(l.note)}</div>` : ""}
    <div class="row" style="margin-top:10px"><a class="btn sm pri" href="${esc(naverUrl({ name: l.name, url: l.url, area: l.address }))}" target="_blank" rel="noopener" style="text-decoration:none">前往 Naver Map</a>
      <button class="btn sm push" data-a="editLodging" data-id="${l.id}">編輯</button></div></div></div>`;
}

function lodgingForm(l = {}) {
  openModal(`${sheetHead(l.id ? "編輯住宿" : "新增住宿")}
    <label class="f">名稱</label><input id="lName" value="${esc(l.name || "")}" placeholder="民宿 / 飯店名稱">
    <label class="f">地址</label><input id="lAddr" value="${esc(l.address || "")}">
    <label class="f">Naver Map 連結(選填)</label><input id="lUrl" value="${esc(l.url || "")}">
    <div class="row"><div style="flex:1"><label class="f">入住日期</label><input id="lIn" type="date" value="${esc(l.checkIn || "")}"></div>
      <div style="flex:1"><label class="f">退房日期</label><input id="lOut" type="date" value="${esc(l.checkOut || "")}"></div></div>
    <label class="f">訂房編號</label><input id="lBook" value="${esc(l.booking || "")}">
    <label class="f">聯絡電話</label><input id="lPhone" value="${esc(l.phone || "")}">
    <label class="f">備註(入住時間、門鎖密碼、房東聯絡方式)</label><textarea id="lNote">${esc(l.note || "")}</textarea>
    <div class="actions"><button class="btn pri" data-a="saveLodging" data-id="${l.id || ""}">儲存</button></div>`);
}

const dm = (v) => (v ? v.slice(5, 10).replace("-", "/") : "");
const dtm = (v) => (v ? v.slice(5, 10).replace("-", "/") + " " + v.slice(11, 16) : "");
function tripSummary(st) {
  let range = "日期未設定";
  if (st.startDate) {
    const e = new Date(st.startDate + "T00:00:00");
    e.setDate(e.getDate() + st.days - 1);
    range = `${dm(st.startDate)} – ${e.getMonth() + 1}/${e.getDate()}`;
  }
  const out = st.flights?.out || {};
  const lod = st.lodgings || [];
  return `<span class="lbl">本次旅遊資訊</span>
    <span class="num sm">${range}</span>
    <span class="line">去程 ${out.no || out.dep ? esc([out.no, dtm(out.dep)].filter(Boolean).join(" · ")) : "未填"}</span>
    <span class="line">住宿 ${lod.length ? esc(lod[0].name) + (lod.length > 1 ? ` 等 ${lod.length} 間` : "") : "未填"}</span>
    <span class="line" style="opacity:.75">點擊查看與編輯</span>`;
}


function pageTrip() {
  const st = state.data.settings;
  const fl = st.flights || {};
  const lods = st.lodgings || [];
  return `<h2>機票</h2>${ticketCard("out", "去程", fl.out)}${ticketCard("back", "回程", fl.back)}
    <div class="row between"><h2 style="margin:22px 2px 10px">住宿</h2><button class="btn sm pri" data-a="addLodging">新增住宿</button></div>
    ${lods.length ? lods.map(lodgingCard).join("") + `<div class="meta" style="text-align:center">長按或向左滑卡片可刪除</div>` : `<div class="meta" style="margin:0 2px 10px">尚未新增住宿</div>`}`;
}

function pageRank() {
  const ps = [...state.data.places].sort((a, b) => votesOf(b) - votesOf(a) || b.createdAt - a.createdAt);
  if (!ps.length) return `<div class="empty"><p><b>還沒有地點</b></p><p class="meta">先到清單新增想去的地方。</p><button class="btn pri" data-a="goList">前往清單</button></div>`;
  let n = 0;
  return `<div class="meta" style="margin:0 2px 12px">依「按愛心的人數」排序。想去的就按一下愛心,可以隨時改。</div>
    ${ps.map((p) => placeCard(p, votesOf(p) ? ++n : 0)).join("")}`;
}

function effortOf(i) {
  const d = state.data;
  const places = d.places.filter((p) => p.by === i).length;
  const money = d.expenses.filter((e) => (e.by ?? e.payer) === i).length;
  const lodg = (d.settings.lodgings || []).filter((l) => l.by === i).length;
  const hearts = d.places.filter((p) => (p.votes || []).includes(i)).length;
  return { places, money, lodg, hearts, total: places + money + lodg + hearts };
}

function pageEffort() {
  const rows = members().map((m, i) => ({ m, i, ...effortOf(i) }));
  const line = (r) => {
    const ideas = r.places + r.lodg;
    if (!r.total) return "還沒有新增內容,慢慢來,想到再加就好。";
    const parts = [];
    if (ideas) parts.push(`新增了 ${ideas} 個想法(${[r.places ? `${r.places} 個地點` : "", r.lodg ? `${r.lodg} 間住宿` : ""].filter(Boolean).join("、")})`);
    if (r.money) parts.push(`記了 ${r.money} 筆帳`);
    if (r.hearts) parts.push(`對 ${r.hearts} 個地方表示有興趣`);
    return `替這趟旅途${parts.join(",")}。`;
  };
  return `<div class="meta" style="margin:0 2px 12px">大家用不同的方式為這趟旅途出力,只是紀錄一下,沒有名次。</div>
    ${rows.map((r) => `<div class="card"><h3>${esc(r.m)}${r.i === state.me ? ` <span class="tag">你</span>` : ""}</h3>
      <div class="note">${line(r)}</div></div>`).join("")}
    <div class="actions"><button class="btn" data-a="switchMe">我不是 ${esc(nameOf(state.me))},切換成員</button></div>`;
}

// ---------- 可愛小動畫 ----------
const CHEER_SUB = ["謝謝你的用心", "這趟旅行又更完整了", "有你真好", "一起把行程變可愛", "收到,謝謝你"];
function cheer() {
    let c = $("#cheer");
  if (!c) { c = document.createElement("div"); c.id = "cheer"; document.body.append(c); }
  const sub = CHEER_SUB[Math.floor(Math.random() * CHEER_SUB.length)];
  c.innerHTML = `<div class="cheerbox"><svg class="hv" viewBox="0 0 24 24" width="84" height="84"><path class="ln" pathLength="100" d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 5 6.4 5c2 0 3.7 1.1 5.6 3.2C13.9 6.1 15.6 5 17.6 5 21 5 23.1 8.4 21.6 11.8 19.5 16.4 12 21 12 21z"/></svg>
    <svg class="sp" style="left:calc(50% - 62px);top:30px;width:18px;height:18px;animation-delay:.9s" viewBox="-9 -9 18 18" fill="#EF9F27"><path d="M0-8L2-2L8 0L2 2L0 8L-2 2L-8 0L-2-2Z"/></svg><svg class="sp" style="left:calc(50% + 44px);top:24px;width:13px;height:13px;animation-delay:1.2s" viewBox="-9 -9 18 18" fill="#ED93B1"><path d="M0-8L2-2L8 0L2 2L0 8L-2 2L-8 0L-2-2Z"/></svg><svg class="sp" style="left:calc(50% + 52px);top:92px;width:16px;height:16px;animation-delay:1s" viewBox="-9 -9 18 18" fill="#EF9F27"><path d="M0-8L2-2L8 0L2 2L0 8L-2 2L-8 0L-2-2Z"/></svg><svg class="sp" style="left:calc(50% - 58px);top:98px;width:12px;height:12px;animation-delay:1.35s" viewBox="-9 -9 18 18" fill="#ED93B1"><path d="M0-8L2-2L8 0L2 2L0 8L-2 2L-8 0L-2-2Z"/></svg>
    <b>姊妹,這趟旅途你付出了一點心力</b><span>${sub}</span></div>`;
  c.className = "";
  void c.offsetWidth;
  c.className = "show";
  clearTimeout(c._t);
  c._t = setTimeout(() => (c.className = ""), 2900);
}

function viewSettings() {
  const s = state.data.settings;
  return `<h2>旅程</h2><div class="card">
      <label class="f">旅程名稱(顯示在最上方)</label><input id="sTitle" value="${esc(s.title || "")}" placeholder="Korea Trip">
      <label class="f">出發日期</label><input type="date" id="sStart" value="${esc(s.startDate)}">
      <label class="f">旅遊天數(行程頁會有幾個分頁)</label><input type="number" id="sDays" min="1" max="30" value="${s.days}">
      <label class="f">匯率:1 韓元 = ? 新台幣</label><input type="number" id="sRate" step="0.0001" value="${s.rate}">
      <div class="meta">新增支出時會用當下匯率換算並記下,之後改匯率不影響舊帳。</div></div>
    <h2>成員名字</h2><div class="card">${s.members.map((m, i) => `<label class="f">成員 ${i + 1}</label><input data-m="${i}" value="${esc(m)}">`).join("")}</div>
    <div class="meta" style="margin:10px 2px 0">修改後請按「儲存」</div><div class="actions"><button class="btn pri" data-a="saveSettings">儲存</button></div>
    <h2>邀請朋友</h2><div class="card"><div class="meta">邀請碼:<b>${esc(state.room)}</b></div><div class="note">把連結傳給朋友,開啟後就會進到同一個房間。</div><div class="actions"><button class="btn pri" data-a="copyInvite">複製邀請連結</button></div></div>
    <h2>房間</h2><div class="card">
      <div class="actions"><button class="btn" data-a="leaveRoom">離開房間</button></div></div>`;
}

// ---------- 彈窗 ----------
function openModal(html) {
  const m = $("#modal");
  m.innerHTML = `<div class="sheet">${html}</div>`;
  m.hidden = false;
}
const closeModal = () => { $("#modal").hidden = true; render(); };

const subChips = (type, cur) => (SUBS[type] || []).map((x) => `<button type="button" class="chip ${cur === x ? "on" : ""}" data-sub="${x}">${x}</button>`).join("");

function placeForm(p = {}) {
  openModal(`${sheetHead(p.id ? "編輯地點" : "新增想去的地方")}
    <label class="f">名稱</label><input id="fName" value="${esc(p.name || "")}" placeholder="例如 本家烤肉" enterkeyhint="done">
    <label class="f">類型</label><div class="chips" id="fType">${Object.entries(TYPES).map(([k, t]) => `<button type="button" class="chip ${(p.type || "spot") === k ? "on" : ""}" data-k="${k}">${t.label}</button>`).join("")}</div>
    <div id="fSubWrap" ${SUBS[p.type || "spot"] ? "" : "hidden"}><label class="f">細項(選填)</label><div class="chips" id="fSub">${subChips(p.type || "spot", p.sub)}</div></div>
    <label class="f">Naver Map 連結(選填)</label><input id="fUrl" type="url" value="${esc(p.url || "")}" placeholder="貼上分享連結">
    <label class="f">參考連結(選填)</label><input id="fRef" type="url" value="${esc(p.ref || "")}" placeholder="IG、部落格、影片">
    <label class="f">備註</label><textarea id="fNote" placeholder="想記下的事">${esc(p.note || "")}</textarea>
    <div class="actions"><button class="btn pri" data-a="savePlace" data-id="${p.id || ""}">${p.id ? "儲存變更" : "加入清單"}</button></div>
    ${p.id ? `<div class="actions" style="margin-top:8px"><button class="btn danger" data-a="delPlace" data-id="${p.id}">刪除這個地點</button></div>` : ""}`);
  if (!p.id) $("#fName").focus();
}

const pk = { type: "all", sub: "", q: "", sel: new Set(), folder: "" };

function pickFilters() {
  const chip = (on, a, v, l) => `<button class="chip ${on ? "on" : ""}" data-a="${a}" data-v="${v}">${l}</button>`;
  return `<div class="chips">${chip(pk.type === "all", "pkType", "all", "全部")}${Object.entries(TYPES).map(([k, t]) => chip(pk.type === k, "pkType", k, t.label)).join("")}</div>
    ${SUBS[pk.type] ? `<div class="chips sub">${SUBS[pk.type].map((x) => chip(pk.sub === x, "pkSub", x, x)).join("")}</div>` : ""}`;
}
function pickItems() {
  const d = state.day, q = pk.q.trim().toLowerCase();
  const cand = state.data.places
    .filter((p) => (pk.folder ? p.folder !== pk.folder : p.day != d))
    .filter((p) => pk.type === "all" || p.type === pk.type)
    .filter((p) => !pk.sub || p.sub === pk.sub)
    .filter((p) => !q || [p.name, p.note, p.sub].some((x) => (x || "").toLowerCase().includes(q)))
    .sort((a, b) => (a.day ? 1 : 0) - (b.day ? 1 : 0) || votesOf(b) - votesOf(a));
  if (!cand.length) return `<div class="empty"><p class="meta">沒有符合的地點</p></div>`;
  return cand.map((p) => `<label class="pick"><input type="checkbox" value="${p.id}" ${pk.sel.has(p.id) ? "checked" : ""}><span class="pt">${esc(p.name)}<span class="meta">${(TYPES[p.type] || TYPES.spot).label}${p.sub ? " · " + esc(p.sub) : ""}${p.day ? " · 目前在 " + dayLabel(p.day) : ""}</span></span><span class="meta">${votesOf(p)} 人</span></label>`).join("");
}
const pickCount = () => `加入所選地點${pk.sel.size ? `(${pk.sel.size})` : ""}`;

function pickPlaces(el) {
  Object.assign(pk, { type: "all", sub: "", q: "", sel: new Set(), folder: el?.dataset?.folder || "" });
  const fo = (state.data.settings.folders || []).find((f) => f.id === pk.folder);
  const any = state.data.places.some((p) => (pk.folder ? p.folder !== pk.folder : p.day != state.day));
  openModal(`${sheetHead(fo ? "加入「" + esc(fo.title) + "」" : "加入 " + dayLabel(state.day))}
    ${any ? `<input id="pq" class="search" type="search" placeholder="搜尋名稱、備註">
    <div id="pickFilters">${pickFilters()}</div>
    <div id="pickList">${pickItems()}</div>
    <div class="actions"><button class="btn pri" id="pickGo" data-a="addPicked">${pickCount()}</button></div>` : `<div class="empty">清單裡沒有其他地點可以加入</div>`}`);
}

function expenseForm(e = {}) {
  const ps = e.participants || members().map((_, i) => i);
  openModal(`${sheetHead(e.id ? "編輯支出" : "記一筆")}
    <label class="f">項目</label><input id="eTitle" value="${esc(e.title || "")}" placeholder="例如 蔘雞湯">
    <div class="row"><div style="flex:2"><label class="f">金額</label><input id="eAmt" type="number" inputmode="decimal" value="${e.amount || ""}"></div>
      <div style="flex:1"><label class="f">幣別</label><select id="eCur"><option value="KRW" ${e.currency !== "TWD" ? "selected" : ""}>韓元</option><option value="TWD" ${e.currency === "TWD" ? "selected" : ""}>新台幣</option></select></div></div>
    <div class="row"><div style="flex:1"><label class="f">日期</label><input id="eDate" type="date" value="${esc(e.date || new Date().toISOString().slice(0, 10))}"></div>
      <div style="flex:1"><label class="f">類別</label><select id="eCat">${CATS.map((c) => `<option ${e.category === c ? "selected" : ""}>${c}</option>`).join("")}</select></div></div>
    <label class="f">誰付的</label><select id="ePayer">${members().map((m, i) => `<option value="${i}" ${(e.payer ?? state.me) === i ? "selected" : ""}>${esc(m)}</option>`).join("")}</select>
    <div class="row between"><label class="f">誰要分攤</label><button type="button" class="btn sm" data-a="allParts" style="margin-top:8px">全選 / 清除</button></div><div class="checks" id="eParts">${members().map((m, i) => `<label><input type="checkbox" value="${i}" ${ps.includes(i) ? "checked" : ""}>${esc(m)}</label>`).join("")}</div>
    <div class="actions"><button class="btn pri" data-a="saveExpense" data-id="${e.id || ""}">${e.id ? "儲存變更" : "記下這筆"}</button></div>
    ${e.id ? `<div class="actions" style="margin-top:8px"><button class="btn danger" data-a="delExpense" data-id="${e.id}">刪除這筆支出</button></div>` : ""}`);
  if (!e.id) $("#eTitle").focus();
}

// ---------- 事件 ----------
function openPage(p) {
  state.page = p;
  history.pushState({ page: p }, "");
  render();
  window.scrollTo(0, 0);
}
function closePage() { state.page = null; render(); }
window.addEventListener("popstate", () => { if (state.page) closePage(); });

const byId = (col, id) => state.data[col].find((x) => x.id === id);

const actions = {
  enterRoom() {
    const v = $("#roomIn").value.trim().toLowerCase();
    if (!v) return;
    state.room = v;
    ls.set("kt:room", v);
    boot();
  },
  pickMe(el) { state.me = Number(el.dataset.v); ls.set("kt:me", state.me); render(); },
  switchMe() { state.me = null; state.page = null; render(); },
  tab(el) { if (state.page) { state.page = null; if (history.state?.page) history.back(); } state.tab = el.dataset.v; render(); window.scrollTo(0, 0); },
  type(el) { state.type = el.dataset.v; state.sub = ""; render(); },
  subf(el) { state.sub = state.sub === el.dataset.v ? "" : el.dataset.v; render(); },
  close: closeModal,
  addPlace: () => placeForm(),
  editPlace: (el) => placeForm(byId("places", el.dataset.id)),
  async savePlace(el) {
    const name = $("#fName").value.trim();
    if (!name) return warn("#fName", "請輸入名稱");
    const obj = {
      name, type: $("#fType .on").dataset.k, sub: $("#fSub .on")?.dataset.sub || "", url: fixUrl($("#fUrl").value.trim()), ref: fixUrl($("#fRef").value.trim()),
      note: $("#fNote").value.trim(),
    };
    const id = el.dataset.id;
    if (id) await store.update("places", id, obj);
    else await store.add("places", { ...obj, by: state.me, votes: [state.me], day: 0, time: "" });
    closeModal();
    if (id) toast("已儲存"); else cheer();
  },
  async vote(el) {
    const p = byId("places", el.dataset.id);
    const v = new Set(p.votes || []);
    v.has(state.me) ? v.delete(state.me) : v.add(state.me);
    await store.update("places", p.id, { votes: [...v] });
  },
  day(el) { state.day = Number(el.dataset.v); render(); },
  pickPlaces,
  pkType(el) { pk.type = el.dataset.v; pk.sub = ""; $("#pickFilters").innerHTML = pickFilters(); $("#pickList").innerHTML = pickItems(); },
  pkSub(el) { pk.sub = pk.sub === el.dataset.v ? "" : el.dataset.v; $("#pickFilters").innerHTML = pickFilters(); $("#pickList").innerHTML = pickItems(); },
  async addPicked() {
    const ids = [...pk.sel].filter((id) => byId("places", id));
    if (!ids.length) return toast("請先勾選要加入的地點");
    const prev = ids.map((id) => { const p = byId("places", id); return [id, { day: p.day || 0, folder: p.folder || "", fo: p.fo || 0, time: p.time || "" }]; });
    const fid = pk.folder;
    await Promise.all(ids.map((id, k) => store.update("places", id, fid ? { day: state.day, folder: fid, fo: Date.now() + k, time: "" } : { day: state.day, folder: "", fo: 0 })));
    closeModal();
    toast(`已加入 ${ids.length} 個地點`, () => prev.forEach(([id, v]) => store.update("places", id, v)));
  },
  unplan(el) {
    const p = byId("places", el.dataset.id), prev = { day: p.day, time: p.time || "", folder: p.folder || "" };
    store.update("places", p.id, { day: 0, time: "", folder: "" });
    toast(`已將「${p.name}」移出`, () => store.update("places", p.id, prev));
  },
  newFolder: () => folderForm(),
  editFolder: (el) => folderForm((state.data.settings.folders || []).find((f) => f.id === el.dataset.id)),
  toggleFolder(el) { const id = el.dataset.id; state.closed.has(id) ? state.closed.delete(id) : state.closed.add(id); render(); },
  async saveFolder(el) {
    const title = $("#oTitle").value.trim();
    if (!title) return warn("#oTitle", "請輸入資料夾標題");
    const obj = { title, start: $("#oStart").value, end: $("#oEnd").value };
    const list = state.data.settings.folders || [];
    const id = el.dataset.id;
    await store.setSettings({ folders: id ? list.map((f) => (f.id === id ? { ...f, ...obj } : f)) : [...list, { ...obj, id: "f" + Date.now().toString(36), day: state.day, by: state.me }] });
    closeModal();
    toast(id ? "已儲存" : "已建立資料夾");
  },
  async delFolder(el) {
    const id = el.dataset.id, prev = state.data.settings.folders || [];
    const kids = state.data.places.filter((p) => p.folder === id).map((p) => [p.id, { day: p.day || 0, folder: id, fo: p.fo || 0, time: p.time || "" }]);
    await Promise.all(kids.map(([pid]) => store.update("places", pid, { day: 0, folder: "", fo: 0, time: "" })));
    await store.setSettings({ folders: prev.filter((f) => f.id !== id) });
    closeModal();
    toast("已刪除資料夾", async () => { await store.setSettings({ folders: prev }); kids.forEach(([pid, v]) => store.update("places", pid, v)); });
  },
  unfolder(el) {
    const p = byId("places", el.dataset.id), prev = { day: p.day || 0, folder: p.folder || "", fo: p.fo || 0, time: p.time || "" };
    store.update("places", p.id, { day: 0, folder: "", fo: 0, time: "" });
    toast(`已將「${p.name}」從行程移除`, () => store.update("places", p.id, prev));
  },
  exDate(el) { state.exDate = el.dataset.v; render(); },
  exStatus(el) { state.exStatus = el.dataset.v; render(); },
  toggleSettled(el) {
    const e = byId("expenses", el.dataset.id), v = !isDone(e);
    const undo = setPaid([[e.id, debtsOf(e).map((d) => d.m), v]]);
    toast(v ? `「${e.title}」已全部結清` : `「${e.title}」已取消結清`, undo);
  },
  paidOne(el) {
    const e = byId("expenses", el.dataset.id), m = Number(el.dataset.who), v = !paidOf(e).has(m);
    const undo = setPaid([[e.id, [m], v]]);
    toast(v ? `${nameOf(m)} 已還給 ${nameOf(e.payer)}` : `已取消 ${nameOf(m)} 的結清`, undo);
  },
  settlePair(el) {
    const lo = Number(el.dataset.lo), hi = Number(el.dataset.hi), v = el.checked;
    const changes = [];
    for (const e of state.data.expenses) {
      const p = paidOf(e), who = [];
      for (const d of debtsOf(e)) {
        const other = d.m === lo ? hi : d.m === hi ? lo : -1;
        if (other === e.payer && p.has(d.m) !== v) who.push(d.m);
      }
      if (who.length) changes.push([e.id, who, v]);
    }
    const undo = setPaid(changes);
    toast(v ? `已標記結清(${nameOf(lo)} ↔ ${nameOf(hi)})` : `已取消結清(${nameOf(lo)} ↔ ${nameOf(hi)})`, undo);
  },
  async delPlace(el) {
    const { id: _i, ...snap } = byId("places", el.dataset.id);
    await store.remove("places", el.dataset.id);
    closeModal();
    toast("已刪除地點", () => store.add("places", snap));
  },
  async delExpense(el) {
    const { id: _i, ...snap } = byId("expenses", el.dataset.id);
    await store.remove("expenses", el.dataset.id);
    closeModal();
    toast("已刪除支出", () => store.add("expenses", snap));
  },
  addExpense: () => expenseForm(),
  editExpense: (el) => expenseForm(byId("expenses", el.dataset.id)),
  async saveExpense(el) {
    const title = $("#eTitle").value.trim();
    const amount = Number($("#eAmt").value);
    if (!title) return warn("#eTitle", "請輸入項目");
    if (!(amount > 0)) return warn("#eAmt", "請輸入金額");
    const participants = [...document.querySelectorAll("#eParts input:checked")].map((c) => Number(c.value));
    if (!participants.length) return toast("至少選一位分攤的人");
    const currency = $("#eCur").value;
    const id = el.dataset.id;
    const old = id ? byId("expenses", id) : null;
    // 編輯時若金額與幣別沒變,沿用當初匯率換算的韓元,避免舊帳被改動
    const krw = old && old.amount === amount && old.currency === currency ? old.krw : Math.round(toKrw(amount, currency));
    const obj = { ...(id ? {} : { by: state.me }), title, amount, currency, krw, date: $("#eDate").value, category: $("#eCat").value, payer: Number($("#ePayer").value), participants };
    if (old) {
      const keep = new Set([...paidOf(old)].filter((m) => participants.includes(m) && m !== obj.payer));
      obj.paid = [...keep];
      obj.settled = participants.filter((m) => m !== obj.payer).every((m) => keep.has(m));
    }
    id ? await store.update("expenses", id, obj) : await store.add("expenses", obj);
    closeModal();
    if (id) toast("已儲存"); else cheer();
  },
  async saveSettings() {
    const ms = [...document.querySelectorAll("[data-m]")].map((i, k) => i.value.trim() || `成員${k + 1}`);
    await store.setSettings({
      title: $("#sTitle").value.trim() || "Korea Trip", startDate: $("#sStart").value, days: Math.max(1, Math.min(30, Number($("#sDays").value) || 5)),
      rate: Number($("#sRate").value) > 0 ? Number($("#sRate").value) : DEFAULT_SETTINGS.rate, members: ms,
    });
    toast("已儲存");
  },
  openTrip() { openPage("trip"); },
  openRank() { openPage("rank"); },
  openEffort() { openPage("effort"); },
  back() { history.state?.page ? history.back() : closePage(); },
  goList() { closePage(); state.tab = "list"; render(); },
  editFlight: (el) => flightForm(el.dataset.k),
  async saveFlight(el) {
    const k = el.dataset.k, obj = {};
    document.querySelectorAll("#modal [data-fl]").forEach((i) => (obj[i.dataset.fl] = i.value.trim()));
    const cur = state.data.settings.flights || {};
    await store.setSettings({ flights: { out: cur.out || {}, back: cur.back || {}, [k]: obj } });
    closeModal();
    toast("已儲存機票");
  },
  addLodging: () => lodgingForm(),
  editLodging: (el) => lodgingForm((state.data.settings.lodgings || []).find((l) => l.id === el.dataset.id)),
  async saveLodging(el) {
    const name = $("#lName").value.trim();
    if (!name) return warn("#lName", "請輸入住宿名稱");
    const obj = { name, address: $("#lAddr").value.trim(), url: $("#lUrl").value.trim(), checkIn: $("#lIn").value, checkOut: $("#lOut").value, booking: $("#lBook").value.trim(), phone: $("#lPhone").value.trim(), note: $("#lNote").value.trim() };
    const list = state.data.settings.lodgings || [];
    const id = el.dataset.id;
    await store.setSettings({ lodgings: id ? list.map((l) => (l.id === id ? { ...l, ...obj } : l)) : [...list, { ...obj, id: Date.now().toString(36), by: state.me }] });
    closeModal();
    if (!id) cheer(); else toast("已儲存");
  },
  allParts() {
    const boxes = [...document.querySelectorAll("#eParts input")];
    const all = boxes.every((b) => b.checked);
    boxes.forEach((b) => (b.checked = !all));
  },
  async copyInvite() {
    const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(state.room)}`;
    try { await navigator.clipboard.writeText(url); toast("已複製邀請連結"); } catch { prompt("複製這個連結傳給朋友", url); }
  },
  undo() { const t = $("#toast"); const f = t?._undo; t?.classList.remove("show"); if (f) f(); },
  leaveRoom() { if (confirm("離開這個房間?(資料不會被刪除)")) { ls.set("kt:room", ""); state.room = ""; state.me = null; boot(); } },
};

document.addEventListener("click", (e) => {
  const chip = e.target.closest("#fType .chip");
  if (chip) {
    document.querySelectorAll("#fType .chip").forEach((c) => c.classList.toggle("on", c === chip));
    $("#fSub").innerHTML = subChips(chip.dataset.k, "");
    $("#fSubWrap").hidden = !SUBS[chip.dataset.k];
    return;
  }
  const sub = e.target.closest("#fSub .chip");
  if (sub) {
    const was = sub.classList.contains("on");
    document.querySelectorAll("#fSub .chip").forEach((c) => c.classList.remove("on"));
    if (!was) sub.classList.add("on");
    return;
  }
  if (e.target.id === "modal") return closeModal();
  const el = e.target.closest("[data-a]");
  if (el && actions[el.dataset.a] && !["SELECT", "INPUT"].includes(el.tagName)) actions[el.dataset.a](el);
});
document.addEventListener("keydown", (e) => {
  const open = !$("#modal").hidden;
  if (e.key === "Escape" && open) closeModal();
  if (e.key === "Enter" && e.target.matches("#modal input:not([type=checkbox]):not([type=date]), #roomIn")) {
    e.preventDefault();
    (e.target.id === "roomIn" ? $("[data-a=enterRoom]") : $("#modal .actions .pri"))?.click();
  }
});
document.addEventListener("paste", (e) => {
  const t = e.target;
  if (t.id !== "fUrl" && t.id !== "fRef") return;
  const raw = e.clipboardData?.getData("text") || "";
  const url = /\s/.test(raw.trim()) ? extractUrl(raw) : "";
  if (!url) return;
  e.preventDefault();
  t.value = url;
  const nm = $("#fName");
  if (t.id === "fUrl" && nm && !nm.value.trim()) nm.value = nameFromShare(raw);
  toast("已自動擷取連結");
});
document.addEventListener("input", (e) => {
  if (e.target.id === "pq") { pk.q = e.target.value; $("#pickList").innerHTML = pickItems(); return; }
  if (e.target.id === "fUrl" || e.target.id === "fRef") {
    const v = e.target.value;
    const url = /\s/.test(v.trim()) ? extractUrl(v) : "";
    if (url) {
      const nm = $("#fName");
      if (e.target.id === "fUrl" && nm && !nm.value.trim()) nm.value = nameFromShare(v);
      e.target.value = url;
      toast("已自動擷取連結");
    }
  }
  if (e.target.id === "q") { state.q = e.target.value; $("#plist").innerHTML = listBody(); }
});

// ---------- 拖曳排序 ----------
// 把目前畫面上的順序存起來(行程頂層存 ord,資料夾內存 fo);回傳復原函式
async function saveOrder(box) {
  const ids = [...box.children].filter((c) => c.dataset.sid).map((c) => c.dataset.sid);
  const folders = state.data.settings.folders || [];
  if (box.dataset.sort === "folder") {
    const prev = ids.map((id) => [id, byId("places", id)?.fo || 0]);
    await Promise.all(ids.map((id, i) => store.update("places", id, { fo: i + 1 })));
    return () => prev.forEach(([id, fo]) => store.update("places", id, { fo }));
  }
  const prevF = folders;
  const prevP = ids.filter((id) => byId("places", id)).map((id) => [id, byId("places", id).ord ?? null]);
  const nf = folders.map((f) => (ids.includes(f.id) ? { ...f, ord: ids.indexOf(f.id) + 1 } : f));
  if (folders.some((f) => ids.includes(f.id))) await store.setSettings({ folders: nf });
  await Promise.all(ids.filter((id) => byId("places", id)).map((id) => store.update("places", id, { ord: ids.indexOf(id) + 1 })));
  return () => { store.setSettings({ folders: prevF }); prevP.forEach(([id, ord]) => store.update("places", id, { ord })); };
}
async function commitOrder(box, before) {
  const after = [...box.children].map((c) => c.dataset.sid).join();
  if (after === before) return;
  const undo = await saveOrder(box);
  toast("已調整順序", undo);
}

document.addEventListener("pointerdown", (e) => {
  const grip = e.target.closest("[data-grip]");
  if (!grip || state.dragging || (e.pointerType === "mouse" && e.button !== 0)) return;
  const item = grip.closest(".sortable"), box = item?.parentElement;
  if (!box?.dataset.sort) return;
  e.preventDefault();
  grip.setPointerCapture(e.pointerId);
  const before = [...box.children].map((c) => c.dataset.sid).join();
  const sc0 = window.scrollY;
  let startY = e.clientY, y = e.clientY, raf = 0;
  state.dragging = true;
  item.classList.add("lift");
  box.classList.add("sorting");
  navigator.vibrate?.(8);
  const tick = () => {
    if (y < 110) window.scrollBy(0, -14);
    else if (y > innerHeight - 130) window.scrollBy(0, 14);
    const dy = y - startY + (window.scrollY - sc0);
    item.style.transform = `translateY(${dy}px)`;
    const vis = item.getBoundingClientRect(), mid = vis.top + vis.height / 2;
    const sibs = [...box.children].filter((c) => c !== item && c.dataset.sid);
    let target = null, after = false;
    for (const sb of sibs) {
      const r = sb.getBoundingClientRect(), m = r.top + r.height / 2;
      const below = !!(item.compareDocumentPosition(sb) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (below && mid > m) { target = sb; after = true; }
      else if (!below && mid < m) { target = sb; after = false; break; }
    }
    if (target) {
      item.style.transform = "none";
      after ? target.after(item) : target.before(item);
      const nat1 = item.getBoundingClientRect().top;
      startY = y - (vis.top - nat1) + (window.scrollY - sc0);
      item.style.transform = `translateY(${vis.top - nat1}px)`;
      navigator.vibrate?.(5);
    }
    raf = requestAnimationFrame(tick);
  };
  const move = (ev) => { y = ev.clientY; };
  const end = () => {
    cancelAnimationFrame(raf);
    grip.removeEventListener("pointermove", move);
    grip.removeEventListener("pointerup", end);
    grip.removeEventListener("pointercancel", end);
    item.style.transform = "";
    item.classList.remove("lift");
    box.classList.remove("sorting");
    state.dragging = false;
    commitOrder(box, before).finally(() => { if (state.pendingRender) { state.pendingRender = false; render(); } });
  };
  grip.addEventListener("pointermove", move);
  grip.addEventListener("pointerup", end);
  grip.addEventListener("pointercancel", end);
  raf = requestAnimationFrame(tick);
});
// 鍵盤:在拖曳把手上按上下鍵移動
document.addEventListener("keydown", async (e) => {
  const grip = e.target.closest?.("[data-grip]");
  if (!grip || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
  e.preventDefault();
  const item = grip.closest(".sortable"), box = item.parentElement, sid = item.dataset.sid;
  const before = [...box.children].map((c) => c.dataset.sid).join();
  const nb = e.key === "ArrowUp" ? item.previousElementSibling : item.nextElementSibling;
  if (!nb?.dataset.sid) return;
  e.key === "ArrowUp" ? nb.before(item) : nb.after(item);
  grip.focus();
  await commitOrder(box, before);
  document.querySelector(`[data-sid="${sid}"] [data-grip]`)?.focus();
});

// 長按 / 向左滑 刪除
let gest = null, suppress = false;
const COLS_LABEL = { places: "地點", expenses: "支出", lodgings: "住宿" };
async function askDelete(sw) {
  const col = sw.dataset.del, id = sw.dataset.id;
  if (col === "lodgings") {
    const prev = state.data.settings.lodgings || [];
    await store.setSettings({ lodgings: prev.filter((l) => l.id !== id) });
    render();
    toast("已刪除住宿", async () => { await store.setSettings({ lodgings: prev }); render(); });
  } else {
    const { id: _i, ...snap } = byId(col, id);
    await store.remove(col, id);
    toast(`已刪除${COLS_LABEL[col]}`, () => store.add(col, snap));
  }
}
document.addEventListener("pointerdown", (e) => {
  const sw = e.target.closest(".sw");
  if (!sw || !sw.dataset.del || e.target.closest("a,button,input,select")) return;
  const card = sw.querySelector(".card");
  gest = { sw, card, x: e.clientX, y: e.clientY, dx: 0, moved: false, timer: setTimeout(() => { if (gest && !gest.moved) { suppress = true; clearSuppress(); const g = gest; gest = null; g.card.style.transform = ""; askDelete(g.sw); } }, 600) };
});
document.addEventListener("pointermove", (e) => {
  if (!gest) return;
  const dx = e.clientX - gest.x, dy = e.clientY - gest.y;
  if (!gest.moved && Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { clearTimeout(gest.timer); gest = null; return; }
  if (Math.abs(dx) > 8) { gest.moved = true; clearTimeout(gest.timer); }
  if (gest.moved) { gest.dx = Math.min(0, dx); gest.card.style.transform = `translateX(${gest.dx}px)`; gest.sw.classList.add("drag"); }
});
const clearSuppress = () => setTimeout(() => { suppress = false; }, 350);
const endGest = () => {
  if (!gest) return;
  clearTimeout(gest.timer);
  const g = gest; gest = null;
  g.card.style.transform = ""; g.sw.classList.remove("drag");
  if (g.moved) { suppress = true; clearSuppress(); }
  if (g.dx < -90) askDelete(g.sw);
};
document.addEventListener("pointerup", endGest);
document.addEventListener("pointercancel", endGest);
document.addEventListener("contextmenu", (e) => { if (e.target.closest(".sw")) e.preventDefault(); });
document.addEventListener("click", (e) => { if (suppress) { suppress = false; e.stopPropagation(); e.preventDefault(); } }, true);

document.addEventListener("change", (e) => {
  const el = e.target;
  if (el.dataset.a === "settlePair") { actions.settlePair(el); return; }
  if (el.dataset.a === "mine") { state.mine = el.checked; render(); return; }
  if (el.closest?.("#pickList")) {
    el.checked ? pk.sel.add(el.value) : pk.sel.delete(el.value);
    $("#pickGo").textContent = pickCount();
    return;
  }
  if (el.dataset.a === "time") store.update("places", el.dataset.id, { time: el.value });
});

async function boot() {
  if (!state.room) { store = null; return render(); }
  store = await createStore(state.room);
  store.subscribe((d) => {
    state.data = d;
    const OLD = ["貝俞", "思瑜", "乃懿", "綺雯", "景岳"];
    const ms = d.settings.members;
    if (d.ready !== false && ms.length === 5 && ms.every((m, i) => m === OLD[i]) && !state.migrated) {
      state.migrated = true;
      store.setSettings({ members: [...OLD, "Katie"] });
    }
    if (document.activeElement?.id === "q") { $("#plist").innerHTML = listBody(); return; }
    if (!$("#modal").hidden || ((state.tab === "set" || state.page === "trip") && document.activeElement?.matches?.("#app input"))) return; // 編輯中不重繪
    render();
  });
}
boot();

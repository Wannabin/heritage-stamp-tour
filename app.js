const $ = s => document.querySelector(s);
const DAYCOLORS = ["#b3402a","#2f6f5e","#3b5ba9","#8a5a9e","#c07a1a","#4a4a4a"];
const WD = ["일","월","화","수","목","금","토"];
const byId = Object.fromEntries(SITES.map(s => [s.id, s]));
const routeNames = s => s.routes.map(r => ROUTES[r - 1]).join(" · ");

// ---------- 상태 ----------
let filter = { type: "route", value: 9 };      // type: route(길 번호) | region(지역명)
let selected = new Set();
let stamps = JSON.parse(localStorage.getItem("stamps_kh") || "{}"); // {id: "YYYY-MM-DD"}
let mapObj, infoWin, courseLayer = [];
const dots = {};

const saveStamps = () => localStorage.setItem("stamps_kh", JSON.stringify(stamps));
const today = () => new Date().toISOString().slice(0, 10);

// ---------- 거리·경로 ----------
function dist(a, b) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const pathLen = p => p.reduce((s, x, i) => i ? s + dist(p[i - 1], x) : 0, 0);

function nearest(list, startIdx) {
  const left = list.slice(), path = [left.splice(startIdx, 1)[0]];
  while (left.length) {
    const last = path[path.length - 1];
    let bi = 0;
    left.forEach((x, i) => { if (dist(last, x) < dist(last, left[bi])) bi = i; });
    path.push(left.splice(bi, 1)[0]);
  }
  return path;
}
function twoOpt(path, lo) { // lo=1 이면 출발지 고정
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = lo; i < path.length - 1; i++)
      for (let j = i + 1; j < path.length; j++) {
        const cand = path.slice(0, i).concat(path.slice(i, j + 1).reverse(), path.slice(j + 1));
        if (pathLen(cand) + 1e-9 < pathLen(path)) { path = cand; improved = true; }
      }
  }
  return path;
}
function buildRoute(sites, startId) {
  if (startId) {
    const idx = sites.findIndex(s => s.id === startId);
    return twoOpt(nearest(sites, idx), 1);
  }
  let best = null;
  sites.forEach((_, i) => {
    const p = twoOpt(nearest(sites, i), 0);
    if (!best || pathLen(p) < pathLen(best)) best = p;
  });
  return best;
}
// 직선거리 → 실제 도로거리 보정, 평균 속도
const travelMin = (km, mode) => mode === "car" ? km * 1.3 / 55 * 60 : km * 1.4 / 28 * 60 + 10;
const fmt = m => { m = Math.round(m); return m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60 ? m % 60 + "분" : ""}` : `${m}분`; };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ---------- 방문지 목록 ----------
function renderFilters() {
  const chip = (t, v, label, n) => `<button class="chip ${filter.type === t && filter.value === v ? "on" : ""}" data-t="${t}" data-v="${v}">${label} ${n}</button>`;
  $("#routeChips").innerHTML = ROUTES.map((r, i) => chip("route", i + 1, r, SITES.filter(s => s.routes.includes(i + 1)).length)).join("");
  $("#regionChips").innerHTML = REGIONS.map(r => chip("region", r, r, SITES.filter(s => s.region === r).length)).join("");
}
function visibleSites() {
  const q = $("#search").value.trim();
  const base = q ? SITES.filter(s => s.name.includes(q) || s.addr.includes(q))
    : SITES.filter(s => filter.type === "route" ? s.routes.includes(filter.value) : s.region === filter.value);
  return base.filter(s => !($("#hideDone").checked && stamps[s.id]));
}
function renderList() {
  $("#siteList").innerHTML = visibleSites().map(s => `
    <li><input type="checkbox" data-id="${s.id}" ${selected.has(s.id) ? "checked" : ""}>
    <span class="nm" data-id="${s.id}">${esc(s.name)}</span>
    <span class="tag">${s.region}</span>${s.plus ? '<span class="tag">플러스</span>' : ""}${stamps[s.id] ? '<span class="done">✔ 도장</span>' : ""}</li>`).join("")
    || '<li class="muted">해당하는 방문지가 없어요.</li>';
  $("#selCount").textContent = selected.size;
  $("#go").disabled = selected.size < 2;
  const cur = $("#start").value;
  $("#start").innerHTML = '<option value="">자동 (가장 효율적)</option>' +
    [...selected].map(id => `<option value="${id}">${esc(byId[id].name)}</option>`).join("");
  if (selected.has(cur)) $("#start").value = cur;
  styleDots();
}

// 지도 위 점: 현재 목록에 보이는 곳은 크고 진하게(이름 표시), 선택한 곳은 초록, 나머지는 작고 흐리게
function styleDots() {
  const vis = new Set(visibleSites().map(s => s.id));
  SITES.forEach(s => {
    const sel = selected.has(s.id), v = vis.has(s.id);
    const size = sel ? 20 : v ? 16 : 7, color = sel ? "#2f6f5e" : v ? "#b3402a" : "#999";
    dots[s.id].setIcon({
      content: `<div class="dot"><i style="width:${size}px;height:${size}px;background:${color};box-sizing:border-box;opacity:${sel || v ? 1 : .5}"></i>${sel || v ? `<span>${esc(s.name)}</span>` : ""}</div>`,
      anchor: new naver.maps.Point(size / 2, size / 2) });
    dots[s.id].setZIndex(sel ? 3 : v ? 2 : 1);
  });
}
// 지도 보조 함수 (네이버지도 v3)
const ll = s => new naver.maps.LatLng(s.lat, s.lng);
function fitTo(list, pad, maxZoom) {
  const b = new naver.maps.LatLngBounds();
  list.forEach(s => b.extend(ll(s)));
  mapObj.fitBounds(b, { top: pad, right: pad, bottom: pad, left: pad });
  if (maxZoom && mapObj.getZoom() > maxZoom) mapObj.setZoom(maxZoom);
}
function showInfo(s, anchor) {
  infoWin.setContent(`<div class="iw"><b>${esc(s.name)}</b><br>${esc(routeNames(s))}<br>도장: ${esc(s.stamp)}<br><a href="https://map.naver.com/p/search/${encodeURIComponent(s.name)}" target="_blank" rel="noopener">네이버지도에서 보기</a></div>`);
  infoWin.open(mapObj, anchor);
}
function focusMap() {
  const v = visibleSites();
  if (v.length) fitTo(v, 60, 11);
}

// ---------- 결과 ----------
function pinIcon(n, color) {
  return { content: `<div class="pin" style="background:${color};width:28px;height:28px;line-height:24px">${n}</div>`, anchor: new naver.maps.Point(14, 14) };
}
function makeCourse() {
  const sites = [...selected].map(id => byId[id]);
  const route = buildRoute(sites, $("#start").value);
  const mode = $("#mode").value, limit = +$("#dayHours").value * 60, stay = +$("#stay").value;
  const date = $("#date").value;
  const baseDay = date ? new Date(date + "T00:00").getDay() : null;

  // 일자 분할
  const days = [[]]; let used = 0, totalKm = 0, totalMove = 0, totalVisit = 0;
  route.forEach((s, i) => {
    const km = i ? dist(route[i - 1], s) : 0, mv = i ? travelMin(km, mode) : 0;
    let cur = days[days.length - 1], newDay = false;
    if (cur.length && used + mv + stay > limit) { days.push([]); cur = days[days.length - 1]; used = 0; newDay = true; }
    used += (cur.length ? mv : 0) + stay;
    cur.push(s);
    if (!newDay) { totalKm += km; totalMove += mv; }
    totalVisit += stay;
  });

  // 지도
  courseLayer.forEach(o => o.setMap(null)); courseLayer = [];
  infoWin.close();
  days.forEach((d, di) => {
    const c = DAYCOLORS[di % DAYCOLORS.length];
    courseLayer.push(new naver.maps.Polyline({ map: mapObj, path: d.map(ll), strokeColor: c, strokeWeight: 4, strokeOpacity: .9, strokeStyle: "shortdash" }));
    d.forEach(s => {
      const m = new naver.maps.Marker({ map: mapObj, position: ll(s), icon: pinIcon(route.indexOf(s) + 1, c), zIndex: 10 });
      naver.maps.Event.addListener(m, "click", () => showInfo(s, m));
      courseLayer.push(m);
    });
  });
  fitTo(route, 50);

  // 텍스트
  let html = `<div class="sum"><span>방문지 <b>${route.length}곳</b></span><span>일 내 이동 <b>${Math.round(totalKm)}km (직선) · ${fmt(totalMove)}</b></span>
    <span>체류 <b>${fmt(totalVisit)}</b></span><span>일정 <b>${days.length}일</b></span></div>
    <p class="muted" style="margin-bottom:8px">이동시간은 직선거리를 도로거리로 보정한 대략값, 체류시간은 거점당 ${stay}분으로 일괄 계산했어요. 일차가 바뀔 때의 이동은 합계에서 제외됩니다.</p>`;
  let n = 0;
  days.forEach((d, di) => {
    const c = DAYCOLORS[di % DAYCOLORS.length];
    const wd = baseDay === null ? null : (baseDay + di) % 7;
    html += `<div class="day" style="background:${c}">${di + 1}일차${wd === null ? "" : ` (${WD[wd]}요일)`}</div>`;
    d.forEach((s, i) => {
      n++;
      const closed = wd !== null && s.closed.includes(wd);
      const prev = i ? d[i - 1] : null;
      if (prev) {
        const km = dist(prev, s);
        const kk = `https://map.naver.com/p/directions/${prev.lng},${prev.lat},${encodeURIComponent(prev.name)}/${s.lng},${s.lat},${encodeURIComponent(s.name)}/-/${mode === "car" ? "car" : "transit"}`;
        html += `<div class="leg">↓ 약 ${Math.round(km * 1.3)}km · ${fmt(travelMin(km, mode))} · <a href="${kk}" target="_blank" rel="noopener">길찾기</a></div>`;
      }
      html += `<div class="stop"><div class="num" style="background:${c}">${n}</div>
        <div class="info"><b>${esc(s.name)}</b> <span class="tag">${s.region}</span><br>
        <small>${esc(routeNames(s))} · 관람료 ${esc(s.fee || "정보 없음")}</small><br>
        <small>📍 도장: ${esc(s.stamp)}</small><br>
        <small>🕘 ${esc(s.hours || "운영시간 정보 없음")}</small>
        ${closed ? `<br><span class="warn">⚠ 이날은 정기 휴관일(${WD[wd]}요일)로 보여요. 날짜를 바꿔 보세요.</span>` : ""}</div>
        <button class="stampbtn ${stamps[s.id] ? "on" : ""}" data-stamp="${s.id}">${stamps[s.id] ? "도장 완료 ✔" : "도장 찍기"}</button></div>`;
    });
  });
  html += `<div class="row"><button class="ghost" id="share">🔗 코스 공유 링크 복사</button></div>`;
  $("#result").innerHTML = html;
  $("#share").onclick = () => {
    const url = location.origin + location.pathname + "#c=" + route.map(s => s.id).join(",");
    navigator.clipboard.writeText(url).then(() => alert("링크를 복사했어요!"), () => prompt("복사해 주세요", url));
  };
}

// ---------- 도장첩 ----------
function renderBook() {
  const got = SITES.filter(s => stamps[s.id]).length;
  $("#stampCount").textContent = got ? `(${got})` : "";
  $("#total").innerHTML = `<p style="font-size:18px;margin:4px 0 10px">전체 <b>${got}</b> / ${SITES.length} 곳 (${Math.round(got / SITES.length * 100)}%)</p>
    <div class="bar"><i style="width:${got / SITES.length * 100}%"></i></div>`;
  let ph = "", badges = "";
  ROUTES.forEach((r, i) => {
    const all = SITES.filter(s => s.routes.includes(i + 1)), d = all.filter(s => stamps[s.id]).length;
    ph += `<div class="prog"><b>${r}</b> ${d}/${all.length}<div class="bar"><i style="width:${d / all.length * 100}%"></i></div></div>`;
    badges += `<span class="badge ${d === all.length ? "got" : ""}">${d === all.length ? "🏅 " : ""}${r} 완주</span>`;
  });
  [["첫 도장", 1], ["5곳", 5], ["10곳", 10], ["20곳", 20], ["50곳", 50]].forEach(([t, k]) => badges += `<span class="badge ${got >= k ? "got" : ""}">${got >= k ? "⭐ " : ""}${t}</span>`);
  $("#regionProg").innerHTML = ph;
  $("#badges").innerHTML = badges;
}
function toggleStamp(id) {
  if (stamps[id]) delete stamps[id]; else stamps[id] = today();
  saveStamps(); renderBook(); renderList();
}

// ---------- 이벤트 ----------
document.addEventListener("click", e => {
  const t = e.target;
  if (t.dataset.t) { filter = { type: t.dataset.t, value: t.dataset.t === "route" ? +t.dataset.v : t.dataset.v }; $("#search").value = ""; renderFilters(); renderList(); focusMap(); }
  if (t.dataset.stamp) { toggleStamp(t.dataset.stamp); t.classList.toggle("on", !!stamps[t.dataset.stamp]); t.textContent = stamps[t.dataset.stamp] ? "도장 완료 ✔" : "도장 찍기"; }
  if (t.classList.contains("nm")) {
    const s = byId[t.dataset.id]; mapObj.setCenter(ll(s)); mapObj.setZoom(11);
    showInfo(s, dots[s.id]);
  }
  if (t.classList.contains("tab")) {
    document.querySelectorAll(".tab").forEach(b => b.classList.toggle("on", b === t));
    $("#plan").hidden = t.dataset.tab !== "plan"; $("#book").hidden = t.dataset.tab !== "book";
    if (t.dataset.tab === "plan") setTimeout(() => naver.maps.Event.trigger(mapObj, "resize"), 50);
  }
});
$("#siteList").addEventListener("change", e => {
  const id = e.target.dataset.id; if (!id) return;
  e.target.checked ? selected.add(id) : selected.delete(id); renderList();
});
$("#search").oninput = () => { renderList(); focusMap(); };
$("#hideDone").onchange = renderList;
$("#selAll").onclick = () => { visibleSites().forEach(s => selected.add(s.id)); renderList(); };
$("#clearSel").onclick = () => { selected.clear(); renderList(); };
$("#go").onclick = makeCourse;
$("#resetStamps").onclick = () => { if (confirm("모든 도장 기록을 지울까요?")) { stamps = {}; saveStamps(); renderBook(); renderList(); } };

// ---------- 시작 ----------
window.navermap_authFailure = () => { $("#map").innerHTML = '<div class="mapmsg">네이버 지도 인증에 실패했어요. 클라이언트 ID와 등록한 웹 서비스 URL(주소)을 확인해 주세요.</div>'; };
mapObj = new naver.maps.Map("map", { center: new naver.maps.LatLng(36.4, 127.9), zoom: 7, zoomControl: true,
  zoomControlOptions: { position: naver.maps.Position.TOP_RIGHT } });
infoWin = new naver.maps.InfoWindow({ content: "", borderWidth: 1, anchorSize: new naver.maps.Size(10, 10) });
SITES.forEach(s => {
  dots[s.id] = new naver.maps.Marker({ map: mapObj, position: ll(s) });
  naver.maps.Event.addListener(dots[s.id], "click", () => { selected.has(s.id) ? selected.delete(s.id) : selected.add(s.id); renderList(); });
});
renderFilters(); renderList(); renderBook(); focusMap();

const m = location.hash.match(/c=([\w,]+)/); // 공유 링크로 열기
if (m) { m[1].split(",").forEach(id => byId[id] && selected.add(id)); renderList(); if (selected.size > 1) makeCourse(); }

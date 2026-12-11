/* Kontrol — lógica del frontend. Vanilla JS sobre la API REST + WebSocket. */
(function () {
  "use strict";

  // ---- utilidades ------------------------------------------------------
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }
  function svg(p) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' + p + "</svg>"; }
  var ICON = {
    play: '<path d="M7 5l12 7-12 7z"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
    reboot: '<path d="M3 12a9 9 0 019-9 9 9 0 018 5M21 12a9 9 0 01-9 9 9 9 0 01-8-5"/><path d="M21 4v4h-4M3 20v-4h4"/>',
    force: '<path d="M18.4 5.6a9 9 0 11-12.8 0M12 2v8"/>',
    pause: '<path d="M6 4v16M20 4v16M6 12h14"/>',
    term: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M13 15h4"/>',
    edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/>',
    trash: '<path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/>',
    power: '<path d="M12 3v9M18.4 6.6a9 9 0 11-12.8 0"/>',
    grow: '<path d="M15 3h6v6M10 14L21 3M9 21H3v-6M3 21l7-7"/>',
    cpu: '<rect x="7" y="7" width="10" height="10" rx="1"/><path d="M9 3v2M15 3v2M9 19v2M15 19v2M3 9h2M3 15h2M19 9h2M19 15h2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    topo: '<rect x="2" y="3" width="7" height="5" rx="1"/><rect x="15" y="3" width="7" height="5" rx="1"/><rect x="8.5" y="16" width="7" height="5" rx="1"/><path d="M5.5 8v3.5h13V8M12 11.5V16"/>',
  };
  var TY = { kvm: ["b-kvm", "KVM"], docker: ["b-docker", "Docker"], lxc: ["b-lxc", "LXC"], openstack: ["b-os", "OpenStack"] };
  var ST = {
    run: ["p-run", "en marcha", "s-run"],
    stop: ["p-stop", "detenida", "s-stop"],
    pause: ["p-pause", "pausada", "s-pause"],
    unknown: ["p-unknown", "desconocido", "s-unknown"],
  };
  function st(s) { return ST[s] || ST.unknown; }
  function ty(t) { return TY[t] || ["", t]; }

  async function api(path, options) {
    var res = await fetch(path, options);
    var data = null;
    try { data = await res.json(); } catch (e) { /* vacío */ }
    if (!res.ok) {
      var detail = (data && data.detail) || res.statusText || "Error";
      throw new Error(detail);
    }
    return data;
  }

  function toast(msg, kind) {
    var box = document.getElementById("toasts");
    kind = kind || "";
    // Si el último mensaje es idéntico, lo agrupamos con un contador en vez de
    // apilar otro (apagar varias máquinas ya no llena la pantalla de avisos).
    var last = box.lastElementChild;
    if (last && last.getAttribute("data-msg") === msg && last.getAttribute("data-kind") === kind) {
      var n = (parseInt(last.getAttribute("data-count"), 10) || 1) + 1;
      last.setAttribute("data-count", n);
      last.textContent = msg + " (×" + n + ")";
      clearTimeout(last._t);
      last._t = setTimeout(function () { last.remove(); }, 4000);
      return;
    }
    // Tope de avisos visibles: si llegan más, se van quitando los más viejos.
    while (box.children.length >= 4) box.removeChild(box.firstChild);
    var el = document.createElement("div");
    el.className = "toast" + (kind ? " " + kind : "");
    el.textContent = msg;
    el.setAttribute("data-msg", msg);
    el.setAttribute("data-kind", kind);
    el.setAttribute("data-count", "1");
    box.appendChild(el);
    el._t = setTimeout(function () { el.remove(); }, 4000);
  }

  // ---- estado global ---------------------------------------------------
  var machines = [];
  var modules = [];
  var netsData = [];
  var netMode = "create";
  var netEditTarget = null;
  var currentMachine = null;   // ficha abierta ahora mismo
  var diskTarget = null;       // disco que se está redimensionando
  var fichaId = null;          // id de la máquina cuya ficha está abierta
  var baseView = "maquinas";   // vista que queda debajo de la ficha
  var pendingNetKey = null;    // red a resaltar al abrir la vista Redes
  var pendingOff = {};         // ids de máquinas que hemos mandado apagar (aún en marcha)

  // ---- navegación entre vistas ----------------------------------------
  var VIEWS = ["maquinas", "proyectos", "topologia", "ficha", "redes", "openstack"];
  var TITLES = { maquinas: "Máquinas", proyectos: "Proyectos", topologia: "Topología", ficha: "Ficha de máquina", redes: "Redes", consola: "Consola", openstack: "OpenStack" };
  var shown = null;            // vista que se está viendo
  // la consola es un cajón inferior común a todas las vistas
  function setDock(on) {
    nf("dock").classList.toggle("open", on);
    nf("docktog").setAttribute("aria-expanded", on);
    if (!on) return;
    fillConsoleSelect();
    setTimeout(function () { (mosaic ? sessions : [activeSession()]).forEach(function (x) { if (x) remeasureAndFit(x); }); }, 60);
  }
  function markRow() {
    document.querySelectorAll("#mrows .unit").forEach(function (u) { u.classList.toggle("sel", !!fichaId && u.getAttribute("data-id") === fichaId); });
    document.querySelectorAll("#sidetree .nav").forEach(function (u) { u.classList.toggle("sel", u.getAttribute("data-tree") === fichaId); });
  }
  function show(v) {
    if (v === "consola") { setDock(true); return; }   // la consola vive abajo, no es una vista
    if (VIEWS.indexOf(v) < 0) v = "maquinas";
    var changed = v !== shown; shown = v;
    if (v !== "ficha") { baseView = v; fichaId = null; markRow(); }
    document.getElementById("fichaclose").setAttribute("data-view", baseView);
    document.querySelectorAll("section.view").forEach(function (s) {
      var sv = s.getAttribute("data-view");
      s.hidden = sv !== v;
    });
    document.querySelectorAll(".nav[data-view]").forEach(function (n) {
      n.setAttribute("aria-current", v !== "ficha" && n.getAttribute("data-view") === v ? "true" : "false");
    });
    var t = document.getElementById("viewtitle");
    if (TITLES[v]) t.textContent = TITLES[v];
    try { location.hash = v; } catch (e) {}
    if (v === "proyectos") renderProjects();
    if (v === "topologia") { renderTopology(); loadTopology(); }
    if (v === "redes") loadNetworks();
    if (v === "openstack" && window.KontrolOS) window.KontrolOS.render();
    if (changed) document.getElementById("main").scrollTop = 0;
  }
  document.addEventListener("click", function (e) {
    var el = e.target.closest && e.target.closest("[data-view]");
    if (el && !el.classList.contains("view")) { e.preventDefault(); show(el.getAttribute("data-view")); }
    var soon = e.target.closest && e.target.closest("[data-soon]");
    if (soon) { toast(soon.getAttribute("data-soon")); }
  });

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && location.hash === "#ficha" && !document.querySelector(".modal:not([hidden])") &&
      !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) show(baseView);
  }, true);   // en captura: antes de que un diálogo abierto se cierre con la misma tecla

  // ---- máquinas: carga y render ---------------------------------------
  // confirmación de borrado: basta con escribir sí o no
  function isYes(v) { return /^s[ií]$/i.test((v || "").trim()); }
  function isNo(v) { return /^no$/i.test((v || "").trim()); }

  function moduleSelect(current) {
    var opts = modules.map(function (m) { return m.name; });
    var html = '<select class="modsel" aria-label="Proyecto">';
    html += '<option value=""' + (!current ? " selected" : "") + ">Sin proyecto</option>";
    opts.forEach(function (name) {
      html += "<option" + (name === current ? " selected" : "") + ">" + esc(name) + "</option>";
    });
    html += "</select>";
    return html;
  }

  // ---- lista lateral de máquinas e inicio
  var hostm = null;        // últimas métricas del anfitrión
  var cloudRam = null;     // [usado, límite] en GiB de la cuota de OpenStack
  var picked = {};         // máquinas marcadas para actuar sobre varias
  var STEEL = "#a6b7c1";   // pintura de las que no tienen proyecto

  function r1(n) { return Math.round(n * 10) / 10; }
  function ramOf(m) {
    var x = /^([\d.]+)\s*(GiB|MiB)/.exec(String(m.memory || ""));
    return x ? parseFloat(x[1]) / (x[2] === "MiB" ? 1024 : 1) : 0;
  }
  function paintOf(m) {
    var p = m.module && modules.filter(function (x) { return x.name === m.module; })[0];
    return p && /^#[0-9a-f]{6}$/i.test(p.color || "") ? p.color : STEEL;
  }
  // tinta legible sobre la pintura
  function inkOn(hex) {
    var l = [1, 3, 5].map(function (i) { var c = parseInt(hex.substr(i, 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
    return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2] > 0.2 ? "#0a1826" : "#ffffff";
  }
  function paintStyle(m) { var c = paintOf(m); return "--paint:" + c + ";--on:" + inkOn(c); }
  function effState(m) { return pendingOff[m.id] && m.state === "run" ? "stop" : m.state; }
  // RAM libre estimada: lo que usa ahora el equipo o lo reservado por lo encendido, lo que sea mayor
  function ramFree() {
    if (!hostm || !hostm.available) return null;
    var on = machines.reduce(function (a, m) { return a + (m.type !== "openstack" && effState(m) === "run" ? ramOf(m) : 0); }, 0);
    return hostm.mem_total_gib - Math.max(hostm.mem_used_gib, on);
  }

  function isOn(m) { var e = effState(m); return e === "run" || e === "pause"; }
  function ip4(m) { return /\d/.test(m.ip || "") ? String(m.ip).split(/[ ,]/)[0] : ""; }
  function rowActs(m) {
    var off = pendingOff[m.id] && m.state === "run";
    return (off ? "" : m.state === "run"
      ? '<button class="iact" title="Apagar" data-act="stop">' + svg(ICON.stop) + "</button>" +
        '<button class="iact" title="Reiniciar" data-act="reboot">' + svg(ICON.reboot) + "</button>"
      : '<button class="iact go" title="Arrancar" data-act="start">' + svg(ICON.play) + "</button>") +
      '<button class="iact" title="Consola" data-act="console">' + svg(ICON.term) + "</button>" +
      (effState(m) === "stop" ? '<button class="iact danger" title="Borrar máquina" data-delmachine="' + esc(m.id) + '">' + svg(ICON.trash) + "</button>" : "");
  }
  function unitAttrs(m) {
    var search = [m.name, m.ip, m.description, m.module, (m.tags || []).join(" ")].join(" ").toLowerCase();
    return ' data-id="' + esc(m.id) + '" data-type="' + esc(m.type) + '" data-state="' + esc(effState(m)) + '" data-module="' + esc(m.module || "") + '" data-search="' + esc(search) + '" style="' + paintStyle(m) + '"';
  }
  function stateText(m) { return pendingOff[m.id] && m.state === "run" ? "apagándose…" : st(m.state)[1]; }
  function machineRow(m) {
    var t = ty(m.type), ip = ip4(m), s = pendingOff[m.id] && m.state === "run" ? st("stop") : st(m.state);
    return '<article class="unit mrow u-' + esc(effState(m)) + '" tabindex="0" title="' + esc([m.name, m.description].filter(Boolean).join(" · ")) + '"' + unitAttrs(m) + ">" +
      '<button class="u-pick" aria-pressed="' + !!picked[m.id] + '" title="Marcar para actuar sobre varias" aria-label="Marcar ' + esc(m.name) + '"></button>' +
      '<div class="h-n"><b>' + esc(m.name) + '</b><span>' + t[1] + (ramOf(m) ? " · " + esc(m.memory) : "") + (/^\d/.test(m.vcpus) ? " · " + esc(m.vcpus) + " vCPU" : "") + "</span></div>" +
      '<span class="pill ' + s[0] + '"><span class="dot"></span>' + esc(stateText(m)) + "</span>" +
      '<div class="ipcell">' + (ip ? '<button class="u-ip mono" data-copy="' + esc(ip) + '" title="Copiar IP">' + esc(ip) + '</button><button class="u-ip mono" data-copy="ssh ' + esc(ip) + '" title="Copiar el comando ssh">ssh</button>' : '<span class="u-ip none">sin IP</span>') + "</div>" +
      '<span class="modcell">' + moduleSelect(m.module) + '</span><div class="rowacts">' + rowActs(m) + "</div></article>";
  }

  // ---- gráficas: muestras reales de la última hora, guardadas en el navegador
  var HKEY = "kontrol-muestras", hist = [];
  try { hist = JSON.parse(localStorage.getItem(HKEY)) || []; } catch (e) {}
  function sample(mt, run) {
    var now = Date.now();
    hist = hist.filter(function (x) { return now - x.t < 3600000 && x.t <= now; });
    var last = hist[hist.length - 1];
    if (last && now - last.t < 4000) hist.pop();   // recargas seguidas: solo la última
    hist.push({ t: now, cpu: mt.cpu_percent, mem: mt.mem_percent, disk: mt.disk_percent, run: run });
    try { localStorage.setItem(HKEY, JSON.stringify(hist)); } catch (e) {}
  }
  function curve(p) {
    return p.map(function (q, i) {
      if (!i) return "M" + q[0] + " " + q[1];
      var o = p[i - 1], mx = r1((o[0] + q[0]) / 2);
      return "C" + mx + " " + o[1] + " " + mx + " " + q[1] + " " + q[0] + " " + q[1];
    }).join("");
  }
  function area(id, pts, h, color) {
    if (pts.length < 2) return "";
    var c = curve(pts);
    return '<path d="' + c + "L" + pts[pts.length - 1][0] + " " + h + "L" + pts[0][0] + " " + h + 'Z" fill="url(#' + id + ')"/><path d="' + c + '" fill="none" stroke="' + color + '" stroke-width="2" vector-effect="non-scaling-stroke"/>';
  }
  function grad(id, color) { return '<linearGradient id="' + id + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + color + '" stop-opacity=".32"/><stop offset="1" stop-color="' + color + '" stop-opacity="0"/></linearGradient>'; }
  function spark(k, color, span) {
    var d = hist.slice(-60).map(function (x) { return x[k]; });
    if (d.length === 1) d.push(d[0]);   // recién abierto: línea plana con el valor actual
    if (!d.length) return '<svg class="spark"></svg>';
    var lo = Math.min.apply(null, d), hi = Math.max.apply(null, d), mid = (lo + hi) / 2;
    if (hi - lo < span) { lo = mid - span / 2; hi = mid + span / 2; }
    var pts = d.map(function (v, i) { return [r1(i * 200 / (d.length - 1)), r1(40 - (v - lo) * 34 / (hi - lo))]; });
    return '<svg class="spark" viewBox="0 0 200 44" preserveAspectRatio="none" aria-hidden="true"><defs>' + grad("sp-" + k, color) + "</defs>" + area("sp-" + k, pts, 44, color) + "</svg>";
  }
  function kpi(lbl, val, unit, sub, icon, k, color, span) {
    return '<article class="kpi" style="--c:' + color + '"><div class="k-h"><span>' + lbl + '</span><i>' + svg(icon) + "</i></div><b>" + val + (unit ? "<small>" + unit + "</small>" : "") + "</b><p>" + sub + "</p>" + spark(k, color, span) + "</article>";
  }
  function activity() {
    var now = Date.now(), t0 = hist.length ? hist[0].t : now, win = Math.max(15000, now - t0), from = now - win;
    var top = Math.max.apply(null, [10].concat(hist.map(function (x) { return Math.max(x.cpu, x.mem); })));
    top = [10, 20, 40, 60, 80, 100].filter(function (v) { return v >= top; })[0] || 100;
    function serie(k, color) {
      var runs = [], cur = [];
      hist.forEach(function (x, i) {
        if (i && x.t - hist[i - 1].t > 150000) { runs.push(cur); cur = []; }   // hueco: la aplicación estaba cerrada
        cur.push([r1((x.t - from) * 600 / win), r1(200 - x[k] * 200 / top)]);
      });
      if (hist.length === 1) cur.unshift([0, cur[0][1]]);
      runs.push(cur);
      return "<defs>" + grad("ac-" + k, color) + "</defs>" + runs.map(function (p) { return area("ac-" + k, p, 200, color); }).join("");
    }
    function hh(t) { return new Date(t).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" }); }
    var last = hist[hist.length - 1];
    return '<section class="panel activity"><div class="p-h"><div><h3>Actividad del equipo</h3><p>' + (last && now - t0 > 60000 ? "Últimos " + Math.round((now - t0) / 60000) + " minutos" : "Empezando a tomar muestras") + '</p></div><div class="legend"><span style="--c:var(--green)">CPU</span><span style="--c:var(--blue)">Memoria</span></div></div>' +
      '<div class="plot"><div class="ys">' + [1, .75, .5, .25, 0].map(function (f) { return "<span>" + top * f + " %</span>"; }).join("") + '</div><div class="pl"><svg viewBox="0 0 600 200" preserveAspectRatio="none" role="img" aria-label="CPU y memoria de la última hora">' + serie("mem", "var(--blue)") + serie("cpu", "var(--green)") + '</svg></div><div class="xs">' +
      [0, .25, .5, .75, 1].map(function (f) { return "<span>" + hh(from + win * f) + "</span>"; }).join("") + "</div></div></section>";
  }
  // Memoria del equipo: un arco por cada máquina encendida, del color de su proyecto
  function ramBar(here) {
    if (!hostm || !hostm.available) return "";
    var tot = hostm.mem_total_gib, free = ramFree(), sum = here.reduce(function (a, m) { return a + ramOf(m); }, 0), sys = Math.max(0, hostm.mem_used_gib - sum);
    var scale = Math.max(tot, sum + sys), at = 0, arcs = "", rows = "";
    function arc(cls, color, v) {
      var p = v * 100 / scale;
      arcs += '<circle class="' + cls + '" cx="60" cy="60" r="48" pathLength="100" stroke="' + color + '" stroke-dasharray="' + Math.max(0.3, p - 0.9) + ' 100" stroke-dashoffset="' + -at + '"/>'; at += p;
    }
    function row(color, name, v) { rows += '<li><i style="background:' + color + '"></i><span>' + esc(name) + "</span><b>" + r1(v) + " GiB</b></li>"; }
    if (sys) { arc("", "var(--blue)", sys); row("var(--blue)", "Sistema", sys); }
    here.filter(ramOf).forEach(function (m) { arc("", paintOf(m), ramOf(m)); row(paintOf(m), m.name, ramOf(m)); });
    row("var(--surface-3)", "Libre", Math.max(0, free));
    return '<section class="panel ram board b-host" data-total="' + tot + '" data-used="' + (tot - free) + '"><div class="p-h"><div><h3>Memoria</h3><p data-loadmsg>' + r1(free) + " GiB libres de " + r1(tot) + "</p></div></div>" +
      '<div class="ringbox"><div class="donut"><svg viewBox="0 0 120 120"><circle class="track" cx="60" cy="60" r="48"/>' + arcs + '<circle class="ghost" data-scale="' + scale + '" cx="60" cy="60" r="48" pathLength="100" stroke-dashoffset="' + -at + '"/></svg><div><b>' + Math.round((tot - free) * 100 / tot) + ' %</b><span>en uso</span></div></div><ul>' + rows + "</ul></div>" +
      (cloudRam && cloudRam[1] > 0 ? '<p class="cloudnote">OpenStack: ' + r1(cloudRam[0]) + " de " + r1(cloudRam[1]) + " GiB de tu cuota de memoria.</p>" : "") + "</section>";
  }
  function homeHtml() {
    var here = machines.filter(function (m) { return isOn(m) && m.type !== "openstack"; });
    var run = machines.filter(function (m) { return m.state === "run"; }).length, h = hostm;
    if (!h || !h.available) return "";
    return '<div class="dash kpis">' +
      kpi("Máquinas encendidas", run, "de " + machines.length, modules.length + (modules.length === 1 ? " proyecto" : " proyectos"), '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/>', "run", "var(--green)", 4) +
      kpi("CPU", h.cpu_percent, "%", h.cpu_count + " núcleos · carga " + h.load1, ICON.cpu, "cpu", "var(--teal)", 10) +
      kpi("Memoria", h.mem_used_gib, "GiB", "de " + h.mem_total_gib + " GiB · " + Math.round(h.mem_percent) + " %", '<rect x="2" y="7" width="20" height="10" rx="1.5"/><path d="M6 17v3M10 17v3M14 17v3M18 17v3M7 10.5v3M12 10.5v3M17 10.5v3"/>', "mem", "var(--blue)", 10) +
      kpi("Disco", h.disk_used_gib, "GiB", "de " + h.disk_total_gib + " GiB · " + Math.round(h.disk_percent) + " %", '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>', "disk", "var(--amber)", 10) +
      '</div><div class="dash two">' + activity() + ramBar(here) + "</div>";
  }
  function homeProjects() {
    return '<div class="p-h"><div><h3>Proyectos</h3><p>Empezar a trabajar en…</p></div></div>' + modules.map(function (p) {
      var ms = machines.filter(function (m) { return m.module === p.name; }), o = ms.filter(function (m) { return effState(m) === "run"; });
      var need = ms.reduce(function (a, m) { return a + (isOn(m) || m.type === "openstack" ? 0 : ramOf(m)); }, 0);
      return '<article class="goal" style="' + paintStyle({ module: p.name }) + '"><div class="g-h"><button class="l-n" data-hp="open" data-name="' + esc(p.name) + '">' + esc(p.name) + "</button><span>" + (ms.length ? o.length + " de " + ms.length : "vacío") + '</span></div><div class="gbar"><i style="width:' + (ms.length ? o.length * 100 / ms.length : 0) + '%"></i></div><div class="g-f"><span>' +
        (ms.length ? (need ? "Faltan " + r1(need) + " GiB por encender" : "Todo encendido") : "Sin máquinas todavía") + "</span>" +
        (ms.length && o.length < ms.length ? '<button class="tbtn sm" data-hp="start" data-name="' + esc(p.name) + '">Encender</button>' : "") +
        (o.length ? '<button class="tbtn sm" data-hp="console" data-name="' + esc(p.name) + '">Consolas</button><button class="tbtn sm" data-hp="stop" data-name="' + esc(p.name) + '">Apagar</button>' : "") +
        (ms.length ? "" : '<button class="tbtn sm" data-hp="open" data-name="' + esc(p.name) + '">Ver proyecto</button>') + "</div></article>";
    }).join("");
  }
  // barra lateral: las encendidas cuelgan de Inicio, para saltar entre fichas
  function renderTree(on) {
    nf("sidetree").hidden = !on.length;
    nf("sidetree").innerHTML = on.map(function (m) {
      return '<button class="nav' + (m.id === fichaId ? " sel" : "") + '" data-tree="' + esc(m.id) + '" title="Ficha de ' + esc(m.name) + '"><span class="t">' + esc(m.name) + '</span><span class="sdot ' + st(effState(m))[2] + '"></span></button>';
    }).join("");
  }
  nf("sidetree").addEventListener("click", function (e) { var b = e.target.closest("[data-tree]"); if (b) openFicha(b.getAttribute("data-tree")); });

  function renderRows() {
    var act = document.activeElement, box = act && act.closest ? act.closest("#mrows") : null;
    var focused = box && act.classList.contains("unit") ? act.getAttribute("data-id") : null;
    machines.forEach(function (m) { if (pendingOff[m.id] && m.state !== "run") delete pendingOff[m.id]; });
    var live = machines.map(function (m) { return m.id; });
    Object.keys(picked).forEach(function (id) { if (live.indexOf(id) < 0) delete picked[id]; });
    var on = machines.filter(isOn), off = machines.filter(function (m) { return !isOn(m); });
    nf("mrows").innerHTML = (on.length ? '<h4 class="s-h">Encendidas<span>' + on.length + "</span></h4>" + on.map(machineRow).join("") : "") +
      (off.length ? '<h4 class="s-h">Apagadas<span>' + off.length + "</span></h4>" + off.map(machineRow).join("") : "");
    nf("home").innerHTML = homeHtml(); nf("homeproj").innerHTML = homeProjects(); renderTree(on);
    applyFilters(); markRow();
    if (focused) { var fu = box.querySelector('.unit[data-id="' + CSS.escape(focused) + '"]'); if (fu) fu.focus({ preventScroll: true }); }
    document.dispatchEvent(new Event("kontrol:rows"));
  }

  function renderCounts(metrics) {
    var total = machines.length;
    var run = machines.filter(function (m) { return m.state === "run"; }).length;
    var kvm = machines.filter(function (m) { return m.type === "kvm"; }).length;
    var dk = machines.filter(function (m) { return m.type === "docker"; }).length;
    var lx = machines.filter(function (m) { return m.type === "lxc"; }).length;
    document.getElementById("navcount").textContent = total;
    var asig = machines.reduce(function (acc, m) { return acc + (m.type === "openstack" ? 0 : ramOf(m)); }, 0);
    var mt = metrics && metrics.available ? metrics.mem_total_gib : 0;
    nf("maqsub").textContent = run + " de " + total + " máquinas encendidas" + (mt && asig > mt ? " · encenderlas todas pide " + r1(asig) + " GiB y solo hay " + r1(mt) : "");
    var osn = machines.filter(function (m) { return m.type === "openstack"; }).length;
    var cnt = { all: total, kvm: kvm, docker: dk, lxc: lx, openstack: osn };
    document.querySelectorAll("#tipofilter [data-cnt]").forEach(function (s) { s.textContent = cnt[s.getAttribute("data-cnt")]; });
    renderRailProjects();
    nf("sbinfo").textContent = run + " de " + total + (total === 1 ? " máquina encendida" : " máquinas encendidas");

    var host = nf("railhost");
    hostm = metrics;
    if (metrics && metrics.available) sample(metrics, run);
    if (!metrics || !metrics.available) { host.hidden = true; return; }
    var tot = metrics.mem_total_gib;
    function hrow(lbl, val, pct) {
      return '<div class="rh-r"><div class="rh-l"><span>' + lbl + "</span><b>" + val + "</b></div>" +
        '<div class="meter"><i style="width:' + Math.min(pct, 100) + '%"></i></div></div>';
    }
    host.innerHTML = '<div class="rh-h">Este equipo<span>' + metrics.cpu_count + " núcleos</span></div>" +
      hrow("CPU", metrics.cpu_percent + " %", metrics.cpu_percent) +
      hrow("RAM", metrics.mem_used_gib + " / " + tot + " GiB", metrics.mem_percent) +
      hrow("Disco", Math.round(metrics.disk_used_gib) + " / " + Math.round(metrics.disk_total_gib) + " GiB", metrics.disk_percent);
    host.hidden = false;
  }

  function renderModuleChips() {
    var sel = nf("modulosel"), cur = sel.value || "all";
    var html = '<option value="all">Todos los proyectos</option>';
    modules.forEach(function (m) { html += '<option value="' + esc(m.name) + '">' + esc(m.name) + "</option>"; });
    html += '<option value="__none__">Sin proyecto</option>';
    sel.innerHTML = html;
    sel.value = (cur === "all" || cur === "__none__" || modules.some(function (m) { return m.name === cur; })) ? cur : "all";
    renderRailProjects();
  }

  // Pestañas de proyecto sobre la lista: al pulsar uno se filtra la lista de máquinas
  function renderRailProjects() {
    var cur = nf("modulosel").value;
    var items = [{ key: "all", name: "Todos", n: machines.length }].concat(modules.map(function (p) {
      return { key: p.name, name: p.name, color: p.color || "var(--ink-3)",
        n: machines.filter(function (m) { return m.module === p.name; }).length };
    }), [{ key: "__none__", name: "Sin proyecto", n: machines.filter(function (m) { return !m.module; }).length }]);
    nf("railprojects").innerHTML = items.map(function (p) {
      return '<button class="ptab" data-proj="' + esc(p.key) + '" aria-pressed="' + (cur === p.key ? "true" : "false") + '">' +
        (p.color ? '<span class="pdot" style="background:' + esc(p.color) + '"></span>' : "") +
        '<span class="t">' + esc(p.name) + '</span><span class="count">' + (p.n || "") + "</span></button>";
    }).join("");
  }

  async function loadMachines() {
    try {
      var results = await Promise.all([api("/api/machines"), api("/api/metrics").catch(function () { return null; })]);
      machines = results[0] || [];
      renderCounts(results[1]);
      if (machines.some(function (m) { return m.type === "openstack"; })) {
        api("/api/openstack/overview").then(function (q) { if (q && q.ram_mib) { var first = !cloudRam; cloudRam = [(q.ram_mib[0] || 0) / 1024, (q.ram_mib[1] || 0) / 1024]; if (first) renderRows(); } }).catch(function () {});
      }
      renderRows();
      fillConsoleSelect();
      renderProjects();
      if (!nf("topoboard").closest("section").hidden) renderTopology();
    } catch (e) {
      toast("No se pudieron cargar las máquinas: " + e.message, "err");
    }
  }

  // ---- filtros ---------------------------------------------------------
  function activeChip(id) {
    var g = document.getElementById(id);
    var b = g && g.querySelector('button[aria-pressed="true"]');
    return b ? b.getAttribute("data-k") : "all";
  }
  function applyFilters() {
    var q = (document.getElementById("maqsearch").value || "").trim().toLowerCase();
    var est = document.getElementById("estadosel").value;
    var tip = activeChip("tipofilter");
    var mod = nf("modulosel").value || "all";
    var shown = 0;
    document.querySelectorAll("#mrows .unit").forEach(function (tr) {
      var okQ = !q || (tr.getAttribute("data-search") || "").indexOf(q) >= 0;
      var okE = est === "all" || tr.getAttribute("data-state") === est;
      var okT = tip === "all" || tr.getAttribute("data-type") === tip;
      var dmod = tr.getAttribute("data-module") || "";
      var okM = mod === "all" || (mod === "__none__" ? dmod === "" : dmod === mod);
      var vis = okQ && okE && okT && okM;
      tr.hidden = !vis; if (vis) shown++;
    });
    document.getElementById("maqempty").hidden = shown > 0;
    document.querySelectorAll("#mrows .s-h").forEach(function (h) {     // títulos sin filas a la vista
      var n = h.nextElementSibling, any = false;
      while (n && n.classList.contains("unit")) { if (!n.hidden) any = true; n = n.nextElementSibling; }
      h.hidden = !any;
    });
  }
  function wireChips(id) {
    document.getElementById(id).addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      this.querySelectorAll("button").forEach(function (x) { x.setAttribute("aria-pressed", x === b ? "true" : "false"); });
      applyFilters();
    });
  }

  function togglePick(id) {
    if (picked[id]) delete picked[id]; else picked[id] = true;
    document.querySelectorAll(".unit").forEach(function (u) {
      var pk = u.querySelector(".u-pick"); if (pk) pk.setAttribute("aria-pressed", !!picked[u.getAttribute("data-id")]);
    });
    document.dispatchEvent(new Event("kontrol:rows"));
  }
  function copyText(t) {
    var ok = function () { toast("Copiado: " + t, "ok"); };
    var old = function () {                   // respaldo para la ventana WebKit
      var ta = document.createElement("textarea"); ta.value = t; document.body.appendChild(ta); ta.select();
      var done = false; try { done = document.execCommand("copy"); } catch (e) {}
      ta.remove(); if (done) ok(); else toast("No se pudo copiar " + t, "err");
    };
    if (navigator.clipboard) navigator.clipboard.writeText(t).then(ok, old); else old();
  }

  // ---- acciones sobre filas -------------------------------------------
  async function doAction(id, op) {
    try {
      await api("/api/machines/" + encodeURIComponent(id) + "/action", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: op }),
      });
      toast("Orden enviada: " + op, "ok");
      if (op === "stop" || op === "forceoff") { pendingOff[id] = true; renderRows(); }
      else if (op === "start" || op === "reboot") { delete pendingOff[id]; }
      setTimeout(loadMachines, 600);
      // si su ficha está abierta (y no se están editando las notas), se refresca
      setTimeout(function () { if (fichaId === id && !nf("meta-desc")) openFicha(id); }, 800);
    } catch (e) {
      toast("Error: " + e.message, "err");
    }
  }
  async function patchModule(id, value) {
    try {
      await api("/api/machines/" + encodeURIComponent(id), {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ module: value }),
      });
      var m = machines.filter(function (x) { return x.id === id; })[0];
      if (m) m.module = value;
      toast("Proyecto actualizado", "ok");
      renderProjects();
      renderRows(); renderRailProjects();
    } catch (e) {
      toast("Error: " + e.message, "err");
    }
  }

  var port = document.querySelector(".app");
  port.addEventListener("change", function (e) {
    var sel = e.target.closest(".modsel"), tr = e.target.closest(".unit"); if (!sel || !tr) return;
    tr.setAttribute("data-module", sel.value);
    patchModule(tr.getAttribute("data-id"), sel.value);
  });
  port.addEventListener("click", function (e) {
    if (e.target.closest(".modsel")) return;
    var tr = e.target.closest(".unit"); if (!tr) return;
    var id = tr.getAttribute("data-id");
    var cp = e.target.closest("[data-copy]");
    if (cp) { copyText(cp.getAttribute("data-copy")); return; }
    if (e.target.closest(".u-pick") || e.ctrlKey || e.metaKey) { togglePick(id); return; }
    var actBtn = e.target.closest("[data-act]");
    if (actBtn) {
      e.stopPropagation();
      var act = actBtn.getAttribute("data-act");
      if (act === "console") {
        if (tr.getAttribute("data-type") === "openstack" && window.KontrolOS) window.KontrolOS.console(id);
        else openConsole(id);
        return;
      }
      doAction(id, act);
      return;
    }
    openFicha(id);
  });

  port.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && e.target.classList.contains("unit")) openFicha(e.target.getAttribute("data-id"));
  });

  // ---- borrar máquina (solo apagada) ---------------------------------
  async function openDeleteMachine(id) {
    var plan;
    try { plan = await api("/api/machines/" + encodeURIComponent(id) + "/delete-plan"); }
    catch (e) { toast("Error: " + e.message, "err"); return; }
    if (plan.running) { toast("Apaga la máquina antes de borrarla", "err"); return; }
    var li = function (it, why) {
      return "<li><span class=\"mono\">" + esc(it.path) + "</span>" + (it.dev ? ' <span class="muted">· ' + esc(it.dev) + "</span>" : "") +
        (why && it.why ? ' <span class="muted">— ' + esc(it.why) + "</span>" : "") + "</li>";
    };
    var t = ty(plan.type);
    var wrap = document.createElement("div");
    wrap.className = "modal";
    wrap.innerHTML =
      '<div class="sheet" role="dialog" aria-modal="true" aria-label="Borrar máquina">' +
      '<div class="sheet-h"><h3>Borrar ' + esc(plan.name) + '</h3><span class="badge ' + t[0] + '">' + t[1] + "</span>" +
      '<button class="iact x" data-x aria-label="Cerrar">' + svg('<path d="M6 6l12 12M18 6L6 18"/>') + "</button></div>" +
      '<div class="sheet-b"><div class="delplan">' +
      "<p><b>Se borrará:</b></p><ul>" + plan.delete.map(function (i) { return li(i); }).join("") +
      (plan.snapshots ? "<li>" + plan.snapshots + " snapshot" + (plan.snapshots > 1 ? "s" : "") + "</li>" : "") + "</ul>" +
      (plan.keep.length ? "<p><b>Se conserva:</b></p><ul>" + plan.keep.map(function (i) { return li(i, true); }).join("") + "</ul>" : "") +
      '<p class="muted">No se puede deshacer. ¿Seguro que quieres borrarla? Escribe <b>sí</b> o <b>no</b>.</p></div>' +
      '<div class="field"><input type="text" data-confirm autocomplete="off" spellcheck="false" placeholder="sí / no"></div>' +
      '<p class="errline" data-err hidden></p></div>' +
      '<div class="sheet-f"><button class="tbtn" data-x>Cancelar</button>' +
      '<button class="tbtn danger-solid" data-go disabled>' + svg(ICON.trash) + "Borrar definitivamente</button></div></div>";
    document.body.appendChild(wrap);
    var inp = wrap.querySelector("[data-confirm]"), go = wrap.querySelector("[data-go]"), err = wrap.querySelector("[data-err]");
    var close = function () { wrap.remove(); };
    inp.addEventListener("input", function () { go.disabled = !isYes(inp.value); });
    inp.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { if (isNo(inp.value)) close(); else if (!go.disabled) go.click(); }
      if (e.key === "Escape") close();
    });
    wrap.addEventListener("click", function (e) { if (e.target === wrap || e.target.closest("[data-x]")) close(); });
    go.addEventListener("click", async function () {
      go.disabled = true; err.hidden = true; go.lastChild.textContent = "Borrando…";
      try {
        var r = await api("/api/machines/" + encodeURIComponent(id) + "?confirm=" + encodeURIComponent(plan.name), { method: "DELETE" });
        close();
        toast("Borrada: " + plan.name + (r.errors && r.errors.length ? " (algún fichero no se pudo quitar: " + r.errors.join("; ") + ")" : ""),
          r.errors && r.errors.length ? "err" : "ok");
        if (fichaId === id) show(baseView);
        await loadMachines();
      } catch (e) {
        err.textContent = e.message; err.hidden = false; go.disabled = false; go.lastChild.textContent = "Borrar definitivamente";
      }
    });
    setTimeout(function () { inp.focus(); }, 30);
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-delmachine]");
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    openDeleteMachine(b.getAttribute("data-delmachine"));
  }, true);

  // ---- ficha -----------------------------------------------------------
  async function openFicha(id) {
    show("ficha");
    fichaId = id; markRow();
    var body = document.getElementById("fichaBody");
    body.innerHTML = '<p class="muted">Cargando ficha…</p>';
    try {
      var results = await Promise.all([
        api("/api/machines/" + encodeURIComponent(id)),
        api("/api/networks").catch(function () { return []; }),
      ]);
      if (fichaId !== id) return;   // ya se ha abierto otra ficha o cerrado esta
      var d = results[0];
      d._networks = (results[1] || []).filter(function (n) {
        return (n.machines || []).some(function (m) { return m.type + ":" + m.name === d.id; });
      });
      d._kvmnets = (results[1] || []).filter(function (n) { return n.backend === "kvm"; });
      renderFicha(d);
    } catch (e) {
      if (fichaId !== id) return;
      body.innerHTML = '<p class="errline">No se pudo cargar la ficha: ' + esc(e.message) + "</p>";
    }
  }

  var fichaTab = "resumen";
  document.getElementById("fichaBody").addEventListener("click", function (e) {
    var b = e.target.closest("[data-ftab]"); if (!b) return;
    fichaTab = b.getAttribute("data-ftab");
    this.querySelectorAll("[data-ftab]").forEach(function (x) { x.setAttribute("aria-selected", x === b ? "true" : "false"); });
    this.querySelectorAll("[data-fpane]").forEach(function (p) { p.hidden = p.getAttribute("data-fpane") !== fichaTab; });
  });

  nf("fichaBody").addEventListener("change", function (e) {
    var sel = e.target.closest(".dproj .modsel"); if (!sel || !currentMachine) return;
    currentMachine.module = sel.value;
    patchModule(currentMachine.id, sel.value);
    var top = this.querySelector(".detailtop"); if (top) top.style.cssText = paintStyle(currentMachine);
  });

  function lifecycleButtons(d) {
    var on = d.state === "run", paused = d.state === "pause";
    var btns = [];
    if (!on && !paused) btns.push(["start", "Arrancar", ICON.play, "primary"]);
    if (on) btns.push(["stop", "Apagar", ICON.stop, ""]);
    if (on) btns.push(["reboot", "Reiniciar", ICON.reboot, ""]);
    if (paused) btns.push(["resume", "Reanudar", ICON.play, ""]);
    if (on) btns.push(["pause", "Pausar", ICON.pause, ""]);
    if (on || paused) btns.push(["forceoff", "Forzar apagado", ICON.force, "danger"]);
    var html = btns.map(function (b) {
      return '<button class="tbtn sm ' + b[3] + '" data-fichaact="' + b[0] + '">' + svg(b[2]) + b[1] + "</button>";
    }).join("");
    if (d.state === "stop") html += '<button class="tbtn sm danger" data-delmachine="' + esc(d.id) + '">' + svg(ICON.trash) + "Borrar</button>";
    html += '<span class="spacer"></span>';
    if (d.type === "kvm") {
      html += '<button class="tbtn sm" data-resources="1">' + svg(ICON.cpu) + "Recursos</button>";
    }
    if (d.type === "openstack") {
      html += '<button class="tbtn sm" data-osact="srv-fip" data-id="' + esc(d.id) + '">' +
        svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18"/>') + "IP flotante</button>";
      html += '<button class="tbtn sm" data-oslog="1">' + svg('<path d="M4 4h16v16H4zM8 9h8M8 13h8M8 17h5"/>') + "Registro</button>";
      html += '<button class="tbtn sm" data-console="1">' + svg(ICON.term) + "Consola web</button>";
      return html;
    }
    html += '<button class="tbtn sm" data-console="1">' + svg(ICON.term) + "Consola</button>";
    return html;
  }

  function renderFicha(d) {
    if (!currentMachine || currentMachine.id !== d.id) fichaTab = "resumen";
    currentMachine = d;
    var t = ty(d.type), s = st(d.state);
    var real = function (v) { return v != null && v !== "" && v !== "—"; };
    var mainDisk = (d.disks || []).filter(function (x) { return x.device === "disk" && real(x.capacity); })[0];
    var res = [];
    if (real(d.vcpus)) res.push(esc(d.vcpus) + " vCPU");
    if (real(d.memory)) res.push(esc(d.memory));
    if (mainDisk) res.push(esc(mainDisk.capacity));
    var html = "";
    html += '<div class="detailtop" style="' + paintStyle(d) + '"><div class="dicon ' + t[0] + '">' +
      svg(d.type === "docker" ? '<path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>'
        : '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>') + "</div>" +
      '<div class="dinfo"><h2 id="fichaName">' + esc(d.name) + "</h2>" +
      '<div class="dmeta"><span class="pill ' + s[0] + '"><span class="dot"></span>' + s[1] + "</span>" +
      '<span class="badge ' + t[0] + '">' + t[1] + "</span>" +
      '<span class="modcell dproj">' + moduleSelect(d.module) + "</span>" +
      (res.length ? '<span class="sep">·</span><span>' + res.join(" · ") + "</span>" : "") +
      "</div></div>" +
      '<div class="lifecycle" data-id="' + esc(d.id) + '">' + lifecycleButtons(d) + "</div></div>";

    var tabs = [["resumen", "Resumen"]];
    if (d.type === "kvm" || (d.disks && d.disks.length)) tabs.push(["discos", "Discos"]);
    if (d.type === "kvm" || (d.nics && d.nics.length) || (d._networks && d._networks.length)) tabs.push(["red", "Red"]);
    tabs.push(["usuarios", "Usuarios"]);
    if (!tabs.some(function (x) { return x[0] === fichaTab; })) fichaTab = "resumen";
    html += '<div class="ftabs" role="tablist" aria-label="Secciones de la ficha">' + tabs.map(function (x) {
      return '<button class="ftab" role="tab" data-ftab="' + x[0] + '" aria-selected="' + (x[0] === fichaTab) + '">' + x[1] + "</button>";
    }).join("") + "</div>";
    function pane(id, cls) { return '<div class="detail ' + (cls || "") + '" data-fpane="' + id + '"' + (id === fichaTab ? "" : " hidden") + ">"; }

    // RESUMEN: características + descripción y notas
    html += pane("resumen") + '<div class="col">';
    var kv = [["vCPU", d.vcpus], ["Memoria", d.memory], ["IP", d.ip], ["Arranque automático", d.autostart ? "sí" : "no"]];
    if (d.type === "kvm") {
      kv.push(["Arquitectura", d.arch], ["Máquina", d.machine_type], ["Firmware", d.firmware]);
      if (d.graphics) kv.push(["Pantalla", (d.graphics.type || "") + " · puerto " + (d.graphics.port || "")]);
      if (d.uuid) kv.push(["UUID", d.uuid]);
    } else if (d.type === "openstack") {
      kv = [["Sabor", d.flavor], ["vCPU", d.vcpus], ["Memoria", d.memory], ["Imagen", d.image],
        ["IP", d.ip], ["Par de claves", d.key_name], ["Grupos de seguridad", (d.security_groups || []).join(", ")],
        ["Estado en OpenStack", d.os_status], ["Zona", d.availability_zone], ["Creada", (d.created || "").replace("T", " ").replace("Z", "")],
        ["ID", d.server_id]];
    } else if (d.type === "docker") {
      kv.push(["Imagen", d.image], ["Política reinicio", d.restart_policy]);
      if (d.ports && d.ports.length) kv.push(["Puertos", d.ports.join(", ")]);
    }
    html += card("Características", '<dl class="kv">' + kv.map(function (p) {
      return "<div><dt>" + esc(p[0]) + "</dt><dd>" + esc(p[1] || "—") + "</dd></div>";
    }).join("") + "</dl>");
    html += '</div><div class="col">';
    // Descripción y notas (editable al pinchar)
    html += '<div class="card" id="metaCard"><div class="panel-h"><h3>Descripción y notas</h3>' +
      '<button class="tbtn sm" data-meta-edit="1">' + svg(ICON.edit) + "Editar</button></div>" +
      '<div class="panel-b" id="metaBody">' + metaDisplayHtml(d) + "</div></div>";
    html += "</div></div>";
    // DISCOS (KVM)
    if (d.type === "kvm" || (d.disks && d.disks.length)) {
      html += pane("discos", "one") + '<div class="col">';
      var diskRows = (d.disks && d.disks.length)
        ? d.disks.map(function (dk) {
          var meta = esc(dk.device) + (dk.format ? " · " + esc(dk.format) : "") +
            (dk.capacity && dk.capacity !== "—" ? " · " + esc(dk.capacity) : "");
          var canResize = dk.device === "disk" && d.type === "kvm";
          var right = '<span class="mono res" style="max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(dk.source) + "</span>";
          if (canResize) {
            right += '<button class="tbtn sm" data-disk-resize="' + esc(dk.dev) +
              '" data-disk-cap="' + esc(dk.capacity_bytes || 0) + '">' + svg(ICON.grow) + "Agrandar</button>";
          }
          return '<div class="listrow"><span><span class="nm">' + esc(dk.dev) + "</span> " +
            '<span class="meta">· ' + meta + "</span></span>" +
            '<span class="right rowend">' + right + "</span></div>";
        }).join("")
        : '<p class="muted">Sin discos.</p>';
      var diskHead = d.type === "kvm"
        ? '<button class="tbtn sm" data-disk-add="1">' + svg(ICON.plus) + "Añadir disco</button>"
        : "";
      html += '<div class="card"><div class="panel-h"><h3>Discos</h3>' + diskHead +
        '</div><div class="panel-b">' + diskRows + "</div></div>";
      html += "</div></div>";
    }
    // RED: interfaces + redes que usa
    var hasRed = d.type === "kvm" || (d.nics && d.nics.length) || (d._networks && d._networks.length);
    if (hasRed) html += pane("red", "one") + '<div class="col">';
    if (d.type === "kvm" || (d.nics && d.nics.length)) {
      var nicRows = (d.nics && d.nics.length)
        ? d.nics.map(function (n) {
          var right = '<span class="mono res">' + esc(n.ip || "") + "</span>";
          if (d.type === "kvm" && n.mac) {
            right += '<button class="iact danger" title="Quitar interfaz" data-nic-del="' +
              esc(n.mac) + '">' + svg(ICON.trash) + "</button>";
          }
          return '<div class="listrow"><span><span class="nm">' + esc(n.network || "—") + "</span> " +
            '<span class="meta mono">' + esc(n.mac || "") + "</span></span>" +
            '<span class="right rowend">' + right + "</span></div>";
        }).join("")
        : '<p class="muted">Sin interfaces de red.</p>';
      var nicHead = d.type === "kvm"
        ? '<button class="tbtn sm" data-nic-add="1">' + svg(ICON.plus) + "Añadir interfaz</button>"
        : "";
      html += '<div class="card"><div class="panel-h"><h3>Interfaces de red</h3>' + nicHead +
        '</div><div class="panel-b">' + nicRows + "</div></div>";
    }
    // Redes que usa la máquina
    if (d._networks && d._networks.length) {
      html += card("Redes que usa", d._networks.map(function (n) {
        var mine = (n.machines || []).filter(function (m) { return m.type + ":" + m.name === d.id; })[0];
        var ip = mine && mine.ip ? mine.ip : "";
        var t = ty(n.backend);
        var meta = esc(n.mode) + (n.cidr && n.cidr !== "—" ? " · " + esc(n.cidr) : "");
        return '<div class="listrow link" data-net-goto="' + esc(n.backend + "|" + n.name) +
          '" title="Ir a la gestión de la red ' + esc(n.name) + '">' +
          '<span class="badge ' + t[0] + '">' + t[1] + "</span>" +
          '<span><span class="nm">' + esc(n.name) + '</span> <span class="meta">· ' + meta + "</span></span>" +
          '<span class="right mono res">' + esc(ip) + "</span>" +
          '<span class="chev">' + svg('<path d="M9 18l6-6-6-6"/>') + "</span></div>";
      }).join(""));
    }
    if (hasRed) html += "</div></div>";
    // USUARIOS
    html += pane("usuarios", "one") + '<div class="col">' +
      '<div class="card"><div class="panel-h"><h3>Usuarios <span class="mono" style="font-weight:400;color:var(--ink-3)">/etc/passwd</span></h3>' +
      '<button class="tbtn sm" data-users="' + esc(d.id) + '">Cargar</button></div>' +
      '<div class="panel-b" id="usersBox"><p class="muted">Pulsa «Cargar» para leer los usuarios dentro de la máquina.</p></div></div>' +
      "</div></div>";
    document.getElementById("fichaBody").innerHTML = html;
  }

  function card(title, inner) {
    return '<div class="card"><div class="panel-h"><h3>' + title + '</h3></div><div class="panel-b">' + inner + "</div></div>";
  }

  // ---- descripción y notas: edición en línea --------------------------
  function metaDisplayHtml(d) {
    var inner =
      (d.description ? "<p>" + esc(d.description) + "</p>" : '<p class="muted">Sin descripción.</p>') +
      (d.notes ? '<div class="md">' + esc(d.notes) + "</div>" : "") +
      ((d.tags && d.tags.length) ? '<div class="taglist" style="margin-top:10px">' +
        d.tags.map(function (x) { return '<span class="tag" style="background:var(--surface-2);color:var(--ink-2)">' + esc(x) + "</span>"; }).join("") +
        "</div>" : "");
    return '<div class="meta-display" data-meta-edit="1" title="Pulsa para escribir">' + inner + "</div>";
  }
  function metaEditHtml(d) {
    return '<div class="field"><label>Descripción</label>' +
      '<textarea id="meta-desc" rows="2" placeholder="Para qué es esta máquina…">' + esc(d.description || "") + "</textarea></div>" +
      '<div class="field"><label>Notas</label>' +
      '<textarea id="meta-notes" rows="5" placeholder="Apuntes, credenciales de prácticas, pasos…">' + esc(d.notes || "") + "</textarea></div>" +
      '<div class="meta-actions"><button class="tbtn sm" data-meta-cancel="1">Cancelar</button>' +
      '<button class="tbtn sm primary" data-meta-save="1">Guardar</button></div>';
  }
  function enterMetaEdit() {
    if (!currentMachine) return;
    var body = document.getElementById("metaBody");
    if (!body) return;
    body.innerHTML = metaEditHtml(currentMachine);
    var ta = document.getElementById("meta-desc");
    if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  }
  function cancelMetaEdit() {
    var body = document.getElementById("metaBody");
    if (body && currentMachine) body.innerHTML = metaDisplayHtml(currentMachine);
  }
  async function saveMeta() {
    if (!currentMachine) return;
    var desc = (document.getElementById("meta-desc") || {}).value || "";
    var notes = (document.getElementById("meta-notes") || {}).value || "";
    try {
      await api("/api/machines/" + encodeURIComponent(currentMachine.id), {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: desc, notes: notes }),
      });
      currentMachine.description = desc;
      currentMachine.notes = notes;
      var m = machines.filter(function (x) { return x.id === currentMachine.id; })[0];
      if (m) { m.description = desc; m.notes = notes; }
      var body = document.getElementById("metaBody");
      if (body) body.innerHTML = metaDisplayHtml(currentMachine);
      toast("Descripción y notas guardadas", "ok");
    } catch (e) {
      toast("Error: " + e.message, "err");
    }
  }

  document.getElementById("fichaBody").addEventListener("click", function (e) {
    var id = (e.target.closest(".lifecycle") || {}).getAttribute ? e.target.closest(".lifecycle").getAttribute("data-id") : null;
    var act = e.target.closest("[data-fichaact]");
    if (act && id) { doAction(id, act.getAttribute("data-fichaact")); return; }
    if (e.target.closest("[data-console]") && id) {
      if (id.indexOf("openstack:") === 0 && window.KontrolOS) window.KontrolOS.console(id); else openConsole(id);
      return;
    }
    if (e.target.closest("[data-oslog]") && id && window.KontrolOS) { window.KontrolOS.log(id); return; }
    if (e.target.closest("[data-resources]")) { openResources(); return; }
    if (e.target.closest("[data-meta-edit]")) { enterMetaEdit(); return; }
    if (e.target.closest("[data-meta-cancel]")) { cancelMetaEdit(); return; }
    if (e.target.closest("[data-meta-save]")) { saveMeta(); return; }
    var resize = e.target.closest("[data-disk-resize]");
    if (resize) {
      openDiskResize(resize.getAttribute("data-disk-resize"),
        parseInt(resize.getAttribute("data-disk-cap"), 10) || 0);
      return;
    }
    if (e.target.closest("[data-disk-add]")) { openDiskAdd(); return; }
    if (e.target.closest("[data-nic-add]")) { openNicModal(); return; }
    var nicdel = e.target.closest("[data-nic-del]");
    if (nicdel) { deleteNic(nicdel.getAttribute("data-nic-del")); return; }
    var netgoto = e.target.closest("[data-net-goto]");
    if (netgoto) { gotoNetwork(netgoto.getAttribute("data-net-goto")); return; }
    var users = e.target.closest("[data-users]");
    if (users) { loadUsers(users.getAttribute("data-users")); }
  });

  async function loadUsers(id) {
    var boxEl = document.getElementById("usersBox");
    boxEl.innerHTML = '<p class="muted">Leyendo /etc/passwd…</p>';
    try {
      var users = await api("/api/machines/" + encodeURIComponent(id) + "/users");
      if (!users.length) { boxEl.innerHTML = '<p class="muted">Sin usuarios.</p>'; return; }
      boxEl.innerHTML = '<div style="overflow-x:auto"><table class="utable"><thead><tr><th>Usuario</th><th>UID</th><th>Shell</th><th>Home</th></tr></thead><tbody>' +
        users.map(function (u) {
          return "<tr><td class='mono'>" + esc(u.user) + "</td><td class='mono'>" + esc(u.uid) +
            "</td><td class='mono'>" + esc(u.shell) + "</td><td class='mono'>" + esc(u.home) + "</td></tr>";
        }).join("") + "</tbody></table></div>";
    } catch (e) {
      boxEl.innerHTML = '<p class="errline">' + esc(e.message) + "</p>";
    }
  }

  // ---- redimensionar disco --------------------------------------------
  function openDiskResize(dev, capBytes) {
    if (!currentMachine) return;
    diskTarget = { id: currentMachine.id, dev: dev };
    var curGib = capBytes > 0 ? capBytes / (1024 * 1024 * 1024) : 0;
    document.getElementById("diskmodal-title").textContent = "Redimensionar " + dev;
    document.getElementById("diskmodal-info").textContent = curGib > 0
      ? "Tamaño actual: " + curGib.toFixed(1) + " GiB. Solo se puede agrandar."
      : "Indica el nuevo tamaño del disco.";
    var inp = document.getElementById("f-disksize");
    inp.value = curGib > 0 ? String(Math.ceil(curGib) + 1) : "";
    inp.min = curGib > 0 ? String(Math.ceil(curGib)) : "1";
    document.getElementById("diskmodal").hidden = false;
    setTimeout(function () { inp.focus(); inp.select(); }, 30);
  }
  async function saveDiskResize() {
    if (!diskTarget) return;
    var gib = parseFloat(document.getElementById("f-disksize").value);
    if (!gib || gib <= 0) { toast("Pon un tamaño válido", "err"); return; }
    try {
      await api("/api/machines/" + encodeURIComponent(diskTarget.id) +
        "/disks/" + encodeURIComponent(diskTarget.dev) + "/resize",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ size_gib: gib }) });
      toast("Disco " + diskTarget.dev + " agrandado a " + gib + " GiB", "ok");
      document.getElementById("diskmodal").hidden = true;
      openFicha(diskTarget.id);
    } catch (e) {
      toast("Error: " + e.message, "err");
    }
  }

  // ---- añadir disco (KVM) ---------------------------------------------
  async function openDiskAdd() {
    if (!currentMachine) return;
    var sel = document.getElementById("f-newdisk-pool");
    sel.innerHTML = '<option value="">Cargando pools…</option>';
    document.getElementById("f-newdisk-size").value = "10";
    document.getElementById("f-newdisk-fmt").value = "qcow2";
    document.getElementById("diskaddmodal-title").textContent = "Añadir disco · " + currentMachine.name;
    document.getElementById("diskaddmodal-note").textContent = currentMachine.state === "run"
      ? "La máquina está encendida: el disco se conecta en caliente y queda guardado en la configuración."
      : "El disco se añade a la configuración y estará disponible al arrancar la máquina.";
    document.getElementById("diskaddmodal").hidden = false;
    try {
      var pools = await api("/api/pools");
      if (!pools.length) {
        sel.innerHTML = '<option value="">No hay pools activos</option>';
      } else {
        sel.innerHTML = pools.map(function (p) {
          return '<option value="' + esc(p.name) + '">' + esc(p.name) +
            (p.available ? " · " + esc(p.available) + " libres" : "") + "</option>";
        }).join("");
      }
    } catch (e) {
      sel.innerHTML = '<option value="">No se pudieron cargar los pools</option>';
    }
  }
  async function saveDiskAdd() {
    if (!currentMachine) return;
    var gib = parseFloat(document.getElementById("f-newdisk-size").value);
    if (!gib || gib <= 0) { toast("Pon un tamaño válido", "err"); return; }
    var pool = document.getElementById("f-newdisk-pool").value || null;
    var fmt = document.getElementById("f-newdisk-fmt").value || "qcow2";
    try {
      await api("/api/machines/" + encodeURIComponent(currentMachine.id) + "/disks",
        { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ size_gib: gib, pool: pool, format: fmt }) });
      toast("Disco de " + gib + " GiB añadido", "ok");
      document.getElementById("diskaddmodal").hidden = true;
      openFicha(currentMachine.id);
    } catch (e) {
      toast("Error: " + e.message, "err");
    }
  }

  // ---- nueva máquina (KVM: imagen cloud + cloud-init, o ISO normal) ----
  var vmMode = "cloud";
  function setVmMode(mode) {
    vmMode = mode === "normal" ? "normal" : "cloud";
    document.querySelectorAll("#f-vm-mode .seg-btn").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-mode") === vmMode ? "true" : "false");
    });
    document.querySelectorAll("#newvmmodal .vm-cloud").forEach(function (el) { el.hidden = vmMode !== "cloud"; });
    document.querySelectorAll("#newvmmodal .vm-normal").forEach(function (el) { el.hidden = vmMode !== "normal"; });
    document.getElementById("f-vm-disk").value = vmMode === "normal" ? "20" : "10";
    document.getElementById("newvmmodal-note").innerHTML = vmMode === "cloud"
      ? 'La imagen base debe ser una imagen de nube con cloud-init (p. ej. <span class="mono">debian-13-generic</span>). Se crea un disco qcow2 en cadena sobre ella (copia-al-escribir) y la máquina arranca sola.'
      : 'Se crea un disco vacío y la máquina arranca desde la ISO para instalar el sistema a mano (usa la consola gráfica/SPICE). Tras instalar, arrancará desde el disco.';
  }
  async function openNewVm() {
    ["f-vm-name", "f-vm-user", "f-vm-pass", "f-vm-host", "f-vm-sshkey", "f-vm-pkgs"]
      .forEach(function (id) { document.getElementById(id).value = ""; });
    document.getElementById("f-vm-vcpus").value = "2";
    document.getElementById("f-vm-mem").value = "2048";
    document.getElementById("f-vm-fw").value = "bios";
    setVmMode("cloud");
    var base = document.getElementById("f-vm-base");
    var iso = document.getElementById("f-vm-iso");
    var net = document.getElementById("f-vm-net");
    base.innerHTML = '<option value="">Cargando imágenes…</option>';
    iso.innerHTML = '<option value="">Cargando ISOs…</option>';
    net.innerHTML = '<option value="">Cargando redes…</option>';
    document.getElementById("newvmmodal").hidden = false;
    setTimeout(function () { document.getElementById("f-vm-name").focus(); }, 30);
    if (window.KontrolOS) window.KontrolOS.prefetch();
    try {
      var results = await Promise.all([
        api("/api/base-images").catch(function () { return []; }),
        api("/api/isos").catch(function () { return []; }),
        api("/api/networks").catch(function () { return []; }),
        api("/api/ssh-key").catch(function () { return { key: "" }; }),
      ]);
      // Clave pública del usuario por defecto (se puede editar o borrar).
      document.getElementById("f-vm-sshkey").value = (results[3] && results[3].key) || "";
      var imgs = results[0] || [];
      base.innerHTML = imgs.length
        ? imgs.map(function (im) {
            return '<option value="' + esc(im.path) + '">' + esc(im.name) +
              " · " + esc(im.capacity) + (im.in_use ? " · ⚠ en uso por una máquina" : "") + "</option>";
          }).join("")
        : '<option value="">No hay imágenes en el pool default</option>';
      var isoList = results[1] || [];
      iso.innerHTML = isoList.length
        ? isoList.map(function (is) {
            return '<option value="' + esc(is.path) + '">' + esc(is.name) +
              " · " + esc(is.capacity) + " · " + esc(is.pool) + "</option>";
          }).join("")
        : '<option value="">No hay ISOs en los pools</option>';
      var knets = (results[2] || []).filter(function (n) { return n.backend === "kvm"; });
      net.innerHTML = knets.length
        ? knets.map(function (n) {
            return '<option value="' + esc(n.name) + '"' + (n.name === "default" ? " selected" : "") +
              ">" + esc(n.name) + (n.cidr && n.cidr !== "—" ? " · " + esc(n.cidr) : "") + "</option>";
          }).join("")
        : '<option value="default">default</option>';
    } catch (e) {
      base.innerHTML = '<option value="">No se pudieron cargar las imágenes</option>';
    }
  }
  async function saveNewVm() {
    var name = (document.getElementById("f-vm-name").value || "").trim();
    if (!name) { toast("Pon un nombre a la máquina", "err"); return; }
    var body = {
      mode: vmMode,
      name: name,
      vcpus: parseInt(document.getElementById("f-vm-vcpus").value, 10) || 1,
      memory_mib: parseInt(document.getElementById("f-vm-mem").value, 10) || 1024,
      disk_gib: parseFloat(document.getElementById("f-vm-disk").value) || null,
      network: document.getElementById("f-vm-net").value || "default",
    };
    if (vmMode === "cloud") {
      var baseImg = document.getElementById("f-vm-base").value || "";
      var user = (document.getElementById("f-vm-user").value || "").trim();
      var pass = document.getElementById("f-vm-pass").value || "";
      var sshkey = (document.getElementById("f-vm-sshkey").value || "").trim();
      if (!baseImg) { toast("Elige una imagen base", "err"); return; }
      if (!user) { toast("Pon un usuario", "err"); return; }
      if (!pass && !sshkey) { toast("Pon una contraseña o una clave SSH", "err"); return; }
      body.base_image = baseImg;
      body.username = user;
      body.password = pass || null;
      body.ssh_key = sshkey || null;
      body.hostname = (document.getElementById("f-vm-host").value || "").trim() || null;
      body.packages = (document.getElementById("f-vm-pkgs").value || "").trim() || null;
    } else {
      var isoPath = document.getElementById("f-vm-iso").value || "";
      if (!isoPath) { toast("Elige una ISO de instalación", "err"); return; }
      body.iso = isoPath;
      body.firmware = document.getElementById("f-vm-fw").value || "bios";
    }
    var btn = document.getElementById("newvmmodal-save");
    btn.disabled = true;
    var old = btn.textContent;
    btn.textContent = "Creando…";
    try {
      await api("/api/machines", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      toast("Máquina «" + name + "» creada y arrancando", "ok");
      document.getElementById("newvmmodal").hidden = true;
      show("maquinas");
      loadMachines();
    } catch (e) {
      toast("Error: " + e.message, "err");
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  }

  // ---- cambiar recursos (vCPU / memoria) ------------------------------
  function openResources() {
    if (!currentMachine) return;
    var d = currentMachine;
    document.getElementById("resmodal-title").textContent = "Recursos · " + d.name;
    document.getElementById("f-vcpus").value = d.vcpus_n != null ? d.vcpus_n : "";
    document.getElementById("f-memory").value = d.memory_mib != null ? d.memory_mib : "";
    document.getElementById("resmodal-note").textContent = d.state === "run"
      ? "La máquina está encendida: los cambios se aplicarán al apagarla y volver a arrancarla."
      : "Los cambios se aplicarán al arrancar la máquina.";
    document.getElementById("resmodal").hidden = false;
    setTimeout(function () { document.getElementById("f-vcpus").focus(); }, 30);
  }
  async function saveResources() {
    if (!currentMachine) return;
    var vcpus = parseInt(document.getElementById("f-vcpus").value, 10);
    var mem = parseInt(document.getElementById("f-memory").value, 10);
    if (!(vcpus >= 1)) { toast("Pon al menos 1 vCPU", "err"); return; }
    if (!(mem >= 256)) { toast("La memoria mínima es 256 MiB", "err"); return; }
    try {
      await api("/api/machines/" + encodeURIComponent(currentMachine.id) + "/resources",
        { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ vcpus: vcpus, memory_mib: mem }) });
      toast("Recursos actualizados (" + vcpus + " vCPU · " + mem + " MiB)", "ok");
      document.getElementById("resmodal").hidden = true;
      openFicha(currentMachine.id);
    } catch (e) {
      toast("Error: " + e.message, "err");
    }
  }

  // ---- añadir interfaz de red a una máquina (KVM) ---------------------
  function openNicModal() {
    if (!currentMachine) return;
    var nets = currentMachine._kvmnets || [];
    var sel = document.getElementById("f-nic-net");
    if (!nets.length) {
      sel.innerHTML = '<option value="">No hay redes de libvirt</option>';
    } else {
      sel.innerHTML = nets.map(function (n) {
        var label = n.name + " · " + n.mode +
          (n.cidr && n.cidr !== "—" ? " · " + n.cidr : "") + (n.active ? "" : " (inactiva)");
        return '<option value="' + esc(n.name) + '">' + esc(label) + "</option>";
      }).join("");
    }
    document.getElementById("f-nic-model").value = "virtio";
    document.getElementById("nicmodal-title").textContent = "Añadir interfaz · " + currentMachine.name;
    document.getElementById("nicmodal-note").textContent = currentMachine.state === "run"
      ? "La máquina está encendida: la interfaz se conecta en caliente y queda guardada en la configuración."
      : "La interfaz se añade a la configuración y estará disponible al arrancar la máquina.";
    document.getElementById("nicmodal").hidden = false;
  }
  async function saveNic() {
    if (!currentMachine) return;
    var network = document.getElementById("f-nic-net").value;
    if (!network) { toast("Elige una red", "err"); return; }
    var model = document.getElementById("f-nic-model").value || "virtio";
    try {
      await api("/api/machines/" + encodeURIComponent(currentMachine.id) + "/nics",
        { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ network: network, model: model }) });
      toast("Interfaz conectada a «" + network + "»", "ok");
      document.getElementById("nicmodal").hidden = true;
      openFicha(currentMachine.id);
    } catch (e) {
      toast("Error: " + e.message, "err");
    }
  }

  async function deleteNic(mac) {
    if (!currentMachine) return;
    if (!window.confirm("¿Quitar la interfaz " + mac + "? No se puede deshacer.")) return;
    try {
      await api("/api/machines/" + encodeURIComponent(currentMachine.id) + "/nics/" + encodeURIComponent(mac),
        { method: "DELETE" });
      toast("Interfaz " + mac + " quitada", "ok");
      openFicha(currentMachine.id);
    } catch (e) {
      toast("Error: " + e.message, "err");
    }
  }

  // ---- redes -----------------------------------------------------------
  function netActs(n) {
    var key = esc(n.backend + "|" + n.name);
    var acts = "";
    if (n.backend === "kvm") {
      acts += '<button class="iact" title="Editar" data-net-edit="' + key + '">' + svg(ICON.edit) + "</button>";
      var op = n.active ? "deactivate" : "activate";
      acts += '<button class="iact" title="' + (n.active ? "Desactivar" : "Activar") + '" data-net-act="' +
        esc(n.backend + "|" + n.name + "|" + op) + '">' + svg(ICON.power) + "</button>";
    }
    acts += '<button class="iact danger" title="Borrar" data-net-del="' + key + '">' + svg(ICON.trash) + "</button>";
    return '<span class="nc-acts">' + acts + "</span>";
  }

  async function loadNetworks() {
    var wrap = document.getElementById("netcards");
    wrap.innerHTML = '<p class="muted">Cargando redes…</p>';
    try {
      netsData = await api("/api/networks");
      if (!netsData.length) { wrap.innerHTML = '<p class="muted">No hay redes.</p>'; return; }
      wrap.innerHTML = netsData.map(function (n) {
        var t = ty(n.backend);
        var chips = (n.machines && n.machines.length)
          ? n.machines.map(function (m) {
            return '<button class="mchip" data-goto="' + esc(m.type + ":" + m.name) + '">' + esc(m.name) +
              (m.ip ? ' <span class="mono">· ' + esc(m.ip) + "</span>" : "") + "</button>";
          }).join("")
          : '<span class="nc-empty">sin máquinas conectadas</span>';
        return '<div class="netcard card" data-netkey="' + esc(n.backend + "|" + n.name) + '">' +
          '<div class="nc-h"><span class="badge ' + t[0] + '">' + t[1] + "</span>" +
          '<span class="nc-name">' + esc(n.name) + "</span>" +
          '<span class="pill ' + (n.active ? "p-run" : "p-stop") + '"><span class="dot"></span>' + (n.active ? "activa" : "inactiva") + "</span>" +
          netActs(n) + "</div>" +
          '<div class="nc-b"><dl class="nc-grid">' +
          '<div><dt>Modo</dt><dd>' + esc(n.mode) + "</dd></div>" +
          '<div><dt>CIDR</dt><dd class="mono">' + esc(n.cidr) + "</dd></div>" +
          '<div><dt>Puerta de enlace</dt><dd class="mono">' + esc(n.gateway) + "</dd></div>" +
          '<div><dt>DHCP</dt><dd class="mono">' + esc(n.dhcp) + "</dd></div>" +
          "</dl>" +
          '<div class="nc-m"><span class="nc-mlbl">Máquinas conectadas · ' + (n.machines ? n.machines.length : 0) +
          '</span><div class="chips">' + chips + "</div></div></div></div>";
      }).join("");
      if (pendingNetKey) {
        var key = pendingNetKey; pendingNetKey = null;
        wrap.querySelectorAll(".netcard").forEach(function (c) {
          if (c.getAttribute("data-netkey") === key) {
            try { c.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (e) {}
            c.classList.add("flash");
            setTimeout(function () { c.classList.remove("flash"); }, 1700);
          }
        });
      }
    } catch (e) {
      wrap.innerHTML = '<p class="errline">No se pudieron cargar las redes: ' + esc(e.message) + "</p>";
    }
  }
  function gotoNetwork(key) { pendingNetKey = key; show("redes"); }

  document.getElementById("netcards").addEventListener("click", function (e) {
    var del = e.target.closest("[data-net-del]");
    var edit = e.target.closest("[data-net-edit]");
    var act = e.target.closest("[data-net-act]");
    var chip = e.target.closest("[data-goto]");
    if (del) netDelete(del.getAttribute("data-net-del"));
    else if (edit) openNetEdit(edit.getAttribute("data-net-edit"));
    else if (act) netAction(act.getAttribute("data-net-act"));
    else if (chip) openFicha(chip.getAttribute("data-goto"));
  });

  // ---- modal de red (crear / editar) ----------------------------------
  function nf(id) { return document.getElementById(id); }
  function openNetModal() { nf("netmodal").hidden = false; }
  function closeNetModal() { nf("netmodal").hidden = true; }
  function toggleNetFields() {
    var backend = nf("f-backend").value;
    document.querySelector('[data-for="kvm"]').hidden = backend !== "kvm";
    document.querySelector('[data-for="docker"]').hidden = backend !== "docker";
    var mode = nf("f-mode-kvm").value;
    document.querySelector('[data-kvm="ip"]').hidden = mode === "bridge";
    document.querySelector('[data-kvm="bridge"]').hidden = mode !== "bridge";
  }

  function openNetCreate() {
    netMode = "create"; netEditTarget = null;
    nf("netmodal-title").textContent = "Añadir red";
    nf("f-backend").disabled = false; nf("f-backend").value = "kvm";
    nf("f-name").disabled = false; nf("f-name").value = "";
    nf("f-mode-kvm").value = "nat";
    ["f-gw", "f-prefix", "f-dstart", "f-dend", "f-bridge", "f-subnet", "f-dgw"].forEach(function (i) { nf(i).value = ""; });
    nf("f-autostart").checked = true;
    nf("f-driver").value = "bridge";
    nf("netmodal-note").textContent = "";
    toggleNetFields();
    openNetModal();
  }

  function openNetEdit(key) {
    var parts = key.split("|"), backend = parts[0], name = parts.slice(1).join("|");
    if (backend !== "kvm") { toast("Las redes de Docker no se editan: bórrala y créala de nuevo."); return; }
    var n = netsData.filter(function (x) { return x.backend === backend && x.name === name; })[0];
    if (!n) return;
    netMode = "edit"; netEditTarget = { backend: backend, name: name };
    nf("netmodal-title").textContent = "Editar red · " + name;
    nf("f-backend").value = "kvm"; nf("f-backend").disabled = true;
    nf("f-name").value = name; nf("f-name").disabled = true;
    var modeMap = { "NAT": "nat", "Aislada": "isolated", "Puente": "bridge", "Ruta": "route", "Abierta": "open" };
    nf("f-mode-kvm").value = modeMap[n.mode] || "nat";
    nf("f-gw").value = (n.gateway && n.gateway !== "—") ? n.gateway : "";
    nf("f-prefix").value = (n.cidr && n.cidr.indexOf("/") >= 0) ? n.cidr.split("/")[1] : "";
    var dhcp = n.dhcp || "";
    if (dhcp.indexOf("–") >= 0) { var dp = dhcp.split("–"); nf("f-dstart").value = dp[0].trim(); nf("f-dend").value = dp[1].trim(); }
    else { nf("f-dstart").value = ""; nf("f-dend").value = ""; }
    nf("f-bridge").value = n.bridge || "";
    nf("f-autostart").checked = true;
    nf("netmodal-note").textContent = "Editar recrea la red (se reinicia un instante); las máquinas conectadas se desconectan brevemente.";
    toggleNetFields();
    openNetModal();
  }

  async function saveNet() {
    var backend = nf("f-backend").value;
    var name = nf("f-name").value.trim();
    if (!name) { toast("Pon un nombre a la red", "err"); return; }
    var payload;
    if (backend === "kvm") {
      payload = {
        backend: "kvm", name: name, mode: nf("f-mode-kvm").value,
        gateway: nf("f-gw").value.trim(), prefix: nf("f-prefix").value.trim(),
        dhcp_start: nf("f-dstart").value.trim(), dhcp_end: nf("f-dend").value.trim(),
        bridge: nf("f-bridge").value.trim(), autostart: nf("f-autostart").checked,
      };
    } else {
      payload = {
        backend: "docker", name: name, mode: nf("f-driver").value,
        cidr: nf("f-subnet").value.trim(), gateway: nf("f-dgw").value.trim(),
      };
    }
    try {
      if (netMode === "edit" && netEditTarget) {
        await api("/api/networks/" + encodeURIComponent(netEditTarget.backend) + "/" + encodeURIComponent(netEditTarget.name),
          { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
        toast("Red actualizada", "ok");
      } else {
        await api("/api/networks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
        toast("Red creada", "ok");
      }
      closeNetModal();
      loadNetworks();
    } catch (e) {
      toast("Error: " + e.message, "err");
    }
  }

  async function netDelete(key) {
    var parts = key.split("|"), backend = parts[0], name = parts.slice(1).join("|");
    if (!window.confirm("¿Borrar la red «" + name + "»? No se puede deshacer.")) return;
    try {
      await api("/api/networks/" + encodeURIComponent(backend) + "/" + encodeURIComponent(name), { method: "DELETE" });
      toast("Red borrada", "ok");
      loadNetworks();
    } catch (e) { toast("Error: " + e.message, "err"); }
  }

  async function netAction(key) {
    var parts = key.split("|"), backend = parts[0], name = parts[1], op = parts[2];
    try {
      await api("/api/networks/" + encodeURIComponent(backend) + "/" + encodeURIComponent(name) + "/action",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: op }) });
      toast(op === "activate" ? "Red activada" : "Red desactivada", "ok");
      loadNetworks();
    } catch (e) { toast("Error: " + e.message, "err"); }
  }

  // ---- consola (varias sesiones a la vez) -----------------------------
  var sessions = [];        // { sid, machineId, label, term, fit, ws, el, tab }
  var activeSid = null;
  var sidSeq = 0;
  var MIN_FONT = 9, MAX_FONT = 28;
  var fontSize = 13;

  function termKeyHandler(ev) {
    // Solo interceptamos el zoom (Ctrl +/−/0); el resto pasa a la terminal.
    if (ev.type !== "keydown" || ev.altKey || ev.metaKey || !ev.ctrlKey) return true;
    if (ev.key === "+" || ev.key === "=" || ev.code === "NumpadAdd") { changeFont(1); return false; }
    if (ev.key === "-" || ev.key === "_" || ev.code === "NumpadSubtract") { changeFont(-1); return false; }
    if (ev.key === "0") { setFont(13); return false; }
    return true;
  }
  function setFont(px) {
    fontSize = Math.max(MIN_FONT, Math.min(MAX_FONT, px));
    sessions.forEach(function (s) { try { s.term.options.fontSize = fontSize; } catch (e) {} });
    var a = activeSession(); if (a) fitSession(a);
  }
  function changeFont(delta) { setFont(fontSize + delta); }

  function activeSession() {
    for (var i = 0; i < sessions.length; i++) if (sessions[i].sid === activeSid) return sessions[i];
    return null;
  }

  // En consola serie (KVM) el `clear` lo ejecuta el shell del guest con su
  // propio TERM; si está vacío/dumb no emite nada y la pantalla no se limpia.
  // Detectamos un `clear`/`cls` escrito (o Ctrl+L) y limpiamos el buffer de
  // xterm desde el cliente, pero solo en el buffer normal: así nunca borra la
  // pantalla de una app a pantalla completa (vim, less, htop…).
  function scheduleLocalClear(s) {
    setTimeout(function () {
      try { if (s.term.buffer.active.type === "normal") s.term.clear(); } catch (e) {}
    }, 90);
  }
  function trackClear(s, data) {
    for (var i = 0; i < data.length; i++) {
      var ch = data[i];
      if (ch === "\r" || ch === "\n") {
        var cmd = s.lineBuf.trim();
        s.lineBuf = "";
        if (cmd === "clear" || cmd === "cls") scheduleLocalClear(s);
      } else if (ch === "\x0c") {           // Ctrl+L
        scheduleLocalClear(s);
      } else if (ch === "\x7f" || ch === "\b") {
        s.lineBuf = s.lineBuf.slice(0, -1);
      } else if (ch === "\x15" || ch === "\x03" || ch === "\x1b") { // Ctrl+U / Ctrl+C / ESC
        s.lineBuf = "";
      } else if (ch >= " ") {
        s.lineBuf += ch;
      }
    }
  }
  function fitSession(s, syncGuest) {
    if (!s) return;
    if (s.fit) { try { s.fit.fit(); } catch (e) {} }
    if (s.ws && s.ws.readyState === 1 && s.term) {
      try { s.ws.send(JSON.stringify({ type: "resize", cols: s.term.cols, rows: s.term.rows })); } catch (e) {}
      if (syncGuest !== false) scheduleGuestSize(s);
    }
  }
  // La consola de KVM es SERIE (virsh console): el tamaño del PTY del host no
  // llega al invitado por la línea serie, así que su tty se queda en 80x24 y las
  // apps a pantalla completa (nano, vim, htop) se cortan al agrandar la ventana.
  // Se lo comunicamos con `stty`, pero solo si estamos en el shell (buffer normal
  // y sin nada escrito a medias), para no pisar lo que el usuario teclea ni
  // interferir dentro de una app a pantalla completa.
  var guestSizeTimer = null;
  var _td = (typeof TextDecoder !== "undefined") ? new TextDecoder() : null;
  var ANSI_RE = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b[\]P].*?(?:\x07|\x1b\\)/g;
  // Prompt de shell típico (usuario@host … $ / #). Deliberadamente NO casa con
  // "login:" ni "Password:", para no tocar nada durante el inicio de sesión.
  var PROMPT_RE = /[^\s@]+@[^\s]+.*[#$]\s?$/;
  // Envía el tamaño al guest con `stty` SOLO si ya hemos visto un shell real
  // (s.shellReady), estamos en buffer normal, sin nada escrito a medias y el
  // tamaño cambió. Marca `hide` para ocultar el eco del comando.
  function syncGuestSize(s) {
    if (!s || !s.ws || s.ws.readyState !== 1 || !s.term) return false;
    if (!/^kvm:/.test(s.machineId)) return false;
    if (!s.shellReady) return false;                 // nunca antes de un shell real (p. ej. login)
    var size = s.term.rows + "x" + s.term.cols;
    if (size === s.syncedSize) return true;          // ya está, no reenviar
    try { if (s.term.buffer.active.type !== "normal") return false; } catch (e) {}
    if (s.lineBuf && s.lineBuf.length) return false;
    var cmd = "stty rows " + s.term.rows + " cols " + s.term.cols;
    try { s.ws.send(new TextEncoder().encode(cmd + "\n")); } catch (e) { return false; }
    s.syncedSize = size;
    s.hide = { cmd: cmd, buf: "", start: Date.now() };  // oculta el eco del comando
    return true;
  }
  function scheduleGuestSize(s) {
    if (guestSizeTimer) clearTimeout(guestSizeTimer);
    guestSizeTimer = setTimeout(function () { syncGuestSize(s); }, 350);
  }
  // Vigila la salida: cuando aparece un prompt de shell real, lo marca y, si el
  // tamaño cambió, lo sincroniza (oculto). Mientras no haya shell, no hace nada,
  // así el login nunca se toca.
  function watchForShell(s, chunk) {
    try {
      if (!/^kvm:/.test(s.machineId)) return;
      if (s.term.buffer.active.type !== "normal") return;
      s.outTail = ((s.outTail || "") + chunk).replace(ANSI_RE, "").slice(-240);
      var lastLine = s.outTail.split(/[\r\n]/).pop();
      if (/login:\s*$/i.test(lastLine) || /password/i.test(lastLine)) return;
      if (!PROMPT_RE.test(lastLine)) return;
      s.shellReady = true;
      syncGuestSize(s);            // sincroniza si el tamaño cambió (dedupe dentro)
    } catch (e) {}
  }
  // Mientras `s.hide` está activo, retiene la salida hasta tener la línea del eco
  // del `stty …` y borra solo ese texto (conservando el salto de línea), para que
  // el ajuste no se vea. Flush de seguridad por tamaño/tiempo, sin bloquear nunca.
  function feedTerm(s, str) {
    var h = s.hide;
    if (!h) { s.term.write(str); return; }
    h.buf += str;
    var nl = h.buf.indexOf("\n");
    if (nl < 0) {
      if (h.buf.length > 2048 || (Date.now() - h.start) > 600) { s.term.write(h.buf); s.hide = null; }
      return;                                         // espera a tener la línea del eco
    }
    var out = h.buf;
    var idx = out.indexOf(h.cmd);
    if (idx >= 0) out = out.slice(0, idx) + out.slice(idx + h.cmd.length);  // quita solo el texto del comando
    s.term.write(out);
    s.hide = null;
  }
  // Fuerza a xterm a volver a medir el ancho de carácter (necesario cuando la
  // webfont IBM Plex Mono termina de cargar DESPUÉS de abrir la terminal: si no,
  // la rejilla se midió con la fuente de reserva y los glifos se solapan, p. ej.
  // en nano o al escribir comandos largos). Reasignar el tamaño dispara la
  // remedición; luego re-ajustamos filas/columnas.
  function remeasureAndFit(s, syncGuest) {
    if (!s || !s.term) return;
    try {
      var fs = s.term.options.fontSize;
      s.term.options.fontSize = fs + 1;
      s.term.options.fontSize = fs;
    } catch (e) {}
    fitSession(s, syncGuest);
  }
  function renderStrip() {
    var strip = document.getElementById("termstrip");
    strip.hidden = sessions.length === 0;
    strip.innerHTML = sessions.map(function (s) {
      return '<div class="tchip' + (s.sid === activeSid ? " on" : "") + '" data-sid="' + s.sid + '">' +
        '<span class="st ' + s.stateClass + '"></span>' +
        '<span class="tl">' + esc(s.label) + "</span>" +
        '<button class="tx" data-close="' + s.sid + '" title="Cerrar" aria-label="Cerrar">&times;</button></div>';
    }).join("");
    document.getElementById("termempty").hidden = sessions.length > 0;
  }
  function activate(sid) {
    activeSid = sid;
    sessions.forEach(function (s) { s.el.hidden = !mosaic && s.sid !== sid; s.el.classList.toggle("on", s.sid === sid); });
    renderStrip(); syncMosaic();
    var a = activeSession();
    if (a) { setTimeout(function () { remeasureAndFit(a); try { a.term.focus(); } catch (e) {} }, 30); }
  }
  // Mosaico: todas las consolas a la vista; y, si se pide, lo que se escribe va a todas
  var mosaic = false, broadcast = false;
  function syncMosaic() {
    var box = nf("termbox");
    box.classList.toggle("mosaic", mosaic && sessions.length > 1);
    if (!mosaic || sessions.length < 2) broadcast = false;
    box.classList.toggle("casting", broadcast);
    nf("consolegrid").setAttribute("aria-pressed", mosaic);
    nf("consolecast").hidden = !(mosaic && sessions.length > 1);
    nf("consolecast").setAttribute("aria-pressed", broadcast);
    nf("consolestatus").textContent = broadcast ? "Lo que escribas va a las " + sessions.length + " consolas" : "";
  }
  function setMosaic(on) {
    mosaic = on; if (on) setDock(true);
    sessions.forEach(function (s) { s.el.hidden = !mosaic && s.sid !== activeSid; });
    syncMosaic();
    setTimeout(function () { sessions.forEach(function (s) { if (!s.el.hidden) remeasureAndFit(s); }); }, 60);
  }
  nf("docktog").addEventListener("click", function () { setDock(!nf("dock").classList.contains("open")); });
  nf("consolegrid").addEventListener("click", function () { setMosaic(!mosaic); });
  nf("consolecast").addEventListener("click", function () { broadcast = !broadcast; syncMosaic(); var a = activeSession(); if (a) a.term.focus(); });
  function sendKeys(s, data) {
    trackClear(s, data);
    if (s.ws && s.ws.readyState === 1) s.ws.send(new TextEncoder().encode(data));
  }

  function closeSession(sid) {
    var i = -1;
    for (var k = 0; k < sessions.length; k++) if (sessions[k].sid === sid) { i = k; break; }
    if (i < 0) return;
    var s = sessions[i];
    if (s.ws) { try { s.ws.close(); } catch (e) {} }
    try { s.term.dispose(); } catch (e) {}
    try { s.el.remove(); } catch (e) {}
    sessions.splice(i, 1);
    if (activeSid === sid) {
      var next = sessions[i] || sessions[i - 1] || null;
      if (next) activate(next.sid); else { activeSid = null; renderStrip(); syncMosaic(); }
    } else {
      renderStrip(); syncMosaic();
    }
  }

  function newSession(id) {
    if (!id) return;
    var m = machines.filter(function (x) { return x.id === id; })[0];
    var label = (m ? m.name : id);
    var sid = ++sidSeq;
    var el = document.createElement("div");
    el.className = "term-pane";
    document.getElementById("termbox").appendChild(el);

    var term = new Terminal({ fontFamily: '"IBM Plex Mono", monospace', fontSize: fontSize, cursorBlink: true,
      scrollback: 5000, theme: { background: "#0a0b0a", foreground: "#e6e8e6", cursor: "#00c758" } });
    var fit = null;
    try { fit = new FitAddon.FitAddon(); term.loadAddon(fit); } catch (e) { fit = null; }
    term.open(el);
    term.attachCustomKeyEventHandler(termKeyHandler);

    var s = { sid: sid, machineId: id, label: label, term: term, fit: fit, ws: null, el: el, stateClass: "c-wait", lineBuf: "", outTail: "", shellReady: false, syncedSize: "", hide: null };
    sessions.push(s);

    term.onData(function (data) {
      // solo se reparte lo que teclea la persona, no las respuestas automáticas del terminal
      var auto = /^\x1b(\[[?>]?[\d;]*[cRn]|\[[IO]|\]|P)/.test(data);
      (broadcast && !auto && s.sid === activeSid ? sessions : [s]).forEach(function (x) { sendKeys(x, data); });
    });
    el.addEventListener("mousedown", function () { if (mosaic && activeSid !== sid) activate(sid); });
    term.onResize(function () { fitSession(s); });

    activate(sid);
    connectSession(s);
    return s;
  }
  function connectSession(s) {
    s.stateClass = "c-wait"; renderStrip();
    var proto = location.protocol === "https:" ? "wss" : "ws";
    var ws = new WebSocket(proto + "://" + location.host + "/ws/console/" + encodeURIComponent(s.machineId));
    ws.binaryType = "arraybuffer";
    s.ws = ws;
    ws.onopen = function () {
      s.stateClass = "c-on"; renderStrip();
      s.outTail = ""; s.hide = null; s.syncedSize = ""; s.shellReady = false;
      remeasureAndFit(s, false);
      if (window.__fontsReady === false) {
        // Si la fuente aún no estaba lista al abrir, re-mide al terminar de cargar.
        try { document.fonts.ready.then(function () { remeasureAndFit(s, false); }); } catch (e) {}
      }
      if (s.sid === activeSid) { try { s.term.focus(); } catch (e) {} }
    };
    ws.onmessage = function (e) {
      var str, bin = null;
      if (typeof e.data === "string") str = e.data;
      else { bin = new Uint8Array(e.data); str = _td ? _td.decode(bin) : ""; }
      if (s.hide) feedTerm(s, str);
      else if (bin) s.term.write(bin);
      else s.term.write(str);
      if (str) watchForShell(s, str);
    };
    ws.onclose = function () {
      s.stateClass = "c-off"; renderStrip();
      try { s.term.write("\r\n\x1b[90m[conexión cerrada]\x1b[0m\r\n"); } catch (e) {}
    };
    ws.onerror = function () { s.stateClass = "c-off"; renderStrip(); };
  }

  function setConsoleMax(on) {
    var box = document.getElementById("termbox");
    if (!box) return;
    if (on) setDock(true);
    box.classList.toggle("maxed", on);
    document.getElementById("consolereduce").hidden = !on;
    var a = activeSession();
    setTimeout(function () { if (a) { remeasureAndFit(a); try { a.term.focus(); } catch (e) {} } }, 60);
  }
  function fillConsoleSelect() {
    var sel = document.getElementById("consolesel");
    var cur = sel.value;
    var running = machines.filter(function (m) { return m.state === "run"; });
    if (!running.length) {
      sel.innerHTML = '<option value="">No hay máquinas encendidas</option>';
      document.getElementById("consolestart").disabled = true;
      return;
    }
    document.getElementById("consolestart").disabled = false;
    sel.innerHTML = running.map(function (m) {
      return '<option value="' + esc(m.id) + '">' + esc(TY[m.type] ? TY[m.type][1] : m.type) + " · " + esc(m.name) + "</option>";
    }).join("");
    if (cur && running.some(function (m) { return m.id === cur; })) sel.value = cur;
  }
  function openConsole(id) {
    show("consola");
    fillConsoleSelect();
    // Si ya hay una consola abierta de esa máquina, la activamos; si no, una nueva.
    var existing = sessions.filter(function (s) { return s.machineId === id; })[0];
    if (existing) activate(existing.sid);
    else newSession(id);
  }

  document.getElementById("consolestart").addEventListener("click", function () {
    consoleMenu(nf("consolemenu").hidden);
  });
  // Menú propio: el desplegable nativo de WebKit se cierra al soltar el ratón.
  function consoleMenu(on) {
    var menu = nf("consolemenu");
    menu.hidden = !on;
    nf("consolestart").setAttribute("aria-expanded", on);
    if (!on) return;
    fillConsoleSelect();
    menu.innerHTML = machines.filter(function (m) { return m.state === "run"; }).map(function (m) {
      return '<button role="menuitem" data-con="' + esc(m.id) + '" style="' + paintStyle(m) + '"><i></i><b>' + esc(m.name) + "</b><span>" + ty(m.type)[1] + "</span></button>";
    }).join("");
  }
  nf("consolemenu").addEventListener("click", function (e) {
    var b = e.target.closest("[data-con]"); if (!b) return;
    consoleMenu(false);
    setDock(true);
    nf("consolesel").value = b.getAttribute("data-con");
    newSession(b.getAttribute("data-con"));
  });
  document.addEventListener("click", function (e) {
    if (!nf("consolemenu").hidden && !e.target.closest("#consolemenu, #consolestart")) consoleMenu(false);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !nf("consolemenu").hidden) { consoleMenu(false); nf("consolestart").focus(); e.stopImmediatePropagation(); }
  }, true);
  document.getElementById("termstrip").addEventListener("click", function (e) {
    var x = e.target.closest("[data-close]");
    if (x) { e.stopPropagation(); closeSession(parseInt(x.getAttribute("data-close"), 10)); return; }
    var chip = e.target.closest("[data-sid]");
    if (chip) { setDock(true); activate(parseInt(chip.getAttribute("data-sid"), 10)); }
  });
  document.getElementById("consolemax").addEventListener("click", function () {
    setConsoleMax(!document.getElementById("termbox").classList.contains("maxed"));
  });
  document.getElementById("consolereduce").addEventListener("click", function () { setConsoleMax(false); });
  window.addEventListener("resize", function () { (mosaic ? sessions : [activeSession()]).forEach(function (x) { fitSession(x); }); });

  // La webfont puede cargar después de abrir una consola: al estar lista,
  // forzamos remedir todas las sesiones para que no se solapen los glifos.
  window.__fontsReady = false;
  try {
    document.fonts.ready.then(function () {
      window.__fontsReady = true;
      sessions.forEach(remeasureAndFit);
    });
  } catch (e) { window.__fontsReady = true; }

  // Re-ajusta la rejilla cuando cambia el tamaño del contenedor (arrastre, etc.).
  if (window.ResizeObserver) {
    var roPending = false;
    var ro = new ResizeObserver(function () {
      if (roPending) return;
      roPending = true;
      requestAnimationFrame(function () { roPending = false; (mosaic ? sessions : [activeSession()]).forEach(function (x) { fitSession(x, false); }); });
    });
    try { ro.observe(document.getElementById("termbox")); } catch (e) {}
  }

  // Tirador para arrastrar y cambiar el alto de la consola.
  (function () {
    var box = document.getElementById("termbox");
    var handle = document.getElementById("termresizer");
    if (!box || !handle) return;
    try {
      var saved = parseInt(localStorage.getItem("kontrol-dock-h"), 10);
      if (saved >= 140) box.style.height = Math.min(saved, window.innerHeight - 220) + "px";
    } catch (e) {}
    var dragging = false, startY = 0, startH = 0;
    handle.addEventListener("pointerdown", function (e) {
      if (box.classList.contains("maxed")) return;
      dragging = true; startY = e.clientY; startH = box.getBoundingClientRect().height;
      try { handle.setPointerCapture(e.pointerId); } catch (e2) {}
      document.body.style.userSelect = "none";
    });
    handle.addEventListener("pointermove", function (e) {
      if (!dragging) return;
      var h = Math.max(140, Math.min(window.innerHeight - 220, startH - (e.clientY - startY)));
      box.style.height = h + "px";
    });
    function endDrag() {
      if (!dragging) return;
      dragging = false;
      document.body.style.userSelect = "";
      try { localStorage.setItem("kontrol-dock-h", Math.round(box.getBoundingClientRect().height)); } catch (e) {}
      fitSession(activeSession());
    }
    handle.addEventListener("pointerup", endDrag);
    handle.addEventListener("pointercancel", endDrag);
  })();

  // ---- proyectos -------------------------------------------------------
  var projDrag = null;          // id de la máquina que se está arrastrando
  var projEditing = null;       // nombre del proyecto en edición (null = nuevo)
  var powerCtx = null;          // {project, action, job}
  var projJobs = {};            // último trabajo por proyecto

  function projColor(name) {
    var p = modules.filter(function (m) { return m.name === name; })[0];
    return (p && p.color) || "var(--ink-3)";
  }
  function specs(m) {
    var real = function (v) { return v != null && v !== "" && v !== "—"; };
    var parts = [];
    if (real(m.vcpus)) parts.push(/^\d+$/.test(String(m.vcpus)) ? m.vcpus + " vCPU" : "CPU " + m.vcpus);
    if (real(m.memory)) parts.push("RAM " + m.memory);
    return parts.length ? esc(parts.join(" · ")) : "Sin límites configurados";
  }
  function ipOf(m) { return m.ip && m.ip !== "—" ? m.ip : (m.state === "run" ? "IP no disponible" : "Sin IP (apagada)"); }

  function renderProjScope() {
    var sel = nf("projscope"); var cur = sel.value || "all";
    var html = '<option value="all">Todos los proyectos</option>';
    modules.forEach(function (m) { html += '<option value="' + esc(m.name) + '">' + esc(m.name) + "</option>"; });
    html += '<option value="__none__">Sin proyecto</option>';
    sel.innerHTML = html;
    sel.value = (cur === "all" || cur === "__none__" || modules.some(function (m) { return m.name === cur; })) ? cur : "all";
    nf("navprojcount").textContent = modules.length || "";
    var ts = nf("topscope"), tcur = ts.value || "all";
    ts.innerHTML = html;
    ts.value = (tcur === "all" || tcur === "__none__" || modules.some(function (m) { return m.name === tcur; })) ? tcur : "all";
  }

  function projCard(m) {
    var t = ty(m.type), s = st(m.state);
    return '<div class="pslot" data-id="' + esc(m.id) + '">' +
      '<button class="pcard" style="' + paintStyle(m) + '" draggable="' + (activeChip("projgroup") === "project") + '" data-id="' + esc(m.id) + '">' +
      '<span class="pc-top"><span class="sdot ' + s[2] + '" title="' + s[1] + '"></span><span class="pc-name">' + esc(m.name) + "</span>" +
      '<span class="badge ' + t[0] + '">' + t[1] + "</span></span>" +
      '<span class="pc-specs"><span>' + specs(m) + '</span><span class="pc-state ' + s[2] + '">' + s[1] + "</span></span>" +
      '<span class="pc-ip mono">' + esc(ipOf(m)) + "</span>" +
      "</button></div>";
  }

  function projHeadActions(name, rows) {
    var job = projJobs[name];
    var busy = job && job.state === "running";
    var none = !rows.length;
    var html = '<div class="pg-acts">';
    html += '<button class="tbtn sm" data-pact="start" ' + (busy || none ? "disabled" : "") + ">" + svg(ICON.play) + "Encender</button>";
    html += '<button class="tbtn sm" data-pact="stop" ' + (busy || none ? "disabled" : "") + ">" + svg(ICON.power) + "Apagar</button>";
    if (job) html += '<button class="tbtn sm" data-pact="job">' + (busy ? "Ver progreso" : "Ver resultado") + "</button>";
    html += '<button class="tbtn sm" data-pact="topo">' + svg(ICON.topo) + "Topología</button>";
    return html + "</div>";
  }

  function renderProjects() {
    var board = nf("pboard"); if (!board) return;
    var q = (nf("projsearch").value || "").trim().toLowerCase();
    var scope = nf("projscope").value || "all";
    var est = nf("projstate").value;
    var tip = activeChip("projtype");
    var group = activeChip("projgroup");
    var rows = machines.filter(function (m) {
      var hay = [m.name, m.ip, m.description, m.module, (m.tags || []).join(" ")].join(" ").toLowerCase();
      return (!q || hay.indexOf(q) >= 0) && (est === "all" || m.state === est) && (tip === "all" || m.type === tip) &&
        (scope === "all" || (scope === "__none__" ? !m.module : m.module === scope));
    });
    var groups;
    if (group === "project") {
      groups = modules.map(function (p) { return { key: p.name, name: p.name, color: p.color, desc: p.description }; });
      groups.push({ key: "", name: "Sin proyecto", color: null, desc: "" });
      if (scope !== "all") groups = groups.filter(function (g) { return g.key === (scope === "__none__" ? "" : scope); });
    } else {
      groups = ["kvm", "docker", "lxc"].map(function (k) { return { key: k, name: ty(k)[1], color: null, desc: "" }; });
    }
    nf("projtitle").textContent = scope === "all" ? "Proyectos" : (scope === "__none__" ? "Sin proyecto" : scope);
    board.innerHTML = groups.map(function (g) {
      var list = rows.filter(function (m) { return group === "project" ? (m.module || "") === g.key : m.type === g.key; });
      if (group === "project") list.sort(function (a, b) { return (a.position || 0) - (b.position || 0) || a.name.localeCompare(b.name); });
      var on = list.filter(function (m) { return m.state === "run"; }).length;
      var isProj = group === "project" && g.key;
      var all = isProj ? machines.filter(function (m) { return m.module === g.key; }) : list;
      return '<section class="pgroup' + (group === "project" && !g.key ? " pg-none" : "") + '" data-group="' + esc(g.key) + '">' +
        '<div class="pg-head">' +
        '<div class="pg-title">' + (isProj ? '<span class="pg-color" style="background:' + esc(g.color || "var(--ink-3)") + '"></span>' : "") +
        "<strong>" + esc(g.name) + "</strong>" + (g.desc ? '<span class="pg-desc">' + esc(g.desc) + "</span>" : "") + "</div>" +
        '<div class="pg-count">' + on + " de " + list.length + " encendidas</div>" +
        (isProj ? '<button class="iact pg-edit" title="Editar proyecto" data-pact="edit">' + svg(ICON.edit) + "</button>" : "") +
        (isProj ? projHeadActions(g.key, all) : "") +
        "</div>" +
        '<div class="pg-frame">' + list.map(projCard).join("") +
        (!list.length ? '<div class="pg-empty">' + (group === "project" ? "Arrastra máquinas aquí" : "Sin máquinas") + "</div>" : "") +
        "</div></section>";
    }).join("");
  }

  // arrastrar y soltar: mover entre proyectos y reordenar
  function clearDropMarks() {
    nf("pboard").querySelectorAll(".drop-over,.ins-before,.ins-after,.dragging").forEach(function (el) {
      el.classList.remove("drop-over", "ins-before", "ins-after", "dragging");
    });
  }
  async function moveMachine(id, project, beforeId, after) {
    if (beforeId === id) return;
    var m = machines.filter(function (x) { return x.id === id; })[0];
    try {
      var res = await api("/api/machines/" + encodeURIComponent(id) + "/project-position", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: project || null, before_id: beforeId || null, after: !!after }),
      });
      if (m) m.module = project || null;
      (res.order || []).forEach(function (mid, i) {
        var x = machines.filter(function (y) { return y.id === mid; })[0]; if (x) x.position = i;
      });
      renderProjects(); renderRows();
    } catch (e) { toast("No se pudo mover: " + e.message, "err"); }
  }
  function wireBoard() {
    var board = nf("pboard");
    board.addEventListener("dragstart", function (e) {
      var c = e.target.closest(".pcard"); if (!c) return;
      projDrag = c.getAttribute("data-id");
      e.dataTransfer.setData("text/plain", projDrag); e.dataTransfer.effectAllowed = "move";
      c.classList.add("dragging");
    });
    board.addEventListener("dragend", function () { projDrag = null; clearDropMarks(); });
    board.addEventListener("dragover", function (e) {
      if (!projDrag || activeChip("projgroup") !== "project") return;
      var g = e.target.closest(".pgroup"); if (!g) return;
      e.preventDefault(); e.dataTransfer.dropEffect = "move";
      board.querySelectorAll(".drop-over,.ins-before,.ins-after").forEach(function (el) { el.classList.remove("drop-over", "ins-before", "ins-after"); });
      g.classList.add("drop-over");
      var slot = e.target.closest(".pslot");
      if (slot && slot.getAttribute("data-id") !== projDrag) {
        var r = slot.getBoundingClientRect();
        slot.classList.add(e.clientY > r.top + r.height / 2 ? "ins-after" : "ins-before");
      }
    });
    board.addEventListener("dragleave", function (e) {
      var g = e.target.closest(".pgroup");
      if (g && !g.contains(e.relatedTarget)) g.classList.remove("drop-over");
    });
    board.addEventListener("drop", function (e) {
      if (!projDrag) return;
      var g = e.target.closest(".pgroup"); if (!g) return;
      e.preventDefault();
      var id = projDrag, slot = e.target.closest(".pslot"), before = null, after = false;
      if (slot) { var r = slot.getBoundingClientRect(); before = slot.getAttribute("data-id"); after = e.clientY > r.top + r.height / 2; }
      projDrag = null; clearDropMarks();
      moveMachine(id, g.getAttribute("data-group"), before, after);
    });
    board.addEventListener("click", function (e) {
      var act = e.target.closest("[data-pact]");
      if (act) {
        var name = act.closest(".pgroup").getAttribute("data-group");
        var a = act.getAttribute("data-pact");
        if (a === "edit") openProjModal(name);
        else if (a === "topo") openTopology(name);
        else if (a === "job") openPower(name, projJobs[name].action, projJobs[name]);
        else openPower(name, a, null);
        return;
      }
      var c = e.target.closest(".pcard");
      if (c) openFicha(c.getAttribute("data-id"));
    });
  }

  // crear / editar / borrar proyecto
  function openProjModal(name) {
    projEditing = name || null;
    var p = name ? modules.filter(function (m) { return m.name === name; })[0] : null;
    nf("projmodal-title").textContent = p ? "Editar proyecto" : "Nuevo proyecto";
    nf("f-pname").value = p ? p.name : "";
    nf("f-pcolor").value = (p && /^#[0-9a-f]{6}$/i.test(p.color || "")) ? p.color : "#3b6ef5";
    nf("f-pdesc").value = p ? p.description : "";
    nf("f-pnotes").value = p ? p.notes : "";
    nf("f-pconfirm").value = ""; nf("projmodal-delete").disabled = true;
    nf("projmodal-del").hidden = !p;
    nf("projmodal-err").hidden = true;
    nf("projmodal").hidden = false;
    nf("f-pname").focus();
  }
  async function reloadProjects() {
    try { modules = await api("/api/projects"); } catch (e) { modules = []; }
    renderModuleChips(); renderProjScope();
  }
  async function saveProject() {
    var body = { name: nf("f-pname").value.trim(), color: nf("f-pcolor").value, description: nf("f-pdesc").value, notes: nf("f-pnotes").value };
    try {
      if (projEditing) {
        await api("/api/projects/" + encodeURIComponent(projEditing), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        if (projJobs[projEditing] && body.name !== projEditing) { projJobs[body.name] = projJobs[projEditing]; delete projJobs[projEditing]; }
      } else {
        await api("/api/projects", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      }
      nf("projmodal").hidden = true;
      toast(projEditing ? "Proyecto guardado" : "Proyecto creado", "ok");
      await reloadProjects(); await loadMachines();
    } catch (e) { nf("projmodal-err").textContent = e.message; nf("projmodal-err").hidden = false; }
  }
  async function deleteProject() {
    var name = projEditing;
    try {
      var r = await api("/api/projects/" + encodeURIComponent(name), { method: "DELETE" });
      nf("projmodal").hidden = true;
      toast("Proyecto borrado · " + r.machines_unassigned + " máquina(s) pasan a «Sin proyecto»", "ok");
      if (nf("projscope").value === name) nf("projscope").value = "all";
      delete projJobs[name];
      await reloadProjects(); await loadMachines();
    } catch (e) { nf("projmodal-err").textContent = e.message; nf("projmodal-err").hidden = false; }
  }

  // encender / apagar proyecto entero (en orden; al apagar, orden inverso)
  var JOBST = { queued: ["en cola", "s-unknown"], running: ["en curso…", "s-pause"], done: ["hecho", "s-run"], skipped: ["sin cambios", "s-unknown"], failed: ["error", "s-crit"] };
  function renderPower() {
    var c = powerCtx, start = c.action === "start";
    nf("powermodal-title").textContent = (start ? "Encender" : "Apagar") + " proyecto · " + c.project;
    var items;
    if (c.job) {
      items = c.job.results.map(function (r) {
        var js = JOBST[r.state] || JOBST.queued;
        return '<li><span class="sdot ' + js[1] + '"></span><b>' + esc(r.name) + '</b> <span class="badge ' + ty(r.type)[0] + '">' + ty(r.type)[1] + "</span>" +
          '<span class="pl-st">' + js[0] + (r.reason ? " · " + esc(r.reason) : "") + "</span></li>";
      }).join("");
      var run = c.job.state === "running";
      nf("powermodal-intro").textContent = run ? "Operación en curso. Puedes cerrar esta ventana: seguirá en segundo plano." :
        (c.job.error || "Operación terminada.");
      nf("powermodal-go").hidden = true;
      nf("powermodal-cancel").textContent = "Cerrar";
    } else {
      var rows = machines.filter(function (m) { return m.module === c.project; })
        .sort(function (a, b) { return (a.position || 0) - (b.position || 0) || a.name.localeCompare(b.name); });
      if (!start) rows.reverse();
      items = rows.map(function (m) {
        var s = st(m.state), same = (start && m.state === "run") || (!start && m.state === "stop");
        return '<li><span class="sdot ' + s[2] + '"></span><b>' + esc(m.name) + '</b> <span class="badge ' + ty(m.type)[0] + '">' + ty(m.type)[1] + "</span>" +
          '<span class="pl-st">' + s[1] + (same ? " · se omite" : "") + "</span></li>";
      }).join("");
      nf("powermodal-intro").textContent = start
        ? "Se encenderán en este orden, esperando a que cada una arranque antes de pasar a la siguiente."
        : "Se apagarán en orden inverso (primero la última), esperando a que cada una se apague.";
      nf("powermodal-go").hidden = false;
      nf("powermodal-go").disabled = false;
      nf("powermodal-go").textContent = start ? "Encender proyecto" : "Apagar proyecto";
      nf("powermodal-cancel").textContent = "Cancelar";
    }
    nf("powermodal-list").innerHTML = items;
  }
  function openPower(project, action, job) {
    powerCtx = { project: project, action: action, job: job };
    nf("powermodal-err").hidden = true;
    renderPower();
    nf("powermodal").hidden = false;
    if (job && job.state === "running") pollJob(job.id);
  }
  async function pollJob(id) {
    try {
      var job = await api("/api/jobs/" + id);
      projJobs[job.project] = job;
      if (powerCtx && powerCtx.job && powerCtx.job.id === id && !nf("powermodal").hidden) { powerCtx.job = job; renderPower(); }
      if (job.state === "running") { setTimeout(function () { pollJob(id); }, 1500); return; }
      toast((job.action === "start" ? "Proyecto encendido: " : "Proyecto apagado: ") + job.project + (job.error ? " · " + job.error : ""), job.error ? "err" : "ok");
      loadMachines();
    } catch (e) { /* el servidor se reinició: el trabajo se pierde */ }
    renderProjects();
  }
  async function goPower() {
    var c = powerCtx;
    nf("powermodal-go").disabled = true;
    try {
      var job = await api("/api/projects/" + encodeURIComponent(c.project) + "/actions", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: c.action, confirmed: true }),
      });
      projJobs[c.project] = job; c.job = job;
      renderPower(); renderProjects();
      pollJob(job.id);
    } catch (e) {
      nf("powermodal-go").disabled = false;
      nf("powermodal-err").textContent = e.message; nf("powermodal-err").hidden = false;
    }
  }

  function wireProjects() {
    nf("projsearch").addEventListener("input", renderProjects);
    nf("projscope").addEventListener("change", renderProjects);
    nf("projstate").addEventListener("change", renderProjects);
    ["projtype", "projgroup"].forEach(function (id) {
      nf(id).addEventListener("click", function (e) {
        var b = e.target.closest("button"); if (!b) return;
        this.querySelectorAll("button").forEach(function (x) { x.setAttribute("aria-pressed", x === b ? "true" : "false"); });
        nf("pnote-text").parentNode.hidden = activeChip("projgroup") !== "project";
        renderProjects();
      });
    });
    wireBoard();
    nf("projnew").addEventListener("click", function () { openProjModal(null); });
    nf("projmodal-x").addEventListener("click", function () { nf("projmodal").hidden = true; });
    nf("projmodal-cancel").addEventListener("click", function () { nf("projmodal").hidden = true; });
    nf("projmodal-save").addEventListener("click", saveProject);
    nf("f-pname").addEventListener("keydown", function (e) { if (e.key === "Enter") saveProject(); });
    nf("f-pconfirm").addEventListener("input", function () { nf("projmodal-delete").disabled = !isYes(this.value); });
    nf("f-pconfirm").addEventListener("keydown", function (e) {
      if (e.key !== "Enter") return;
      if (isNo(this.value)) { this.value = ""; nf("projmodal-delete").disabled = true; }
      else if (isYes(this.value)) deleteProject();
    });
    nf("projmodal-delete").addEventListener("click", deleteProject);
    nf("projmodal").addEventListener("click", function (e) { if (e.target.id === "projmodal") nf("projmodal").hidden = true; });
    nf("powermodal-x").addEventListener("click", function () { nf("powermodal").hidden = true; });
    nf("powermodal-cancel").addEventListener("click", function () { nf("powermodal").hidden = true; });
    nf("powermodal-go").addEventListener("click", goPower);
    nf("powermodal").addEventListener("click", function (e) { if (e.target.id === "powermodal") nf("powermodal").hidden = true; });
  }

  // ---- topología -------------------------------------------------------
  // Por proyecto: las redes a las que están conectadas sus máquinas, con una
  // rama de color por red. Capas alternas máquina/red; las máquinas con varias
  // interfaces enlazan las ramas. Se pueden mover las tarjetas, hacer zoom y
  // arrastrar el fondo para desplazarse.
  var topoData = null;         // {networks, edges} de /api/topology
  var topoState = {};          // por proyecto: {zoom, pos, inspected, fitted}
  var topoBusy = false;        // arrastrando: no re-renderizar
  var TOPO = { nw: 210, nh: 84, mw: 236, mh: 112, col: 320, row: 160 };
  var TOPO_COLORS = ["#3576cf", "#0e9475", "#a55bd3", "#d28b18", "#d45076", "#248da8", "#8370d4", "#a26631", "#8b9540", "#cd5e44", "#437c93", "#9c6593"];
  var BACKEND_LABEL = { kvm: "KVM", docker: "Docker", lxc: "LXC", host: "Anfitrión" };

  async function loadTopology() {
    try { topoData = await api("/api/topology"); }
    catch (e) { topoData = { networks: [], edges: [] }; toast("No se pudo leer la topología: " + e.message, "err"); }
    renderTopology();
  }

  function topoColorMap() {
    var ids = (topoData ? topoData.networks : []).map(function (n) { return n.id; }).sort();
    var m = {}; ids.forEach(function (id, i) { m[id] = TOPO_COLORS[i % TOPO_COLORS.length]; }); return m;
  }

  function layoutTopo(g) {
    var keys = g.machines.map(function (m) { return "vm:" + m.id; }).concat(g.networks.map(function (n) { return "net:" + n.id; }));
    var nb = {}; keys.forEach(function (k) { nb[k] = []; });
    g.edges.forEach(function (e) {
      var a = nb["vm:" + e.machine], b = nb["net:" + e.network];
      if (a && b) { a.push("net:" + e.network); b.push("vm:" + e.machine); }
    });
    var order = {}; keys.forEach(function (k, i) { order[k] = i; });
    var outward = {}; g.networks.forEach(function (n) { if (/^(nat|route|ruta|open|abierta)$/i.test(n.kind)) outward["net:" + n.id] = 1; });
    var unseen = keys.slice(), pos = {}, top = 24, width = 760;
    while (unseen.length) {
      var first = unseen[0], comp = [first], found = {}; found[first] = 1;
      for (var i = 0; i < comp.length; i++) nb[comp[i]].forEach(function (n) { if (!found[n]) { found[n] = 1; comp.push(n); } });
      var vms = comp.filter(function (k) { return k.indexOf("vm:") === 0; });
      var gws = vms.filter(function (k) { return nb[k].length > 1 && nb[k].some(function (n) { return outward[n]; }); });
      var leaves = vms.filter(function (k) { return nb[k].length === 1; });
      var cand = (gws.length ? gws : leaves.length ? leaves : vms.length ? vms : comp).slice();
      cand.sort(function (a, b) { return (nb[a].length - nb[b].length) || (order[a] - order[b]); });
      var root = cand[0], depth = {}, queue = [root], layers = [];
      depth[root] = 0;
      for (var q = 0; q < queue.length; q++) {
        var k = queue[q], d = depth[k];
        (layers[d] = layers[d] || []).push(k);
        unseen.splice(unseen.indexOf(k), 1);
        nb[k].forEach(function (n) { if (!(n in depth)) { depth[n] = d + 1; queue.push(n); } });
      }
      var sortLayer = function (idx, adj) {
        var prev = layers[adj], rank = {};
        prev.forEach(function (k, j) { rank[k] = (j + 0.5) / prev.length; });
        var avg = function (k) {
          var v = nb[k].filter(function (n) { return n in rank; }).map(function (n) { return rank[n]; });
          return v.length ? v.reduce(function (a, b) { return a + b; }, 0) / v.length : 0.5;
        };
        layers[idx].sort(function (a, b) { return avg(a) - avg(b) || order[a] - order[b]; });
      };
      for (var pass = 0; pass < 4; pass++) {
        for (var l = 1; l < layers.length; l++) sortLayer(l, l - 1);
        for (var l2 = layers.length - 2; l2 >= 0; l2--) sortLayer(l2, l2 + 1);
      }
      var h = Math.max.apply(null, layers.map(function (x) { return x.length; })) * TOPO.row + 24;
      layers.forEach(function (layer, col) {
        layer.forEach(function (k, row) {
          var vm = k.indexOf("vm:") === 0, w = vm ? TOPO.mw : TOPO.nw, hh = vm ? TOPO.mh : TOPO.nh;
          pos[k] = { x: 32 + col * TOPO.col + (TOPO.mw - w) / 2, y: top + (row + 0.5) * h / layer.length - hh / 2 };
        });
      });
      width = Math.max(width, 32 + (layers.length - 1) * TOPO.col + TOPO.mw + 32);
      top += h + 48;
    }
    return { pos: pos, width: width, height: Math.max(220, top) };
  }

  function routeTopo(g, pos) {
    var box = function (k) {
      var p = pos[k], vm = k.indexOf("vm:") === 0;
      return { x: p.x, y: p.y, w: vm ? TOPO.mw : TOPO.nw, h: vm ? TOPO.mh : TOPO.nh };
    };
    var side = function (a, b) {
      if (a.x < b.x + b.w + 16 && b.x < a.x + a.w + 16) return "right";
      return a.x + a.w / 2 < b.x + b.w / 2 ? "right" : "left";
    };
    var ok = function (e) { return pos["net:" + e.network] && pos["vm:" + e.machine]; };
    var netIdx = {}; g.networks.forEach(function (n, i) { netIdx[n.id] = i; });
    return g.edges.filter(ok).map(function (edge) {
      var a = box("net:" + edge.network), b = box("vm:" + edge.machine), ns = side(a, b), ms = side(b, a);
      var sib = g.edges.filter(function (e) { return e.machine === edge.machine && ok(e) && side(b, box("net:" + e.network)) === ms; })
        .sort(function (e, f) { return pos["net:" + e.network].y - pos["net:" + f.network].y || (e.network < f.network ? -1 : 1); });
      var port = sib.indexOf(edge);
      var start = { x: a.x + (ns === "right" ? a.w : 0), y: a.y + a.h / 2 };
      var end = { x: b.x + (ms === "right" ? b.w : 0), y: b.y + 22 + (port + 1) * (b.h - 44) / (sib.length + 1) };
      var minX = Math.min(start.x, end.x), maxX = Math.max(start.x, end.x), channel;
      if (ns === ms) {
        channel = Math.max(a.x + a.w, b.x + b.w) + 36 + (netIdx[edge.network] || 0) * 16;
      } else {
        var peers = {};
        g.edges.filter(ok).forEach(function (e) {
          var n = box("net:" + e.network), m = box("vm:" + e.machine), s1 = side(n, m), s2 = side(m, n);
          if (s1 === s2) return;
          var x1 = n.x + (s1 === "right" ? n.w : 0), x2 = m.x + (s2 === "right" ? m.w : 0);
          if (Math.abs(Math.min(x1, x2) - minX) < 1 && Math.abs(Math.max(x1, x2) - maxX) < 1) peers[e.network] = 1;
        });
        var corr = g.networks.filter(function (n) { return peers[n.id]; }).map(function (n) { return n.id; });
        channel = minX + (maxX - minX) * (corr.indexOf(edge.network) + 1) / (corr.length + 1);
      }
      var branches = g.edges.filter(function (e) { return e.network === edge.network && pos["vm:" + e.machine] && side(a, box("vm:" + e.machine)) === ns; }).length;
      return { machine: edge.machine, network: edge.network, start: start, end: end, channel: channel,
        junction: branches > 1 ? { x: channel, y: start.y } : null,
        path: "M " + start.x + " " + start.y + " H " + channel + " V " + end.y + " H " + end.x };
    });
  }

  function topoGroups() {
    var scope = nf("topscope").value || "all";
    var gs = modules.map(function (p) { return { key: p.name, name: p.name, color: p.color }; });
    if (machines.some(function (m) { return !m.module; })) gs.push({ key: "", name: "Sin proyecto", color: null });
    if (scope !== "all") gs = gs.filter(function (g) { return g.key === (scope === "__none__" ? "" : scope); });
    return gs;
  }

  function renderTopology() {
    var board = nf("topoboard"); if (!board || topoBusy) return;
    if (!topoData) { board.innerHTML = '<p class="muted">Leyendo redes y máquinas…</p>'; return; }
    var tip = nf("toptype").value, q = (nf("topsearch").value || "").trim().toLowerCase();
    var colors = topoColorMap();
    var groups = topoGroups();
    board.innerHTML = groups.length ? "" : '<div class="note"><b>Sin proyectos.</b><span>Crea un proyecto y asígnale máquinas para ver su esquema.</span></div>';
    groups.forEach(function (g) {
      var members = machines.filter(function (m) { return (m.module || "") === g.key; })
        .sort(function (a, b) { return (a.position || 0) - (b.position || 0) || a.name.localeCompare(b.name); });
      var shown = members.filter(function (m) {
        return (tip === "all" || m.type === tip) && (!q || (m.name + " " + m.ip).toLowerCase().indexOf(q) >= 0);
      });
      var ids = {}; shown.forEach(function (m) { ids[m.id] = 1; });
      var edges = topoData.edges.filter(function (e) { return ids[e.machine]; });
      var netIds = {}; edges.forEach(function (e) { netIds[e.network] = 1; });
      var graph = { machines: shown, networks: topoData.networks.filter(function (n) { return netIds[n.id]; }), edges: edges, members: members };
      var sec = document.createElement("section");
      sec.className = "card tsec";
      board.appendChild(sec);
      drawTopoSection(sec, g, graph, colors);
    });
  }

  function drawTopoSection(sec, g, graph, colors) {
    var key = g.key || "__none__";
    var stt = topoState[key] = topoState[key] || { zoom: 1, pos: {}, inspected: "", fitted: false };
    var lay = layoutTopo(graph);
    var sig = graph.machines.map(function (m) { return m.id; }).join("|") + "#" + graph.edges.map(function (e) { return e.machine + ">" + e.network; }).join("|");
    if (stt.sig !== sig) { stt.sig = sig; stt.pos = {}; stt.fitted = false; }
    var P = function (k) { return stt.pos[k] || lay.pos[k]; };

    sec.innerHTML =
      '<div class="tsec-h"><div><h3>' + (g.key ? '<span class="pg-color" style="background:' + esc(g.color || "var(--ink-3)") + '"></span>' : "") + esc(g.name) + "</h3>" +
      '<span class="sub">' + graph.machines.length + " máquinas · " + graph.networks.length + " redes · " + graph.edges.length + " conexiones</span></div>" +
      '<div class="tsec-tools"><button class="tbtn sm" data-z="-">−</button><span class="tzoom"></span><button class="tbtn sm" data-z="+">+</button>' +
      '<button class="tbtn sm" data-z="fit">Ajustar</button><button class="tbtn sm" data-z="reset">Restablecer</button></div></div>' +
      (graph.machines.length
        ? '<div class="tview"><div class="tsizer"><div class="tcanvas"><svg class="tlinks" aria-hidden="true"></svg></div></div></div><div class="tinspect" hidden></div>'
        : '<div class="pg-empty" style="margin:14px">' + (graph.members.length ? "No hay máquinas que coincidan con los filtros." : "Este proyecto no tiene máquinas asignadas.") + "</div>");
    if (!graph.machines.length) { sec.querySelector(".tsec-tools").hidden = true; return; }

    var view = sec.querySelector(".tview"), sizer = sec.querySelector(".tsizer"), canvas = sec.querySelector(".tcanvas"), svgEl = sec.querySelector(".tlinks");
    var highlight = "";
    var nodes = {};
    graph.networks.forEach(function (n) {
      var outside = topoData.edges.some(function (e) { return e.network === n.id && !graph.members.some(function (m) { return m.id === e.machine; }); });
      var el = document.createElement("button");
      el.className = "tnode tnet"; el.setAttribute("data-k", "net:" + n.id);
      el.style.width = TOPO.nw + "px"; el.style.height = TOPO.nh + "px"; el.style.borderTopColor = colors[n.id];
      el.title = [n.name, n.kind, n.cidr].join(" · ");
      el.innerHTML = '<strong><i style="background:' + colors[n.id] + '"></i>' + esc(n.name) + "</strong>" +
        "<span>" + esc(BACKEND_LABEL[n.backend] || n.backend) + " · " + esc(n.kind) + "</span>" +
        "<small>" + esc(n.cidr !== "—" ? n.cidr : (n.bridge || "Rango no disponible")) + (outside ? " · compartida" : "") + "</small>";
      canvas.appendChild(el); nodes["net:" + n.id] = el;
    });
    graph.machines.forEach(function (m) {
      var t = ty(m.type), s = st(m.state);
      var nets = graph.networks.filter(function (n) { return graph.edges.some(function (e) { return e.machine === m.id && e.network === n.id; }); });
      var el = document.createElement("button");
      el.className = "tnode tvm"; el.setAttribute("data-k", "vm:" + m.id);
      el.style.width = TOPO.mw + "px"; el.style.height = TOPO.mh + "px";
      el.title = "Abrir ficha de " + m.name;
      el.innerHTML = '<strong><span class="sdot ' + s[2] + '"></span>' + esc(m.name) + '<span class="badge ' + t[0] + '">' + t[1] + "</span></strong>" +
        "<small>" + s[1] + " · " + esc(m.ip && m.ip !== "—" ? m.ip : "sin IP") + "</small>" +
        '<span class="tmember">' + (nets.length ? nets.map(function (n) { return '<span><i style="background:' + colors[n.id] + '"></i>' + esc(n.name) + "</span>"; }).join("") : "Sin red identificada") + "</span>";
      canvas.appendChild(el); nodes["vm:" + m.id] = el;
    });

    function size() {
      var w = lay.width, h = lay.height;
      Object.keys(nodes).forEach(function (k) {
        var p = P(k), vm = k.indexOf("vm:") === 0;
        w = Math.max(w, p.x + (vm ? TOPO.mw : TOPO.nw) + 48); h = Math.max(h, p.y + (vm ? TOPO.mh : TOPO.nh) + 40);
      });
      return { w: w, h: h };
    }
    function fitZoom(w) { return Math.max(0.5, Math.min(1, ((view.clientWidth || w) - 16) / w)); }
    function draw() {
      var pos = {}; Object.keys(nodes).forEach(function (k) { pos[k] = P(k); });
      var routes = routeTopo(graph, pos), sz = size();
      routes.forEach(function (r) { sz.w = Math.max(sz.w, r.channel + 24); });
      canvas.style.width = sz.w + "px"; canvas.style.height = sz.h + "px";
      canvas.style.transform = "scale(" + stt.zoom + ")";
      sizer.style.width = sz.w * stt.zoom + "px"; sizer.style.height = sz.h * stt.zoom + "px";
      svgEl.setAttribute("viewBox", "0 0 " + sz.w + " " + sz.h);
      svgEl.setAttribute("width", sz.w); svgEl.setAttribute("height", sz.h);
      Object.keys(nodes).forEach(function (k) { nodes[k].style.left = pos[k].x + "px"; nodes[k].style.top = pos[k].y + "px"; });
      var focus = highlight || stt.inspected;
      var rel = function (r) { return focus && ("vm:" + r.machine === focus || "net:" + r.network === focus); };
      routes.sort(function (a, b) { return (rel(a) ? 1 : 0) - (rel(b) ? 1 : 0); });
      svgEl.innerHTML = routes.map(function (r) {
        var c = colors[r.network], faded = focus && !rel(r);
        var dash = (graph.networks.filter(function (n) { return n.id === r.network; })[0] || {}).declared ? ' stroke-dasharray="6 4"' : "";
        return '<g opacity="' + (faded ? 0.16 : 1) + '"><path class="thalo" d="' + r.path + '"/><path d="' + r.path + '" stroke="' + c + '" fill="none" stroke-width="2.2"' + dash + "/>" +
          (r.junction ? '<circle cx="' + r.junction.x + '" cy="' + r.junction.y + '" r="3.5" fill="' + c + '"/>' : "") +
          '<circle cx="' + r.start.x + '" cy="' + r.start.y + '" r="4" fill="' + c + '"/><circle cx="' + r.end.x + '" cy="' + r.end.y + '" r="4" fill="' + c + '"/></g>';
      }).join("");
      Object.keys(nodes).forEach(function (k) { nodes[k].classList.toggle("sel", k === "net:" + stt.inspected); });
      sec.querySelector(".tzoom").textContent = Math.round(stt.zoom * 100) + " %";
    }
    function inspector() {
      var box = sec.querySelector(".tinspect");
      var n = graph.networks.filter(function (x) { return x.id === stt.inspected; })[0];
      if (!n) { box.hidden = true; return; }
      var con = graph.machines.filter(function (m) { return graph.edges.some(function (e) { return e.machine === m.id && e.network === n.id; }); })
        .map(function (m) {
          var e = graph.edges.filter(function (x) { return x.machine === m.id && x.network === n.id; })[0];
          return esc(m.name) + (e.interfaces.length ? ' <span class="muted mono">(' + esc(e.interfaces.join(", ")) + ")</span>" : "");
        }).join(" · ");
      box.innerHTML = '<h4><i style="background:' + colors[n.id] + '"></i>' + esc(n.name) + "</h4>" +
        '<dl class="nc-grid">' +
        "<div><dt>Proveedor</dt><dd>" + esc(BACKEND_LABEL[n.backend] || n.backend) + " · " + esc(n.kind) + "</dd></div>" +
        '<div><dt>Rango</dt><dd class="mono">' + esc(n.cidr) + "</dd></div>" +
        '<div><dt>Gateway</dt><dd class="mono">' + esc(n.gateway) + "</dd></div>" +
        '<div><dt>DHCP</dt><dd class="mono">' + esc(n.dhcp) + "</dd></div>" +
        (n.bridge ? '<div><dt>Bridge</dt><dd class="mono">' + esc(n.bridge) + "</dd></div>" : "") +
        "<div><dt>Estado</dt><dd>" + (n.declared ? "Declarada, sin datos" : n.active == null ? "Según el anfitrión" : n.active ? "Activa" : "Inactiva") + "</dd></div>" +
        "</dl><p><b>Conectadas en este proyecto:</b> " + con + "</p>" +
        (n.backend === "kvm" || n.backend === "docker" ? '<button class="tbtn sm" data-gonet="' + esc(n.backend + "|" + n.name) + '">Ver en Redes</button>' : "");
      box.hidden = false;
    }

    // arrastrar tarjetas, desplazar el fondo, resaltar y abrir
    var drag = null, pan = null;
    canvas.addEventListener("pointerdown", function (e) {
      var nd = e.target.closest(".tnode"); if (!nd || e.button !== 0) return;
      var k = nd.getAttribute("data-k");
      drag = { k: k, x: e.clientX, y: e.clientY, o: P(k), moved: false, el: nd };
      nd.setPointerCapture(e.pointerId); e.stopPropagation();
    });
    canvas.addEventListener("pointermove", function (e) {
      if (!drag) return;
      var dx = (e.clientX - drag.x) / stt.zoom, dy = (e.clientY - drag.y) / stt.zoom;
      if (Math.abs(dx) + Math.abs(dy) > 4) { drag.moved = true; topoBusy = true; }
      if (drag.moved) { stt.pos[drag.k] = { x: Math.max(8, drag.o.x + dx), y: Math.max(8, drag.o.y + dy) }; draw(); }
    });
    var endDrag = function (e) {
      if (!drag) return;
      var d = drag; drag = null; topoBusy = false;
      if (d.el.hasPointerCapture(e.pointerId)) d.el.releasePointerCapture(e.pointerId);
      if (d.moved) return;
      if (d.k.indexOf("vm:") === 0) { openFicha(d.k.slice(3)); return; }
      var id = d.k.slice(4);
      stt.inspected = stt.inspected === id ? "" : id;
      draw(); inspector();
    };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", function () { drag = null; topoBusy = false; });
    canvas.addEventListener("click", function (e) { if (e.target.closest(".tnode")) e.preventDefault(); });
    canvas.addEventListener("mouseover", function (e) {
      var nd = e.target.closest(".tnode"); var k = nd ? nd.getAttribute("data-k") : "";
      if (k !== highlight && !drag) { highlight = k; draw(); }
    });
    canvas.addEventListener("mouseleave", function () { if (highlight) { highlight = ""; draw(); } });
    view.addEventListener("pointerdown", function (e) {
      if (e.button !== 0 || e.target.closest(".tnode")) return;
      pan = { x: e.clientX, y: e.clientY, l: view.scrollLeft, t: view.scrollTop }; view.setPointerCapture(e.pointerId); view.classList.add("panning");
    });
    view.addEventListener("pointermove", function (e) {
      if (!pan) return; view.scrollLeft = pan.l + pan.x - e.clientX; view.scrollTop = pan.t + pan.y - e.clientY;
    });
    view.addEventListener("pointerup", function () { pan = null; view.classList.remove("panning"); });
    sec.querySelector(".tsec-tools").addEventListener("click", function (e) {
      var b = e.target.closest("[data-z]"); if (!b) return;
      var z = b.getAttribute("data-z"), sz = size();
      if (z === "+") stt.zoom = Math.min(1.5, stt.zoom + 0.1);
      else if (z === "-") stt.zoom = Math.max(0.35, stt.zoom - 0.1);
      else if (z === "fit") stt.zoom = fitZoom(sz.w, sz.h);
      else { stt.pos = {}; stt.zoom = fitZoom(lay.width, lay.height); }
      draw();
    });
    sec.addEventListener("click", function (e) {
      var b = e.target.closest("[data-gonet]"); if (b) gotoNetwork(b.getAttribute("data-gonet"));
    });

    if (!stt.fitted) {
      // el ancho del visor solo se conoce ya insertado en la página
      requestAnimationFrame(function () { if (view.clientWidth) { var sz = size(); stt.zoom = fitZoom(sz.w, sz.h); stt.fitted = true; draw(); } });
    }
    draw(); inspector();
  }

  function wireTopology() {
    nf("topsearch").addEventListener("input", renderTopology);
    nf("toptype").addEventListener("change", renderTopology);
    nf("topscope").addEventListener("change", function () {
      if (nf("projscope").querySelector('option[value="' + CSS.escape(this.value) + '"]')) nf("projscope").value = this.value;
      renderTopology();
    });
  }
  function openTopology(scope) {
    if (scope != null) nf("topscope").value = scope;
    show("topologia");
  }

  // ---- tema claro / oscuro --------------------------------------------
  function syncThemeBtn() {
    var dark = document.documentElement.getAttribute("data-theme") !== "light";
    var label = dark ? "Cambiar a modo claro" : "Cambiar a modo oscuro";
    nf("themebtn").title = label; nf("themebtn").setAttribute("aria-label", label);
  }
  function toggleTheme() {
    var next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem("kontrol-panel", next); } catch (e) {}
    syncThemeBtn();
  }

  // ---- arranque --------------------------------------------------------
  async function init() {
    wireChips("tipofilter");
    document.getElementById("maqsearch").addEventListener("input", applyFilters);
    document.getElementById("estadosel").addEventListener("change", applyFilters);
    document.getElementById("refresh").addEventListener("click", function () {
      loadMachines();
      if (!nf("topoboard").closest("section").hidden) loadTopology();
    });

    nf("netadd").addEventListener("click", openNetCreate);
    nf("netmodal-x").addEventListener("click", closeNetModal);
    nf("netmodal-cancel").addEventListener("click", closeNetModal);
    nf("netmodal-save").addEventListener("click", saveNet);
    nf("f-backend").addEventListener("change", toggleNetFields);
    nf("f-mode-kvm").addEventListener("change", toggleNetFields);
    nf("netmodal").addEventListener("click", function (e) { if (e.target.id === "netmodal") closeNetModal(); });

    nf("diskmodal-x").addEventListener("click", function () { nf("diskmodal").hidden = true; });
    nf("diskmodal-cancel").addEventListener("click", function () { nf("diskmodal").hidden = true; });
    nf("diskmodal-save").addEventListener("click", saveDiskResize);
    nf("diskmodal").addEventListener("click", function (e) { if (e.target.id === "diskmodal") nf("diskmodal").hidden = true; });

    nf("diskaddmodal-x").addEventListener("click", function () { nf("diskaddmodal").hidden = true; });
    nf("diskaddmodal-cancel").addEventListener("click", function () { nf("diskaddmodal").hidden = true; });
    nf("diskaddmodal-save").addEventListener("click", saveDiskAdd);
    nf("diskaddmodal").addEventListener("click", function (e) { if (e.target.id === "diskaddmodal") nf("diskaddmodal").hidden = true; });

    nf("resmodal-x").addEventListener("click", function () { nf("resmodal").hidden = true; });
    nf("resmodal-cancel").addEventListener("click", function () { nf("resmodal").hidden = true; });
    nf("resmodal-save").addEventListener("click", saveResources);
    nf("resmodal").addEventListener("click", function (e) { if (e.target.id === "resmodal") nf("resmodal").hidden = true; });

    nf("nicmodal-x").addEventListener("click", function () { nf("nicmodal").hidden = true; });
    nf("nicmodal-cancel").addEventListener("click", function () { nf("nicmodal").hidden = true; });
    nf("nicmodal-save").addEventListener("click", saveNic);
    nf("nicmodal").addEventListener("click", function (e) { if (e.target.id === "nicmodal") nf("nicmodal").hidden = true; });

    nf("btnnew").addEventListener("click", openNewVm);
    nf("f-vm-mode").addEventListener("click", function (e) {
      var b = e.target.closest(".seg-btn"); if (!b) return;
      if (b.getAttribute("data-mode") === "openstack") {
        // instancia en la nube: se cierra este diálogo y se abre el formulario de OpenStack
        nf("newvmmodal").hidden = true;
        if (window.KontrolOS) window.KontrolOS.newServer();
        return;
      }
      setVmMode(b.getAttribute("data-mode"));
    });
    nf("newvmmodal-x").addEventListener("click", function () { nf("newvmmodal").hidden = true; });
    nf("newvmmodal-cancel").addEventListener("click", function () { nf("newvmmodal").hidden = true; });
    nf("newvmmodal-save").addEventListener("click", saveNewVm);
    nf("newvmmodal").addEventListener("click", function (e) { if (e.target.id === "newvmmodal") nf("newvmmodal").hidden = true; });

    nf("themebtn").addEventListener("click", toggleTheme);
    syncThemeBtn();
    wireProjects();
    wireTopology();
    try { modules = await api("/api/projects"); } catch (e) { modules = []; }
    renderModuleChips();
    renderProjScope();
    nf("modulosel").addEventListener("change", function () { applyFilters(); renderRailProjects(); });
    nf("railprojects").addEventListener("click", function (e) {
      var b = e.target.closest("[data-proj]"); if (!b) return;
      var name = b.getAttribute("data-proj"), sel = nf("modulosel");
      sel.value = sel.value === name ? "all" : name;   // segundo clic quita el filtro
      applyFilters(); renderRailProjects();
    });
    await loadMachines();

    var start = (location.hash || "").replace("#", "");
    if (start === "ficha") start = "maquinas";   // al recargar no hay ninguna ficha elegida
    show(VIEWS.indexOf(start) >= 0 ? start : "maquinas");

    // refresco periódico de la lista + métricas
    setInterval(loadMachines, 15000);
  }

  // Lo que necesita el módulo de OpenStack (os.js)
  window.Kontrol = { api: api, esc: esc, toast: toast, svg: svg, ICON: ICON, st: st, show: show,
    openFicha: openFicha, reload: loadMachines, projColor: projColor,
    machines: function () { return machines; }, modules: function () { return modules; },
    doAction: doAction, openConsole: openConsole, openPower: openPower, openTopology: openTopology, copy: copyText,
    ramOf: ramOf, ramFree: ramFree, effState: effState, paintStyle: paintStyle, port: port, renderRows: renderRows,
    picked: picked, togglePick: togglePick, setDock: setDock, mosaic: setMosaic };

  init();
})();

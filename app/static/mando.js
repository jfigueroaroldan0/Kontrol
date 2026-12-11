/* Kontrol — el mando: barra de órdenes y acciones sobre varias. */
(function () {
  "use strict";
  var K = window.Kontrol, esc = K.esc;
  function nf(id) { return document.getElementById(id); }
  function norm(s) { return String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim(); }
  function r1(n) { return Math.round(n * 10) / 10; }
  function byId(id) { return K.machines().filter(function (m) { return m.id === id; })[0]; }
  function on(m) { return K.effState(m) === "run"; }
  function paused(m) { return K.effState(m) === "pause"; }
  function ipOf(m) { var x = /\d+\.\d+\.\d+\.\d+/.exec(m.ip || ""); return x ? x[0] : null; }
  function consoleOf(m) { if (m.type === "openstack" && window.KontrolOS) window.KontrolOS.console(m.id); else K.openConsole(m.id); }
  function ram(list) { return list.reduce(function (a, m) { return a + (m.type === "openstack" ? 0 : K.ramOf(m)); }, 0); }
  function plural(n, a, b) { return n + " " + (n === 1 ? a : b); }

  // ---- confirmación breve ------------------------------------------------
  function ask(title, text, okText, danger, run) {
    var w = document.createElement("div"), prev = document.activeElement;
    w.className = "modal";
    w.innerHTML = '<div class="sheet" role="dialog" aria-modal="true" aria-label="' + esc(title) + '"><div class="sheet-h"><h3>' + esc(title) + '</h3></div><div class="sheet-b"><p>' + text +
      '</p></div><div class="sheet-f"><button class="tbtn" data-no>Cancelar</button><button class="tbtn ' + (danger ? "danger-solid" : "primary") + '" data-ok>' + esc(okText) + "</button></div></div>";
    document.body.appendChild(w);
    function close() { w.remove(); if (prev && prev.isConnected) prev.focus(); }
    w.addEventListener("click", function (e) {
      if (e.target === w || e.target.closest("[data-no]")) close();
      else if (e.target.closest("[data-ok]")) { close(); run(); }
    });
    w.addEventListener("keydown", function (e) { if (e.key === "Escape") { e.stopPropagation(); close(); } });
    w.querySelector(danger ? "[data-no]" : "[data-ok]").focus();
  }
  function names(list) {
    return list.slice(0, 8).map(function (m) { return "<b>" + esc(m.name) + "</b>"; }).join(", ") + (list.length > 8 ? " y " + (list.length - 8) + " más" : "");
  }
  async function each(list, op) { for (var i = 0; i < list.length; i++) await K.doAction(list[i].id, op); }

  // Encender comprobando antes que cabe en la RAM
  function startAll(list) {
    var go = list.filter(function (m) { return !on(m); });
    if (!go.length) { K.toast("Ya están encendidas"); return; }
    var rs = go.filter(paused), st = go.filter(function (m) { return !paused(m); });
    var run = async function () { await each(rs, "resume"); await each(st, "start"); };
    var need = ram(st), free = K.ramFree();
    if (free != null && need > free) {
      ask("No cabe en la memoria", names(go) + " piden <b>" + r1(need) + " GiB</b> y quedan <b>" + r1(Math.max(0, free)) + " GiB</b> libres. El equipo puede ir muy lento.",
        "Encender igualmente", true, run);
    } else if (go.length > 1) {
      ask("Encender " + plural(go.length, "máquina", "máquinas"), names(go) + (free != null && need ? ". Quedarían <b>" + r1(free - need) + " GiB</b> libres." : "."), "Encender", false, run);
    } else run();
  }
  function stopAll(list) {
    var go = list.filter(on);
    if (!go.length) { K.toast("No hay ninguna encendida en esa selección"); return; }
    ask("Apagar " + (go.length === 1 ? go[0].name : plural(go.length, "máquina", "máquinas")), names(go) + (go.length === 1 ? " se apagará" : " se apagarán") + " de forma ordenada.", "Apagar", true,
      function () { each(go, "stop"); });
  }

  // Simulacro: enseña en la barra de memoria lo que ocuparían las máquinas marcadas
  function preview(list) {
    var b = document.querySelector(".board.b-host"); if (!b) return;
    var need = ram(list.filter(function (m) { return !on(m); })), tot = +b.getAttribute("data-total"), used = +b.getAttribute("data-used"), over = used + need > tot;
    var g = b.querySelector(".ghost"); g.style.setProperty("--g", need * 100 / +g.getAttribute("data-scale"));
    b.classList.toggle("over", need > 0 && over);
    b.querySelector("[data-loadmsg]").textContent = !need ? r1(tot - used) + " GiB libres de " + r1(tot)
      : over ? "No cabe: faltan " + r1(used + need - tot) + " GiB" : "Cabe: quedarían " + r1(tot - used - need) + " GiB libres";
  }

  // ---- varias a la vez ----------------------------------------------------
  function pickedList() { return Object.keys(K.picked).map(byId).filter(Boolean); }
  function unpick() { Object.keys(K.picked).forEach(function (id) { K.togglePick(id); }); }
  function renderBar() {
    var l = pickedList(), bar = nf("loadbar"), show = l.length > 0;
    bar.hidden = !show;
    preview(l);
    if (!show) return;
    var offs = l.filter(function (m) { return !on(m); }), ons = l.filter(on);
    bar.innerHTML = "<b>" + plural(l.length, "marcada", "marcadas") + "</b>" +
      (offs.length && ram(offs) && K.ramFree() != null ? "<span>" + (ram(offs) > K.ramFree() ? "No cabe: faltan " + r1(ram(offs) - K.ramFree()) + " GiB" : "Cabe: +" + r1(ram(offs)) + " GiB") + "</span>" : "") +
      (offs.length ? '<button class="tbtn primary" data-b="start">Encender ' + offs.length + "</button>" : "") +
      (ons.length ? '<button class="tbtn" data-b="stop">Apagar ' + ons.length + '</button><button class="tbtn" data-b="console">Abrir consolas</button>' : "") +
      '<button class="tbtn" data-b="none">Desmarcar</button>';
  }
  function openConsoles(list) {
    var run = list.filter(on);
    run.forEach(consoleOf);
    if (run.filter(function (m) { return m.type !== "openstack"; }).length > 1) K.mosaic(true);
  }
  nf("loadbar").addEventListener("click", function (e) {
    var b = e.target.closest("[data-b]"); if (!b) return;
    var l = pickedList(), k = b.getAttribute("data-b");
    unpick();
    if (k === "start") startAll(l); else if (k === "stop") stopAll(l); else if (k === "console") openConsoles(l);
  });
  // proyectos del inicio
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-hp]"); if (!b) return;
    var k = b.getAttribute("data-hp"), name = b.getAttribute("data-name");
    if (k === "start" || k === "stop") K.openPower(name, k, null);
    else if (k === "console") openConsoles(K.machines().filter(function (m) { return m.module === name; }));
    else { nf("projscope").value = name; K.show("proyectos"); }
  });
  document.addEventListener("kontrol:rows", renderBar);
  window.addEventListener("hashchange", renderBar);

  // ---- barra de órdenes ---------------------------------------------------
  var inp = nf("cmd"), list = nf("cmdlist"), opts = [], sel = 0;
  var VERBS = [
    { w: ["enciende", "encender", "arranca", "arrancar", "inicia", "start"], op: "start", label: "Encender" },
    { w: ["apaga", "apagar", "para", "parar", "stop"], op: "stop", label: "Apagar" },
    { w: ["reinicia", "reiniciar", "reboot"], op: "reboot", label: "Reiniciar" },
    { w: ["consola", "terminal", "entra", "entrar"], op: "console", label: "Consola de" },
    { w: ["ficha", "abre", "abrir", "ver"], op: "ficha", label: "Ficha de" },
    { w: ["ip", "copia", "copiar"], op: "ip", label: "Copiar IP de" },
    { w: ["ssh"], op: "ssh", label: "Copiar ssh de" },
    { w: ["topologia", "mapa"], op: "topo", label: "Topología de" },
  ];
  var VIEWS = [["maquinas", "Inicio"], ["proyectos", "Proyectos"], ["topologia", "Topología"], ["redes", "Redes"], ["openstack", "OpenStack"], ["consola", "Consola"]];
  var MULTI = ["start", "stop", "console"];

  function canDo(m, op) {
    if (op === "start") return !on(m);
    if (op === "stop" || op === "reboot" || op === "console") return on(m);
    if (op === "ip" || op === "ssh") return !!ipOf(m);
    return op !== "topo";
  }
  function why(op) { return op === "start" ? "ya está encendida" : op === "ip" || op === "ssh" ? "no tiene IP" : "está apagada"; }
  function runOn(m, op) {
    if (op === "start") startAll([m]);
    else if (op === "stop") stopAll([m]);
    else if (op === "reboot") ask("Reiniciar " + m.name, "Se reiniciará <b>" + esc(m.name) + "</b> ahora.", "Reiniciar", true, function () { K.doAction(m.id, "reboot"); });
    else if (op === "console") consoleOf(m);
    else if (op === "ficha") K.openFicha(m.id);
    else if (op === "ip") K.copy(ipOf(m));
    else if (op === "ssh") K.copy("ssh " + ipOf(m));
  }
  function score(name, q) {
    var n = norm(name);
    if (!q) return 1;
    if (n === q) return 100;
    if (n.indexOf(q) === 0) return 60;
    var at = n.indexOf(q);
    if (at > 0) return /[^a-z0-9]/.test(n[at - 1]) ? 50 : 30;
    return 0;
  }
  function spec(m) { return (on(m) ? "encendida" : paused(m) ? "pausada" : "apagada") + (K.ramOf(m) ? " · " + m.memory : "") + (ipOf(m) ? " · " + ipOf(m) : ""); }

  function build(text) {
    var out = [], q = norm(text), parts = q.split(/\s+/), verb = null;
    VERBS.forEach(function (v) { if (v.w.indexOf(parts[0]) >= 0) verb = v; });
    var rest = verb ? parts.slice(1).join(" ").replace(/^(de|a|el|la|los|las|en|proyecto)\s+/, "") : q;
    var ms = K.machines();
    if (verb) {
      var op = verb.op;
      if (MULTI.indexOf(op) >= 0) {
        // "apaga todo", "apaga todo menos dns1"
        var all = /^(todo|todos|todas|all)(?:\s+(?:menos|excepto)\s+(.+))?$/.exec(rest);
        if (all) {
          var ex = (all[2] || "").split(/\s*(?:,|\by\b)\s*/).filter(Boolean);
          var miss = ex.filter(function (x) { return !ms.some(function (m) { return norm(m.name) === x; }); });
          if (miss.length) return [{ t: "No conozco «" + miss.join("», «") + "»", d: "Escribe el nombre exacto de la máquina que quieres excluir", off: true }];
          var tgt = ms.filter(function (m) { return canDo(m, op) && ex.indexOf(norm(m.name)) < 0; });
          out.push({ t: verb.label + " " + plural(tgt.length, "máquina", "máquinas") + (ex.length ? ", menos " + ex.join(" y ") : ""),
            d: tgt.map(function (m) { return m.name; }).join(", ") || "ninguna", off: !tgt.length,
            run: function () { if (op === "start") startAll(tgt); else if (op === "stop") stopAll(tgt); else openConsoles(tgt); } });
          return out;
        }
      }
      if (rest || op === "topo") K.modules().forEach(function (p) {
        var sc = score(p.name, rest); if (!sc) return;
        var mine = ms.filter(function (m) { return m.module === p.name; });
        if (op === "topo") out.push({ s: sc, t: "Topología de " + p.name, d: "Proyecto", run: function () { K.openTopology(p.name); } });
        else if ((op === "start" || op === "stop") && mine.length) out.push({ s: sc + 5, t: verb.label + " el proyecto " + p.name,
          d: plural(mine.length, "máquina", "máquinas") + (op === "start" ? " · " + r1(ram(mine.filter(function (m) { return !on(m); }))) + " GiB" : ""), run: function () { K.openPower(p.name, op, null); } });
        else if (op === "console" && mine.some(on)) out.push({ s: sc + 5, t: "Consolas del proyecto " + p.name, d: "Todas en mosaico", run: function () { openConsoles(mine); } });
      });
      if (op !== "topo") ms.forEach(function (m) {
        var sc = score(m.name, rest); if (!sc) return;
        var ok = canDo(m, op);
        out.push({ s: ok ? sc : sc - 80, m: m, t: verb.label + " " + m.name, d: ok ? spec(m) : why(op), off: !ok, run: function () { runOn(m, op); } });
      });
    } else {
      ms.forEach(function (m) {
        var sc = q ? Math.max(score(m.name, q), ipOf(m) && q.length > 3 && ipOf(m).indexOf(q) >= 0 ? 40 : 0) : 0; if (!sc) return;
        out.push({ s: sc + 3, m: m, t: m.name, d: spec(m), run: function () { K.openFicha(m.id); } });
        (on(m) ? ["console", "stop"] : ["start"]).forEach(function (o, i) {
          var v = VERBS.filter(function (x) { return x.op === o; })[0];
          out.push({ s: sc + 2 - i, m: m, t: v.label + " " + m.name, d: "", run: function () { runOn(m, o); } });
        });
      });
      VIEWS.forEach(function (v) { var sc = q ? score(v[1], q) : 0; if (sc) out.push({ s: sc, t: "Ir a " + v[1], d: "", run: function () { K.show(v[0]); } }); });
      [["Nueva máquina", "btnnew"], ["Nuevo proyecto", "projnew"], ["Nueva red", "netadd"], ["Cambiar tema", "themebtn"], ["Actualizar", "refresh"]].forEach(function (c) {
        var sc = q ? score(c[0], q) : 0; if (sc) out.push({ s: sc, t: c[0], d: "", run: function () { nf(c[1]).click(); } });
      });
      if (!q) ["enciende ", "apaga ", "consola ", "ssh ", "apaga todo"].forEach(function (x, i) {
        out.push({ s: 9 - i, t: x.trim(), d: ["una máquina o un proyecto entero", "una máquina o un proyecto entero", "abre la terminal", "copia el comando con su IP", "pide confirmación antes"][i], fill: x });
      });
      else VERBS.forEach(function (v) { if (v.w[0].indexOf(q) === 0) out.push({ s: 20, t: v.w[0], d: "orden", fill: v.w[0] + " " }); });
    }
    out.sort(function (a, b) { return (b.s || 0) - (a.s || 0); });
    if (!out.length) out.push({ t: "No encuentro «" + text.trim() + "»", d: "Prueba con el nombre de una máquina o «enciende», «apaga», «consola»…", off: true });
    return out.slice(0, 8);
  }
  function draw() {
    list.innerHTML = opts.map(function (o, i) {
      return '<div class="opt' + (o.off ? " off" : "") + '" role="option" id="cmdo' + i + '" aria-selected="' + (i === sel) + '" aria-disabled="' + !!o.off + '" data-i="' + i + '">' +
        '<i' + (o.m ? ' style="' + K.paintStyle(o.m) + '"' : ' class="none"') + "></i><b>" + esc(o.t) + "</b><span>" + esc(o.d) + "</span></div>";
    }).join("");
    inp.setAttribute("aria-activedescendant", opts.length ? "cmdo" + sel : "");
  }
  function open() { opts = build(inp.value); sel = 0; list.hidden = false; inp.setAttribute("aria-expanded", "true"); draw(); }
  function close() { list.hidden = true; inp.setAttribute("aria-expanded", "false"); }
  function choose(i) {
    var o = opts[i]; if (!o || o.off) return;
    if (o.fill) { inp.value = o.fill; inp.focus(); open(); return; }
    inp.value = ""; close(); inp.blur(); o.run();
  }
  inp.addEventListener("input", open);
  inp.addEventListener("focus", open);
  inp.addEventListener("blur", function () { setTimeout(close, 120); });
  inp.addEventListener("keydown", function (e) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); sel = (sel + (e.key === "ArrowDown" ? 1 : opts.length - 1)) % opts.length; draw(); }
    else if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); if (list.hidden) open(); else choose(sel); }
    else if (e.key === "Tab" && !e.shiftKey && opts[sel] && opts[sel].fill) { e.preventDefault(); choose(sel); }
    else if (e.key === "Escape") { inp.value = ""; close(); inp.blur(); }
  });
  list.addEventListener("mousedown", function (e) { e.preventDefault(); });
  list.addEventListener("click", function (e) { var o = e.target.closest("[data-i]"); if (o) choose(+o.getAttribute("data-i")); });

  // ---- teclado ------------------------------------------------------------
  document.addEventListener("keydown", function (e) {
    if (document.querySelector(".modal:not([hidden])")) return;
    var inTerm = e.target.closest && e.target.closest(".term-pane");
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !inTerm) { e.preventDefault(); inp.focus(); inp.select(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (e.key === "/") { e.preventDefault(); inp.focus(); return; }
    var n = document.querySelector('[data-key="' + CSS.escape(e.key) + '"]');
    if (n) n.click();
    else if (e.key === " " && e.target.classList.contains("unit")) { e.preventDefault(); K.togglePick(e.target.getAttribute("data-id")); }
    else if (e.key === "Escape" && Object.keys(K.picked).length && location.hash !== "#ficha") unpick();
  });
})();

/* Kontrol — OpenStack: instancias, redes, routers, grupos de seguridad, IPs
   flotantes, volúmenes, pares de claves e imágenes del proyecto. */
(function () {
  "use strict";
  var N = window.Kontrol;
  if (!N) return;
  var api = N.api, esc = N.esc, toast = N.toast, svg = N.svg, ICON = N.ICON;
  function nf(id) { return document.getElementById(id); }

  var SECTIONS = {
    servers: ["Instancias", "Las máquinas de tu proyecto en la nube."],
    networks: ["Redes", "Redes y subredes del proyecto (y las compartidas)."],
    routers: ["Routers", "Puerta de enlace a la red externa e interfaces hacia tus subredes."],
    secgroups: ["Grupos de seguridad", "El cortafuegos de las instancias: qué tráfico entra y sale."],
    fips: ["IPs flotantes", "IPs públicas para llegar a tus instancias desde fuera."],
    volumes: ["Volúmenes", "Discos persistentes: crea, conecta, amplía o borra."],
    keypairs: ["Pares de claves", "Claves SSH públicas que se inyectan al crear una instancia."],
    images: ["Imágenes", "Sistemas disponibles para crear instancias y volúmenes."],
  };
  var cur = "servers";
  var status = null, statusAt = 0;
  var IC = {
    trash: ICON.trash, plus: ICON.plus, play: ICON.play, stop: ICON.stop, reboot: ICON.reboot,
    term: ICON.term, pause: ICON.pause,
    log: '<path d="M4 4h16v16H4zM8 9h8M8 13h8M8 17h5"/>',
    link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
    unlink: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1M3 3l18 18"/>',
    grow: ICON.grow,
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18"/>',
  };

  // ---- utilidades ---------------------------------------------------------
  function btn(label, act, opts) {
    opts = opts || {};
    return '<button class="tbtn ' + (opts.cls || "sm") + '" data-osact="' + act + '"' +
      (opts.id != null ? ' data-id="' + esc(opts.id) + '"' : "") +
      (opts.name != null ? ' data-name="' + esc(opts.name) + '"' : "") +
      (opts.disabled ? " disabled" : "") + ">" + (opts.icon ? svg(opts.icon) : "") + esc(label) + "</button>";
  }
  function ibtn(title, act, icon, id, name, danger) {
    return '<button class="iact' + (danger ? " danger" : "") + '" title="' + esc(title) + '" aria-label="' + esc(title) +
      '" data-osact="' + act + '" data-id="' + esc(id) + '"' + (name != null ? ' data-name="' + esc(name) + '"' : "") + ">" +
      svg(icon) + "</button>";
  }
  function table(head, rows, minw) {
    if (!rows.length) return "";
    return '<div class="tablewrap"><table style="min-width:' + (minw || 720) + 'px"><thead><tr>' +
      head.map(function (h) { return "<th" + (h === "" ? ' style="text-align:right"' : "") + ">" + h + "</th>"; }).join("") +
      "</tr></thead><tbody>" + rows.join("") + "</tbody></table></div>";
  }
  function empty(title, text) {
    return '<div class="empty"><b>' + esc(title) + "</b><span>" + esc(text) + "</span></div>";
  }
  function gib(bytes) { return bytes ? (Math.round(bytes / 1073741824 * 10) / 10) + " GiB" : "—"; }
  function tag(text, cls) { return '<span class="tag ' + (cls || "") + '">' + esc(text) + "</span>"; }
  function short(id) { return (id || "").slice(0, 8); }

  // Catálogo (se cachea un rato: cambia poco)
  var cache = {};
  function cached(key, path, ttl) {
    var c = cache[key];
    if (c && c.p) return c.p;                     // ya hay una petición en curso: se reutiliza
    if (c && Date.now() - c.t < (ttl || 60000)) return Promise.resolve(c.v);
    var p = api(path).then(function (v) { cache[key] = { t: Date.now(), v: v }; return v; },
      function (e) { delete cache[key]; throw e; });
    cache[key] = { t: 0, v: c && c.v, p: p };
    return p;
  }
  function drop() { for (var i = 0; i < arguments.length; i++) delete cache[arguments[i]]; }

  // ---- modal genérico ------------------------------------------------------
  // fields: [{id, label, type, value, options:[{value,label}], placeholder, help, min, rows, checked}]
  function modal(o) {
    var wrap = document.createElement("div");
    wrap.className = "modal";
    var body = (o.intro ? '<p class="muted" style="margin-top:0">' + o.intro + "</p>" : "") + (o.html || "");
    (o.fields || []).forEach(function (f) {
      var id = "osf-" + f.id, v = f.value == null ? "" : f.value;
      if (f.type === "checkbox") {
        body += '<label class="check"><input type="checkbox" id="' + id + '"' + (f.checked ? " checked" : "") + "> " + esc(f.label) + "</label>";
        return;
      }
      if (f.type === "checks") {
        body += '<div class="field"><label>' + esc(f.label) + '</label><div class="checklist" id="' + id + '">' +
          (f.options.length ? f.options.map(function (op) {
            return '<label class="check"><input type="checkbox" value="' + esc(op.value) + '"' + (op.checked ? " checked" : "") + "> " +
              esc(op.label) + "</label>";
          }).join("") : '<span class="muted">No hay ninguno.</span>') + "</div></div>";
        return;
      }
      body += '<div class="field' + (f.half ? " half" : "") + '"><label for="' + id + '">' + esc(f.label) + "</label>";
      if (f.type === "select") {
        body += '<select id="' + id + '">' + f.options.map(function (op) {
          return '<option value="' + esc(op.value) + '"' + (String(op.value) === String(v) ? " selected" : "") + ">" + esc(op.label) + "</option>";
        }).join("") + "</select>";
      } else if (f.type === "textarea") {
        body += '<textarea id="' + id + '" rows="' + (f.rows || 4) + '" placeholder="' + esc(f.placeholder || "") + '" spellcheck="false">' + esc(v) + "</textarea>";
      } else {
        body += '<input id="' + id + '" type="' + (f.type || "text") + '" value="' + esc(v) + '" placeholder="' + esc(f.placeholder || "") +
          '"' + (f.min != null ? ' min="' + f.min + '"' : "") + ' autocomplete="off">';
      }
      if (f.help) body += '<span class="help">' + f.help + "</span>";
      body += "</div>";
    });
    wrap.innerHTML = '<div class="sheet' + (o.wide ? " wide" : "") + '" role="dialog" aria-modal="true" aria-label="' + esc(o.title) + '">' +
      '<div class="sheet-h"><h3>' + esc(o.title) + '</h3><button class="iact x" data-x aria-label="Cerrar">' +
      svg('<path d="M6 6l12 12M18 6L6 18"/>') + "</button></div>" +
      '<div class="sheet-b">' + body + '<p class="errline" data-err hidden></p></div>' +
      (o.onSave ? '<div class="sheet-f"><button class="tbtn" data-x>Cancelar</button><button class="tbtn ' +
        (o.danger ? "danger-solid" : "primary") + '" data-ok>' + esc(o.ok || "Guardar") + "</button></div>" : "") + "</div>";
    document.body.appendChild(wrap);
    function close() { wrap.remove(); document.removeEventListener("keydown", onKey); }
    function onKey(e) { if (e.key === "Escape") close(); }
    document.addEventListener("keydown", onKey);
    wrap.addEventListener("click", function (e) {
      if (e.target === wrap || e.target.closest("[data-x]")) close();
    });
    function values() {
      var out = {};
      (o.fields || []).forEach(function (f) {
        var el = nf("osf-" + f.id);
        if (!el) return;
        if (f.type === "checkbox") out[f.id] = el.checked;
        else if (f.type === "checks") out[f.id] = Array.prototype.map.call(el.querySelectorAll("input:checked"), function (i) { return i.value; });
        else out[f.id] = el.value.trim();
      });
      return out;
    }
    var okb = wrap.querySelector("[data-ok]");
    if (okb) okb.addEventListener("click", async function () {
      var err = wrap.querySelector("[data-err]");
      err.hidden = true;
      okb.disabled = true;
      var prev = okb.textContent;
      okb.textContent = "Un momento…";
      try {
        await o.onSave(values(), wrap);
        close();
      } catch (e) {
        err.textContent = e.message; err.hidden = false;
        okb.disabled = false; okb.textContent = prev;
      }
    });
    if (o.onOpen) o.onOpen(wrap);
    var first = wrap.querySelector("input:not([type=checkbox]), select, textarea");
    if (first) first.focus();
    return wrap;
  }

  // Borrado: basta con escribir sí o no
  function confirmDelete(what, name, text, run) {
    modal({
      title: "Borrar " + what, ok: "Borrar", danger: true,
      intro: text + " ¿Seguro que quieres borrar <b>" + esc(name) + "</b>? Escribe <b>sí</b> o <b>no</b>.",
      fields: [{ id: "confirm", label: "¿Borrar?", placeholder: "sí / no" }],
      onSave: async function (v) {
        var ans = (v.confirm || "").trim().toLowerCase();
        if (ans === "no") return;
        if (ans !== "sí" && ans !== "si") throw new Error("Escribe sí o no.");
        await run();
      },
    });
  }

  function post(path, body) {
    return api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  }
  function del(path) { return api(path, { method: "DELETE" }); }
  async function act(promise, okMsg, after) {
    try {
      await promise;
      if (okMsg) toast(okMsg, "ok");
    } catch (e) {
      toast("Error: " + e.message, "err");
    }
    if (after) after();
  }

  // ---- estado de la conexión ------------------------------------------------
  async function loadStatus(force) {
    if (!force && status && status.connected && Date.now() - statusAt < 30000) return status;
    try { status = await api("/api/openstack/status" + (force ? "?force=true" : "")); } catch (e) { status = { connected: false, error: e.message }; }
    statusAt = Date.now();
    var dot = nf("osdot");
    dot.className = "osdot " + (status.connected ? "on" : "off");
    dot.title = status.connected ? "Conectado a " + (status.project || "OpenStack") : (status.error || "Sin conexión");
    return status;
  }

  function quotaTile(lbl, pair, unit, conv) {
    if (!pair || pair[1] == null) return "";
    var used = pair[0] || 0, lim = pair[1];
    var u = conv ? conv(used) : used, l = conv ? conv(lim) : lim;
    var pct = lim > 0 ? used * 100 / lim : 0;
    var col = pct >= 90 ? "var(--crit)" : pct >= 70 ? "var(--warn)" : "var(--cool)";
    return '<div class="tile"><div class="lbl">' + lbl + '</div><div class="big num">' + u + "<small>/ " +
      (lim < 0 ? "∞" : l) + (unit ? " " + unit : "") + '</small></div><div class="ring" style="--p:' +
      Math.min(pct, 100) + ";--c:" + col + '"><b>' + Math.round(pct) + "</b></div></div>";
  }
  async function renderQuota() {
    var el = nf("osquota");
    try {
      var q = await cached("overview", "/api/openstack/overview", 20000);
      var gb = function (m) { return Math.round(m / 1024 * 10) / 10; };
      el.innerHTML = quotaTile("Instancias", q.instances) + quotaTile("vCPU", q.cores) +
        quotaTile("RAM", q.ram_mib, "GiB", gb) + quotaTile("IPs flotantes", q.floating_ips) +
        quotaTile("Volúmenes", q.volumes) + quotaTile("Almacenamiento", q.volume_gib, "GiB");
    } catch (e) { el.innerHTML = ""; }
  }

  // ---- render principal -----------------------------------------------------
  async function render() {
    document.querySelectorAll(".nav.os").forEach(function (n) {
      n.setAttribute("aria-current", n.getAttribute("data-os") === cur ? "true" : "false");
    });
    nf("viewtitle").textContent = "OpenStack · " + SECTIONS[cur][0];
    nf("ostitle").textContent = SECTIONS[cur][0];
    nf("ostools").innerHTML = "";
    var body = nf("osbody");
    body.innerHTML = '<p class="muted">Cargando…</p>';
    var st = await loadStatus();
    var banner = nf("osbanner");
    nf("ossub").textContent = st.connected
      ? SECTIONS[cur][1] + " · Proyecto «" + (st.project || "") + "» en " + (st.region || "") + "."
      : SECTIONS[cur][1];
    if (!st.connected) {
      banner.hidden = false;
      banner.className = "banner err";
      banner.innerHTML = svg('<path d="M12 9v4M12 17h.01M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z"/>') +
        "<span><b>OpenStack:</b> " + esc(st.error || "sin conexión") + "</span>" +
        '<button class="tbtn sm" data-osact="retry">Reintentar</button>';
      nf("osquota").innerHTML = "";
      body.innerHTML = empty("Sin conexión con la nube", st.configured === false
        ? "Instala openstacksdk y pon tu nube en ~/.config/openstack/clouds.yaml."
        : "Cuando haya conexión (instituto o VPN) aparecerán aquí tus recursos.");
      return;
    }
    banner.hidden = true;
    renderQuota();
    try {
      await RENDER[cur](body);
    } catch (e) {
      body.innerHTML = '<p class="errline">No se pudo cargar: ' + esc(e.message) + "</p>";
    }
  }
  function refresh() { drop("overview"); render(); }

  // ---- instancias ------------------------------------------------------------
  var RENDER = {};
  RENDER.servers = async function (body) {
    nf("ostools").innerHTML = btn("Nueva instancia", "server-new", { cls: "primary", icon: IC.plus }) +
      btn("Actualizar", "refresh-all", { cls: "", icon: IC.reboot });
    await N.reload();
    var list = N.machines().filter(function (m) { return m.type === "openstack"; });
    nf("osnavcount").textContent = list.length || "";
    if (!list.length) {
      body.innerHTML = empty("No hay instancias", "Crea la primera con «Nueva instancia».");
      return;
    }
    body.innerHTML = table(["Nombre", "Estado", "Sabor", "vCPU", "RAM", "IP", "Proyecto", ""], list.map(function (m) {
      var s = N.st(m.state), on = m.state === "run";
      return '<tr data-mid="' + esc(m.id) + '"><td><div class="mbig"><span class="sdot ' + s[2] + '"></span>' + esc(m.name) + "</div></td>" +
        '<td><span class="pill ' + s[0] + '"><span class="dot"></span>' + s[1] + "</span></td>" +
        '<td class="mono">' + esc(m.ref || "—") + '</td><td class="num">' + esc(m.vcpus) + '</td><td class="num">' + esc(m.memory) +
        '</td><td class="mono">' + esc(m.ip) + "</td><td>" + (m.module ? '<span class="modcell">' + esc(m.module) + "</span>" : '<span class="muted">—</span>') + "</td>" +
        '<td><div class="rowacts">' +
        (on ? ibtn("Apagar", "srv-stop", IC.stop, m.id) + ibtn("Reiniciar", "srv-reboot", IC.reboot, m.id)
          : ibtn("Encender", "srv-start", IC.play, m.id)) +
        ibtn("IP flotante", "srv-fip", IC.globe, m.id) +
        ibtn("Consola web", "srv-console", IC.term, m.id) + ibtn("Registro de arranque", "srv-log", IC.log, m.id) +
        ibtn("Borrar", "srv-del", IC.trash, m.id, m.name, true) + "</div></td></tr>";
    }), 900);
  };

  function catalog() {
    return Promise.all([
      cached("images", "/api/openstack/images"), cached("flavors", "/api/openstack/flavors"),
      cached("networks", "/api/openstack/networks", 20000), cached("keypairs", "/api/openstack/keypairs", 20000),
      cached("secgroups", "/api/openstack/security-groups", 20000),
    ]);
  }
  async function serverForm(preImage, fromNew) {
    var r = await catalog();
    var images = r[0].filter(function (i) { return i.status === "active"; }), flavors = r[1];
    var nets = r[2].filter(function (n) { return !n.external; }), kps = r[3], sgs = r[4];
    modal({
      title: "Nueva instancia", ok: "Crear", wide: true,
      fields: [
        { id: "name", label: "Nombre", placeholder: "p. ej. web-01" },
        { id: "image", label: "Imagen", type: "select", value: preImage || "",
          options: images.map(function (i) { return { value: i.id, label: i.name }; }) },
        { id: "flavor", label: "Sabor", type: "select", options: flavors.map(function (f) {
          return { value: f.id, label: f.name + " · " + f.vcpus + " vCPU · " + (Math.round(f.ram / 1024 * 10) / 10) + " GiB RAM · " + f.disk + " GiB" };
        }) },
        { id: "boot_volume", label: "Arrancar desde un volumen nuevo", type: "checkbox", checked: false },
        { id: "volume_size", label: "Tamaño del volumen (GiB)", type: "number", value: 10, min: 1, half: true },
        { id: "delete_volume", label: "Borrar el volumen al borrar la instancia", type: "checkbox", checked: true },
        { id: "networks", label: "Redes", type: "checks", options: nets.map(function (n, i) {
          return { value: n.id, label: n.name + (n.subnets.length ? " · " + n.subnets.map(function (s) { return s.cidr; }).join(", ") : ""), checked: i === 0 };
        }) },
        { id: "key_name", label: "Par de claves", type: "select", value: kps.length ? kps[0].name : "",
          options: [{ value: "", label: "— ninguno —" }].concat(kps.map(function (k) { return { value: k.name, label: k.name }; })) },
        { id: "security_groups", label: "Grupos de seguridad", type: "checks", options: sgs.map(function (g) {
          return { value: g.name, label: g.name, checked: g.name === "default" };
        }) },
        { id: "count", label: "Cuántas", type: "number", value: 1, min: 1, half: true,
          help: "Si son varias se llaman nombre-1, nombre-2…" },
        { id: "user_data", label: "Cloud-init (opcional)", type: "textarea", rows: 5, placeholder: "#cloud-config\npackages:\n  - nginx" },
      ],
      onOpen: function (w) {
        var cb = w.querySelector("#osf-boot_volume");
        function sync() {
          w.querySelector("#osf-volume_size").closest(".field").hidden = !cb.checked;
          w.querySelector("#osf-delete_volume").closest(".check").hidden = !cb.checked;
        }
        cb.addEventListener("change", sync); sync();
      },
      onSave: async function (v) {
        if (!v.name) throw new Error("Pon un nombre.");
        if (!v.networks.length) throw new Error("Elige al menos una red.");
        await post("/api/openstack/servers", {
          name: v.name, image: v.image, flavor: v.flavor, networks: v.networks, key_name: v.key_name || null,
          security_groups: v.security_groups, user_data: v.user_data || null, count: parseInt(v.count, 10) || 1,
          volume_size: v.boot_volume ? parseInt(v.volume_size, 10) || 10 : null, delete_volume: v.delete_volume,
        });
        toast("Instancia en creación: " + v.name, "ok");
        if (fromNew) {   // abierto desde «Nueva máquina»: se refresca la lista de Máquinas
          drop("overview"); N.reload();
          setTimeout(function () { N.reload(); }, 6000);
          return;
        }
        cur = "servers"; refresh();
        setTimeout(function () { if (cur === "servers") render(); }, 6000);
      },
    });
  }

  function osName(id) { return (id || "").replace(/^openstack:/, ""); }
  async function openConsole(id) {
    try {
      var r = await api("/api/openstack/servers/" + encodeURIComponent(osName(id)) + "/console");
      // Si el navegador bloquea la ventana emergente, se ofrece el enlace para pulsarlo.
      var w = window.open(r.url, "_blank");
      if (w) { try { w.opener = null; } catch (e2) { /* nada */ } return; }
      if (/KontrolApp/.test(navigator.userAgent)) return;   // la app de escritorio ya la abrió en el navegador
      modal({ title: "Consola web de " + osName(id),
        html: '<p class="muted" style="margin-top:0">Pulsa para abrir la consola (noVNC):</p><p><a class="tbtn primary" href="' + esc(r.url) +
          '" target="_blank" rel="noopener">Abrir consola</a></p><p class="mono muted" style="word-break:break-all;font-size:12px">' + esc(r.url) + "</p>" });
    } catch (e) {
      toast("Error: " + e.message, "err");
    }
  }
  async function showLog(id) {
    var name = osName(id);
    var m = modal({ title: "Registro de arranque · " + name, wide: true, html: '<pre class="oslog">Cargando…</pre>' });
    try {
      var r = await api("/api/openstack/servers/" + encodeURIComponent(name) + "/log?lines=400");
      var pre = m.querySelector(".oslog");
      pre.textContent = r.log || "(vacío)";
      pre.scrollTop = pre.scrollHeight;
    } catch (e) { m.querySelector(".oslog").textContent = "Error: " + e.message; }
  }

  // ---- redes ----------------------------------------------------------------
  RENDER.networks = async function (body) {
    nf("ostools").innerHTML = btn("Nueva red", "net-new", { cls: "primary", icon: IC.plus });
    drop("networks");
    var nets = await cached("networks", "/api/openstack/networks", 20000);
    if (!nets.length) { body.innerHTML = empty("No hay redes", "Crea una red con su subred."); return; }
    body.innerHTML = '<div class="netgrid">' + nets.map(function (n) {
      var tags = (n.external ? tag("Externa", "t-ext") : "") + (n.shared ? tag("Compartida", "t-shared") : "") + (n.mine ? tag("Tuya", "t-mine") : "");
      return '<div class="card netcard"><div class="nc-h"><span class="nc-name">' + esc(n.name) + "</span>" + tags +
        '<div class="nc-acts">' + (n.mine ? ibtn("Borrar red", "net-del", IC.trash, n.id, n.name, true) : "") + "</div></div>" +
        '<div class="nc-b">' + (n.subnets.length ? n.subnets.map(function (s) {
          return '<dl class="nc-grid"><div><dt>Subred</dt><dd>' + esc(s.name || short(s.id)) + '</dd></div><div><dt>CIDR</dt><dd class="mono">' +
            esc(s.cidr) + '</dd></div><div><dt>Puerta de enlace</dt><dd class="mono">' + esc(s.gateway || "ninguna") +
            "</dd></div><div><dt>DHCP · DNS</dt><dd>" + (s.dhcp ? "sí" : "no") + (s.dns.length ? ' · <span class="mono">' + esc(s.dns.join(", ")) + "</span>" : "") +
            "</dd></div></dl>";
        }).join('<div class="nc-sep"></div>') : '<span class="nc-empty">Sin subredes.</span>') + "</div></div>";
    }).join("") + "</div>";
  };
  function networkForm() {
    modal({
      title: "Nueva red", ok: "Crear",
      fields: [
        { id: "name", label: "Nombre", placeholder: "red-interna" },
        { id: "cidr", label: "Subred (CIDR)", placeholder: "10.0.10.0/24", help: "Déjala vacía para crear la red sin subred." },
        { id: "gateway", label: "Puerta de enlace (opcional)", placeholder: "10.0.10.1" },
        { id: "no_gateway", label: "Sin puerta de enlace", type: "checkbox" },
        { id: "dhcp", label: "DHCP activado", type: "checkbox", checked: true },
        { id: "dns", label: "Servidores DNS (opcional)", placeholder: "1.1.1.1, 8.8.8.8" },
      ],
      onSave: async function (v) {
        if (!v.name) throw new Error("Pon un nombre.");
        await post("/api/openstack/networks", { name: v.name, cidr: v.cidr || null, gateway: v.gateway || null,
          no_gateway: v.no_gateway, dhcp: v.dhcp, dns: v.dns ? v.dns.split(/[\s,]+/).filter(Boolean) : [] });
        toast("Red creada: " + v.name, "ok"); drop("networks"); refresh();
      },
    });
  }

  // ---- routers ----------------------------------------------------------------
  RENDER.routers = async function (body) {
    nf("ostools").innerHTML = btn("Nuevo router", "router-new", { cls: "primary", icon: IC.plus });
    var r = await Promise.all([api("/api/openstack/routers"), cached("external", "/api/openstack/external-networks"),
      cached("networks", "/api/openstack/networks", 20000)]);
    var routers = r[0], ext = r[1];
    var subnets = [];
    r[2].forEach(function (n) { if (!n.external) n.subnets.forEach(function (s) { subnets.push({ id: s.id, label: n.name + " · " + s.cidr }); }); });
    if (!routers.length) { body.innerHTML = empty("No hay routers", "Crea uno para dar salida a tus redes."); return; }
    body.innerHTML = '<div class="netgrid">' + routers.map(function (rt) {
      var used = rt.interfaces.map(function (i) { return i.subnet_id; });
      var free = subnets.filter(function (s) { return used.indexOf(s.id) < 0; });
      return '<div class="card netcard"><div class="nc-h"><span class="nc-name">' + esc(rt.name) + "</span>" + tag(rt.status, rt.status === "ACTIVE" ? "t-mine" : "") +
        '<div class="nc-acts">' + ibtn("Borrar router", "router-del", IC.trash, rt.id, rt.name, true) + "</div></div>" +
        '<div class="nc-b"><div class="field" style="margin:0"><label>Puerta de enlace externa</label>' +
        '<select data-osgw="' + esc(rt.id) + '"><option value="">— ninguna —</option>' + ext.map(function (e) {
          return '<option value="' + esc(e.id) + '"' + (e.name === rt.gateway || e.id === rt.gateway ? " selected" : "") + ">" + esc(e.name) + "</option>";
        }).join("") + "</select>" + (rt.gateway_ips.length ? '<span class="help mono">' + esc(rt.gateway_ips.join(", ")) + "</span>" : "") + "</div>" +
        '<div class="nc-m"><span class="nc-mlbl">Interfaces</span>' + (rt.interfaces.length ? rt.interfaces.map(function (i) {
          return '<div class="listrow"><span><span class="nm">' + esc(i.ip) + '</span> <span class="meta">· ' + esc(i.network) + " · " + esc(i.cidr) +
            '</span></span><span class="right">' + ibtn("Quitar interfaz", "router-ifdel", IC.unlink, rt.id, i.subnet_id, true) + "</span></div>";
        }).join("") : '<span class="nc-empty">Ninguna.</span>') +
        (free.length ? '<div class="inline-add"><select data-osif="' + esc(rt.id) + '">' + free.map(function (s) {
          return '<option value="' + esc(s.id) + '">' + esc(s.label) + "</option>";
        }).join("") + "</select>" + btn("Conectar", "router-ifadd", { id: rt.id, icon: IC.link }) + "</div>" : "") +
        "</div></div></div>";
    }).join("") + "</div>";
  };
  async function routerForm() {
    var ext = await cached("external", "/api/openstack/external-networks");
    modal({
      title: "Nuevo router", ok: "Crear",
      fields: [
        { id: "name", label: "Nombre", placeholder: "router-1" },
        { id: "ext", label: "Red externa (puerta de enlace)", type: "select", value: ext.length ? ext[0].id : "",
          options: [{ value: "", label: "— ninguna —" }].concat(ext.map(function (e) { return { value: e.id, label: e.name }; })) },
      ],
      onSave: async function (v) {
        if (!v.name) throw new Error("Pon un nombre.");
        await post("/api/openstack/routers", { name: v.name, external_network: v.ext || null });
        toast("Router creado: " + v.name, "ok"); refresh();
      },
    });
  }

  // ---- grupos de seguridad ------------------------------------------------------
  var PRESETS = [
    ["custom", "Personalizada", null, "", ""], ["ssh", "SSH (22)", "tcp", 22, 22], ["http", "HTTP (80)", "tcp", 80, 80],
    ["https", "HTTPS (443)", "tcp", 443, 443], ["dns", "DNS (53/udp)", "udp", 53, 53], ["icmp", "Ping (ICMP)", "icmp", "", ""],
    ["mysql", "MySQL / MariaDB (3306)", "tcp", 3306, 3306], ["pg", "PostgreSQL (5432)", "tcp", 5432, 5432],
    ["alltcp", "Todo TCP", "tcp", 1, 65535], ["any", "Todo el tráfico", "any", "", ""],
  ];
  RENDER.secgroups = async function (body) {
    nf("ostools").innerHTML = btn("Nuevo grupo", "sg-new", { cls: "primary", icon: IC.plus });
    drop("secgroups");
    var groups = await cached("secgroups", "/api/openstack/security-groups", 20000);
    if (!groups.length) { body.innerHTML = empty("No hay grupos", "Crea uno."); return; }
    body.innerHTML = '<div class="stack">' + groups.map(function (g) {
      var rows = g.rules.map(function (r) {
        var ports = r.port_min == null ? "todos" : (r.port_min === r.port_max ? r.port_min : r.port_min + "–" + r.port_max);
        return "<tr><td>" + (r.direction === "ingress" ? tag("Entrada", "t-in") : tag("Salida", "t-out")) + "</td><td>" + esc(r.ethertype) +
          '</td><td class="mono">' + esc(r.protocol || "cualquiera") + '</td><td class="mono">' + esc(ports) + '</td><td class="mono">' +
          esc(r.remote_ip || (r.remote_group ? "grupo " + r.remote_group : "cualquiera")) + '</td><td><div class="rowacts">' +
          ibtn("Borrar regla", "rule-del", IC.trash, r.id, null, true) + "</div></td></tr>";
      });
      return '<div class="card"><div class="panel-h"><div><h3>' + esc(g.name) + "</h3>" + (g.description ? '<span class="sub">' + esc(g.description) + "</span>" : "") +
        '</div><div class="rowacts">' + btn("Añadir regla", "rule-new", { id: g.id, name: g.name, icon: IC.plus }) +
        (g.name !== "default" ? ibtn("Borrar grupo", "sg-del", IC.trash, g.id, g.name, true) : "") + "</div></div>" +
        (rows.length ? '<table class="flat"><thead><tr><th>Dirección</th><th>Tipo</th><th>Protocolo</th><th>Puertos</th><th>Remoto</th><th></th></tr></thead><tbody>' +
          rows.join("") + "</tbody></table>" : '<div class="panel-b"><span class="nc-empty">Sin reglas: no deja pasar nada.</span></div>') + "</div>";
    }).join("") + "</div>";
  };
  function ruleForm(sgId, sgName) {
    modal({
      title: "Nueva regla · " + sgName, ok: "Añadir",
      fields: [
        { id: "preset", label: "Regla", type: "select", value: "ssh", options: PRESETS.map(function (p) { return { value: p[0], label: p[1] }; }) },
        { id: "direction", label: "Dirección", type: "select", value: "ingress", options: [{ value: "ingress", label: "Entrada" }, { value: "egress", label: "Salida" }] },
        { id: "protocol", label: "Protocolo", type: "select", value: "tcp", options: ["tcp", "udp", "icmp", "any"].map(function (p) { return { value: p, label: p === "any" ? "cualquiera" : p }; }) },
        { id: "port_min", label: "Puerto desde", type: "number", value: 22, half: true },
        { id: "port_max", label: "Puerto hasta", type: "number", value: 22, half: true },
        { id: "remote_ip", label: "Origen / destino (CIDR)", value: "0.0.0.0/0" },
        { id: "ethertype", label: "Tipo de IP", type: "select", value: "IPv4", options: [{ value: "IPv4", label: "IPv4" }, { value: "IPv6", label: "IPv6" }] },
      ],
      onOpen: function (w) {
        var pr = w.querySelector("#osf-preset"), proto = w.querySelector("#osf-protocol");
        function syncPorts() {
          var tcpudp = proto.value === "tcp" || proto.value === "udp";
          w.querySelector("#osf-port_min").closest(".field").hidden = !tcpudp;
          w.querySelector("#osf-port_max").closest(".field").hidden = !tcpudp;
        }
        pr.addEventListener("change", function () {
          var p = PRESETS.filter(function (x) { return x[0] === pr.value; })[0];
          if (p && p[2]) {
            proto.value = p[2];
            w.querySelector("#osf-port_min").value = p[3];
            w.querySelector("#osf-port_max").value = p[4];
          }
          syncPorts();
        });
        proto.addEventListener("change", syncPorts);
        syncPorts();
      },
      onSave: async function (v) {
        var tcpudp = v.protocol === "tcp" || v.protocol === "udp";
        await post("/api/openstack/security-groups/" + encodeURIComponent(sgId) + "/rules", {
          direction: v.direction, ethertype: v.ethertype, protocol: v.protocol,
          port_min: tcpudp && v.port_min ? parseInt(v.port_min, 10) : null,
          port_max: tcpudp && v.port_max ? parseInt(v.port_max, 10) : null, remote_ip: v.remote_ip || null,
        });
        toast("Regla añadida a " + sgName, "ok"); refresh();
      },
    });
  }

  // ---- IPs flotantes ---------------------------------------------------------------
  RENDER.fips = async function (body) {
    nf("ostools").innerHTML = btn("Asignar IP al proyecto", "fip-new", { cls: "primary", icon: IC.plus });
    var ips = await api("/api/openstack/floating-ips");
    if (!ips.length) { body.innerHTML = empty("No tienes IPs flotantes", "Asigna una al proyecto y luego asóciala a una instancia."); return; }
    body.innerHTML = table(["IP flotante", "Instancia", "IP fija", "Red", "Estado", ""], ips.map(function (ip) {
      return '<tr><td class="mono"><b>' + esc(ip.ip) + "</b></td><td>" + (ip.server ? esc(ip.server) : '<span class="muted">sin asociar</span>') +
        '</td><td class="mono">' + esc(ip.fixed_ip || "—") + "</td><td>" + esc(ip.pool || "—") + "</td><td>" + tag(ip.status, ip.status === "ACTIVE" ? "t-mine" : "") +
        '</td><td><div class="rowacts">' + (ip.server ? btn("Desasociar", "fip-dis", { id: ip.id, icon: IC.unlink })
          : btn("Asociar", "fip-assoc", { id: ip.id, name: ip.ip, icon: IC.link })) +
        ibtn("Liberar", "fip-del", IC.trash, ip.id, ip.ip, true) + "</div></td></tr>";
    }));
  };
  // IP flotante desde la propia instancia: asociar una libre, pedir una nueva o desasociar la que tenga
  async function serverFip(mid) {
    var name = osName(mid);
    var r = await Promise.all([api("/api/openstack/floating-ips"),
      cached("external", "/api/openstack/external-networks").catch(function () { return []; })]);
    var ips = r[0], mine = ips.filter(function (ip) { return ip.server === name; });
    function path(id, what) { return "/api/openstack/floating-ips/" + encodeURIComponent(id) + "/" + what; }
    function done() {
      setTimeout(function () {                          // Nova tarda un poco en ver el cambio
        var ficha = document.querySelector('.view[data-view="ficha"]');
        if (ficha && !ficha.hidden) {
          if (ficha.querySelector('.lifecycle[data-id="' + CSS.escape(mid) + '"]')) N.openFicha(mid);
        } else if (cur === "servers") refresh();
      }, 1500);
    }
    if (mine.length) {
      modal({
        title: "IP flotante de " + name, ok: "Desasociar", danger: true,
        intro: "Al desasociarla dejarás de llegar a la instancia por esa IP, pero sigue reservada en tu proyecto.",
        fields: [{ id: "ip", label: "IP asociada", type: "select", options: mine.map(function (ip) {
          return { value: ip.id, label: ip.ip + (ip.fixed_ip ? " → " + ip.fixed_ip : "") };
        }) }],
        onSave: async function (v) { await post(path(v.ip, "disassociate")); toast("IP desasociada de " + name, "ok"); done(); },
      });
      return;
    }
    var opts = ips.filter(function (ip) { return !ip.server && !ip.fixed_ip; }).map(function (ip) {
      return { value: ip.id, label: ip.ip + " (libre)" };
    }).concat(r[1].map(function (e) { return { value: "new:" + e.id, label: "Pedir una IP nueva de " + e.name }; }));
    if (!opts.length) { toast("No hay IPs flotantes libres ni redes externas de donde pedirlas.", "err"); return; }
    var got = {};                                       // IP ya pedida: si falla la asociación, al reintentar no se pide otra
    modal({
      title: "Asociar IP flotante a " + name, ok: "Asociar",
      fields: [{ id: "ip", label: "IP flotante", type: "select", options: opts }],
      onSave: async function (v) {
        var ip = ips.filter(function (x) { return x.id === v.ip; })[0] || got[v.ip];
        if (!ip) {
          var addr = (await post("/api/openstack/floating-ips", { network_id: v.ip.slice(4) })).ip;
          ip = (await api("/api/openstack/floating-ips")).filter(function (x) { return x.ip === addr; })[0];
          if (!ip) throw new Error("Se ha reservado " + addr + ", pero no aparece en la lista. Mírala en «IPs flotantes».");
          got[v.ip] = ip;
        }
        try { await post(path(ip.id, "associate"), { server: name }); }
        catch (e) { throw new Error(ip.ip + " está reservada, pero no se ha podido asociar: " + e.message); }
        toast(ip.ip + " → " + name, "ok"); done();
      },
    });
  }
  function pickServer(title, run) {
    var list = N.machines().filter(function (m) { return m.type === "openstack"; });
    modal({
      title: title, ok: "Aceptar",
      fields: [{ id: "server", label: "Instancia", type: "select", options: list.map(function (m) { return { value: m.name, label: m.name + (m.ip !== "—" ? " · " + m.ip : "") }; }) }],
      onSave: async function (v) {
        if (!v.server) throw new Error("No hay instancias.");
        await run(v.server);
      },
    });
  }

  // ---- volúmenes -----------------------------------------------------------------
  RENDER.volumes = async function (body) {
    nf("ostools").innerHTML = btn("Nuevo volumen", "vol-new", { cls: "primary", icon: IC.plus });
    var vols = await api("/api/openstack/volumes");
    if (!vols.length) { body.innerHTML = empty("No hay volúmenes", "Crea uno vacío o a partir de una imagen."); return; }
    body.innerHTML = table(["Nombre", "Tamaño", "Estado", "Arranque", "Conectado a", ""], vols.map(function (v) {
      var att = v.attached.map(function (a) { return esc(a.server) + ' <span class="muted mono">' + esc(a.device || "") + "</span>"; }).join("<br>");
      return '<tr><td><b>' + esc(v.name) + '</b></td><td class="num">' + esc(v.size) + " GiB</td><td>" +
        tag(v.status, v.status === "available" ? "t-mine" : v.status === "in-use" ? "t-in" : "") + "</td><td>" + (v.bootable ? "sí" : "no") +
        "</td><td>" + (att || '<span class="muted">—</span>') + '</td><td><div class="rowacts">' +
        (v.attached.length ? btn("Desconectar", "vol-detach", { id: v.id, icon: IC.unlink })
          : btn("Conectar", "vol-attach", { id: v.id, icon: IC.link, disabled: v.status !== "available" })) +
        ibtn("Ampliar", "vol-extend", IC.grow, v.id, String(v.size)) +
        ibtn("Borrar", "vol-del", IC.trash, v.id, v.name, true) + "</div></td></tr>";
    }));
  };
  async function volumeForm() {
    var images = await cached("images", "/api/openstack/images");
    modal({
      title: "Nuevo volumen", ok: "Crear",
      fields: [
        { id: "name", label: "Nombre", placeholder: "datos-01" },
        { id: "size", label: "Tamaño (GiB)", type: "number", value: 10, min: 1 },
        { id: "image", label: "A partir de una imagen (opcional)", type: "select", value: "",
          options: [{ value: "", label: "— vacío —" }].concat(images.filter(function (i) { return i.status === "active"; })
            .map(function (i) { return { value: i.id, label: i.name }; })),
          help: "Si eliges una imagen, el volumen sirve para arrancar una instancia." },
      ],
      onSave: async function (v) {
        if (!v.name) throw new Error("Pon un nombre.");
        await post("/api/openstack/volumes", { name: v.name, size: parseInt(v.size, 10) || 1, image: v.image || null });
        toast("Volumen en creación: " + v.name, "ok"); refresh();
      },
    });
  }

  // ---- pares de claves -------------------------------------------------------------
  RENDER.keypairs = async function (body) {
    nf("ostools").innerHTML = btn("Importar clave pública", "kp-new", { cls: "primary", icon: IC.plus });
    drop("keypairs");
    var kps = await cached("keypairs", "/api/openstack/keypairs", 20000);
    if (!kps.length) { body.innerHTML = empty("No hay pares de claves", "Importa tu clave pública para entrar por SSH a las instancias."); return; }
    body.innerHTML = table(["Nombre", "Huella", "Tipo", ""], kps.map(function (k) {
      return "<tr><td><b>" + esc(k.name) + '</b></td><td class="mono">' + esc(k.fingerprint) + "</td><td>" + esc(k.type) +
        '</td><td><div class="rowacts">' + ibtn("Borrar", "kp-del", IC.trash, k.name, k.name, true) + "</div></td></tr>";
    }), 640);
  };
  async function keypairForm() {
    var key = "";
    try { key = (await api("/api/ssh-key")).key || ""; } catch (e) {}
    modal({
      title: "Importar clave pública", ok: "Importar",
      fields: [
        { id: "name", label: "Nombre", placeholder: "mi-portatil" },
        { id: "public_key", label: "Clave pública", type: "textarea", rows: 4, value: key, placeholder: "ssh-ed25519 AAAA… usuario@equipo",
          help: key ? "Puesta la de este equipo (~/.ssh)." : "" },
      ],
      onSave: async function (v) {
        if (!v.name || !v.public_key) throw new Error("Rellena el nombre y la clave.");
        await post("/api/openstack/keypairs", v);
        toast("Clave importada: " + v.name, "ok"); drop("keypairs"); refresh();
      },
    });
  }

  // ---- imágenes ---------------------------------------------------------------------
  RENDER.images = async function (body) {
    var images = await cached("images", "/api/openstack/images");
    if (!images.length) { body.innerHTML = empty("No hay imágenes", "El proyecto no ve ninguna imagen."); return; }
    body.innerHTML = table(["Nombre", "Estado", "Tamaño", "Disco mínimo", "Visibilidad", ""], images.map(function (i) {
      return "<tr><td><b>" + esc(i.name) + "</b></td><td>" + tag(i.status, i.status === "active" ? "t-mine" : "") + '</td><td class="num">' + gib(i.size) +
        '</td><td class="num">' + (i.min_disk ? i.min_disk + " GiB" : "—") + "</td><td>" + esc(i.visibility || "—") +
        '</td><td><div class="rowacts">' + (i.status === "active" ? btn("Crear instancia", "img-server", { id: i.id, icon: IC.plus }) : "") +
        "</div></td></tr>";
    }));
  };

  // ---- acciones -----------------------------------------------------------------------
  function machineAction(id, op) {
    return post("/api/machines/" + encodeURIComponent(id) + "/action", { op: op });
  }
  var ACT = {
    retry: function () { loadStatus(true).then(render); },
    "refresh-all": function () { refresh(); },
    "server-new": function () { serverForm().catch(function (e) { toast("Error: " + e.message, "err"); }); },
    "img-server": function (id) { serverForm(id).catch(function (e) { toast("Error: " + e.message, "err"); }); },
    "srv-start": function (id) { act(machineAction(id, "start"), "Encendiendo " + osName(id), later); },
    "srv-stop": function (id) { act(machineAction(id, "stop"), "Apagando " + osName(id), later); },
    "srv-reboot": function (id) { act(machineAction(id, "reboot"), "Reiniciando " + osName(id), later); },
    "srv-console": function (id) { openConsole(id); },
    "srv-fip": function (id) { serverFip(id).catch(function (e) { toast("Error: " + e.message, "err"); }); },
    "srv-log": function (id) { showLog(id); },
    "srv-del": function (id, name) {
      confirmDelete("instancia", name, "Se borra la instancia de OpenStack (y su volumen de arranque si se creó para borrarse con ella).",
        async function () { await del("/api/openstack/servers/" + encodeURIComponent(name)); toast("Instancia borrada: " + name, "ok"); later(); });
    },
    "net-new": networkForm,
    "net-del": function (id, name) {
      confirmDelete("red", name, "Se borra la red con sus subredes. Fallará si aún hay instancias o routers conectados.",
        async function () { await del("/api/openstack/networks/" + encodeURIComponent(id)); toast("Red borrada", "ok"); drop("networks"); refresh(); });
    },
    "router-new": function () { routerForm().catch(function (e) { toast("Error: " + e.message, "err"); }); },
    "router-del": function (id, name) {
      confirmDelete("router", name, "Se quitan sus interfaces y se borra el router.",
        async function () { await del("/api/openstack/routers/" + encodeURIComponent(id)); toast("Router borrado", "ok"); refresh(); });
    },
    "router-ifadd": function (id) {
      var sel = document.querySelector('[data-osif="' + id + '"]');
      act(post("/api/openstack/routers/" + encodeURIComponent(id) + "/interfaces", { subnet_id: sel.value }), "Interfaz conectada", refresh);
    },
    "router-ifdel": function (id, subnet) {
      act(del("/api/openstack/routers/" + encodeURIComponent(id) + "/interfaces/" + encodeURIComponent(subnet)), "Interfaz quitada", refresh);
    },
    "sg-new": function () {
      modal({ title: "Nuevo grupo de seguridad", ok: "Crear",
        fields: [{ id: "name", label: "Nombre", placeholder: "web" }, { id: "description", label: "Descripción (opcional)" }],
        onSave: async function (v) {
          if (!v.name) throw new Error("Pon un nombre.");
          await post("/api/openstack/security-groups", v); toast("Grupo creado: " + v.name, "ok"); drop("secgroups"); refresh();
        } });
    },
    "sg-del": function (id, name) {
      confirmDelete("grupo de seguridad", name, "Se borra el grupo con todas sus reglas.",
        async function () { await del("/api/openstack/security-groups/" + encodeURIComponent(id)); toast("Grupo borrado", "ok"); refresh(); });
    },
    "rule-new": function (id, name) { ruleForm(id, name); },
    "rule-del": function (id) { act(del("/api/openstack/rules/" + encodeURIComponent(id)), "Regla borrada", refresh); },
    "fip-new": async function () {
      var ext = await cached("external", "/api/openstack/external-networks").catch(function () { return []; });
      modal({ title: "Asignar IP flotante", ok: "Asignar",
        fields: [{ id: "net", label: "Red externa", type: "select", options: ext.map(function (e) { return { value: e.id, label: e.name }; }) }],
        onSave: async function (v) {
          var r = await post("/api/openstack/floating-ips", { network_id: v.net || null });
          toast("IP asignada: " + r.ip, "ok"); refresh();
        } });
    },
    "fip-assoc": function (id, ip) {
      pickServer("Asociar " + ip, async function (server) {
        await post("/api/openstack/floating-ips/" + encodeURIComponent(id) + "/associate", { server: server });
        toast(ip + " → " + server, "ok"); refresh();
      });
    },
    "fip-dis": function (id) { act(post("/api/openstack/floating-ips/" + encodeURIComponent(id) + "/disassociate"), "IP desasociada", refresh); },
    "fip-del": function (id, ip) {
      confirmDelete("IP flotante", ip, "La IP vuelve a la nube y puede que no te toque la misma otra vez.",
        async function () { await del("/api/openstack/floating-ips/" + encodeURIComponent(id)); toast("IP liberada", "ok"); refresh(); });
    },
    "vol-new": function () { volumeForm().catch(function (e) { toast("Error: " + e.message, "err"); }); },
    "vol-attach": function (id) {
      pickServer("Conectar volumen", async function (server) {
        await post("/api/openstack/volumes/" + encodeURIComponent(id) + "/attach", { server: server });
        toast("Volumen conectado a " + server, "ok"); refresh();
      });
    },
    "vol-detach": function (id) { act(post("/api/openstack/volumes/" + encodeURIComponent(id) + "/detach"), "Volumen desconectándose", refresh); },
    "vol-extend": function (id, size) {
      modal({ title: "Ampliar volumen", ok: "Ampliar",
        intro: "Solo se puede agrandar. Si está conectado, puede que OpenStack pida desconectarlo antes.",
        fields: [{ id: "size", label: "Nuevo tamaño (GiB)", type: "number", value: (parseInt(size, 10) || 1) + 5, min: (parseInt(size, 10) || 0) + 1 }],
        onSave: async function (v) {
          await post("/api/openstack/volumes/" + encodeURIComponent(id) + "/extend", { size: parseInt(v.size, 10) });
          toast("Volumen ampliándose", "ok"); refresh();
        } });
    },
    "vol-del": function (id, name) {
      confirmDelete("volumen", name, "Se pierden todos sus datos.",
        async function () { await del("/api/openstack/volumes/" + encodeURIComponent(id)); toast("Volumen borrado", "ok"); refresh(); });
    },
    "kp-new": function () { keypairForm(); },
    "kp-del": function (id, name) {
      confirmDelete("par de claves", name, "Las instancias que ya lo usan no cambian.",
        async function () { await del("/api/openstack/keypairs/" + encodeURIComponent(name)); toast("Clave borrada", "ok"); drop("keypairs"); refresh(); });
    },
  };
  function later() { setTimeout(function () { if (cur === "servers") refresh(); }, 1500); }

  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-osact]");
    if (b) {
      var fn = ACT[b.getAttribute("data-osact")];
      if (fn) { e.preventDefault(); fn(b.getAttribute("data-id"), b.getAttribute("data-name")); }
      return;
    }
    var row = e.target.closest && e.target.closest("#osbody tr[data-mid]");
    if (row && !e.target.closest("button")) N.openFicha(row.getAttribute("data-mid"));
  });
  // Elegir sección antes de que app.js cambie de vista (fase de captura)
  document.addEventListener("click", function (e) {
    var n = e.target.closest && e.target.closest("[data-os]");
    if (n) cur = n.getAttribute("data-os");
  }, true);
  document.addEventListener("change", function (e) {
    var gw = e.target.closest && e.target.closest("[data-osgw]");
    if (gw) act(post("/api/openstack/routers/" + encodeURIComponent(gw.getAttribute("data-osgw")) + "/gateway",
      { external_network: gw.value || null }), "Puerta de enlace cambiada", refresh);
  });

  async function newServer() {
    var st = await loadStatus();                       // inmediato si ya hay conexión
    if (!st.connected) st = await loadStatus(true);    // si no, se reintenta de verdad
    if (!st.connected) { toast("OpenStack: " + (st.error || "sin conexión"), "err"); return; }
    var t = setTimeout(function () { toast("Cargando imágenes y redes de OpenStack…"); }, 250);
    try { await serverForm(null, true); }
    catch (e) { toast("Error: " + e.message, "err"); }
    finally { clearTimeout(t); }
  }
  // Precarga en segundo plano (al abrir «Nueva máquina») para que el formulario salga al momento.
  function prefetch() {
    loadStatus().then(function (st) { if (st.connected) catalog().catch(function () {}); });
  }
  window.KontrolOS = { render: render, console: openConsole, log: showLog, newServer: newServer, prefetch: prefetch };
  loadStatus();
})();

/* Catálogo AMG Pinturerías — lógica compartida (sin dependencias) */
(function () {
  "use strict";

  const CFG = window.CATALOGO_CONFIG || {};
  const NEG = CFG.NEGOCIO || {};
  const CACHE_KEY = "ra_catalogo_v2"; // subir el número si cambia la forma de los datos

  /* ---------- utilidades ---------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (s) =>
    String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );
  const norm = (s) =>
    String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .trim();
  const slugKey = (s) => norm(s).replace(/[^a-z0-9]/g, "");
  const isYes = (v) => ["si", "sí", "yes", "true", "1", "x"].includes(norm(v));

  function parsePrecio(v) {
    if (v == null || v === "") return null;
    if (typeof v === "number") return v;
    let s = String(v).replace(/[^\d.,]/g, "");
    if (!s) return null;
    // formato argentino: 275.000,50 → 275000.50
    if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
    else s = s.replace(/\./g, "");
    const n = Number(s);
    return isFinite(n) && n > 0 ? n : null;
  }
  const fmtPrecio = (n) =>
    new Intl.NumberFormat("es-AR", { style: "currency", currency: CFG.MONEDA || "ARS", maximumFractionDigits: 0 }).format(n);

  /* ---------- imágenes (Google Drive → URL directa) ---------- */
  function driveId(url) {
    if (!url) return null;
    const m =
      url.match(/drive\.google\.com\/file\/d\/([\w-]{10,})/) ||
      url.match(/drive\.google\.com\/(?:open|uc|thumbnail)\?(?:.*&)?id=([\w-]{10,})/) ||
      url.match(/lh3\.googleusercontent\.com\/d\/([\w-]{10,})/);
    return m ? m[1] : null;
  }
  const isDriveFolder = (url) => /drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\//.test(url || "");

  function imgUrl(url, size) {
    const id = driveId(url);
    if (id) return `https://drive.google.com/thumbnail?id=${id}&sz=w${size || 1000}`;
    return url;
  }
  function imgFallback(url, size) {
    const id = driveId(url);
    return id ? `https://lh3.googleusercontent.com/d/${id}=w${size || 1000}` : "";
  }

  function placeholder(text) {
    const t = esc((text || "AMG").slice(0, 22));
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 400'><rect width='400' height='400' fill='#f1eef4'/><g fill='none' stroke='#d9a9c6' stroke-width='10' stroke-linecap='round' stroke-linejoin='round'><path d='M150 230l70-70m-15-15l30 30m-95 75l-20 20m135-110a30 30 0 1 0-42-42'/></g><text x='200' y='320' font-family='Arial,sans-serif' font-size='22' font-weight='700' text-anchor='middle' fill='#8a5a78'>${t}</text></svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  // onerror global: Drive thumbnail → lh3 → placeholder
  window.__raImgError = function (img) {
    const fb = img.getAttribute("data-fallback");
    if (fb) {
      img.removeAttribute("data-fallback");
      img.src = fb;
      return;
    }
    const next = (img.getAttribute("data-next") || "").split("|").filter(Boolean);
    if (next.length) {
      const u = next.shift();
      img.setAttribute("data-next", next.join("|"));
      const fb2 = imgFallback(u, 1000);
      if (fb2) img.setAttribute("data-fallback", fb2);
      img.src = imgUrl(u, 1000);
      return;
    }
    img.onerror = null;
    img.src = placeholder(img.getAttribute("data-label") || "");
    img.classList.add("is-placeholder");
  };

  // Acepta una URL o una lista: si la primera falla, prueba las siguientes antes del placeholder.
  function imgTag(urls, alt, size, cls, label) {
    const list = (Array.isArray(urls) ? urls : [urls]).filter((u) => u && !isDriveFolder(u));
    const url = list[0];
    const rest = list.slice(1).join("|");
    if (!url) {
      return `<img class="${cls || ""} is-placeholder" src="${placeholder(label)}" alt="${esc(alt)}" loading="lazy">`;
    }
    const fb = imgFallback(url, size);
    return `<img class="${cls || ""}" src="${esc(imgUrl(url, size))}" ${fb ? `data-fallback="${esc(fb)}"` : ""} ${rest ? `data-next="${esc(rest)}"` : ""} data-label="${esc(label || "")}" alt="${esc(alt)}" loading="lazy" referrerpolicy="no-referrer" onerror="__raImgError(this)">`;
  }

  /* ---------- normalización de filas ---------- */
  /** Stock: número, "sí"/"no", "agotado", "consultar". Devuelve "si" | "no" | null (sin dato). */
  function parseStock(v) {
    if (v == null || String(v).trim() === "") return { estado: null, cant: null };
    const s = norm(v);
    const n = Number(String(v).replace(/[^\d.-]/g, ""));
    if (/^\d+([.,]\d+)?$/.test(String(v).trim())) return { estado: n > 0 ? "si" : "no", cant: n };
    if (["no", "0", "sin stock", "agotado", "sin"].includes(s)) return { estado: "no", cant: 0 };
    if (["si", "yes", "true", "x", "hay", "disponible", "en stock"].includes(s)) return { estado: "si", cant: null };
    return { estado: null, cant: null }; // "consultar", "a pedido", etc.
  }

  /** Ficha técnica: "Motor: 52cc; Espada: 20\"" o una línea por dato → [[clave, valor]]. */
  function parseFicha(v) {
    if (!v) return [];
    if (Array.isArray(v)) return v.filter((x) => Array.isArray(x) && x[0]);
    return String(v)
      .split(/\r?\n|;|\|/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const i = l.indexOf(":");
        return i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1).trim()] : ["", l];
      });
  }

  function normalizarProducto(raw) {
    const r = {};
    Object.keys(raw || {}).forEach((k) => (r[slugKey(k)] = raw[k]));
    let imagenes = [];
    if (Array.isArray(r.imagenes)) imagenes = r.imagenes;
    else {
      Object.keys(r)
        .filter((k) => /^(imagen|foto|linkdegoogledrive|linkdrive|drive)\d*$/.test(k) || k === "imagenes")
        .sort()
        .forEach((k) => String(r[k] || "").split(/[\s,;]+/).forEach((u) => u && imagenes.push(u)));
    }
    const activo = r.activo == null || r.activo === "" ? true : isYes(r.activo);
    const stock = parseStock(r.stock != null ? r.stock : r.disponibilidad);
    return {
      categoria: String(r.categoria || "Otros").trim(),
      sku: String(r.sku || "").trim(),
      nombre: String(r.nombre || r.nombredelproducto || r.producto || "").trim(),
      marca: String(r.marca || "").trim(),
      precio: parsePrecio(r.precio),
      descripcion: String(r.descripcion || "").trim(),
      imagenes: imagenes.map((u) => String(u).trim()).filter(Boolean),
      activo,
      destacado: isYes(r.destacado),
      stock: stock.estado,
      stockCant: stock.cant,
      ficha: parseFicha(r.ficha || r.fichatecnica || r.especificaciones || r.specs)
    };
  }

  /* ---------- CSV ---------- */
  function parseCSV(text) {
    const rows = [];
    let row = [], cell = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ",") { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); rows.push(row); row = []; cell = "";
      } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    const head = rows.shift() || [];
    return rows
      .filter((r) => r.some((v) => v.trim()))
      .map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] || ""])));
  }

  /* ---------- carga de datos ---------- */
  async function cargarProductos() {
    const mins = Number(CFG.CACHE_MINUTES) || 0;
    try {
      const c = JSON.parse(sessionStorage.getItem(CACHE_KEY) || "null");
      if (c && c.src === CFG.DATA_SOURCE && Date.now() - c.t < mins * 60000) return c.data;
    } catch (e) {}

    let rows;
    if (CFG.DATA_SOURCE === "apps_script" && CFG.APPS_SCRIPT_URL) {
      const res = await fetch(CFG.APPS_SCRIPT_URL + (CFG.APPS_SCRIPT_URL.includes("?") ? "&" : "?") + "accion=productos");
      const json = await res.json();
      rows = json.productos || json;
    } else if (CFG.DATA_SOURCE === "csv" && CFG.SHEET_CSV_URL) {
      const res = await fetch(CFG.SHEET_CSV_URL);
      rows = parseCSV(await res.text());
    } else {
      const res = await fetch("data/productos.json");
      rows = await res.json();
    }
    const data = rows.map(normalizarProducto).filter((p) => p.activo && p.sku && p.nombre);
    if (!data.length) console.warn("[catálogo] La planilla respondió sin productos válidos (¿faltan filas, SKU o Nombre?).", rows.slice(0, 3));
    try {
      if (data.length) sessionStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), src: CFG.DATA_SOURCE, data }));
    } catch (e) {}
    return data;
  }

  /* ---------- Meta Pixel ---------- */
  function initPixel() {
    if (!CFG.META_PIXEL_ID || window.fbq) return;
    /* eslint-disable */
    !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');
    /* eslint-enable */
    window.fbq("init", CFG.META_PIXEL_ID);
    window.fbq("track", "PageView");
  }
  const track = (ev, data, opts) => window.fbq && window.fbq("track", ev, data || {}, opts || {});
  const cookie = (n) => (document.cookie.match(new RegExp("(?:^|; )" + n + "=([^;]*)")) || [])[1] || "";

  /* ---------- piezas comunes ---------- */
  const urlProducto = (p) => "producto.html?sku=" + encodeURIComponent(p.sku);
  const waLink = (msg, num) => `https://wa.me/${num || NEG.whatsapp}?text=${encodeURIComponent(msg)}`;

  const stockPill = (p) =>
    p.stock === "si" ? `<span class="stock stock-si">En stock</span>`
    : p.stock === "no" ? `<span class="stock stock-no">Sin stock</span>` : "";

  function card(p, i) {
    return `<article class="card" style="--i:${i || 0}">
      <a class="card-link" href="${urlProducto(p)}">
        <div class="card-img">${imgTag(p.imagenes, p.nombre, 600, "", p.marca || p.categoria)}
          ${p.destacado ? '<span class="badge">Destacado</span>' : ""}</div>
        <div class="card-body">
          <span class="card-cat">${esc(p.categoria)}${p.marca ? ` <i>/</i> ${esc(p.marca)}` : ""}</span>
          <h3 class="card-title">${esc(p.nombre)}</h3>
          <span class="card-meta"><span class="sku-tag">${esc(p.sku)}</span>${stockPill(p)}</span>
        </div>
      </a>
      <div class="card-foot">
        ${p.precio ? `<span class="price">${fmtPrecio(p.precio)}</span>` : '<span class="price price-ask">Consultar precio</span>'}
        <button type="button" class="card-add" data-sku="${esc(p.sku)}" aria-label="Agregar ${esc(p.nombre)} a la cotización">+ Cotizar</button>
      </div>
    </article>`;
  }

  /* ---------- marca, encabezado, pie y navegación (todo sale de config.js) ---------- */
  function marca() {
    const nombre = NEG.nombre || "";
    const partes = nombre.split(/\s+/);
    return {
      nombre,
      siglas: NEG.logo_siglas || (partes.length > 1 ? partes[0] : nombre.slice(0, 3)),
      texto: NEG.logo_texto || (partes.length > 1 ? partes.slice(1).join(" ") : nombre),
      tagline: NEG.tagline, // opcional: si no está, queda el texto del HTML
      bajada: NEG.bajada,
      logoImg: NEG.logo_img
    };
  }

  function renderChrome() {
    const m = marca();
    document.querySelectorAll("[data-brand]").forEach((el) => {
      const k = el.dataset.brand;
      if (k === "siglas" && m.logoImg) {
        el.innerHTML = `<img src="${esc(m.logoImg)}" alt="">`;
        el.classList.add("has-img");
      } else if (m[k]) el.textContent = m[k];
    });
    const logo = $(".logo");
    if (logo && m.nombre) logo.setAttribute("aria-label", m.nombre + " — inicio");
    // color de la barra del navegador = --navy
    const tc = $('meta[name="theme-color"]');
    const navy = getComputedStyle(document.documentElement).getPropertyValue("--navy").trim();
    if (tc && navy) tc.setAttribute("content", navy);

    const el = $("#footer-sucursales");
    if (el) {
      el.innerHTML = (NEG.sucursales || [])
        .map(
          (s) => `<div class="suc"><strong>${esc(s.nombre)}</strong>
          ${s.mapa ? `<a class="suc-dir" href="${esc(s.mapa)}" target="_blank" rel="noopener">${esc(s.direccion)}</a>` : `<span>${esc(s.direccion)}</span>`}
          <a href="tel:${esc(String(s.telefono || "").replace(/\s/g, ""))}">${esc(s.telefono)}</a>
          ${s.mapa ? `<a class="suc-map" href="${esc(s.mapa)}" target="_blank" rel="noopener">Cómo llegar →</a>` : ""}</div>`
        )
        .join("");
    }
    const hola = waLink("Hola! Quería hacer una consulta.");
    ["#header-wa", "#footer-wa", "#footer-wa-float", "#mnav-wa"].forEach((s) => { const a = $(s); if (a) a.href = hola; });
    const ig = $("#footer-ig");
    if (ig) { if (NEG.instagram) ig.href = "https://instagram.com/" + NEG.instagram; else ig.remove(); }
    const y = $("#year");
    if (y) y.textContent = new Date().getFullYear();

    // navegación móvil: marcar la página actual y el botón "Buscar"
    const page = document.body.dataset.page;
    const actual = { catalogo: "inicio", cotizacion: "cotizacion" }[page];
    document.querySelectorAll("[data-mnav]").forEach((a) => a.classList.toggle("is-on", a.dataset.mnav === actual));
    const bBuscar = $('[data-mnav="buscar"]');
    if (bBuscar) bBuscar.addEventListener("click", () => {
      const q = $("#q");
      window.scrollTo({ top: 0, behavior: "smooth" });
      if (q) setTimeout(() => q.focus(), 250);
    });
    // atajo "/" para buscar
    document.addEventListener("keydown", (e) => {
      if (e.key === "/" && !/input|textarea|select/i.test((document.activeElement || {}).tagName || "")) {
        e.preventDefault();
        const q = $("#q");
        if (q) q.focus();
      }
    });
  }

  /** Barra de categorías del encabezado (en el catálogo filtra sin recargar). */
  function renderCatbar(productos, actual) {
    const bar = $("#catbar");
    if (!bar) return;
    const cats = [...new Set(productos.map((p) => p.categoria))].sort((a, b) => a.localeCompare(b, "es"));
    bar.innerHTML = [`<a class="catlink ${!actual ? "is-on" : ""}" href="index.html" data-cat="">Todo el catálogo</a>`]
      .concat(cats.map((c) => `<a class="catlink ${c === actual ? "is-on" : ""}" href="index.html?cat=${encodeURIComponent(c)}" data-cat="${esc(c)}">${esc(c)}</a>`))
      .join("");
  }

  /* ---------- página: catálogo (filtros, orden y paginación) ---------- */
  async function initCatalogo() {
    const grid = $("#grid"), contador = $("#contador"), pager = $("#pager"), body = $("#filters-body");
    const buscador = $("#q"), ordenSel = $("#orden"), activos = $("#activos");
    const POR_PAGINA = Number(CFG.POR_PAGINA) || 12;
    const P = new URLSearchParams(location.search);
    const state = {
      q: P.get("q") || "",
      cat: P.get("cat") || "",
      marcas: (P.get("marca") || "").split(",").filter(Boolean),
      min: P.get("min") || "",
      max: P.get("max") || "",
      stock: P.get("stock") === "1",
      orden: P.get("orden") || "relevancia",
      page: Math.max(1, parseInt(P.get("page"), 10) || 1)
    };
    buscador.value = state.q;
    ordenSel.value = state.orden;
    // en el catálogo el buscador filtra en vivo (no recarga la página)
    buscador.form.addEventListener("submit", (e) => { e.preventDefault(); buscador.blur(); });

    let productos = [];
    try {
      productos = await cargarProductos();
    } catch (e) {
      grid.innerHTML = `<p class="empty">No pudimos cargar el catálogo. Probá de nuevo en unos minutos.</p>`;
      console.error(e);
      return;
    }
    productos.forEach((x) => porSku.set(x.sku, x));
    if (!productos.length) {
      contador.textContent = "";
      grid.innerHTML = `<p class="empty">Estamos cargando el catálogo. Mientras tanto, <a href="${waLink("Hola! Quería hacer una consulta.")}" target="_blank" rel="noopener">consultanos por WhatsApp</a>.</p>`;
      return;
    }

    const hayStock = productos.some((p) => p.stock);
    const hayPrecio = productos.some((p) => p.precio);
    const precios = productos.map((p) => p.precio).filter(Boolean);
    const pMin = precios.length ? Math.min(...precios) : 0, pMax = precios.length ? Math.max(...precios) : 0;

    // filtros: cada faceta cuenta sobre el resultado de las demás
    const pasa = {
      q: (p) => !state.q || norm([p.nombre, p.marca, p.sku, p.categoria, p.descripcion].join(" ")).includes(norm(state.q)),
      cat: (p) => !state.cat || p.categoria === state.cat,
      marca: (p) => !state.marcas.length || state.marcas.includes(p.marca),
      precio: (p) => {
        if (!state.min && !state.max) return true;
        if (!p.precio) return false;
        return (!state.min || p.precio >= +state.min) && (!state.max || p.precio <= +state.max);
      },
      stock: (p) => !state.stock || p.stock === "si"
    };
    const filtrar = (excepto) => productos.filter((p) => Object.keys(pasa).every((k) => k === excepto || pasa[k](p)));
    const contar = (lista, campo) => lista.reduce((m, p) => (p[campo] && m.set(p[campo], (m.get(p[campo]) || 0) + 1), m), new Map());

    const ordenar = (lista) => {
      const byName = (a, b) => a.nombre.localeCompare(b.nombre, "es");
      const sinPrecioAlFinal = (a, b) => (!a.precio) - (!b.precio);
      const f = {
        relevancia: (a, b) => (b.destacado - a.destacado) || ((b.stock === "si") - (a.stock === "si")) || byName(a, b),
        nombre: byName,
        "precio-asc": (a, b) => sinPrecioAlFinal(a, b) || (a.precio - b.precio) || byName(a, b),
        "precio-desc": (a, b) => sinPrecioAlFinal(a, b) || (b.precio - a.precio) || byName(a, b)
      }[state.orden] || byName;
      return lista.slice().sort(f);
    };

    function syncURL() {
      const u = new URLSearchParams();
      if (state.q) u.set("q", state.q);
      if (state.cat) u.set("cat", state.cat);
      if (state.marcas.length) u.set("marca", state.marcas.join(","));
      if (state.min) u.set("min", state.min);
      if (state.max) u.set("max", state.max);
      if (state.stock) u.set("stock", "1");
      if (state.orden !== "relevancia") u.set("orden", state.orden);
      if (state.page > 1) u.set("page", state.page);
      history.replaceState(null, "", location.pathname + (u.toString() ? "?" + u : "") + location.hash);
    }

    function renderFiltros() {
      const cats = contar(filtrar("cat"), "categoria");
      const marcas = contar(filtrar("marca"), "marca");
      const todasCats = [...new Set(productos.map((p) => p.categoria))].sort((a, b) => a.localeCompare(b, "es"));
      const todasMarcas = [...new Set(productos.map((p) => p.marca).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
      const enStock = filtrar("stock").filter((p) => p.stock === "si").length;
      body.innerHTML = `
        <fieldset class="fgroup">
          <legend>Categoría</legend>
          <label class="fopt"><input type="radio" name="f-cat" value="" ${!state.cat ? "checked" : ""}><span>Todas</span><em>${filtrar("cat").length}</em></label>
          ${todasCats.map((c) => `<label class="fopt ${!cats.get(c) ? "is-zero" : ""}"><input type="radio" name="f-cat" value="${esc(c)}" ${c === state.cat ? "checked" : ""}><span>${esc(c)}</span><em>${cats.get(c) || 0}</em></label>`).join("")}
        </fieldset>
        ${todasMarcas.length ? `<fieldset class="fgroup">
          <legend>Marca</legend>
          ${todasMarcas.map((m) => `<label class="fopt ${!marcas.get(m) ? "is-zero" : ""}"><input type="checkbox" name="f-marca" value="${esc(m)}" ${state.marcas.includes(m) ? "checked" : ""}><span>${esc(m)}</span><em>${marcas.get(m) || 0}</em></label>`).join("")}
        </fieldset>` : ""}
        ${hayPrecio ? `<fieldset class="fgroup">
          <legend>Precio</legend>
          <div class="frange">
            <label><span>Desde</span><input type="number" inputmode="numeric" min="0" step="1000" id="f-min" value="${esc(state.min)}" placeholder="${Math.floor(pMin)}"></label>
            <label><span>Hasta</span><input type="number" inputmode="numeric" min="0" step="1000" id="f-max" value="${esc(state.max)}" placeholder="${Math.ceil(pMax)}"></label>
          </div>
          <p class="fhint">Al filtrar por precio se ocultan los productos "a consultar".</p>
        </fieldset>` : ""}
        ${hayStock ? `<fieldset class="fgroup">
          <legend>Disponibilidad</legend>
          <label class="fswitch"><input type="checkbox" id="f-stock" ${state.stock ? "checked" : ""}><span class="track" aria-hidden="true"></span><span>Solo en stock</span><em>${enStock}</em></label>
        </fieldset>` : ""}`;
    }

    function renderActivos(total) {
      const chips = [];
      if (state.q) chips.push(["q", `“${state.q}”`]);
      if (state.cat) chips.push(["cat", state.cat]);
      state.marcas.forEach((m) => chips.push(["marca:" + m, m]));
      if (state.min || state.max) chips.push(["precio", `${state.min ? fmtPrecio(+state.min) : "$0"} – ${state.max ? fmtPrecio(+state.max) : "máx."}`]);
      if (state.stock) chips.push(["stock", "En stock"]);
      activos.innerHTML = chips.map(([k, t]) => `<button type="button" class="fchip" data-quitar="${esc(k)}">${esc(t)}<span aria-hidden="true">✕</span></button>`).join("")
        + (chips.length > 1 ? `<button type="button" class="fchip fchip-clear" data-quitar="todo">Limpiar todo</button>` : "");
      const n = chips.filter(([k]) => k !== "q").length;
      const fc = $("#f-count");
      fc.textContent = n; fc.hidden = !n;
      $("#f-apply").textContent = total === 1 ? "Ver 1 producto" : `Ver ${total} productos`;
    }

    function renderPager(total) {
      const pags = Math.ceil(total / POR_PAGINA);
      if (pags <= 1) { pager.innerHTML = ""; return; }
      const nums = [];
      for (let i = 1; i <= pags; i++) {
        if (i === 1 || i === pags || Math.abs(i - state.page) <= 1) nums.push(i);
        else if (nums[nums.length - 1] !== "…") nums.push("…");
      }
      pager.innerHTML =
        `<button type="button" class="pg" data-page="${state.page - 1}" ${state.page === 1 ? "disabled" : ""} aria-label="Página anterior">←</button>` +
        nums.map((n) => n === "…" ? `<span class="pg-gap">…</span>` : `<button type="button" class="pg ${n === state.page ? "is-on" : ""}" data-page="${n}" ${n === state.page ? 'aria-current="page"' : ""}>${n}</button>`).join("") +
        `<button type="button" class="pg" data-page="${state.page + 1}" ${state.page === pags ? "disabled" : ""} aria-label="Página siguiente">→</button>` +
        `<span class="pg-info">Página ${state.page} de ${pags}</span>`;
    }

    function render(opts) {
      const lista = ordenar(filtrar());
      const pags = Math.max(1, Math.ceil(lista.length / POR_PAGINA));
      if (state.page > pags) state.page = pags;
      const desde = (state.page - 1) * POR_PAGINA;
      const pagina = lista.slice(desde, desde + POR_PAGINA);

      $("#cat-title").textContent = state.cat || "Catálogo";
      $("#crumb-cat").textContent = state.cat || "Catálogo";
      renderCatbar(productos, state.cat);
      contador.textContent = !lista.length ? "Sin resultados"
        : lista.length <= POR_PAGINA ? (lista.length === 1 ? "1 producto" : `${lista.length} productos`)
        : `${desde + 1}–${desde + pagina.length} de ${lista.length} productos`;
      grid.innerHTML = pagina.length
        ? pagina.map((p, i) => card(p, i)).join("")
        : `<div class="empty"><h2>No encontramos productos con esos filtros</h2>
            <p>Probá quitar algún filtro o <a href="${waLink("Hola! Estoy buscando: " + (state.q || state.cat || "un producto"))}" target="_blank" rel="noopener">consultanos por WhatsApp</a> y te ayudamos.</p></div>`;
      if (!opts || !opts.sinFiltros) renderFiltros();
      renderActivos(lista.length);
      renderPager(lista.length);
      syncURL();
    }

    const aplicar = (cambio, opts) => { Object.assign(state, cambio); if (!("page" in cambio)) state.page = 1; render(opts); };

    // eventos de filtros (delegados: el panel se redibuja)
    body.addEventListener("change", (e) => {
      const t = e.target;
      if (t.name === "f-cat") aplicar({ cat: t.value });
      else if (t.name === "f-marca") aplicar({ marcas: [...body.querySelectorAll('[name="f-marca"]:checked')].map((x) => x.value) });
      else if (t.id === "f-stock") aplicar({ stock: t.checked });
    });
    let tPrecio;
    body.addEventListener("input", (e) => {
      if (e.target.id !== "f-min" && e.target.id !== "f-max") return;
      clearTimeout(tPrecio);
      // no redibujar el panel mientras se escribe (perdería el foco)
      tPrecio = setTimeout(() => aplicar({ min: $("#f-min").value, max: $("#f-max").value }, { sinFiltros: true }), 400);
    });
    body.addEventListener("focusout", (e) => { if (e.target.id === "f-min" || e.target.id === "f-max") renderFiltros(); });

    activos.addEventListener("click", (e) => {
      const b = e.target.closest("[data-quitar]");
      if (!b) return;
      const k = b.dataset.quitar;
      if (k === "todo") { buscador.value = ""; return aplicar({ q: "", cat: "", marcas: [], min: "", max: "", stock: false }); }
      if (k === "q") { buscador.value = ""; return aplicar({ q: "" }); }
      if (k === "cat") return aplicar({ cat: "" });
      if (k === "precio") return aplicar({ min: "", max: "" });
      if (k === "stock") return aplicar({ stock: false });
      if (k.startsWith("marca:")) return aplicar({ marcas: state.marcas.filter((m) => m !== k.slice(6)) });
    });
    $("#f-clear").addEventListener("click", () => { buscador.value = ""; aplicar({ q: "", cat: "", marcas: [], min: "", max: "", stock: false }); });

    ordenSel.addEventListener("change", () => aplicar({ orden: ordenSel.value }));
    let tq;
    buscador.addEventListener("input", () => { clearTimeout(tq); tq = setTimeout(() => aplicar({ q: buscador.value.trim() }), 180); });

    pager.addEventListener("click", (e) => {
      const b = e.target.closest("[data-page]");
      if (!b || b.disabled) return;
      aplicar({ page: +b.dataset.page });
      $(".results").scrollIntoView({ behavior: "smooth", block: "start" });
    });

    // categorías del encabezado: filtran sin recargar
    $("#catbar").addEventListener("click", (e) => {
      const a = e.target.closest("[data-cat]");
      if (!a) return;
      e.preventDefault();
      buscador.value = "";
      aplicar({ cat: a.dataset.cat, q: "" });
      a.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
    });

    // panel de filtros en móvil (cajón inferior)
    const panel = $("#filtros"), fondo = $("#filters-backdrop");
    const abrir = () => { panel.classList.add("is-open"); fondo.hidden = false; document.body.classList.add("no-scroll"); panel.focus(); };
    const cerrar = () => { panel.classList.remove("is-open"); fondo.hidden = true; document.body.classList.remove("no-scroll"); };
    $("#open-filters").addEventListener("click", abrir);
    $("#close-filters").addEventListener("click", cerrar);
    $("#f-apply").addEventListener("click", () => { cerrar(); $(".results").scrollIntoView({ behavior: "smooth", block: "start" }); });
    fondo.addEventListener("click", cerrar);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && panel.classList.contains("is-open")) cerrar(); });
    const mf = $('[data-mnav="filtros"]');
    if (mf) mf.addEventListener("click", (e) => { e.preventDefault(); abrir(); });
    if (location.hash === "#filtros" && matchMedia("(max-width: 959px)").matches) abrir();

    render();
  }

  /* ---------- lista de cotización (carrito sin pago) ---------- */
  const CART_KEY = "ra_cotizacion_v1";
  let cartMem = null;
  const cart = {
    get() {
      if (cartMem) return cartMem.map((x) => ({ ...x }));
      try {
        const v = JSON.parse(localStorage.getItem(CART_KEY) || "[]");
        cartMem = Array.isArray(v) ? v.filter((x) => x && x.sku && x.cant > 0) : [];
      } catch (e) { cartMem = []; }
      return cartMem.map((x) => ({ ...x }));
    },
    set(items) {
      cartMem = items.filter((x) => x.cant > 0);
      try { localStorage.setItem(CART_KEY, JSON.stringify(cartMem)); } catch (e) {}
      actualizarContador();
    },
    add(p, cant) {
      const it = cart.get();
      const f = it.find((x) => x.sku === p.sku);
      if (f) f.cant = Math.min(999, f.cant + cant);
      else it.push({ sku: p.sku, nombre: p.nombre, precio: p.precio || null, cant: Math.min(999, cant) });
      cart.set(it);
    },
    setCant(sku, cant) { cart.set(cart.get().map((x) => (x.sku === sku ? { ...x, cant: Math.max(1, Math.min(999, cant)) } : x))); },
    remove(sku) { cart.set(cart.get().filter((x) => x.sku !== sku)); },
    clear() { cart.set([]); },
    unidades() { return cart.get().reduce((a, x) => a + x.cant, 0); }
  };
  window.addEventListener("storage", (e) => { if (e.key === CART_KEY) { cartMem = null; actualizarContador(); } });

  function actualizarContador() {
    const n = cart.unidades();
    document.querySelectorAll(".cart-count").forEach((el) => { el.textContent = n; el.hidden = !n; });
  }

  let toastT;
  function toast(html) {
    let t = $("#toast");
    if (!t) { t = document.createElement("div"); t.id = "toast"; t.className = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
    t.innerHTML = html;
    t.classList.add("is-on");
    clearTimeout(toastT);
    toastT = setTimeout(() => t.classList.remove("is-on"), 3200);
  }

  const porSku = new Map();
  function agregarALista(p, cant, btn) {
    cart.add(p, cant);
    toast(`✓ ${esc(p.nombre)}${cant > 1 ? ` (×${cant})` : ""} agregado. <a href="cotizacion.html">Ver cotización (${cart.unidades()})</a>`);
    track("AddToCart", { content_ids: [p.sku], content_type: "product", content_name: p.nombre, value: (p.precio || 0) * cant, currency: CFG.MONEDA || "ARS" });
    if (btn) {
      const txt = btn.textContent;
      btn.textContent = "✓ Agregado";
      btn.classList.add("is-done");
      setTimeout(() => { btn.textContent = txt; btn.classList.remove("is-done"); }, 1400);
    }
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest(".card-add");
    if (!b) return;
    e.preventDefault();
    const p = porSku.get(b.dataset.sku);
    if (p) agregarALista(p, 1, b);
  });

  /* ---------- formulario de consulta (compartido) ---------- */
  function formHTML(opts) {
    const sucOpts = (NEG.sucursales || []).map((s) => `<option>${esc(s.nombre)}</option>`).join("");
    return `
      <form class="consulta" id="consulta" novalidate>
        ${opts.titulo ? `<h2>${opts.titulo}</h2>` : ""}
        <p class="consulta-sub">${opts.bajada}</p>
        <div class="row2">
          <label>Nombre<input name="nombre" autocomplete="given-name" required></label>
          <label>Apellido<input name="apellido" autocomplete="family-name" required></label>
        </div>
        <div class="row2">
          <label>Teléfono<input name="telefono" type="tel" autocomplete="tel" inputmode="tel" placeholder="264 ..." required></label>
          <label>Email<input name="email" type="email" autocomplete="email" required></label>
        </div>
        <div class="row2">
          <label>Sos…<select name="tipo" id="f-tipo">
            <option>Particular</option><option>Pintor / profesional</option><option>Empresa / constructora</option>
            <option>Arquitecto / diseñador</option><option>Comercio / revendedor</option><option>Institución</option>
          </select></label>
          ${opts.conCantidad ? `<label>Cantidad<input name="cantidad" type="number" min="1" step="1" value="1" inputmode="numeric"></label>` : sucOpts ? `<label>Sucursal<select name="sucursal">${sucOpts}</select></label>` : "<span></span>"}
        </div>
        <label id="f-empresa-wrap" hidden>Empresa / razón social<input name="empresa" autocomplete="organization"></label>
        ${opts.conCantidad && sucOpts ? `<label>Sucursal<select name="sucursal">${sucOpts}</select></label>` : ""}
        <label>Mensaje (opcional)<textarea name="mensaje" rows="2" placeholder="${esc(opts.placeholder || "Ej: ¿en qué colores y litros lo tienen? ¿hacen envíos?")}"></textarea></label>
        <label class="hp" aria-hidden="true">Sitio web<input name="website" tabindex="-1" autocomplete="off"></label>
        <p class="form-error" id="form-error" role="alert"></p>
        <button class="btn btn-block" type="submit">${opts.boton}</button>
      </form>
      <div class="ok" id="ok" hidden>
        <h2>¡Consulta lista!</h2>
        <p id="ok-text"></p>
        <a class="btn btn-wa btn-block" id="ok-wa" target="_blank" rel="noopener">Abrir WhatsApp</a>
      </div>`;
  }

  /**
   * Conecta el formulario: valida, guarda en el CRM (Apps Script) y abre WhatsApp con el detalle.
   * getItems() → [{ sku, nombre, categoria, precio, cant }]
   */
  function wireForm(getItems, opts) {
    const form = $("#consulta");
    const err = $("#form-error");
    const tipoSel = $("#f-tipo");
    tipoSel.addEventListener("change", () => ($("#f-empresa-wrap").hidden = tipoSel.value === "Particular"));

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.textContent = "";
      const fd = Object.fromEntries(new FormData(form).entries());
      if (fd.website) return; // honeypot: bot
      const items = getItems(fd).filter((x) => x.cant > 0);
      if (!items.length) return (err.textContent = "Tu cotización está vacía.");
      const tel = (fd.telefono || "").replace(/\D/g, "");
      if (!fd.nombre.trim() || !fd.apellido.trim()) return (err.textContent = "Completá nombre y apellido.");
      if (tel.length < 8) return (err.textContent = "Revisá el teléfono (con código de área).");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fd.email || "")) return (err.textContent = "Revisá el email.");
      const esEmpresa = fd.tipo && fd.tipo !== "Particular";
      if (esEmpresa && !(fd.empresa || "").trim()) return (err.textContent = "Completá el nombre de la empresa.");

      const btn = form.querySelector("button[type=submit]");
      btn.disabled = true;
      btn.textContent = "Enviando…";

      const unidades = items.reduce((a, x) => a + x.cant, 0);
      const total = items.reduce((a, x) => a + (x.precio || 0) * x.cant, 0);
      const sinPrecio = items.filter((x) => !x.precio).length;
      const multi = items.length > 1;
      const eventId = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now()) + Math.random().toString(16).slice(2);
      const payload = {
        accion: "consulta",
        nombre: fd.nombre.trim(),
        apellido: fd.apellido.trim(),
        telefono: fd.telefono.trim(),
        email: fd.email.trim(),
        sucursal: fd.sucursal || "",
        tipo: fd.tipo || "Particular",
        empresa: esEmpresa ? (fd.empresa || "").trim() : "",
        mensaje: (fd.mensaje || "").trim(),
        items: items.map((x) => ({ sku: x.sku, producto: x.nombre, categoria: x.categoria || "", precio: x.precio || "", cantidad: x.cant })),
        // compatibilidad con la versión anterior del script (un solo producto)
        sku: items.map((x) => x.sku).join(", "),
        producto: multi ? items.map((x) => `${x.cant}× ${x.nombre}`).join(" · ") : items[0].nombre,
        categoria: multi ? "" : items[0].categoria || "",
        precio: multi ? "" : items[0].precio || "",
        cantidad: unidades,
        url: opts.url || location.href,
        event_id: eventId,
        fbp: cookie("_fbp"),
        fbc: cookie("_fbc"),
        user_agent: navigator.userAgent
      };

      const lineas = multi
        ? ["Hola! Quiero cotizar estos productos:"].concat(
            items.map((x) => `• ${x.cant} × ${x.nombre} (${x.sku}) — ${x.precio ? fmtPrecio(x.precio * x.cant) : "a consultar"}`),
            total ? [`Total productos con precio: ${fmtPrecio(total)}${sinPrecio ? ` (+${sinPrecio} a consultar)` : ""}`] : []
          )
        : [`Hola! Quiero consultar por: *${items[0].nombre}* (SKU ${items[0].sku})` + (items[0].precio ? ` — ${fmtPrecio(items[0].precio)}` : ""),
           items[0].cant > 1 ? `Cantidad: ${items[0].cant}` : ""];
      const waMsg = lineas.concat([
        "",
        `Nombre: ${payload.nombre} ${payload.apellido}`,
        payload.empresa ? `Empresa: ${payload.empresa} (${payload.tipo})` : `Tipo: ${payload.tipo}`,
        `Teléfono: ${payload.telefono}`,
        `Email: ${payload.email}`,
        payload.sucursal ? `Sucursal: ${payload.sucursal}` : "",
        payload.mensaje ? `Mensaje: ${payload.mensaje}` : "",
        multi ? "" : "\n" + payload.url
      ]).filter((l, i, a) => l || (a[i - 1] && a[i - 1] !== "")).join("\n").trim();
      const waUrl = waLink(waMsg, NEG.whatsapp_pedidos);

      // Se abre ANTES de cualquier await para que el navegador no lo bloquee como popup.
      const waWin = window.open(waUrl, "_blank");
      if (waWin) waWin.opener = null;

      try {
        if (CFG.APPS_SCRIPT_URL) {
          // text/plain evita el preflight CORS que Apps Script no responde
          await fetch(CFG.APPS_SCRIPT_URL, {
            method: "POST",
            mode: "no-cors",
            keepalive: true,
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: JSON.stringify(payload)
          });
        } else if (!waWin) {
          location.href = waUrl; // sin backend y con la pestaña bloqueada
        }
        track("Lead", { content_ids: items.map((x) => x.sku), content_type: "product", num_items: unidades, value: total, currency: CFG.MONEDA || "ARS" }, { eventID: eventId });
        form.hidden = true;
        $("#ok").hidden = false;
        $("#ok-wa").href = waUrl;
        $("#ok-text").innerHTML = (CFG.APPS_SCRIPT_URL
          ? `Recibimos tu consulta${multi ? ` por <strong>${items.length} productos</strong>` : ` por <strong>${esc(items[0].nombre)}</strong>`}. `
          : "") + `Te abrimos WhatsApp con el mensaje listo: <strong>tocá enviar</strong> para que te respondamos más rápido. Si no se abrió, usá el botón.`;
        if (opts.onEnviado) opts.onEnviado();
      } catch (ex) {
        console.error(ex);
        err.textContent = "No se pudo enviar. Probá de nuevo o escribinos por WhatsApp.";
        btn.disabled = false;
        btn.textContent = opts.boton;
      }
    });
  }

  /* ---------- página: ficha de producto ---------- */
  async function initProducto() {
    const cont = $("#producto");
    const sku = new URLSearchParams(location.search).get("sku") || "";
    let productos = [];
    try {
      productos = await cargarProductos();
    } catch (e) {
      cont.innerHTML = `<p class="empty">No pudimos cargar el producto. Probá de nuevo en unos minutos.</p>`;
      return;
    }
    productos.forEach((x) => porSku.set(x.sku, x));
    const p = productos.find((x) => x.sku.toLowerCase() === sku.toLowerCase());
    if (!p) {
      cont.innerHTML = `<div class="empty"><h1>Producto no encontrado</h1><p>Puede que ya no esté disponible.</p><a class="btn" href="index.html">Volver al catálogo</a></div>`;
      return;
    }

    document.title = `${p.nombre} | ${NEG.nombre}`;
    const md = $('meta[name="description"]');
    if (md) md.setAttribute("content", (p.descripcion || p.nombre).slice(0, 155));

    const fotos = p.imagenes.filter((u) => !isDriveFolder(u));
    const imgs = fotos.length ? fotos : [""];

    const sucs = (NEG.sucursales || []).length;
    const ficha = [
      ["Marca", p.marca],
      ["Categoría", p.categoria],
      ["SKU", p.sku],
      ["Disponibilidad", p.stock === "si" ? (p.stockCant ? `En stock (${p.stockCant} u.)` : "En stock") : p.stock === "no" ? "Sin stock — consultá plazo" : "Consultar"]
    ].filter((r) => r[1]).concat(Array.isArray(p.ficha) ? p.ficha : []);

    cont.innerHTML = `
      <nav class="crumbs" aria-label="Ubicación"><a href="index.html">Inicio</a><span>/</span>
        <a href="index.html?cat=${encodeURIComponent(p.categoria)}">${esc(p.categoria)}</a><span>/</span><span>${esc(p.nombre)}</span></nav>
      <div class="ficha">
        <div class="galeria" aria-roledescription="carrusel" aria-label="Fotos de ${esc(p.nombre)}">
          <div class="gal-stage">
            <div class="gal-track" id="gal-track" tabindex="0">
              ${imgs.map((u, i) => `<figure class="gal-slide" data-i="${i}">${imgTag(i === 0 ? imgs : u, p.nombre + (imgs.length > 1 ? " — foto " + (i + 1) : ""), 1200, "", p.marca || p.categoria)}</figure>`).join("")}
            </div>
            ${imgs.length > 1 ? `
              <button type="button" class="gal-nav gal-prev" aria-label="Foto anterior">‹</button>
              <button type="button" class="gal-nav gal-next" aria-label="Foto siguiente">›</button>
              <span class="gal-count" id="gal-count">1 / ${imgs.length}</span>` : ""}
            ${p.destacado ? '<span class="badge">Destacado</span>' : ""}
          </div>
          ${imgs.length > 1 ? `<div class="thumbs" role="tablist">${imgs.map((u, i) => `<button type="button" class="thumb ${i === 0 ? "is-on" : ""}" data-i="${i}" role="tab" aria-selected="${i === 0}" aria-label="Foto ${i + 1}">${imgTag(u, "", 200, "", "")}</button>`).join("")}</div>` : ""}
        </div>
        <div class="info">
          <div class="info-tags"><span class="tag">${esc(p.categoria)}</span>${p.marca ? `<span class="tag tag-line">${esc(p.marca)}</span>` : ""}<span class="sku-tag">SKU ${esc(p.sku)}</span></div>
          <h1>${esc(p.nombre)}</h1>
          <div class="price-box">
            ${p.precio ? `<p class="price price-lg">${fmtPrecio(p.precio)}</p><p class="price-note">Precio de referencia, sujeto a disponibilidad.</p>` : '<p class="price price-lg price-ask">Consultar precio</p><p class="price-note">Te pasamos precio y forma de pago por WhatsApp.</p>'}
            ${stockPill(p)}
          </div>
          ${p.descripcion ? `<p class="lead">${esc(p.descripcion)}</p>` : ""}

          <div class="add-box">
            <div class="add-row">
              <div class="qty" role="group" aria-label="Cantidad">
                <button type="button" data-q="-1" aria-label="Restar">−</button>
                <input id="add-qty" type="number" min="1" max="999" value="1" inputmode="numeric" aria-label="Cantidad">
                <button type="button" data-q="1" aria-label="Sumar">+</button>
              </div>
              <button type="button" class="btn btn-add" id="add-btn">Agregar a la cotización</button>
            </div>
            <p class="add-hint">¿Varios productos? Sumalos a tu cotización y pedí todo junto. <a href="cotizacion.html">Ver mi cotización</a></p>
            <button type="button" class="btn btn-outline btn-block btn-toggle" id="toggle-consulta" aria-expanded="false" aria-controls="consulta-wrap">
              Consultar solo por este producto <span class="chev" aria-hidden="true">▾</span>
            </button>
          </div>

          <div class="consulta-wrap" id="consulta-wrap" hidden>
            ${formHTML({ titulo: "", bajada: "Dejanos tus datos y te respondemos a la brevedad.", boton: "Enviar consulta", conCantidad: true })}
          </div>

          <ul class="perks">
            <li><b>Cotización sin compromiso</b><span>Precio y stock confirmados por WhatsApp</span></li>
            <li><b>Precio por mayor y menor</b><span>Pedí varias unidades o armá tu lista de obra</span></li>
            ${sucs ? `<li><b>Retiro en ${sucs === 1 ? "sucursal" : sucs + " sucursales"}</b><span>${esc((NEG.sucursales || []).map((x) => x.nombre).join(" · "))}</span></li>` : ""}
          </ul>
        </div>
      </div>

      <section class="tabs" id="tabs">
        <div class="tab-list" role="tablist" aria-label="Información del producto">
          <button type="button" role="tab" id="tab-ficha" aria-controls="panel-ficha" aria-selected="true" class="is-on">Ficha técnica</button>
          ${p.descripcion ? `<button type="button" role="tab" id="tab-desc" aria-controls="panel-desc" aria-selected="false" tabindex="-1">Descripción</button>` : ""}
        </div>
        <div class="tab-panel" role="tabpanel" id="panel-ficha" aria-labelledby="tab-ficha">
          <table class="specs"><tbody>
            ${ficha.map(([k, v]) => `<tr>${k ? `<th scope="row">${esc(k)}</th><td>${esc(v)}</td>` : `<td colspan="2">${esc(v)}</td>`}</tr>`).join("")}
          </tbody></table>
        </div>
        ${p.descripcion ? `<div class="tab-panel" role="tabpanel" id="panel-desc" aria-labelledby="tab-desc" hidden><p>${esc(p.descripcion).replace(/\n/g, "<br>")}</p></div>` : ""}
      </section>
      <section class="relacionados" id="relacionados"></section>`;

    // galería: deslizable (scroll-snap) + flechas + miniaturas + teclado
    const galTrack = $("#gal-track", cont);
    const thumbs = [...cont.querySelectorAll(".thumb")];
    const irA = (i) => { i = Math.max(0, Math.min(imgs.length - 1, i)); galTrack.scrollTo({ left: i * galTrack.clientWidth, behavior: "smooth" }); };
    let actual = 0;
    galTrack.addEventListener("scroll", () => {
      const i = Math.round(galTrack.scrollLeft / Math.max(1, galTrack.clientWidth));
      if (i === actual) return;
      actual = i;
      thumbs.forEach((t, j) => { t.classList.toggle("is-on", j === i); t.setAttribute("aria-selected", String(j === i)); });
      const c = $("#gal-count", cont);
      if (c) c.textContent = `${i + 1} / ${imgs.length}`;
    }, { passive: true });
    thumbs.forEach((t) => t.addEventListener("click", () => irA(+t.dataset.i)));
    const prev = $(".gal-prev", cont), next = $(".gal-next", cont);
    if (prev) prev.addEventListener("click", () => irA(actual - 1));
    if (next) next.addEventListener("click", () => irA(actual + 1));
    galTrack.addEventListener("keydown", (e) => { if (e.key === "ArrowLeft") irA(actual - 1); if (e.key === "ArrowRight") irA(actual + 1); });

    // pestañas ficha / descripción
    const tabs = [...cont.querySelectorAll('[role="tab"]')];
    const activar = (t) => tabs.forEach((x) => {
      const on = x === t;
      x.classList.toggle("is-on", on); x.setAttribute("aria-selected", String(on)); x.tabIndex = on ? 0 : -1;
      $("#" + x.getAttribute("aria-controls"), cont).hidden = !on;
    });
    tabs.forEach((t, i) => {
      t.addEventListener("click", () => activar(t));
      t.addEventListener("keydown", (e) => {
        const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (d) { const n = tabs[(i + d + tabs.length) % tabs.length]; activar(n); n.focus(); }
      });
    });

    // agregar a la cotización
    const qty = $("#add-qty");
    cont.querySelectorAll(".qty button").forEach((b) =>
      b.addEventListener("click", () => { qty.value = Math.max(1, Math.min(999, (parseInt(qty.value, 10) || 1) + +b.dataset.q)); })
    );
    $("#add-btn").addEventListener("click", (e) => agregarALista(p, Math.max(1, Math.min(999, parseInt(qty.value, 10) || 1)), e.currentTarget));

    // relacionados
    const rel = productos.filter((x) => x.categoria === p.categoria && x.sku !== p.sku).slice(0, 4);
    if (rel.length) $("#relacionados").innerHTML = `<div class="sec-head"><h2>Más en ${esc(p.categoria)}</h2><a href="index.html?cat=${encodeURIComponent(p.categoria)}">Ver todo →</a></div><div class="grid grid-4">${rel.map((x, i) => card(x, i)).join("")}</div>`;

    // datos estructurados (SEO)
    const ld = document.createElement("script");
    ld.type = "application/ld+json";
    ld.textContent = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "Product",
      name: p.nombre,
      sku: p.sku,
      brand: p.marca ? { "@type": "Brand", name: p.marca } : undefined,
      description: p.descripcion,
      image: p.imagenes.map((u) => imgUrl(u, 1200)),
      offers: p.precio ? { "@type": "Offer", price: p.precio, priceCurrency: CFG.MONEDA || "ARS", availability: p.stock === "no" ? "https://schema.org/OutOfStock" : "https://schema.org/InStock" } : undefined
    });
    document.head.appendChild(ld);

    track("ViewContent", { content_ids: [p.sku], content_type: "product", content_name: p.nombre, value: p.precio || 0, currency: CFG.MONEDA || "ARS" });

    // consulta de un solo producto: el formulario se despliega con el botón
    const tg = $("#toggle-consulta"), wrap = $("#consulta-wrap");
    tg.addEventListener("click", () => {
      const abrir = wrap.hidden;
      wrap.hidden = !abrir;
      tg.setAttribute("aria-expanded", String(abrir));
      tg.classList.toggle("is-open", abrir);
      if (abrir) {
        $("[name=cantidad]", wrap).value = Math.max(1, parseInt($("#add-qty").value, 10) || 1);
        tg.scrollIntoView({ behavior: "smooth", block: "start" });
        setTimeout(() => $("[name=nombre]", wrap).focus({ preventScroll: true }), 350);
      }
    });
    wireForm((fd) => [{ ...p, cant: Math.max(1, parseInt(fd.cantidad, 10) || 1) }], { boton: "Enviar consulta" });
  }

  /* ---------- página: mi cotización ---------- */
  async function initCotizacion() {
    const cont = $("#cotizacion");
    let productos = [];
    try { productos = await cargarProductos(); } catch (e) { /* se muestra con los datos guardados */ }
    productos.forEach((x) => porSku.set(x.sku, x));

    // datos actuales del catálogo (precio, foto) sobre lo guardado
    const itemsActuales = () => cart.get().map((x) => {
      const p = porSku.get(x.sku);
      return p ? { ...p, cant: x.cant } : { sku: x.sku, nombre: x.nombre, precio: x.precio, categoria: "", imagenes: [], marca: "", cant: x.cant };
    });

    function render() {
      const items = itemsActuales();
      if (!items.length) {
        cont.innerHTML = `<div class="empty"><h1>Tu cotización está vacía</h1>
          <p>Agregá los productos que te interesan desde el catálogo y pedí todo junto en una sola consulta.</p>
          <a class="btn" href="index.html">Ir al catálogo</a></div>`;
        return;
      }
      const total = items.reduce((a, x) => a + (x.precio || 0) * x.cant, 0);
      const sinPrecio = items.filter((x) => !x.precio).length;
      const unidades = items.reduce((a, x) => a + x.cant, 0);
      cont.innerHTML = `
        <nav class="crumbs"><a href="index.html">Catálogo</a> <span>/</span> <span>Mi cotización</span></nav>
        <h1 class="page-title">Mi cotización</h1>
        <div class="cot">
          <div class="cot-lista">
            ${items.map((x) => `
              <div class="cot-item" data-sku="${esc(x.sku)}">
                <a class="cot-img" href="${urlProducto(x)}">${imgTag(x.imagenes, x.nombre, 200, "", x.marca || x.categoria)}</a>
                <div class="cot-info">
                  <a class="cot-nombre" href="${urlProducto(x)}">${esc(x.nombre)}</a>
                  <span class="cot-sku">SKU ${esc(x.sku)}${x.precio ? " · " + fmtPrecio(x.precio) + " c/u" : ""}</span>
                  <div class="cot-acc">
                    <div class="qty qty-sm" role="group" aria-label="Cantidad">
                      <button type="button" data-q="-1" aria-label="Restar">−</button>
                      <input type="number" min="1" max="999" value="${x.cant}" inputmode="numeric" aria-label="Cantidad">
                      <button type="button" data-q="1" aria-label="Sumar">+</button>
                    </div>
                    <button type="button" class="cot-quitar">Quitar</button>
                  </div>
                </div>
                <div class="cot-sub">${x.precio ? fmtPrecio(x.precio * x.cant) : '<span class="price-ask">A consultar</span>'}</div>
              </div>`).join("")}
            <div class="cot-total">
              <span>${items.length} ${items.length === 1 ? "producto" : "productos"} · ${unidades} ${unidades === 1 ? "unidad" : "unidades"}</span>
              <span>${total ? `Total estimado <strong>${fmtPrecio(total)}</strong>` : ""}${sinPrecio ? `<small>${total ? "+ " : ""}${sinPrecio} ${sinPrecio === 1 ? "producto" : "productos"} a consultar</small>` : ""}</span>
            </div>
            <a class="cot-seguir" href="index.html">← Seguir agregando productos</a>
          </div>
          <div class="cot-form">
            ${formHTML({ titulo: "Pedir cotización", bajada: "Te respondemos con precio, stock y forma de pago de todo junto.", boton: "Enviar cotización", conCantidad: false, placeholder: "Ej: necesito para 80 m², ¿qué me recomiendan? ¿hacen factura A?" })}
          </div>
        </div>`;

      cont.querySelectorAll(".cot-item").forEach((row) => {
        const s = row.dataset.sku;
        const inp = row.querySelector("input");
        row.querySelectorAll(".qty button").forEach((b) => b.addEventListener("click", () => { cart.setCant(s, (parseInt(inp.value, 10) || 1) + +b.dataset.q); render(); }));
        inp.addEventListener("change", () => { cart.setCant(s, parseInt(inp.value, 10) || 1); render(); });
        row.querySelector(".cot-quitar").addEventListener("click", () => { cart.remove(s); render(); });
      });

      wireForm(() => itemsActuales(), {
        boton: "Enviar cotización",
        url: location.origin + location.pathname.replace(/[^/]*$/, "") ,
        onEnviado: () => { cart.clear(); cont.querySelector(".cot-lista").innerHTML = `<p class="cot-enviada">✓ Cotización enviada. <a href="index.html">Volver al catálogo</a></p>`; }
      });
    }
    render();
    track("InitiateCheckout", { num_items: cart.unidades(), currency: CFG.MONEDA || "ARS" });
  }

  /* ---------- arranque ---------- */
  document.addEventListener("DOMContentLoaded", () => {
    initPixel();
    renderChrome();
    const page = document.body.dataset.page;
    if (page === "catalogo") initCatalogo();
    if (page === "producto") initProducto();
    if (page === "cotizacion") initCotizacion();
    if (page !== "catalogo") cargarProductos().then((ps) => renderCatbar(ps, "")).catch(() => {});
    actualizarContador();
  });

  // expuesto para pruebas
  window.__ra = { driveId, imgUrl, parsePrecio, parseCSV, normalizarProducto };
})();

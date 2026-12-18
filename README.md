# Catálogo online — AMG Pinturerías (MVP)

Catálogo web + lista de cotización por WhatsApp + CRM en Google Sheets para **AMG Pinturerías**
(Güemes 1397, Trinidad, San Juan · WhatsApp 264 672 5205). Plantilla: `cmmansigrowth/raherramientas`.

- Sitio estático, sin build: `index.html` (catálogo), `producto.html` (ficha), `cotizacion.html` (lista).
- Datos: `config.js` (`DATA_SOURCE: "demo"` → `data/productos.json`).
- **Sin precios por ahora**: todos los productos muestran "Consultar precio". Cuando haya lista, se completa la columna Precio en la planilla.
- Planilla: importar `plantilla/catalogo_plantilla.csv`; backend en `apps-script/Code.gs` (ver playbook `catalogo-sheets-crm`).
- Imágenes: `assets/productos/*.svg` son ilustraciones provisorias; reemplazar por fotos reales (link de Drive por foto en la planilla). Los accesorios son de ejemplo.

## Publicar
Cloudflare → Workers & Pages → conectar este repo, sin comando de build, salida `/`. Cada push a `main` publica.

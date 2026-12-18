/**
 * Configuración del catálogo — AMG Pinturerías
 * ------------------------------------------------
 * Este es el ÚNICO archivo que hay que tocar para conectar el sitio
 * con la planilla de Google Sheets del cliente.
 */
window.CATALOGO_CONFIG = {
  // De dónde salen los productos:
  //   "demo"        → usa data/productos.json (productos de ejemplo)
  //   "apps_script" → usa la URL de la Web App de Apps Script (recomendado)
  //   "csv"         → usa la planilla publicada como CSV
  DATA_SOURCE: "apps_script",

  // URL de la Web App de Apps Script (termina en /exec). Se usa para leer
  // productos (si DATA_SOURCE = "apps_script") y SIEMPRE para enviar consultas.
  APPS_SCRIPT_URL: "https://script.google.com/macros/s/AKfycbytbKgkgWI0u5NEmqRxxgNdP14Z8Tke7G0GrAgWmuoKQuxFZe8FV434s1OqIiVPs86u/exec",

  // Solo si DATA_SOURCE = "csv". Lee la PRIMERA hoja de la planilla.
  SHEET_CSV_URL: "",

  // Minutos que el navegador guarda el catálogo antes de volver a pedirlo.
  CACHE_MINUTES: 5,

  // Pixel de Meta (opcional). Si está vacío no se carga.
  META_PIXEL_ID: "",

  MONEDA: "ARS",

  NEGOCIO: {
    nombre: "AMG Pinturerías",
    logo_siglas: "amg",
    logo_texto: "Pinturerías",
    tagline: "Pinturas · Accesorios · Por mayor y menor",
    bajada: "Venta por mayor y menor de pinturas, accesorios y más · Distribuidor oficial Miura · San Juan",
    instagram: "",
    // WhatsApp en formato internacional, sin + ni espacios
    whatsapp: "5492646725205",
    // Vacío ("") = usa el número del negocio. Para pruebas se puede poner otro número.
    whatsapp_pedidos: "",
    sucursales: [
      { nombre: "AMG Pinturerías · Trinidad", direccion: "Güemes 1397, Trinidad, San Juan", telefono: "264 672 5205", mapa: "https://www.google.com/maps/search/?api=1&query=G%C3%BCemes+1397+San+Juan+Argentina" }
    ]
  }
};

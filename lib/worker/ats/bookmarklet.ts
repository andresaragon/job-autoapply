/**
 * Convierte el script de autollenado en la URL de un marcador (bookmarklet),
 * para ejecutarlo con un clic sin abrir la consola del navegador.
 */
export function toBookmarkletUrl(script: string): string {
  // Un suplente Unicode suelto haría fallar encodeURIComponent.
  return `javascript:${encodeURIComponent(script.replace(/\p{Surrogate}/gu, "�"))}`;
}

/** Nombre con el que queda guardado el marcador: es el texto del enlace que se arrastra. */
export function bookmarkletName(company?: string | null): string {
  const name = company?.trim();
  return name ? `⚡ Rellenar: ${name}` : "⚡ Rellenar postulación";
}

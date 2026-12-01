export interface CandidateProfileFields {
  nombre_completo?: string | null;
  telefono?: string | null;
  ubicacion?: string | null;
  linkedin_url?: string | null;
  github_url?: string | null;
  portafolio_url?: string | null;
  perfil_adicional?: string | null;
}

/**
 * Texto del perfil que el worker le pasa a Gemini para rellenar campos libres.
 * Sale siempre del perfil del dueño de la postulación (tabla `profiles` + correo de auth).
 * Devuelve "" si el perfil no tiene nombre: el worker entonces omite el relleno con IA.
 */
export function buildCandidateProfileText(
  profile: CandidateProfileFields | null | undefined,
  email: string,
): string {
  const nombre = profile?.nombre_completo?.trim();
  if (!nombre) return "";

  const lineas: [string, string | null | undefined][] = [
    ["Nombre", nombre],
    ["Email", email],
    ["Teléfono", profile?.telefono],
    ["Ubicación", profile?.ubicacion],
    ["LinkedIn", profile?.linkedin_url],
    ["GitHub", profile?.github_url],
    ["Portafolio", profile?.portafolio_url],
  ];
  const texto = lineas
    .filter(([, v]) => v && String(v).trim())
    .map(([k, v]) => `${k}: ${String(v).trim()}`);

  const adicional = profile?.perfil_adicional?.trim();
  if (adicional) texto.push(adicional);
  return texto.join("\n");
}

import { excluded } from "../services/discovery.js";
const ARABIC_TO_ROMAN = {
  "2": "II",
  "3": "III",
  "4": "IV",
  "5": "V",
};

const ROMAN_TO_ARABIC = {
  II: "2",
  III: "3",
  IV: "4",
  V: "5",
};

const STOPWORDS = new Set([
  "of",
  "the",
  "a",
  "an",
  "and",
  "or",
  "for",
  "in",
  "on",
  "to",
  "de",
  "la",
  "el",
  "los",
  "las",
  "y",
  "en",
  "con",
  "para",
  "edition",
  "edicion",
  "ps5",
  "ps4",
  "playstation",
  "juego",
  "videojuego",
  "lat",
  "latam",
  "sony",
  "std",
  "standard",
  "estandar",
]);

const NON_GAME_PATTERN =
  /\b(funko|pop\s+(?:games|heroes)|amiibo|figura|estatuilla|peluche|polera|tazon|consola|control\s+(?:inalambrico|gta|ps[45])|accesorios|dualsense|lector\s+de\s+disco|lente\s+de\s+realidad|playstation\s+vr2|memoria)\b/i;

const FOREIGN_PLATFORM_PATTERNS = {
  PS5: [
    /\bswitch(?:\s*2)?\b/i,
    /\bnintendo\b/i,
    /\bxbox\b/i,
    /\bxbsx\b/i,
    /\bxb1\b/i,
    /\bpc\b/i,
    /\b(ps3|playstation\s*3)\b/i,
  ],
  PS4: [
    /\bswitch(?:\s*2)?\b/i,
    /\bnintendo\b/i,
    /\bxbox\b/i,
    /\bxbsx\b/i,
    /\bxb1\b/i,
    /\bpc\b/i,
    /\b(ps3|playstation\s*3)\b/i,
  ],
};

const EDITION_PATTERNS = [
  { key: "complete", pattern: /\b(?:complete|edicion\s+completa)\b/i },
  { key: "deluxe", pattern: /\bdeluxe\b/i },
  { key: "ultimate", pattern: /\bultimate\b/i },
  { key: "gold", pattern: /\bgold\b/i },
  { key: "collector", pattern: /\bcollectors?\b/i },
  { key: "goty", pattern: /\b(?:goty|game\s+of\s+the\s+year)\b/i },
  { key: "director", pattern: /\bdirectors?\b/i },
  { key: "definitive", pattern: /\bdefinitive\b/i },
  { key: "remastered", pattern: /\bremastered\b/i },
  { key: "remake", pattern: /\bremake\b/i },
  { key: "anniversary", pattern: /\banniversary\b/i },
  { key: "steelbook", pattern: /\bsteelbook\b/i },
  { key: "limited", pattern: /\b(?:limited|limitada)\b/i },
];

function extractEditions(text) {
  if (!text) return new Set();
  const normalized = normalizeForTokens(text);
  const editions = new Set();

  for (const { key, pattern } of EDITION_PATTERNS) {
    if (pattern.test(normalized)) {
      editions.add(key);
    }
  }

  return editions;
}

export function hasIncompatibleEdition(itemName, game, query) {
  const itemEditions = extractEditions(itemName);
  for (const required of extractEditions(game?.name)) {
    if (!itemEditions.has(required)) return true;
  }

  const allowedEditions = new Set([
    ...extractEditions(game?.name),
    ...extractEditions(query),
  ]);

  for (const edition of itemEditions) {
    if (!allowedEditions.has(edition)) {
      return true;
    }
  }

  return false;
}

function stripDiacritics(text) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function normalizeForTokens(text) {
  return stripDiacritics(text)
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9-]+/g, " ")
    .trim();
}

function swapNumerals(text) {
  let changed = false;
  const swapped = text.replace(/\b(II|III|IV|V|2|3|4|5)\b/g, (token) => {
    const replacement = ARABIC_TO_ROMAN[token] || ROMAN_TO_ARABIC[token];
    if (replacement) {
      changed = true;
      return replacement;
    }
    return token;
  });

  return changed ? swapped : null;
}

function getNumeralEquivalents(token) {
  const upper = token.toUpperCase();
  const equiv = ARABIC_TO_ROMAN[token] || ROMAN_TO_ARABIC[upper];
  return equiv ? [token, equiv.toLowerCase()] : [token];
}

function hasIncompatiblePlatform(itemName, targetPlatform) {
  if (!targetPlatform) return false;
  const platform = targetPlatform.toUpperCase();

  if (platform==="NINTENDO SWITCH" && (!/\bswitch\b/i.test(itemName)||/\bswitch\s*2\b/i.test(itemName))) return true;
  if (platform==="NINTENDO SWITCH 2" && !/\bswitch\s*2\b/i.test(itemName)) return true;
  if (platform==="XBOX SERIES X" && !/\b(xbox\s+series\s+x|xbsx)\b/i.test(itemName)) return true;
  if (platform==="XBOX ONE" && !/\bxbox one\b/i.test(itemName)) return true;
  const foreign = FOREIGN_PLATFORM_PATTERNS[platform] || [];
  if (foreign.some((pattern) => pattern.test(itemName))) {
    return true;
  }

  if (
    platform === "PS5" &&
    /\b(ps4|playstation\s*4)\b/i.test(itemName) &&
    !/\b(ps5|playstation\s*5)\b/i.test(itemName)
  ) {
    return true;
  }

  if (
    platform === "PS4" &&
    /\b(ps5|playstation\s*5)\b/i.test(itemName) &&
    !/\b(ps4|playstation\s*4)\b/i.test(itemName)
  ) {
    return true;
  }

  return false;
}

/**
 * Genera variantes automáticas ligeras a partir de un título base
 * (sin tildes, intercambio arábigo/romano y normalización de guiones).
 */
export function generateTitleVariants(title) {
  if (!title) return [];

  const variants = [];
  const noAccents = stripDiacritics(title);
  if (noAccents !== title) {
    variants.push(noAccents);
  }

  for (const base of [title, noAccents]) {
    const swapped = swapNumerals(base);
    if (swapped) variants.push(swapped);

    if (base.includes("-")) {
      variants.push(base.replace(/-/g, ""));
      variants.push(base.replace(/-/g, " ").replace(/\s+/g, " ").trim());
    }
  }

  return variants;
}

/**
 * Construye la lista ordenada y deduplicada de consultas de búsqueda para un juego:
 * 1. Nombre principal (+ plataforma)
 * 2. Aliases explícitos del catálogo (+ plataforma)
 * 3. Variantes automáticas generadas por reglas (+ plataforma)
 */
export function buildSearchCandidates(game) {
  const platform = game?.platform ? ` ${game.platform}` : "";
  const rawNames = [
    game?.name,
    ...(Array.isArray(game?.aliases) ? game.aliases : []),
    ...generateTitleVariants(game?.name),
  ];

  const seen = new Set();
  const candidates = [];

  for (const raw of rawNames) {
    const clean = typeof raw === "string" ? raw.trim() : "";
    if (!clean) continue;

    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    candidates.push(`${clean}${platform}`.trim());
  }

  return candidates;
}

/**
 * Determina si un resultado de tienda corresponde realmente al juego buscado,
 * descartando relleno del buscador (consolas, figuras, otras plataformas u otros títulos).
 */
export function isRelevantResult(itemName, game, query) {
  if (!itemName || excluded.test(itemName)) return false;

  const targetQuery = query || game?.name || "";
  if (NON_GAME_PATTERN.test(itemName) && !NON_GAME_PATTERN.test(targetQuery)) {
    return false;
  }

  if (hasIncompatiblePlatform(itemName, game?.platform)) {
    return false;
  }

  if (hasIncompatibleEdition(itemName, game, query)) {
    return false;
  }

  // Tokens del ítem separando espacios y guiones, más versión compacta para palabras compuestas
  const normalizedItem = normalizeForTokens(itemName);
  const itemTokens = new Set(
    normalizedItem.split(/[\s-]+/).filter(Boolean)
  );
  const itemJoinedTokens = new Set(
    normalizedItem
      .split(/\s+/)
      .map((t) => t.replace(/-/g, ""))
      .filter(Boolean)
  );

  const queryRawTokens = normalizeForTokens(targetQuery)
    .split(/\s+/)
    .map((t) => t.replace(/^-+|-+$/g, ""))
    .filter(Boolean);

  const requiredTokens = queryRawTokens.filter((token) => {
    const clean = token.replace(/-/g, "");
    return clean && !STOPWORDS.has(clean) && !STOPWORDS.has(token);
  });

  if (requiredTokens.length === 0) return true;

  return requiredTokens.every((token) => {
    if (token.includes("-")) {
      const joined = token.replace(/-/g, "");
      if (itemJoinedTokens.has(joined) || itemTokens.has(joined)) {
        return true;
      }
      const parts = token.split("-").filter((p) => p && !STOPWORDS.has(p));
      return parts.length > 0 && parts.every((p) => itemTokens.has(p));
    }

    const candidates = getNumeralEquivalents(token);
    return candidates.some(
      (c) => itemTokens.has(c) || itemJoinedTokens.has(c)
    );
  });
}

/**
 * Filtra una lista de resultados conservando solo los relevantes para el juego y consulta.
 */
export function filterRelevantResults(results, game, query) {
  if (!Array.isArray(results)) return [];
  return results.filter((item) => isRelevantResult(item?.name, game, query));
}

/**
 * Detecta la condición del producto (nuevo, usado o reacondicionado) a partir del título.
 */
export function detectItemCondition(itemName) {
  if (!itemName) {
    return { condition: "new", conditionLabel: null };
  }

  const normalized = stripDiacritics(itemName);
  if (/\b(reacondicionad[oa]|refurbished)\b/i.test(normalized)) {
    return { condition: "refurbished", conditionLabel: "Reacondicionado" };
  }

  if (/\b(usad[oa]|seminuev[oa]|segunda mano|open[-\s]?box|pre[-\s]?owned)\b/i.test(normalized)) {
    return { condition: "used", conditionLabel: "Usado" };
  }

  return { condition: "new", conditionLabel: null };
}

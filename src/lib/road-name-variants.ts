// Road-name normalization shared between the Overpass and WSDOT LAPR
// intersection paths. Both data sources abbreviate suffixes inconsistently
// ("Rd" vs "Road"), drop direction suffixes ("Kupers Road" vs "Kupers Road
// North"), and format numbers differently ("Seven Springs" vs "7 Springs").
// We expand a user's input into every plausible variant so the upstream
// query catches name drift in either direction.
//
// Route references ("Highway 174", "I-5", "US 2") get a separate expansion
// path that emits all the ref forms OSM and WSDOT use, but never the bare
// number — a 2-3 digit number alone matches half the addresses in the state.

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SUFFIX_ABBREV: Record<string, string> = {
  Road: 'Rd',
  Street: 'St',
  Avenue: 'Ave',
  Boulevard: 'Blvd',
  Drive: 'Dr',
  Lane: 'Ln',
  Highway: 'Hwy',
  Parkway: 'Pkwy',
  Court: 'Ct',
  Circle: 'Cir',
  Trail: 'Trl',
};

const EXPAND_ABBREV: Record<string, string> = Object.fromEntries(
  Object.entries(SUFFIX_ABBREV).map(([full, short]) => [short, full]),
);

const NUMBER_WORDS: Record<string, string> = {
  '1': 'One',
  '2': 'Two',
  '3': 'Three',
  '4': 'Four',
  '5': 'Five',
  '6': 'Six',
  '7': 'Seven',
  '8': 'Eight',
  '9': 'Nine',
  '10': 'Ten',
};

const EXPAND_NUMBERS: Record<string, string> = Object.fromEntries(
  Object.entries(NUMBER_WORDS).map(([num, word]) => [word, num]),
);

const TRAILING_DIRECTION = /\s+(North|South|East|West|N|S|E|W)$/i;

export type RouteKind = 'state' | 'us' | 'interstate';

export interface RouteRef {
  kind: RouteKind;
  number: string;
}

// Strict match on the whole input — partial mid-string matches would
// misclassify names like "Old Highway Rd" or "Highway 5 Cafe".
const INTERSTATE_RE = /^(?:I[-\s]?|Interstate(?:\s+Highway)?\s+)(\d+)$/i;
const US_RE =
  /^(?:US|U\.S\.)(?:[-\s]+(?:Highway|Hwy|Route|Rt|Rte)[-\s]+|[-\s]+|[-\s]*)(\d+)$/i;
const STATE_RE =
  /^(?:WA|SR|State\s+Route|State\s+Highway|State\s+Hwy|Highway|Hwy|Route|Rt|Rte)[-\s]+(\d+)$/i;

export function detectRouteReference(name: string): RouteRef | null {
  const s = name.trim();
  if (!s) return null;
  let m: RegExpExecArray | null;
  if ((m = INTERSTATE_RE.exec(s))) return { kind: 'interstate', number: m[1] };
  if ((m = US_RE.exec(s))) return { kind: 'us', number: m[1] };
  if ((m = STATE_RE.exec(s))) return { kind: 'state', number: m[1] };
  return null;
}

// Cross-variants per route kind. State and US routes share the generic
// "Highway/Hwy/Route N" forms because OSM tags WA state routes that
// way too; interstates don't (you never see "Highway 5" tagging I-5).
function routeReferenceVariants(ref: RouteRef): string[] {
  const n = ref.number;
  switch (ref.kind) {
    case 'state':
      return [
        `WA ${n}`,
        `WA-${n}`,
        `SR ${n}`,
        `SR-${n}`,
        `State Route ${n}`,
        `State Highway ${n}`,
        `State Hwy ${n}`,
        `Highway ${n}`,
        `Hwy ${n}`,
        `Route ${n}`,
      ];
    case 'us':
      return [
        `US ${n}`,
        `US-${n}`,
        `U.S. ${n}`,
        `US Highway ${n}`,
        `US Hwy ${n}`,
        `US Route ${n}`,
        `U.S. Route ${n}`,
        `U.S. Highway ${n}`,
        `Highway ${n}`,
        `Hwy ${n}`,
        `Route ${n}`,
      ];
    case 'interstate':
      return [
        `I-${n}`,
        `I ${n}`,
        `Interstate ${n}`,
        `Interstate Highway ${n}`,
      ];
  }
}

// Variants compound: stripping a direction then abbreviating the suffix
// yields "Kupers Rd" from "Kupers Road North". Route refs short-circuit
// the suffix/number expansion — applying "Highway → Hwy" to "Highway 5"
// would still expand the bare number to "Five" and pollute the pattern.
export function normalizeRoadName(name: string): string[] {
  const base = name.trim();
  if (!base) return [];

  const ref = detectRouteReference(base);
  if (ref) {
    const variants = new Set<string>();
    variants.add(base);
    for (const v of routeReferenceVariants(ref)) variants.add(v);
    return Array.from(variants);
  }

  const variants = new Set<string>();
  variants.add(base);

  const stripped = base.replace(TRAILING_DIRECTION, '').trim();
  if (stripped && stripped !== base) variants.add(stripped);

  for (const v of Array.from(variants)) {
    let abbr = v;
    for (const [full, short] of Object.entries(SUFFIX_ABBREV)) {
      abbr = abbr.replace(new RegExp(`\\b${full}\\b`, 'gi'), short);
    }
    if (abbr !== v) variants.add(abbr);
  }

  for (const v of Array.from(variants)) {
    let full = v;
    for (const [short, long] of Object.entries(EXPAND_ABBREV)) {
      full = full.replace(new RegExp(`\\b${short}\\b`, 'gi'), long);
    }
    if (full !== v) variants.add(full);
  }

  for (const v of Array.from(variants)) {
    let worded = v;
    for (const [num, word] of Object.entries(NUMBER_WORDS)) {
      worded = worded.replace(new RegExp(`\\b${num}\\b`, 'g'), word);
    }
    if (worded !== v) variants.add(worded);
  }

  for (const v of Array.from(variants)) {
    let numeric = v;
    for (const [word, num] of Object.entries(EXPAND_NUMBERS)) {
      numeric = numeric.replace(new RegExp(`\\b${word}\\b`, 'gi'), num);
    }
    if (numeric !== v) variants.add(numeric);
  }

  return Array.from(variants);
}

// Combine all variants of a road into a single regex alternation (OR'd).
export function variantPattern(name: string): string {
  const variants = normalizeRoadName(name);
  if (!variants.length) return escapeRegex(name);
  return variants.map(escapeRegex).join('|');
}

// Plain substring "name contains any variant" check.
export function nameMatchesAnyVariant(name: string, variants: string[]): boolean {
  if (!name) return false;
  const lowered = name.toLowerCase();
  return variants.some((v) => v && lowered.includes(v.toLowerCase()));
}

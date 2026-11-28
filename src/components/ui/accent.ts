const accents = ["wine", "blue", "green", "gold", "purple", "orange"] as const;

/** Picks a stable cover colour for a course from its code. */
export function courseAccent(code: string) {
  let hash = 0;
  for (const character of code) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return accents[hash % accents.length];
}

// Channel-name normalisation used to detect the same channel across sources.
// Quality markers (HD/FHD/UHD/4K/SD) are folded together; timeshift (+1) and
// regional feeds (East/West/Pacific…) are deliberately kept distinct.
const QUALITY = new Set(["hd", "fhd", "uhd", "sd", "4k", "8k", "hevc", "h265", "hdr", "tv"]);

export function normName(name: string, country?: string | null): string {
  // Providers often prefix names with the country ("US - ESPN", "UK: BBC One").
  const stripped = country ? name.replace(new RegExp(`^\\s*(${country}|${country === "gb" ? "uk" : country})\\s*[-:|]\\s*`, "i"), "") : name;
  const base = stripped
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "") // strip diacritics
    .toLowerCase()
    .replace(/\+\s*(\d+)/g, " plus$1 ") // keep timeshift as a token ("+1")
    .replace(/\+/g, " plus ") // "Viva+" is a different channel from "Viva"
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  const tokens = base.split(" ").filter((t) => t && !QUALITY.has(t));
  // "tv" alone would collapse to empty; fall back to the raw tokens.
  return (tokens.length ? tokens : base.split(" ")).join(" ");
}

export function canonicalId(country: string | null, name: string) {
  return `${country ?? "xx"}|${normName(name, country)}`;
}

/** Guess a country from an XMLTV channel id like "BBCOne.uk" or a URL like epg-gb.xml.gz. */
export function guessCountry(url: string): string | null {
  const m = url.match(/(?:epg[-_])([a-z]{2})(?:[._-]|\d)/i) ?? url.match(/[_-]([A-Z]{2})\d*\.xml/);
  return m ? m[1].toLowerCase() : null;
}

/** Display name: drop the provider's country prefix ("US - ", "UK: ") and ".cc" suffix. */
export function cleanName(name: string, country?: string | null) {
  let n = name.trim();
  if (country) {
    const cc = country === "gb" ? "(gb|uk)" : country;
    n = n.replace(new RegExp(`^\\s*${cc}\\s*[-:|]\\s*`, "i"), "").replace(new RegExp(`\\.${cc}$`, "i"), "");
  }
  return n || name;
}

// Words that say nothing about which channel it is; a key made only of these (plus numbers)
// is too generic to merge across countries automatically ("Sport 2", "Channel 1", "One").
const GENERIC = new Set(
  ("tv channel canal kanal chaine sender sport sports news kids music movie movies cinema film films series radio live "
  + "one two three four five six seven eight nine ten plus the de la le el das der die il al info local int international "
  + "net network hd world family life max extra gold premium prime star stars classic action comedy drama").split(" "),
);
/** Strict auto-brand rule: at least one distinctive token of 3+ characters. */
export function isBrandable(key: string) {
  return key.split(" ").some((t) => t.length >= 3 && !GENERIC.has(t) && !/^\d+$/.test(t) && !/^plus\d*$/.test(t));
}

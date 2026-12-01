// XMLTV <category> values are free text in dozens of languages ("Kinder", "סרט", "Deportes").
// Map them onto a small canonical set by keyword; unknown values are dropped (raw text is
// still searchable through the title/description).
const RULES: [string, RegExp][] = [
  ["movie", /\b(movie|film|feature|spielfilm|pel[ií]cula|filme|cin[eé]ma|kino|elokuva|ταινία)|סרט|фильм|кино/iu],
  ["series", /\b(series|serie|serien|s[ée]rie|soap|telenovela|sitcom)|סדר[הו]|сериал/iu],
  ["news", /\b(news|nachrichten|noticias|notizie|nieuws|actualit|journal|informa|politi|current affairs|weather|wetter)|חדשות|новост/iu],
  ["sports", /\b(sport|deporte|esporte|football|soccer|f[uú]tbol|futebol|calcio|hockey|basket|tennis|golf|rugby|cricket|baseball|nfl|nba|mlb|nhl|boxing|wrestling|motorsport|racing|olymp)|ספורט|спорт/iu],
  ["kids", /\b(kids?|kinder|children|child|infantil|enfants|jeunesse|cartoon|bambini|preschool|teen)|ילדים|детск/iu],
  ["documentary", /\b(docu|doku|documental|document|wissen|knowledge|history|histor|natur|nature|tiere|wildlife|science|wissenschaft)|תיעוד|דוקו|документ/iu],
  ["music", /\b(music|musik|m[uú]sica|musique|concert|konzert)|מוזיקה|музык/iu],
  ["comedy", /\b(comed|kom[oö]die|comedia|humor|humour)|קומדיה|комед/iu],
  ["drama", /\b(drama)|דרמה|драма/iu],
  ["crime", /\b(crime|krimi|thriller|policier|mystery|polic[ií]a)|מתח|детектив/iu],
  ["scifi", /\b(sci-?fi|science fiction|fantasy|horror)/iu],
  ["animation", /\b(anim|anime)|אנימציה|мульт/iu],
  ["reality", /\b(reality|doku-soap)/iu],
  ["entertainment", /\b(entertain|unterhaltung|show|variety|talk|quiz|game|magazin|magazine|divertiss|intratten)|בידור|развлек/iu],
  ["lifestyle", /\b(lifestyle|ratgeber|cook|food|cuisine|k[uü]che|travel|reise|home|garden|auto|fashion|health|gesundheit|shopping)|בישול|לייף/iu],
  ["religion", /\b(relig|church|gospel|faith|bible|kirche)|דת/iu],
  ["education", /\b(educat|bildung|learning|school)|חינוך/iu],
  ["adult", /\b(adult|erotic|xxx)/iu],
];

export const GENRES = RULES.map(([g]) => g);

export function canonGenres(raw: string[]): string[] {
  const out = new Set<string>();
  for (const r of raw) for (const [g, re] of RULES) if (re.test(r)) out.add(g);
  return [...out];
}

/**
 * XMLTV has no "type" field; derive one. Evidence order: explicit genre, episode
 * numbering / subtitle (series), a production year on a long programme (movie).
 */
export function kindOf(genres: string[], episode: boolean, subTitle: boolean, year: number | null, minutes: number) {
  if (genres.includes("movie")) return "movie";
  if (genres.includes("series") || episode) return "series";
  if (genres.includes("sports")) return "sports";
  if (genres.includes("news")) return "news";
  if (year && minutes >= 70 && !subTitle) return "movie";
  if (subTitle) return "series";
  return "other";
}

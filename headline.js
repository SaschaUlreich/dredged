// Short headlines like "Graze Brand · Studio Nari", read from the title and the teaser.
// Only what is written there: without a clear hint the title stays and nobody is named.

const ONE = {
  "business-card": "Business card", hero: "Website", stationery: "Stationery", poster: "Poster", outdoor: "Outdoor", packaging: "Packaging",
  signage: "Signage", menu: "Menu", editorial: "Editorial", merch: "Merch", icon: "Icon", motion: "Motion", ticket: "Ticket", vehicle: "Vehicle",
  mobile: "App", social: "Social", space: "Space", website: "Website", typography: "Type", illustration: "Illustration", logo: "Logo",
};
const DOES = "creates?|created|designs?|designed|redesigned|redesigns|gives|gave|rebrands?|rebranded|reimagines|reimagined|develops|developed|has developed|crafts|crafted|builds|built|shaped|shapes|introduces|named and designed|launches|unveils|refreshes|redefines|photographs|partners with|delivers|draws|drew|turned|brings";
const WORK = "identity|branding|rebrand(?:ing)?|brand|logo|packaging|campaign|website|typeface|design|project|calendar|report|system|refresh|portfolio";
const NAME = "(?:\\p{Ll}-?(?=\\p{Lu}))?[\\p{Lu}\\d][\\p{L}\\p{N}&'’+®™._-]*(?: (?:(?:&|\\+|and|zur|of|fnt|x) )?[\\p{Lu}\\d&+][\\p{L}\\p{N}&'’+®™._-]*| fnt){0,4}";
const NOT_A_NAME = /^(the|a|an|this|that|these|how|what|why|when|where|icon|app|logo|logotype|brand|branding|identity|typography|design|new|since|after|in|on|with|it|its|we|he|she|they|ten|top|from|art|exhibition|visual|event|global|bold|studio|website|web|packaging|print|monotone|colou?rful|minimal|dark|light|campaign|the studio|swedish|danish|british|german|dutch|french|spanish|norwegian|australian|american)$|-based$/i;

const words = (text) => (text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").match(/[\p{L}\p{N}]{3,}/gu) ?? []);
const overlaps = (a, b) => words(a).some((word) => words(b).includes(word));
const trim = (name) => name?.replace(/\s+/g, " ").replace(/(?<!\b(?:Ltd|Co|Inc|Dr|St|Mr|Mrs))\. .*$/, "").replace(/['’]s?$/, "").replace(/(?<!\b(?:Ltd|Co|Inc))[.,;:]+$/, "").trim();
const usable = (name) => name && name.length > 1 && name.length < 42 && !NOT_A_NAME.test(name);

function makerIn(text, name) {
  const lead = text.replace(/\b(Reviewed|Opinion|Read Richard|Reviews?)\b.*$/s, "").replace(/\s+/g, " ").trim();
  const from = "(?:(?:the )?(?:[\\p{Lu}][\\p{L}’'-]*(?: [\\p{Lu}][\\p{L}-]*)*-based |(?:[\\p{Lu}][\\p{L}]+ )?(?:(?:design|creative|branding) )?(?:studio|agency|practice|designer|illustrator) ))?";
  const tries = [
    // "Studio Nari's Graze rebrand"
    [new RegExp(`^(${NAME}?)(?:['’]s|(?<=s)['’]) (.{0,60}?\\b(?:${WORK})\\b.*)`, "u"), true],
    // "OPENINGHOURS creates a digital experience for Huddly"
    [new RegExp(`^(?:In \\d{4}, )?(${NAME}) (?:has )?(?:${DOES}) (.*)`, "u"), true],
    // "Icon design by Parakeet", "Logo and menus designed by Colt for …"
    [new RegExp(`\\b(?:design(?:ed)?|branding|identity|created|developed|website|illustration|typography|gestaltet|art direction) by ${from}(${NAME})`, "u"), false],
    // BP&O always ends its teaser with the studio: "… for Bar Reve by Dutchscot."
    [/\b(logo|logotype|identity|branding|packaging)\b/i.test(lead) ? new RegExp(`\\bby ${from}(${NAME})(?= for |[.,;]| in |$)`, "u") : null, false],
  ];
  for (const [rule, needsName] of tries) {
    const hit = rule && lead.match(rule);
    let maker = trim(hit?.[1]);
    // "by Stockholm-based design studio Bedow": the name comes after what it is.
    const after = hit && lead.slice(lead.indexOf(hit[1]) + hit[1].length).match(new RegExp(`^(?:-based)?(?: [\\p{Ll}-]+){0,3} (?:studio|agency|practice|consultancy|designers?|illustrator)s? (${NAME})`, "u"));
    if (after) maker = trim(after[1]);
    if (!usable(maker) || maker.toLowerCase() === name.toLowerCase()) continue;
    if (needsName && (!overlaps(name, hit[2]) || overlaps(name, maker))) continue;
    return maker;
  }
  return text.match(/\bby ([\p{L}&-]{3,})\. Reviewed/u)?.[1] ?? null;
}

function subjectIn(text) {
  const about = [
    new RegExp(`\\b(?:identity|branding|rebrand|packaging|website|campaign|world|experience) for (?:.*?)(${NAME})(?=[,:.]| (?:is|by|at|in|and|makes|finds)\\b|$)`, "u"),
    new RegExp(`(?:${DOES}) (${NAME}?)(?:['’]s)? (?:an?|the|its|new|visual|brand|skincare|[\\p{Ll}]+ identity)\\b`, "u"),
    new RegExp(`['’]s (${NAME})(?: [\\p{Ll}]+){0,3} (?:rebrand|identity|branding|packaging|campaign)`, "u"),
    new RegExp(`\\brebrands (${NAME})`, "u"),
  ];
  for (const rule of about) {
    const name = trim(text.match(rule)?.[1]);
    if (usable(name)) return name;
  }
  return null;
}

// "Koto creates a new visual identity for London's Oxford Street" is about Oxford Street.
function nameIn(title, text) {
  const plain = title.replace(/[.,!]+$/, "").replace(/ (?:Branding|Brand Identity|Rebrand|Rebranding|Brand)$/i, "").trim();
  if (plain.split(" ").length <= 5 && !new RegExp(` (?:${DOES}) `).test(plain)) return { name: plain, sure: true };
  const name = subjectIn(title);
  if (name) return { name, sure: true };
  // A name that the title and the first sentence share, unless it is the one who made it.
  const first = text.split(/(?<=[.!?]) /)[0];
  const maker = makerIn(first, title);
  for (const [found] of title.matchAll(new RegExp(NAME, "gu"))) {
    const name = trim(found);
    if (usable(name) && !/(?:ish|ese|ian)$/.test(name) && name !== maker && first.includes(name) && maker) return { name, sure: true };
  }
  return { name: title, sure: false };
}

function kindOf(item, text) {
  const kind = item.kinds?.find((id) => id !== "motion") ?? item.kinds?.[0];
  if (kind) return ONE[kind];
  if (item.category === "website") return "Website";
  if (/\bcampaign|kampagne/i.test(text)) return "Campaign";
  if (/\btypeface|schrift\b/i.test(text)) return "Typeface";
  if (/\b(re)?brand|\bidentity|corporate design|naming/i.test(text)) return "Brand";
  if (/\bpackaging/i.test(text)) return "Packaging";
  if (/\bwebsite|portfolio/i.test(text)) return "Website";
  if (/\bexhibition|ausstellung/i.test(text)) return "Exhibition";
  return null;
}

// item: { title, text, kinds, category }, known: the studio behind the source, if it shows its own work.
export function headline(item, known = null) {
  const title = item.title.replace(/^(?:Insight|Case study|Work): /i, "");
  const text = item.text ?? "";
  if (item.category === "list" || (item.category === "article" && !known)) return { name: title, what: null, maker: null };
  // Agencies put the client first: "Sixt – How to keep an icon iconic".
  const client = known && item.category !== "article" ? title.match(/^(.{2,30}?) [–-] /)?.[1] : null;
  let { name, sure } = client ? { name: client, sure: true } : nameIn(title, text);
  // A slogan as the title: the teaser says whom it is about.
  if (!known && title.startsWith(name) && item.category === "case-study" && !item.kinds?.length && name.includes(" ") && text && !overlaps(name, text)) {
    const subject = subjectIn(text.split(/(?<=[.!?]) /)[0]);
    if (subject) name = subject;
    else sure = false;
  }
  const maker = known ?? makerIn(text, name) ?? (sure ? makerIn(title, name) ?? makerIn(title.split(": ").at(-1), name) : null);
  const what = sure && item.category !== "article" ? kindOf(item, `${title} ${text}`) ?? (client ? "Campaign" : null) : null;
  return { name, what: what && !words(name).includes(what.toLowerCase()) ? what : null, maker };
}
export const line = ({ name, what, maker }) => [[name, what].filter(Boolean).join(" "), maker].filter(Boolean).join(" · ");

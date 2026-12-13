// Maps Goodreads genres / Open Library subjects to one genre of the
// Reading database's Genre property.
const RULES = [
  ["Graphic novels", /graphic novel|comic|manga/],
  ["Poetry", /poetry|poems/],
  ["Horror", /horror/],
  ["Fantasy", /fantasy|fairy tale|magic/],
  ["Sci-fi", /science fiction|sci[- ]fi|dystopia|cyberpunk|space opera/],
  ["Thriller & mystery", /thriller|mystery|crime|suspense|detective/],
  ["Romance", /romance|love stor/],
  ["Historical fiction", /historical fiction/],
  ["Classics", /^classics?$|classic literature/],
  ["Memoir", /memoir|biograph|autobiograph/],
  ["Design", /\bdesign|typography|architecture|\bart\b|photography|creativity/],
  ["Business", /business|economics|management|entrepreneur|leadership|marketing|finance|money/],
  ["Self-development", /self[- ]help|personal (development|growth)|productivity|spirituality|mindfulness|habit/],
  ["Psychology", /psychology|neuroscience/],
  ["Philosophy", /philosophy|stoicism|ethics/],
  ["Science", /^science$|popular science|physics|biology|astronomy|mathematics|evolution|technology|nature/],
  ["History", /^history$|world history|\bhistory\b(?!.*fiction)/],
  ["Society & politics", /politic|sociology|feminism|social|race|anthropology|journalism|essays/],
  ["Literary fiction", /literary fiction|contemporary fiction|literature/],
  ["Non-fiction", /non-?fiction/],
  ["Fiction", /fiction|novel/],
];
const GENERIC = new Set(["Literary fiction", "Non-fiction", "Fiction"]);

const classify = (label) => {
  const s = label.toLowerCase();
  for (const [g, re] of RULES) if (re.test(s)) return g;
  return null;
};

// Goodreads genres come ordered by votes: take the first specific one.
export function fromOrderedGenres(list) {
  const mapped = list.map(classify).filter(Boolean);
  return mapped.find((g) => !GENERIC.has(g)) || mapped[0] || null;
}

// Open Library subjects are unordered and noisy: take the most frequent.
export function fromSubjects(list) {
  const count = {};
  for (const s of list) {
    const g = classify(s);
    if (g) count[g] = (count[g] || 0) + (GENERIC.has(g) ? 0.5 : 1);
  }
  const best = Object.entries(count).sort((a, b) => b[1] - a[1] || RULES.findIndex((r) => r[0] === a[0]) - RULES.findIndex((r) => r[0] === b[0]))[0];
  return best ? best[0] : null;
}

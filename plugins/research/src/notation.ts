import { z } from "zod";
import { parseHTML } from "linkedom";

export const notationRule = `Preserve the authors' mathematical notation and its local meaning. Copy each complete formula and any symbol definition verbatim from its cited passage, including math delimiters. Keep case, alphabet, typeface, accents, primes, indices, operator order, domains and units. Never rename or decorate a symbol, introduce an alias, simplify an equation, or transfer a definition across scopes, even if mathematically equivalent. Cite the defining sentence as well as the equation when needed. Keep interpretation and implementation identifiers separate from extracted facts. If notation or meaning is ambiguous, damaged or unavailable, report the uncertainty instead of reconstructing it.`;

// Read the TeX before stripping MathML annotations. Concatenating presentation
// tokens loses fractions, indices and other distinctions that prose cannot restore.
export function paperDocument(html: string) {
  const { document } = parseHTML(html);

  for (const node of document.querySelectorAll("script,style,nav")) node.remove();

  for (const math of document.querySelectorAll("math")) {
    const tex = math.querySelector('annotation[encoding="application/x-tex"], annotation[encoding="application/x-latex"]')?.textContent?.trim()
      || math.getAttribute("alttext")?.trim();

    if (tex) math.replaceWith(document.createTextNode(math.getAttribute("display") === "block" ? `\\[${tex}\\]` : `\\(${tex}\\)`));
    else if (math.children.length && !(math.children.length === 1 && math.firstElementChild?.matches("mi,mn"))) math.replaceWith("[math notation unavailable]");
  }

  for (const node of document.querySelectorAll("annotation,annotation-xml")) node.remove();

  return document;
}

const formula = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(?<![\\$])\$[^$\n]+?\$(?!\d)/gu;

// Reviewers select verbatim passages by number. Keep delimiters, whitespace and
// entire TeX expressions intact even when a formula contains sentence punctuation.
export function reviewPassages(text: string) {
  const passages: string[] = [];
  let start = 0;
  let end = 0;

  for (const boundary of text.matchAll(new RegExp(`${formula.source}|(?<break>[.!?]\\s+|\\n+)`, "gu"))) {
    if (!boundary.groups?.break) continue;
    end = boundary.index + boundary[0].length;

    if (end - start >= 160 && end < text.length) {
      passages.push(text.slice(start, end));
      start = end;
    }
  }

  passages.push(text.slice(start));

  return passages;
}

// Identical symbol names in different passages need not have the same meaning.
// Compare only with this field's citations, never a paper-wide symbol inventory.
export function checkNotation(input: z.infer<ReturnType<typeof z.json>> | undefined, evidence: readonly { quote: string }[], verbatim = false) {
  const parsed = z.string().safeParse(input);

  if (!parsed.success) {
    for (const child of Object.values(input ?? {})) checkNotation(child, evidence, verbatim);

    return;
  }

  const value = parsed.data;
  const expressions = value.match(formula) ?? [];
  const exact = (text: string) => evidence.some(e => e.quote.includes(text));

  if (expressions.some(expr => !evidence.some(e => e.quote.match(formula)?.includes(expr))) || (verbatim && expressions.length && !exact(value))) {
    throw new Error("Copy the complete original formula or defining sentence from the cited quote without rewriting it. Keep explanations in the assessment.");
  }

  const prose = value.replace(formula, " ");

  const indexed = /(?<![\p{L}\d_])\p{L}(?:[_^][{\p{L}\d]|[₀-₉⁰-⁹])/u.test(prose);
  const reconstructed = /\\[a-zA-Z]+|\\[()[\]]|\p{L}['′]?\s*=/u.test(prose);

  if (!exact(value) && (indexed || (reconstructed && evidence.some(e => e.quote.match(formula) || e.quote.includes("[math notation unavailable]"))))) {
    throw new Error("Do not reconstruct bare mathematical notation. Copy the delimited notation from the cited quote.");
  }
}
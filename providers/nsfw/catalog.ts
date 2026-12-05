import { sources } from "./sources";

export const catalog = [
  { title: "All Sources", filter: "all" },
  { title: "English Sources", filter: "language:en" },
  { title: "Hindi Sources", filter: "language:hi" },
  { title: "Arabic Sources", filter: "language:ar" },
  { title: "Vietnamese Sources", filter: "language:vi" },
  { title: "Turkish Sources", filter: "language:tr" },
  { title: "Korean Sources", filter: "language:kr" },
  { title: "Portuguese Sources", filter: "language:pt-BR" },
  { title: "Spanish Sources", filter: "language:es" },
];

export const genres = sources.map((source) => ({
  title: source.id,
  filter: `source:${source.id}`,
}));

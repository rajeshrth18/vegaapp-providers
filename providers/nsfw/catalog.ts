import { sources } from "./sources";

export const catalog = sources.map((source) => ({
  title: source.id,
  filter: `source:${source.id}`,
}));

export const genres = catalog;

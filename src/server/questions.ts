import data from "../../data/questions.json";
import type { AnswerType, Category } from "../shared/types";

export interface Pair {
  id: string;
  type: AnswerType;
  a: string;
  b: string;
}

const byCategory = new Map<string, Pair[]>(
  data.categories.map((c) => [c.id, c.pairs as Pair[]]),
);

export const CATEGORIES: Category[] = data.categories.map((c) => ({
  id: c.id,
  name: c.name,
  count: c.pairs.length,
}));

export const pairsIn = (categories: string[]): Pair[] =>
  categories.flatMap((id) => byCategory.get(id) ?? []);

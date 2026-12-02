// Разбор фраз в демо на общем наборе примеров shared/fixtures/phrases.json
import { describe, expect, it } from "vitest";
import fixture from "../../../shared/fixtures/phrases.json";
import { createInitialState, today } from "./data";
import { shiftDays } from "./period";
import { QUESTION, normalize, parse } from "./phrases";

interface Phrase {
  text: string;
  kind: "expense" | "income" | "transfer" | "question";
  amount?: number;
  source?: string;
  target?: string;
  date?: number;
}

const state = createInitialState();
const phrases = fixture.phrases as Phrase[];

describe("разбор фраз в демо", () => {
  it("в наборе есть расходы, доходы, переводы, вопросы и неполные фразы", () => {
    const kinds = new Set(phrases.map((phrase) => phrase.kind));
    expect([...kinds].sort()).toEqual(["expense", "income", "question", "transfer"]);
    expect(phrases.some((phrase) => phrase.amount === 0)).toBe(true);
    expect(phrases.some((phrase) => phrase.kind !== "question" && !phrase.source)).toBe(true);
  });

  for (const phrase of phrases)
    it(phrase.text, () => {
      const question = QUESTION.test(normalize(phrase.text));
      if (phrase.kind === "question") return expect(question).toBe(true);
      expect(question).toBe(false);
      expect(parse(phrase.text, state)).toEqual({
        kind: phrase.kind,
        amount: phrase.amount,
        sourceId: phrase.source,
        targetId: phrase.target,
        date: shiftDays(today, phrase.date ?? 0),
      });
    });
});

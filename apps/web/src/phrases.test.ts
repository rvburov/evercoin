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
      // Магазин из памяти — сверх разбора: он есть не у каждой фразы
      const { place: _place, ...draft } = parse(phrase.text, state);
      expect(draft).toEqual({
        kind: phrase.kind,
        amount: phrase.amount,
        sourceId: phrase.source,
        targetId: phrase.target,
        date: shiftDays(today, phrase.date ?? 0),
      });
    });

  it("магазин: запомненный — со статьей, новый — названием для вопроса", () => {
    const place = state.items.find((item) => item.kind === "expense")!;
    const known = { ...state, memories: [{ id: "m", kind: "expense" as const, name: "Хозмаркет", names: [], itemId: place.id, ask: false, manual: false }] };
    expect(parse("хозмаркет 2300", known)).toMatchObject({ amount: 230000, targetId: place.id, place: "Хозмаркет" });
    expect(parse("Вчера в Лукоморье 450", { ...state, memories: [] })).toMatchObject({ targetId: "", place: "Лукоморье" });
    expect(parse("Лукоморье 450 с карты", { ...state, memories: [] })).toMatchObject({ targetId: "", place: "Лукоморье" });
    expect(parse("Лукоморье 450 наличными", { ...state, memories: [] })).toMatchObject({ place: "Лукоморье" });
    // Спрашивать каждый раз: название есть, статьи нет
    expect(parse("хозмаркет 2300", { ...known, memories: [{ ...known.memories[0]!, itemId: null, ask: true }] })).toMatchObject({ targetId: "", place: "Хозмаркет" });
    // Длинная фраза — не название
    expect(parse("что то непонятное про вчерашний поход 450", { ...state, memories: [] }).place).toBeUndefined();
  });
});

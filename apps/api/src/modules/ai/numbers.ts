// Числа в надиктованной фразе. Одну запись читают две модели: первая пишет
// «42 500», вторая — «сорок две тысячи пятьсот». Числа совпали — верим,
// разошлись — помощник спрашивает, какое верное, и ничего не записывает.

export interface Spoken {
  value: number;
  // Цифры подряд: «MIR 0001» и «ноль ноль ноль один» — одно и то же
  digits: string;
  start: number;
  end: number;
}

// Расхождение: место в первом тексте, как услышала первая модель и как вторая.
// other нет — вторая числа не услышала
export interface Doubt {
  start: number;
  end: number;
  heard: string;
  other?: string;
}

const forms = (entries: [number, string][]) => new Map(entries.flatMap(([value, words]) => words.split(" ").map((word) => [word, value] as const)));
const WORDS = forms([
  [0, "ноль нуль нуля ноля нулей нулевой"],
  [1, "один одна одно одну одного одной одному одним первый первая первое первого первую первой первому первом"],
  [2, "два две двух двум двумя второй вторая второе второго вторую второму втором"],
  [3, "три трех трем тремя третий третья третье третьего третью третьей третьему третьем"],
  [4, "четыре четырех четырем четырьмя четвертый четвертая четвертое четвертого четвертую четвертой четвертому четвертом"],
  [5, "пять пяти пятью пятый пятая пятое пятого пятую пятой пятому пятом"],
  [6, "шесть шести шестью шестой шестая шестое шестого шестую шестому шестом"],
  // «семью» нет: «купил на семью» — не число
  [7, "семь семи седьмой седьмая седьмое седьмого седьмую седьмому седьмом"],
  [8, "восемь восьми восемью восьмой восьмая восьмое восьмого восьмую восьмому восьмом"],
  [9, "девять девяти девятью девятый девятая девятое девятого девятую девятой девятому девятом"],
  [40, "сорок сорока сороковой сорокового"],
  [90, "девяносто девяноста девяностый девяностого"],
  [50, "полтинник"],
  [100, "сто ста сотня сотню сотый сотого"],
  [200, "двести двухсот двумстам"],
  [300, "триста трехсот тремстам"],
  [400, "четыреста четырехсот четыремстам"],
  [500, "пятьсот пятисот пятистам пятихатка пятихатку"],
  [600, "шестьсот шестисот шестистам"],
  [700, "семьсот семисот семистам"],
  [800, "восемьсот восьмисот восьмистам"],
  [900, "девятьсот девятисот девятистам"],
]);
const TEENS = ["десят", "одиннадцат", "двенадцат", "тринадцат", "четырнадцат", "пятнадцат", "шестнадцат", "семнадцат", "восемнадцат", "девятнадцат"];
const ENDING = "(ь|и|ью|ый|ая|ое|ого|ую|ой|ому|ом)";
const TEEN = new RegExp(`^(${TEENS.join("|")})${ENDING}$`);
const TEN = new RegExp(`^(двадцат|тридцат)${ENDING}$`);
const TENS: [RegExp, number][] = [
  [/^(пятьдесят|пятидесят)/, 50],
  [/^(шестьдесят|шестидесят)/, 60],
  [/^(семьдесят|семидесят)/, 70],
  [/^(восемьдесят|восьмидесят)/, 80],
];
const SCALES: [RegExp, number][] = [
  [/^(тысяч(а|и|у|е|ей|ами|ам|ах)?|тыс|тыщ(а|и|у)?|тысячн(ый|ого|ом|ая|ую))$/, 1000],
  [/^(миллион(а|ов|у|ы|ом)?|млн)$/, 1_000_000],
  [/^(миллиард(а|ов|у|ы|ом)?|млрд)$/, 1_000_000_000],
];

// Вторая модель пишет на слух: «сарок», «восимь», «тысеча»
const heardAs = (word: string) => word.replaceAll("о", "а").replaceAll("е", "и");
const BY_EAR = new Map(
  ("один четыре семь восемь девять десять одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать семнадцать восемнадцать " +
    "девятнадцать сорок пятьдесят шестьдесят семьдесят восемьдесят девяносто двести четыреста пятьсот шестьсот семьсот восемьсот девятьсот " +
    "тысяча тысячи тысячу миллион миллиона миллионов").split(" ").map((word) => [heardAs(word), word] as const),
);

function wordValue(word: string): number | undefined {
  const known = WORDS.get(word);
  if (known !== undefined) return known;
  const teen = TEEN.exec(word);
  if (teen) return 10 + TEENS.indexOf(teen[1]!);
  const ten = TEN.exec(word);
  if (ten) return ten[1] === "двадцат" ? 20 : 30;
  return TENS.find(([pattern]) => pattern.test(word))?.[1];
}

// Можно ли продолжить число словом: «сто» + «двадцать» + «пять», но не «сорок» + «двадцать»
function joins(current: number, next: number): boolean {
  if (current === 0 || next === 0) return false;
  if (next >= 100) return false;
  if (next >= 20) return current % 100 === 0;
  if (next >= 10) return current % 100 === 0;
  return current % 10 === 0 && (current % 100 === 0 || current % 100 >= 20);
}

// «1 124», «42 500», «1124,89», слова и прочие знаки
const TOKEN = /(?<![\d.,])\d{1,3}(?:[   ]\d{3})+(?!\d)(?:[.,]\d{1,2}(?!\d))?|\d+(?:[.,]\d{1,2}(?![\d]))?|\p{L}+|[^\s]/gu;

export function spokenNumbers(source: string): Spoken[] {
  const text = source.toLowerCase().replaceAll("ё", "е");
  const tokens = [...text.matchAll(TOKEN)].map((found) => ({ text: BY_EAR.get(heardAs(found[0])) ?? found[0], start: found.index, end: found.index + found[0].length }));
  const found: Spoken[] = [];
  let total = 0;
  let current: number | null = null;
  let raw = "";
  let scale = Infinity;
  let start = -1;
  let end = -1;

  const flush = () => {
    if (start >= 0) {
      const value = Math.round((total + (current ?? 0)) * 100) / 100;
      const whole = Math.trunc(value);
      const part = /[.,](\d+)$/.exec(raw)?.[1] ?? (value === whole ? "" : "5");
      // «1124,89» — это «тысяча сто двадцать четыре» и «восемьдесят девять»
      if (value !== whole || (part && raw)) {
        const point = raw ? end - part.length : end;
        found.push({ value: whole, digits: String(whole), start, end: raw ? point - 1 : end });
        found.push({ value: Number(part), digits: part, start: point, end });
      } else found.push({ value, digits: raw || String(value), start, end });
    }
    total = 0;
    current = null;
    raw = "";
    scale = Infinity;
    start = -1;
  };
  const open = (token: { start: number; end: number }) => {
    if (start < 0) start = token.start;
    end = token.end;
  };

  tokens.forEach((token, index) => {
    const next = tokens[index + 1]?.text;
    if (/^\d/.test(token.text)) {
      const plain = token.text.replace(/[   ]/g, "");
      const value = Number(plain.replace(",", "."));
      // «42 тысячи 500»: цифры продолжают число
      const continues = start >= 0 && current === null && value < scale && !/^0\d/.test(plain) && !/[.,]/.test(plain);
      if (!continues) flush();
      open(token);
      current = value;
      raw = continues ? "" : plain;
      return;
    }
    const factor = SCALES.find(([pattern]) => pattern.test(token.text))?.[1];
    if (factor) {
      if (start >= 0 && (current === null || factor >= scale)) flush();
      open(token);
      total += (current ?? 1) * factor;
      current = null;
        raw = "";
      scale = factor;
      return;
    }
    // «пять с половиной тысяч», «полторы тысячи», «полтысячи»
    if (token.text === "с" && next === "половиной" && current !== null) return;
    if (token.text === "половиной" && current !== null) {
      current += 0.5;
      raw = "";
      end = token.end;
      return;
    }
    if (/^полтор(а|ы)$|^полутора$/.test(token.text) || token.text === "полтысячи") {
      flush();
      open(token);
      current = token.text === "полтысячи" ? 500 : 1.5;
      return;
    }
    // Знак рубля, запятая и точка заканчивают число
    const value = /^\p{L}/u.test(token.text) ? wordValue(token.text) : undefined;
    if (value === undefined) return flush();
    if (start >= 0 && !(current === null ? value < scale && value > 0 : joins(current, value))) flush();
    open(token);
    // «100 сорок»: модель написала половину числа цифрами
    raw = "";
    current = (current ?? 0) + value;
  });
  flush();
  return found;
}

export function spaced(value: string): string {
  return value.length > 4 || (value.length === 4 && !value.startsWith("0")) ? value.replace(/\B(?=(\d{3})+(?!\d))/g, " ") : value;
}
const label = (numbers: Spoken[]) => numbers.map((number) => spaced(number.digits)).join(" и ");
const same = (a: Spoken, b: Spoken) => a.value === b.value;

// Больше вопросов подряд не задаем: проще сказать заново
const MAX_DOUBTS = 3;

// doubts — о чем спросить; unsure — числа не сошлись, но где, не понять:
// пусть решает ИИ, ему уйдут оба текста
export function compareNumbers(text: string, second: string): { doubts: Doubt[]; unsure: boolean } {
  const a = spokenNumbers(text);
  const b = spokenNumbers(second);
  const joined = (list: Spoken[]) => list.map((number) => number.digits).join("");
  if (joined(a) === joined(b)) return { doubts: [], unsure: false };
  let from = 0;
  while (from < a.length && from < b.length && same(a[from]!, b[from]!)) from += 1;
  let tail = 0;
  while (tail < a.length - from && tail < b.length - from && same(a[a.length - 1 - tail]!, b[b.length - 1 - tail]!)) tail += 1;
  const left = a.slice(from, a.length - tail);
  const right = b.slice(from, b.length - tail);
  if (!left.length && !right.length) return { doubts: [], unsure: false };
  if (left.length === right.length) {
    const doubts = left.flatMap((number, index): Doubt[] =>
      same(number, right[index]!) ? [] : [{ start: number.start, end: number.end, heard: label([number]), other: label([right[index]!]) }]);
    return doubts.length <= MAX_DOUBTS ? { doubts, unsure: false } : { doubts: [], unsure: true };
  }
  // «100 и 50» против «150»: числа рядом, между ними только знаки
  const near = left.every((number, index) => !index || /^[\s., и-]*$/i.test(text.slice(left[index - 1]!.end, number.start)));
  if (left.length && right.length && left.length <= 3 && right.length <= 3 && near)
    return { doubts: [{ start: left[0]!.start, end: left.at(-1)!.end, heard: label(left), other: label(right) }], unsure: false };
  // Второе число не услышала одна модель: о мелочи вроде «1» не спрашиваем
  if (left.length === 1 && !right.length && left[0]!.value >= 10)
    return { doubts: [{ start: left[0]!.start, end: left[0]!.end, heard: label(left) }], unsure: false };
  return { doubts: [], unsure: left.length + right.length > 1 || (left[0] ?? right[0])!.value >= 10 };
}

// Ответ на вопрос о числе: кнопка или одно число словами и цифрами.
// Другая фраза — не ответ, null
export function answeredNumber(answer: string, doubt: Doubt): string | null {
  const plain = (value: string) => value.replace(/[\s  ]+/g, " ").trim().toLowerCase();
  for (const option of [doubt.heard, doubt.other]) if (option && plain(option) === plain(answer)) return option;
  const numbers = spokenNumbers(answer);
  if (numbers.length !== 1) return null;
  const rest = plain(answer.slice(0, numbers[0]!.start) + answer.slice(numbers[0]!.end)).replace(/[^\p{L}]+/gu, " ").trim();
  return /^((это|да|нет|верно|правильно|сумма|руб|рубль|рубля|рублей|р|just|it s|rubles?)( |$))*$/.test(rest) ? spaced(numbers[0]!.digits) : null;
}

export const replaceNumber = (text: string, doubt: Doubt, value: string) => text.slice(0, doubt.start) + value + text.slice(doubt.end);

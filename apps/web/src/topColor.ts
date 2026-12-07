// Цвет верха экрана для полосы под часами телефона и заголовка окна
// установленного приложения: берется с того, что сейчас вверху экрана —
// зеленая плашка периода, светлая шапка, а под окном снизу — они же
// с затемнением.
// - theme-color — Chrome на Android, заголовок окна на Windows и macOS;
// - Safari 26 на iPhone — и в браузере, и с экрана «Домой» — theme-color
//   не читает. Полосу под часами он красит в цвет самого верхнего
//   закрепленного элемента у верхнего края: во всю ширину и выше 10 px.
//   Без такого элемента — в цвет фона body, а полосу ниже 11 px читает
//   по пикселям и не обновляет. Такой элемент — #top-strip (style.css):
//   12 px, на экране из них 5, поверх всего, даже затемнения под окном.
//   Однажды прочитанный элемент Safari не перечитывает, поэтому при смене
//   цвета ставим полосу заново;
// - --top-color — фон страницы на телефоне (style.css), запасной источник
//   цвета для Safari
const SCROLL_SAMPLE = 150;

export function watchTopColor(): () => void {
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.append(meta);
  }
  const tag = meta;
  const strip = document.createElement("div");
  strip.id = "top-strip";
  strip.setAttribute("aria-hidden", "true");
  document.body.append(strip);
  let frame = 0;
  let last = "";
  function sample() {
    frame = 0;
    const color = topColor();
    if (!color || color === last) return;
    last = color;
    tag.content = color;
    document.documentElement.style.setProperty("--top-color", color);
    strip.remove();
    document.body.append(strip);
  }
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(sample);
  };
  // Прокрутка — не чаще раза в SCROLL_SAMPLE мс: замер каждый кадр занимает
  // телефон, пока он рисует ленту. Последний замер — после конца прокрутки
  let timer = 0;
  const scrolled = () => {
    if (!timer)
      timer = window.setTimeout(() => {
        timer = 0;
        schedule();
      }, SCROLL_SAMPLE);
  };
  const observer = new MutationObserver(schedule);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class"],
  });
  addEventListener("scroll", scrolled, { capture: true, passive: true });
  addEventListener("resize", schedule);
  schedule();
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    strip.remove();
    removeEventListener("scroll", scrolled, { capture: true });
    removeEventListener("resize", schedule);
  };
}

type Rgba = [number, number, number, number];

// Цвет в точке у верхнего края по центру экрана, как его видно: первый
// непрозрачный фон и поверх него полупрозрачные — затемнение под окном снизу.
// Цвет — в виде #rrggbb: color-mix() браузер отдает как color(srgb …),
// а theme-color на iPhone понимает не всякую запись
export function topColor(): string {
  const layers: Rgba[] = [];
  for (const element of document.elementsFromPoint(innerWidth / 2, 1)) {
    if (element.id === "top-strip") continue;
    const color = toRgba(getComputedStyle(element).backgroundColor);
    if (!color || color[3] === 0) continue;
    layers.push(color);
    if (color[3] < 0.98) continue;
    // Снизу вверх: каждый полупрозрачный слой ложится на то, что под ним
    let [red, green, blue] = color;
    for (const [r, g, b, alpha] of layers.slice(0, -1).reverse()) {
      red = r * alpha + red * (1 - alpha);
      green = g * alpha + green * (1 - alpha);
      blue = b * alpha + blue * (1 - alpha);
    }
    return toHex([red, green, blue]);
  }
  return "";
}

function toHex(parts: number[]): string {
  return "#" + parts.map((part) => Math.round(part).toString(16).padStart(2, "0")).join("");
}

let canvas: CanvasRenderingContext2D | null | undefined;
// Цвет → [r, g, b, a] через холст: так понятна любая запись цвета
function toRgba(color: string): Rgba | null {
  if (!color || color === "transparent") return null;
  if (canvas === undefined)
    canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!canvas) return null;
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = "#000";
  canvas.fillStyle = color;
  canvas.fillRect(0, 0, 1, 1);
  const [red, green, blue, alpha] = canvas.getImageData(0, 0, 1, 1).data;
  return [red, green, blue, alpha / 255];
}

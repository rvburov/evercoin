// Цвет верха экрана для полосы под часами телефона и заголовка окна
// установленного приложения: берется с того, что сейчас вверху экрана —
// зеленая плашка периода, голубые доходы, светлая шапка.
// - theme-color — Chrome на Android, заголовок окна на Windows и macOS;
// - Safari 26 на iPhone theme-color не читает: цвет полосы под часами он берет
//   у закрепленного элемента во всю ширину у верхнего края, а без него
//   показывает размытый край страницы. Такой элемент — #top-strip: сплошная
//   полоса 8 px в цвет верха (стили — style.css). Safari перечитывает цвет,
//   когда полоса появляется, поэтому при смене цвета ставим ее заново;
// - --top-color — фон страницы в приложении с экрана «Домой» (style.css).
// Окна снизу и затемнение под ними пропускаем: их фон полупрозрачный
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
  const observer = new MutationObserver(schedule);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class"],
  });
  addEventListener("scroll", schedule, { capture: true, passive: true });
  addEventListener("resize", schedule);
  schedule();
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    strip.remove();
    removeEventListener("scroll", schedule, { capture: true });
    removeEventListener("resize", schedule);
  };
}

// Первый непрозрачный фон в точке у верхнего края по центру экрана.
// Цвет — в виде #rrggbb: color-mix() браузер отдает как color(srgb …),
// а theme-color на iPhone понимает не всякую запись
export function topColor(): string {
  for (const element of document.elementsFromPoint(innerWidth / 2, 1)) {
    if (element.id === "top-strip") continue;
    const color = toHex(getComputedStyle(element).backgroundColor);
    if (color) return color;
  }
  return "";
}

let canvas: CanvasRenderingContext2D | null | undefined;
// Цвет → #rrggbb, если он непрозрачный; иначе пустая строка
export function toHex(color: string): string {
  if (!color || color === "transparent") return "";
  if (canvas === undefined)
    canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!canvas) return "";
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = "#000";
  canvas.fillStyle = color;
  canvas.fillRect(0, 0, 1, 1);
  const [red, green, blue, alpha] = canvas.getImageData(0, 0, 1, 1).data;
  if (alpha < 250) return "";
  return "#" + [red, green, blue].map((part) => part.toString(16).padStart(2, "0")).join("");
}

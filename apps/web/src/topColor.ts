// Цвет верха экрана для строки состояния телефона и заголовка окна
// установленного приложения: theme-color берется с того, что сейчас вверху
// экрана — зеленая плашка периода, голубые доходы, светлая шапка.
// Строка состояния сплошная, без размытия (стиль default в index.html).
// Окна снизу и затемнение под ними пропускаем: их фон полупрозрачный
export function watchTopColor(): () => void {
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.append(meta);
  }
  const tag = meta;
  let frame = 0;
  let last = "";
  function sample() {
    frame = 0;
    const color = topColor();
    if (!color || color === last) return;
    last = color;
    tag.content = color;
    document.documentElement.style.setProperty("--top-color", color);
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
    removeEventListener("scroll", schedule, { capture: true });
    removeEventListener("resize", schedule);
  };
}

// Первый непрозрачный фон в точке у верхнего края по центру экрана.
// Цвет — в виде #rrggbb: color-mix() браузер отдает как color(srgb …),
// а theme-color на iPhone понимает не всякую запись
export function topColor(): string {
  for (const element of document.elementsFromPoint(innerWidth / 2, 1)) {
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

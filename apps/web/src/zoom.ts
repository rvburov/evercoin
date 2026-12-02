// Масштаб как у приложения: страница не увеличивается щипком, двойным
// нажатием и при нажатии на поле ввода. Поле — maximum-scale=1 в index.html,
// двойное нажатие — touch-action в style.css. Safari на iPhone пропускает
// user-scalable=no ради доступности, поэтому щипок гасим здесь
export function lockZoom() {
  const stop = (event: Event) => event.preventDefault();
  // Жесты Safari: щипок и поворот двумя пальцами
  document.addEventListener("gesturestart", stop, { passive: false });
  document.addEventListener("gesturechange", stop, { passive: false });
  document.addEventListener(
    "touchmove",
    (event) => {
      if (event.touches.length > 1) event.preventDefault();
    },
    { passive: false },
  );
}

// Экран ровно по видимой области (style.css: прокручивается только #root).
// --app-h — высота #root: в приложении с экрана «Домой» на iPhone 100dvh
// бывает выше видимой области на строку состояния, и экран начинал ездить.
// После клавиатуры Safari иногда оставляет страницу сдвинутой — возвращаем
export function lockViewport() {
  const root = document.getElementById("root");
  if (!root) return;
  const measure = () => {
    if (root.clientHeight > 0)
      document.documentElement.style.setProperty("--app-h", `${root.clientHeight}px`);
  };
  measure();
  new ResizeObserver(measure).observe(root);
  let timer = 0;
  const settle = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      const field = document.activeElement;
      if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) return;
      if (scrollX || scrollY) scrollTo(0, 0);
    }, 120);
  };
  document.addEventListener("focusout", settle);
  visualViewport?.addEventListener("resize", settle);
}

// Прокрутка экрана: листается #root, а не страница
export function scrollScreen(top: number | "end", smooth = false) {
  const root = document.getElementById("root");
  if (!root) return;
  root.scrollTo({
    top: top === "end" ? root.scrollHeight : top,
    behavior: smooth ? "smooth" : "auto",
  });
}

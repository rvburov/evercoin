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

// Экран загрузки #boot: выполняется в <head>, до первого кадра (стили — boot.mjs,
// показ и скрытие — src/boot.ts). Отдельный файл, а не код в index.html:
// CSP запрещает встроенные скрипты
(function () {
  // Первый кадр страницы: с него наш экран загрузки виден. С экрана «Домой»
  // на iPhone до него висит заставка iPhone — src/boot.ts держит экран еще 2 с
  requestAnimationFrame(function () {
    window.evercoinBootShown = performance.now();
  });
  // Приложение с экрана «Домой» на iPhone: значок встает туда же, где он на заставке
  // iPhone (public/splash), — на половину высоты экрана от низа страницы (boot.mjs).
  // Высота экрана точная сразу, высота страницы при запуске — нет (src/zoom.ts)
  var standalone =
    navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
  if (standalone && /iPhone|iPod/.test(navigator.userAgent))
    document.documentElement.style.setProperty("--boot-screen-h", screen.height + "px");
})();

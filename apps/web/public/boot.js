// Экран загрузки в приложении с экрана «Домой» на iPhone. Страница там начинается
// под строкой состояния, а заставка iPhone (public/splash) — от верха экрана.
// Значок поднимаем на половину строки состояния: он стоит там же, где на заставке,
// и при открытии не прыгает. Отдельный файл, а не код в index.html: CSP запрещает
// встроенные скрипты. Стили экрана — boot.mjs
(function () {
  if (navigator.standalone !== true) return;
  var bar = screen.height - innerHeight;
  if (bar > 0 && bar < 100)
    document.documentElement.style.setProperty("--boot-shift", bar / 2 + "px");
})();

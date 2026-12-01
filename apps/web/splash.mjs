// Экраны iPhone для заставок запуска с экрана «Домой» (apple-touch-startup-image):
// размер в точках и плотность. PNG делает scripts/gen-icons.mjs,
// ссылки в <head> — vite.config.ts. Без своей заставки iPhone показывает белый экран
export const SPLASH = [
  { width: 440, height: 956, ratio: 3 }, // 16 Pro Max, 17 Pro Max
  { width: 420, height: 912, ratio: 3 }, // Air
  { width: 402, height: 874, ratio: 3 }, // 16 Pro, 17, 17 Pro
  { width: 430, height: 932, ratio: 3 }, // 14 Pro Max, 15 Plus и Pro Max, 16 Plus
  { width: 393, height: 852, ratio: 3 }, // 14 Pro, 15, 15 Pro, 16
  { width: 428, height: 926, ratio: 3 }, // 12 и 13 Pro Max, 14 Plus
  { width: 390, height: 844, ratio: 3 }, // 12, 13, 14, 16e
  { width: 414, height: 896, ratio: 3 }, // XS Max, 11 Pro Max
  { width: 414, height: 896, ratio: 2 }, // XR, 11
  { width: 375, height: 812, ratio: 3 }, // X, XS, 11 Pro, 12 и 13 mini
  { width: 414, height: 736, ratio: 3 }, // 8 Plus
  { width: 375, height: 667, ratio: 2 }, // SE, 8
];

export const splashFile = (screen) =>
  `splash-${screen.width * screen.ratio}x${screen.height * screen.ratio}.png`;

export const splashMedia = (screen) =>
  `screen and (device-width: ${screen.width}px) and (device-height: ${screen.height}px) and (-webkit-device-pixel-ratio: ${screen.ratio}) and (orientation: portrait)`;

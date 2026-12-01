// Типы для splash.mjs: его читают и vite.config.ts, и scripts/gen-icons.mjs
export interface SplashScreen {
  width: number;
  height: number;
  ratio: number;
}
export const SPLASH: SplashScreen[];
export function splashFile(screen: SplashScreen): string;
export function splashMedia(screen: SplashScreen): string;

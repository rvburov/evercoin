import { describe, expect, it } from "vitest";
import { photoScale } from "./photo";

const size = (w: number, h: number, scale: number) => [Math.round(w * scale), Math.round(h * scale)];

describe("размер фото перед отправкой", () => {
  it("снимок камеры — около 2 Мпикс., миниатюра — 420 по короткой стороне", () => {
    const scale = photoScale(3024, 4032);
    expect(size(3024, 4032, scale.full)).toEqual([1225, 1633]);
    expect(size(3024, 4032, scale.thumb)).toEqual([420, 560]);
  });
  it("длинный снимок экрана остается читаемым: ширина не меньше 600", () => {
    const scale = photoScale(1170, 6000);
    const [w, h] = size(1170, 6000, scale.full);
    expect(w).toBeGreaterThan(600);
    expect(h).toBeLessThanOrEqual(3200);
    expect(size(1170, 6000, scale.thumb)[1]).toBe(800);
  });
  it("маленькое не увеличивается", () => {
    expect(photoScale(300, 200)).toEqual({ full: 1, thumb: 1 });
  });
});

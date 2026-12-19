import { describe, expect, it } from "vitest";
import { fileSize, isPdf, keepPreview, photoScale, thumbUrl } from "./photo";

const size = (w: number, h: number, scale: number) => [Math.round(w * scale), Math.round(h * scale)];

describe("размер фото перед отправкой", () => {
  it("хранит только недавние миниатюры, старые открывает с сервера", () => {
    const file = (id: string) => ({ id, kind: "photo" as const, name: "Чек", size: 100 });
    for (let i = 0; i < 20; i++) {
      keepPreview({ file: file(String(i)), preview: `preview-${i}`, data: "", thumb: "" });
    }
    expect(thumbUrl(file("19"))).toBe("preview-19");
    expect(thumbUrl(file("0"))).toBe("/api/v1/me/chat/files/0/thumb");
  });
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

describe("PDF", () => {
  it("узнается по типу или имени", () => {
    expect(isPdf({ type: "application/pdf", name: "выписка" })).toBe(true);
    expect(isPdf({ type: "", name: "Выписка.PDF" })).toBe(true);
    expect(isPdf({ type: "image/jpeg", name: "pdf.jpg" })).toBe(false);
  });
  it("размер — в КБ, с мегабайта — в МБ", () => {
    expect(fileSize(300)).toBe("1 КБ");
    expect(fileSize(240 * 1024)).toBe("240 КБ");
    expect(fileSize(1.25 * 1024 * 1024)).toBe("1,3 МБ");
  });
});

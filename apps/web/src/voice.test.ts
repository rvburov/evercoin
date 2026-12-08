import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVoiceCapture } from "./voice";

class Recorder {
  static isTypeSupported = () => true;
  static latest: Recorder;
  state: RecordingState = "inactive";
  mimeType = "audio/mp4";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onerror: (() => void) | null = null;
  onstop: (() => void) | null = null;

  constructor() {
    Recorder.latest = this;
  }

  start() { this.state = "recording"; }

  stop = vi.fn(() => {
    if (this.state === "inactive") throw new Error("Inactive recorder");
    this.state = "inactive";
  });
}

function setup() {
  const track = Object.assign(new EventTarget(), {
    readyState: "live" as MediaStreamTrackState,
    muted: false,
    getSettings: () => ({ deviceId: "connected-mic" }),
    stop: vi.fn(),
  });
  const media = { getTracks: () => [track], getAudioTracks: () => [track] };
  const devices = Object.assign(new EventTarget(), {
    getUserMedia: vi.fn(async () => media),
    enumerateDevices: vi.fn(async () => [{ kind: "audioinput", deviceId: "connected-mic" }]),
  });
  vi.stubGlobal("navigator", { mediaDevices: devices });
  vi.stubGlobal("MediaRecorder", Recorder);
  const onInterrupt = vi.fn();
  const onResult = vi.fn();
  const options = { useRecorder: true, demo: false, lang: "ru-RU", onTick: vi.fn(), onInterrupt, onResult };
  const session = createVoiceCapture(options);
  return { session, options, track, media, devices, onInterrupt, onResult };
}

describe("захват голоса", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("потеря трека завершает сеанс и освобождает микрофон без отправки", async () => {
    const { session, track, onInterrupt, onResult } = setup();
    session.start();
    await Promise.resolve();
    track.dispatchEvent(new Event("ended"));
    expect(onInterrupt).toHaveBeenCalledExactlyOnceWith("micInterrupted", "");
    expect(track.stop).toHaveBeenCalledOnce();
    expect(Recorder.latest.stop).toHaveBeenCalledOnce();
    expect(onResult).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("выход можно переключить, потеря выбранного входа прерывает запись", async () => {
    const { session, devices, track, onInterrupt } = setup();
    session.start();
    await Promise.resolve();
    devices.dispatchEvent(new Event("devicechange"));
    await Promise.resolve();
    expect(onInterrupt).not.toHaveBeenCalled();
    devices.enumerateDevices.mockResolvedValue([]);
    devices.dispatchEvent(new Event("devicechange"));
    await Promise.resolve();
    expect(onInterrupt).toHaveBeenCalledExactlyOnceWith("micInterrupted", "");
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("после краткого mute запись продолжается, после долгого завершается", async () => {
    const { session, track, onInterrupt, onResult } = setup();
    session.start();
    await Promise.resolve();
    track.dispatchEvent(new Event("mute"));
    vi.advanceTimersByTime(500);
    track.dispatchEvent(new Event("unmute"));
    vi.advanceTimersByTime(3_000);
    expect(onInterrupt).not.toHaveBeenCalled();
    track.dispatchEvent(new Event("mute"));
    vi.advanceTimersByTime(3_000);
    expect(onInterrupt).toHaveBeenCalledExactlyOnceWith("micInterrupted", "");
    expect(onResult).not.toHaveBeenCalled();
  });

  it("отмена не вызывает stop у уже остановленного рекордера", async () => {
    const { session, track, onInterrupt } = setup();
    session.start();
    await Promise.resolve();
    Recorder.latest.state = "inactive";
    session.close();
    expect(Recorder.latest.stop).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(onInterrupt).not.toHaveBeenCalled();
  });

  it("отправка ограничивает ожидание браузерного stop", async () => {
    const { session, track, onInterrupt, onResult } = setup();
    session.start();
    await Promise.resolve();
    session.send();
    vi.advanceTimersByTime(2_000);
    expect(onInterrupt).toHaveBeenCalledExactlyOnceWith("micInterrupted", "");
    expect(track.stop).toHaveBeenCalledOnce();
    expect(onResult).not.toHaveBeenCalled();
  });

  it("явная отправка собирает буфер этого сеанса и освобождает поток", async () => {
    const { session, track, onInterrupt, onResult } = setup();
    session.start();
    await Promise.resolve();
    session.send();
    Recorder.latest.ondataavailable?.({ data: new Blob([new Uint8Array(600)]) });
    Recorder.latest.onstop?.();
    expect(onResult).toHaveBeenCalledExactlyOnceWith({ kind: "audio", audio: expect.any(Blob), seconds: 1 });
    expect(onResult.mock.calls[0]?.[0].audio.size).toBe(600);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(onInterrupt).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("не дожидается бесконечного разрешения, поздний поток сразу освобождается", async () => {
    const { session, media, devices, track, onInterrupt } = setup();
    let allow!: (input: typeof media) => void;
    const permission = new Promise<typeof media>((resolve) => { allow = resolve; });
    devices.getUserMedia.mockReturnValue(permission);
    session.start();
    vi.advanceTimersByTime(20_000);
    expect(onInterrupt).toHaveBeenCalledExactlyOnceWith("noMic", "");
    allow(media);
    await Promise.resolve();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(onInterrupt).toHaveBeenCalledOnce();
  });

  it("отказ в доступе завершает запись, отказ после отмены игнорируется", async () => {
    const { session, options, devices, onInterrupt } = setup();
    let deny!: (error: Error) => void;
    const permission = new Promise<never>((_resolve, reject) => { deny = reject; });
    devices.getUserMedia.mockReturnValue(permission);
    session.start();
    session.close();
    deny(new Error("Permission denied"));
    await Promise.resolve();
    expect(onInterrupt).not.toHaveBeenCalled();
    const next = createVoiceCapture(options);
    next.start();
    await Promise.resolve();
    expect(onInterrupt).toHaveBeenCalledExactlyOnceWith("noMic", "");
  });

  it("автоматическое завершение браузерного распознавания оставляет текст черновиком", () => {
    const { options, onInterrupt, onResult } = setup();
    class Speech {
      static latest: Speech;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onresult: ((event: { results: { transcript: string }[][] }) => void) | null = null;
      start() { this.onstart?.(); }
      abort() { this.onend?.(); }
      constructor() { Speech.latest = this; }
    }
    vi.stubGlobal("window", { SpeechRecognition: Speech });
    const session = createVoiceCapture({ ...options, useRecorder: false });
    session.start();
    Speech.latest.onresult?.({ results: [[{ transcript: "Расход на продукты" }]] });
    Speech.latest.onend?.();
    expect(onInterrupt).toHaveBeenCalledExactlyOnceWith("speechEnded", "Расход на продукты");
    expect(onResult).not.toHaveBeenCalled();
  });
});

// Один сеанс записи: ресурсы и события старого входа не затрагивают новый.
interface Recognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

export type VoiceProblem = "noMic" | "notHeard" | "noSpeech" | "micInterrupted" | "speechEnded";
export type VoiceResult = { seconds: number } & (
  { kind: "audio"; audio: Blob } | { kind: "speech"; text: string } | { kind: "sample" }
);

interface Options {
  useRecorder: boolean;
  demo: boolean;
  lang: string;
  onTick: (seconds: number) => void;
  onInterrupt: (problem: VoiceProblem, draft: string) => void;
  onResult: (result: VoiceResult) => void;
}

const START_WAIT = 20_000;
const STOP_WAIT = 2_000;
const MUTE_WAIT = 3_000;

export function createVoiceCapture(options: Options) {
  let phase: "idle" | "starting" | "recording" | "sending" | "closed" = "idle";
  let recorder: MediaRecorder | undefined;
  let stream: MediaStream | undefined;
  let track: MediaStreamTrack | undefined;
  let speech: Recognition | undefined;
  let heard = "";
  let sample = false;
  let startedAt = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let muted: ReturnType<typeof setTimeout> | undefined;
  const chunks: Blob[] = [];
  const devices = navigator.mediaDevices;

  function begin() {
    if (phase !== "starting") return;
    phase = "recording";
    clearTimeout(deadline);
    startedAt = performance.now();
    timer = setInterval(() => options.onTick(Math.floor((performance.now() - startedAt) / 1000)), 1000);
  }

  function close() {
    if (phase === "closed") return;
    phase = "closed";
    clearTimeout(deadline);
    clearInterval(timer);
    clearTimeout(muted);
    if (track) {
      track.removeEventListener("ended", lost);
      track.removeEventListener("mute", mute);
      track.removeEventListener("unmute", unmute);
      devices?.removeEventListener("devicechange", deviceChanged);
    }
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== "inactive") {
        try { recorder.stop(); } catch { /* Вход мог исчезнуть в момент остановки. */ }
      }
    }
    stream?.getTracks().forEach((entry) => entry.stop());
    if (speech) {
      speech.onstart = null;
      speech.onresult = null;
      speech.onend = null;
      speech.onerror = null;
      try { speech.abort(); } catch { /* Распознавание уже остановилось. */ }
    }
    chunks.length = 0;
  }

  function interrupt(problem: VoiceProblem) {
    if (phase === "closed") return;
    close();
    options.onInterrupt(problem, heard);
  }

  function result(value: { kind: "audio"; audio: Blob } | { kind: "speech"; text: string } | { kind: "sample" }) {
    if (phase === "closed") return;
    const seconds = Math.max(1, Math.floor((performance.now() - startedAt) / 1000));
    close();
    options.onResult({ ...value, seconds });
  }

  function lost() {
    if (phase === "recording") interrupt("micInterrupted");
  }

  function mute() {
    clearTimeout(muted);
    muted = setTimeout(lost, MUTE_WAIT);
  }

  function unmute() {
    clearTimeout(muted);
  }

  function deviceChanged() {
    if (track?.readyState === "ended") return lost();
    const deviceId = track?.getSettings().deviceId;
    if (!deviceId || deviceId === "default") return;
    // Смена выхода или подключение другого микрофона не мешают живому входу.
    void devices.enumerateDevices().then((inputs) => {
      if (!inputs.some((input) => input.kind === "audioinput" && input.deviceId === deviceId)) lost();
    }).catch(() => undefined);
  }

  async function startRecorder(type: string) {
    try {
      const input = await devices.getUserMedia({ audio: true });
      if (phase !== "starting") {
        input.getTracks().forEach((entry) => entry.stop());
        return;
      }
      stream = input;
      track = input.getAudioTracks()[0];
      if (!track || track.readyState === "ended") return interrupt("noMic");
      track.addEventListener("ended", lost);
      track.addEventListener("mute", mute);
      track.addEventListener("unmute", unmute);
      devices.addEventListener("devicechange", deviceChanged);
      recorder = new MediaRecorder(input, { mimeType: type });
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => interrupt("micInterrupted");
      recorder.onstop = () => {
        if (phase !== "sending") return interrupt("micInterrupted");
        const audio = new Blob(chunks, { type: recorder?.mimeType.split(";")[0] });
        if (audio.size < 500) return interrupt("notHeard");
        result({ kind: "audio", audio });
      };
      recorder.start();
      begin();
      if (track.muted) mute();
    } catch {
      interrupt("noMic");
    }
  }

  function speechFailed(problem: VoiceProblem) {
    if (!options.demo) return interrupt(problem);
    // В макете остается пример для браузера без распознавания.
    sample = true;
    begin();
  }

  function finishSpeech() {
    if (heard) result({ kind: "speech", text: heard });
    else if (sample) result({ kind: "sample" });
    else interrupt("notHeard");
  }

  function startSpeech() {
    const browser = window as SpeechWindow;
    const Speech = browser.SpeechRecognition || browser.webkitSpeechRecognition;
    if (!Speech) return speechFailed("noSpeech");
    try {
      speech = new Speech();
      speech.lang = options.lang;
      speech.continuous = true;
      speech.interimResults = false;
      speech.onstart = begin;
      speech.onresult = (event) => {
        heard = Array.from(event.results, (item) => item[0]?.transcript ?? "").join(" ").trim();
      };
      speech.onerror = (event) => speechFailed(
        ["not-allowed", "service-not-allowed", "audio-capture"].includes(event.error ?? "") ? "noMic" : "notHeard",
      );
      speech.onend = () => {
        if (phase === "sending") finishSpeech();
        else if (options.demo) speechFailed("notHeard");
        else interrupt(heard ? "speechEnded" : "notHeard");
      };
      speech.start();
    } catch {
      speechFailed("noSpeech");
    }
  }

  return {
    start() {
      phase = "starting";
      const type = options.useRecorder && typeof MediaRecorder !== "undefined" && typeof devices?.getUserMedia === "function"
        ? ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg"].find((mime) => MediaRecorder.isTypeSupported(mime))
        : undefined;
      deadline = setTimeout(() => type ? interrupt("noMic") : speechFailed("noSpeech"), START_WAIT);
      if (type) void startRecorder(type);
      else startSpeech();
    },
    send() {
      if (phase === "starting") return interrupt("notHeard");
      if (phase !== "recording") return;
      phase = "sending";
      clearInterval(timer);
      deadline = setTimeout(() => recorder ? interrupt("micInterrupted") : finishSpeech(), STOP_WAIT);
      if (recorder) {
        if (recorder.state === "inactive" || track?.readyState === "ended") return interrupt("micInterrupted");
        try { recorder.stop(); } catch { interrupt("micInterrupted"); }
      } else if (speech && !sample) {
        try { speech.stop(); } catch { finishSpeech(); }
      } else finishSpeech();
    },
    close,
  };
}

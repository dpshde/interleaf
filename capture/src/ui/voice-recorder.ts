/**
 * Client-side voice capture:
 * 1. `LiveSpeechTranscriber` — browser-native SpeechRecognition (`$0`, zero download,
 *    streaming live lines on every natural breathing pause, no sign-in required).
 * 2. `VoiceRecorder` — MediaRecorder fallback for browsers without SpeechRecognition.
 */

interface BrowserSpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly 0?: { readonly transcript?: string };
}

interface BrowserSpeechRecognitionEvent {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    [index: number]: BrowserSpeechRecognitionResult;
  };
}

interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((ev: { readonly error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechCtor = new () => BrowserSpeechRecognition;

function getSpeechCtor(): SpeechCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechCtor;
    webkitSpeechRecognition?: SpeechCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export class LiveSpeechTranscriber {
  private rec: BrowserSpeechRecognition | null = null;
  private timerId: number | null = null;
  private startedAt = 0;
  private committedLines: string[] = [];
  private currentInterim = "";
  private stopping = false;

  public isRecording = false;

  static isSupported(): boolean {
    return getSpeechCtor() !== null;
  }

  get transcript(): string {
    const parts = [...this.committedLines];
    if (this.currentInterim.trim()) parts.push(this.currentInterim.trim());
    return parts.join("\n").trim();
  }

  start(callbacks: {
    onTick: (seconds: number) => void;
    onTranscript: (text: string) => void;
    onError: (msg: string) => void;
  }): void {
    const Ctor = getSpeechCtor();
    if (!Ctor) throw new Error("Live browser voice recognition is unavailable.");

    this.committedLines = [];
    this.currentInterim = "";
    this.stopping = false;
    this.isRecording = true;
    this.startedAt = Date.now();

    callbacks.onTick(0);
    this.timerId = window.setInterval(() => {
      callbacks.onTick(Math.floor((Date.now() - this.startedAt) / 1000));
    }, 250);

    const launch = () => {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = navigator.language || "en-US";
      let sessionFinalCount = 0;

      rec.onresult = (ev) => {
        let interim = "";
        for (let i = sessionFinalCount; i < ev.results.length; i++) {
          const item = ev.results[i];
          const text = item?.[0]?.transcript?.trim() ?? "";
          if (!text) continue;
          if (item.isFinal) {
            this.committedLines.push(text);
            sessionFinalCount = i + 1;
          } else {
            interim = interim ? `${interim} ${text}` : text;
          }
        }
        this.currentInterim = interim;
        callbacks.onTranscript(this.transcript);
      };

      rec.onerror = (ev) => {
        const err = ev.error ?? "unknown";
        if (err === "no-speech" || err === "aborted") return;
        this.cleanup();
        callbacks.onError(
          err === "not-allowed" || err === "service-not-allowed"
            ? "Microphone permission was denied."
            : `Voice recognition stopped (${err}).`,
        );
      };

      rec.onend = () => {
        if (!this.stopping && this.isRecording) {
          // Safari/Chrome may auto-stop after long pauses; restart cleanly while user is speaking
          try {
            launch();
            return;
          } catch {
            // Fall through to cleanup
          }
        }
        this.rec = null;
      };

      this.rec = rec;
      rec.start();
    };

    launch();
  }

  stop(): string {
    this.stopping = true;
    const finalText = this.transcript;
    const rec = this.rec;
    this.cleanup();
    try {
      rec?.stop();
    } catch {
      // Ignore already stopped recognizer
    }
    return finalText;
  }

  private cleanup(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.rec = null;
    this.isRecording = false;
  }
}

/** Minimal browser MediaRecorder fallback for browsers without SpeechRecognition. */
export class VoiceRecorder {
  private mediaRecorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private timerId: number | null = null;
  private startedAt = 0;

  public isRecording = false;

  async start(onTick: (seconds: number) => void): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone recording is not supported in this browser.");
    }
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : MediaRecorder.isTypeSupported("audio/mp4")
        ? "audio/mp4"
        : "";
    this.chunks = [];
    this.mediaRecorder = mimeType
      ? new MediaRecorder(this.stream, { mimeType })
      : new MediaRecorder(this.stream);

    this.mediaRecorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) this.chunks.push(ev.data);
    };

    this.startedAt = Date.now();
    this.isRecording = true;
    this.mediaRecorder.start(250);
    onTick(0);
    this.timerId = window.setInterval(() => {
      onTick(Math.floor((Date.now() - this.startedAt) / 1000));
    }, 250);
  }

  async stop(): Promise<Blob> {
    if (!this.mediaRecorder || !this.isRecording) {
      throw new Error("No active recording.");
    }
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    const recorder = this.mediaRecorder;
    const blob = await new Promise<Blob>((resolve) => {
      recorder.onstop = () => {
        resolve(new Blob(this.chunks, { type: recorder.mimeType || "audio/webm" }));
      };
      recorder.stop();
    });
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.mediaRecorder = null;
    this.isRecording = false;
    return blob;
  }
}

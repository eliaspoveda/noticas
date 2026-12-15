package com.grupico.noticas;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.SystemClock;

import java.util.ArrayList;
import java.util.Random;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Short interface sounds, synthesized as packages/board/src/sounds.js synthesizes them with the Web Audio API, so the
 * app ships no audio files and sounds as the WebView app did. Every recipe below mirrors one in sounds.js: keep the
 * two in step. Sound is off until the person turns it on; the board asks once (the "Play sound effects?" notice).
 */
final class Sounds {
    private static final int RATE = 48000;
    private static final float VOLUME = 0.35f;
    // Media volume past this share of its steps no longer makes the sounds louder (as MainActivity did for the WebView).
    private static final float SOUND_CEILING = 0.6f;
    // The moment a completing task's box springs back from its press, when its tick, ripple and sparks start.
    static final float CHECK_RELEASE = 0.034f;
    private static final int[] CLEARED_NOTES = {1046, 1318, 1568, 2093};
    private static final float CLEARED_STEP = 0.07f;
    static final int CLEARED_PAUSE_MS = 450;
    private static final int[] STREAK_NOTES = {1568, 1760, 2093, 2349, 2637, 3136};
    private static final long STREAK_MS = 1200;
    static final int THEME_REVEAL_MS = 1200;
    static final int SHARE_INVITE_DELAY_MS = 260;
    private static final int SHARE_INVITE_STEP_MS = 140;
    private static final int SHARE_INVITE_PULSE_MS = 800;
    // After this long without a sound the audio device is released, which saves battery; the next sound wakes it.
    private static final long IDLE_MS = 4000;
    private static final int CHUNK = 240;

    private static final Object lock = new Object();
    private static final ArrayList<Voice> voices = new ArrayList<>();
    private static final Random random = new Random();
    private static final ExecutorService synthExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "noticas-sounds-synth");
        t.setDaemon(true);
        return t;
    });
    private static AudioTrack track;
    private static Thread mixer;
    private static long lastSoundAt;
    private static volatile boolean enabled;
    private static volatile float level = 1f;
    private static AudioManager audioManager;
    private static int streakStep = -1;
    private static long streakAt = Long.MIN_VALUE / 2;

    private Sounds() {}

    private static final class Voice {
        final float[] samples;
        int position;
        // Where the sound ends: its last sample, or sooner once it is stopped.
        int end;
        Voice(float[] samples) { this.samples = samples; this.end = samples.length; }
    }

    static void init(Context context) {
        if (audioManager == null) audioManager = context.getApplicationContext().getSystemService(AudioManager.class);
    }

    static void setEnabled(boolean on) { enabled = on; }

    static boolean enabled() { return enabled; }

    /** Plays the named sound now, if sounds are on. */
    static void play(String name) { play(name, 0, null); }

    /** Plays the named sound after delayMs, for an animation that starts later. */
    static void play(String name, int delayMs) { play(name, delayMs, null); }

    static void play(String name, int delayMs, String detail) {
        playStoppable(name, delayMs, detail);
    }

    /**
     * Plays the named sound as play does, and returns what stops it: it fades out over 80ms (as stopping one does in
     * sounds.js), or never starts if it hasn't yet.
     */
    static Runnable playStoppable(String name, int delayMs, String detail) {
        if (!enabled) return () -> {};
        AtomicBoolean cancelled = new AtomicBoolean(false);
        Voice[] holder = new Voice[1];
        synthExecutor.execute(() -> {
            if (cancelled.get() || !enabled) return;
            try {
                Synth synth = new Synth(delayMs / 1000f);
                if (!render(synth, name, detail)) return;
                float[] samples = synth.finish(VOLUME * currentLevel());
                if (cancelled.get()) return;
                Voice voice = new Voice(samples);
                synchronized (lock) {
                    if (cancelled.get()) return;
                    holder[0] = voice;
                    voices.add(voice);
                    lastSoundAt = SystemClock.uptimeMillis();
                    ensureMixer();
                    lock.notifyAll();
                }
            } catch (RuntimeException ignored) {
                // Sound is never required for an interaction.
            }
        });
        return () -> {
            cancelled.set(true);
            Voice v;
            synchronized (lock) {
                v = holder[0];
            }
            if (v != null) stop(v);
        };
    }

    private static void stop(Voice voice) {
        synchronized (lock) {
            int from = voice.position;
            int end = Math.min(voice.end, from + RATE * 80 / 1000);
            float tau = RATE * 0.015f;
            for (int i = from; i < end; i++) voice.samples[i] *= (float) Math.exp(-(i - from) / tau);
            voice.end = end;
        }
    }

    /** Wakes the audio as a press begins, so the sound for the tap that follows starts on time. */
    static void prime() {
        if (!enabled) return;
        synchronized (lock) {
            lastSoundAt = SystemClock.uptimeMillis();
            ensureMixer();
            lock.notifyAll();
        }
    }

    /** Releases the audio device at once, as the web app does when the page is hidden. */
    static void release() {
        synchronized (lock) {
            lastSoundAt = 0;
            voices.clear();
            lock.notifyAll();
        }
    }

    static void endStreak() {
        streakStep = -1;
        streakAt = Long.MIN_VALUE / 2;
    }

    // The ring for this completion: the next note up while a run is going, else the first.
    private static int streakNote(float delay) {
        long now = SystemClock.uptimeMillis() + (long) (delay * 1000);
        streakStep = now - streakAt < STREAK_MS ? Math.min(streakStep + 1, STREAK_NOTES.length - 1) : 0;
        streakAt = now;
        return STREAK_NOTES[streakStep];
    }

    // The gain that brings media volume above the ceiling back down to the ceiling's loudness.
    private static float currentLevel() {
        AudioManager audio = audioManager;
        if (audio == null) return 1f;
        int stream = AudioManager.STREAM_MUSIC;
        int max = audio.getStreamMaxVolume(stream);
        int index = audio.getStreamVolume(stream);
        int ceiling = Math.round(max * SOUND_CEILING);
        if (max <= 0 || index <= ceiling) return 1f;
        float overDb;
        try {
            overDb = audio.getStreamVolumeDb(stream, index, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
                    - audio.getStreamVolumeDb(stream, ceiling, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER);
        } catch (IllegalArgumentException unsupported) {
            overDb = Float.NaN;
        }
        if (Float.isNaN(overDb) || Float.isInfinite(overDb)) overDb = 45f * (index - ceiling) / max;
        level = (float) Math.pow(10, -Math.max(0, overDb) / 20);
        return level;
    }

    private static void ensureMixer() {
        if (mixer != null && mixer.isAlive()) return;
        mixer = new Thread(Sounds::mix, "noticas-sounds");
        mixer.setPriority(Thread.MAX_PRIORITY);
        mixer.setDaemon(true);
        mixer.start();
    }

    private static AudioTrack openTrack() {
        int min = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_FLOAT);
        return new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build())
                .setAudioFormat(new AudioFormat.Builder()
                        .setSampleRate(RATE)
                        .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build())
                .setBufferSizeInBytes(Math.max(min, CHUNK * 4 * 4))
                .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build();
    }

    // Writes the playing sounds to the audio device, and silence between them while the device stays awake.
    private static void mix() {
        float[] buffer = new float[CHUNK];
        try {
            while (true) {
                synchronized (lock) {
                    while (voices.isEmpty() && SystemClock.uptimeMillis() - lastSoundAt > IDLE_MS) {
                        if (track != null) {
                            track.pause();
                            track.flush();
                            track.release();
                            track = null;
                        }
                        try { lock.wait(); } catch (InterruptedException e) { return; }
                    }
                    if (track == null) {
                        track = openTrack();
                        track.play();
                    }
                    java.util.Arrays.fill(buffer, 0f);
                    for (int v = voices.size() - 1; v >= 0; v--) {
                        Voice voice = voices.get(v);
                        int n = Math.max(0, Math.min(CHUNK, voice.end - voice.position));
                        for (int i = 0; i < n; i++) buffer[i] += voice.samples[voice.position + i];
                        voice.position += n;
                        if (voice.position >= voice.end) voices.remove(v);
                    }
                    if (!voices.isEmpty()) lastSoundAt = SystemClock.uptimeMillis();
                }
                for (int i = 0; i < CHUNK; i++) buffer[i] = Math.max(-1f, Math.min(1f, buffer[i]));
                AudioTrack out = track;
                if (out != null) out.write(buffer, 0, CHUNK, AudioTrack.WRITE_BLOCKING);
            }
        } catch (RuntimeException ignored) {
            synchronized (lock) {
                if (track != null) {
                    try { track.release(); } catch (RuntimeException ignoredToo) { /* Already gone. */ }
                    track = null;
                }
                voices.clear();
            }
        }
    }

    /** A sound being drawn into a buffer of samples, as Web Audio would play it. */
    private static final class Synth {
        private final float delay;
        private float[] out = new float[RATE / 2];

        Synth(float delay) { this.delay = delay; }

        private void ensure(int length) {
            if (length <= out.length) return;
            float[] grown = new float[Math.max(length, out.length * 2)];
            System.arraycopy(out, 0, grown, 0, out.length);
            out = grown;
        }

        private int end;

        float[] finish(float gain) {
            float[] result = new float[end];
            for (int i = 0; i < end; i++) result[i] = out[i] * gain;
            return result;
        }

        // Web Audio's exponentialRampToValueAtTime from 0.0001 to peak over attack, then back to 0.0001 at length.
        private static float envelope(float t, float peak, float attack, float length) {
            if (t < 0) return 0f;
            if (t < attack) return (float) (0.0001 * Math.pow(peak / 0.0001, t / attack));
            if (t < length) return (float) (peak * Math.pow(0.0001 / peak, (t - attack) / (length - attack)));
            return 0.0001f;
        }

        void tone(float at, String type, float from, float to, float length, float glide, float gain, float attack) {
            int start = Math.round((at + delay) * RATE);
            int count = Math.round((length + 0.02f) * RATE);
            ensure(start + count);
            double phase = 0;
            boolean triangle = "triangle".equals(type);
            for (int i = 0; i < count; i++) {
                float t = i / (float) RATE;
                double hz = to == from || t >= glide ? (t >= glide ? to : from) : from * Math.pow(to / from, t / glide);
                double value;
                if (triangle) {
                    double p = phase / (2 * Math.PI);
                    p -= Math.floor(p);
                    value = p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4;
                } else {
                    value = Math.sin(phase);
                }
                out[start + i] += (float) (value * envelope(t, gain, attack, length));
                phase += 2 * Math.PI * hz / RATE;
            }
            end = Math.max(end, start + count);
        }

        void tone(float at, String type, float from, float to, float length, float gain, float attack) {
            tone(at, type, from, to, length, length, gain, attack);
        }

        void whoosh(float at, float from, float to, float length, float gain, float q, float attack) {
            int start = Math.round((at + delay) * RATE);
            int count = Math.round((length + 0.02f) * RATE);
            ensure(start + count);
            double x1 = 0, x2 = 0, y1 = 0, y2 = 0;
            for (int i = 0; i < count; i++) {
                float t = i / (float) RATE;
                double hz = t >= length ? to : from * Math.pow(to / from, t / length);
                double w0 = 2 * Math.PI * Math.min(hz, RATE / 2.0 - 1) / RATE;
                double alpha = Math.sin(w0) / (2 * q);
                double a0 = 1 + alpha;
                double b0 = alpha / a0, b2 = -alpha / a0, a1 = -2 * Math.cos(w0) / a0, a2 = (1 - alpha) / a0;
                double x = random.nextFloat() * 2 - 1;
                double y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
                x2 = x1; x1 = x; y2 = y1; y1 = y;
                out[start + i] += (float) (y * envelope(t, gain, attack, length));
            }
            end = Math.max(end, start + count);
        }

        void whoosh(float at, float from, float to, float length, float gain, float q) {
            whoosh(at, from, to, length, gain, q, length * 0.3f);
        }

        // A brush of air that lasts as long as an animation on cubic-bezier(x1,y1,x2,y2) and moves with it.
        void sweep(float x1, float y1, float x2, float y2, float length, float from, float to, float gain, float q) {
            int steps = 64;
            double[] progress = new double[steps];
            double[] speed = new double[steps];
            double fastest = 0;
            for (int k = 0; k < steps; k++) {
                double time = k / (double) (steps - 1);
                double low = 0, high = 1;
                for (int s = 0; s < 30; s++) {
                    double mid = (low + high) / 2;
                    if (bez(x1, x2, mid) < time) low = mid; else high = mid;
                }
                double s = (low + high) / 2;
                double dx = bezSlope(x1, x2, s);
                progress[k] = bez(y1, y2, s);
                speed[k] = dx > 1e-6 ? bezSlope(y1, y2, s) / dx : 0;
                fastest = Math.max(fastest, speed[k]);
            }
            int start = Math.round(delay * RATE);
            int count = Math.round(length * RATE);
            ensure(start + count);
            double x1s = 0, x2s = 0, y1s = 0, y2s = 0;
            for (int i = 0; i < count; i++) {
                double pos = i / (double) count * (steps - 1);
                int k = Math.min(steps - 2, (int) pos);
                double f = pos - k;
                double p = progress[k] + (progress[k + 1] - progress[k]) * f;
                double sp = speed[k] + (speed[k + 1] - speed[k]) * f;
                double hz = from * Math.pow(to / from, p);
                double w0 = 2 * Math.PI * hz / RATE;
                double alpha = Math.sin(w0) / (2 * q);
                double a0 = 1 + alpha;
                double x = random.nextFloat() * 2 - 1;
                double y = (alpha / a0) * x - (alpha / a0) * x2s + (2 * Math.cos(w0) / a0) * y1s - ((1 - alpha) / a0) * y2s;
                x2s = x1s; x1s = x; y2s = y1s; y1s = y;
                out[start + i] += (float) (y * gain * sp / fastest);
            }
            end = Math.max(end, start + count);
        }

        private static double bez(double a, double b, double s) {
            return 3 * a * s * (1 - s) * (1 - s) + 3 * b * s * s * (1 - s) + s * s * s;
        }

        private static double bezSlope(double a, double b, double s) {
            return 3 * a * (1 - s) * (1 - s) + 6 * (b - a) * s * (1 - s) + 3 * (1 - b) * s * s;
        }
    }

    private static void ticks(Synth s, boolean opening, float gap) {
        float first = opening ? 1900 : 2500, second = opening ? 2500 : 1900;
        float softer = opening ? 0 : 0.02f;
        s.tone(0, "sine", first, first, 0.014f, 0.16f - softer, 0.001f);
        s.tone(gap, "sine", second, second, 0.018f, 0.18f - softer, 0.001f);
    }

    private static void clicks(Synth s, boolean opening, float gap) {
        float first = opening ? 1500 : 2300, second = opening ? 2300 : 1500;
        float softer = opening ? 0 : 0.03f;
        float[][] pairs = {{0, first}, {gap, second}};
        for (float[] pair : pairs) {
            float at = pair[0], from = pair[1];
            s.tone(at, "sine", from, from * 0.85f, 0.012f, 0.24f - softer, 0.001f);
            s.whoosh(at, from * 2.4f, from * 2, 0.01f, 0.2f - softer, 1.6f, 0.001f);
        }
    }

    private static void tap(Synth s) {
        s.tone(0, "triangle", 1046, 1046, 0.04f, 0.25f, 0.004f);
    }

    private static void chime(Synth s) {
        int hz = streakNote(s.delay);
        float softer = 1 - streakStep * 0.06f;
        s.tone(CHECK_RELEASE, "triangle", hz, hz, 0.26f, 0.45f * softer, 0.003f);
        s.tone(CHECK_RELEASE, "sine", hz * 2, hz * 2, 0.12f, 0.08f * softer * softer, 0.003f);
    }

    private static void clearedRun(Synth s) {
        endStreak();
        for (int i = 0; i < CLEARED_NOTES.length; i++) {
            boolean last = i == CLEARED_NOTES.length - 1;
            s.tone(CHECK_RELEASE + i * CLEARED_STEP, "triangle", CLEARED_NOTES[i], CLEARED_NOTES[i],
                    last ? 0.5f : 0.12f, last ? 0.42f : 0.32f, 0.003f);
        }
        s.tone(CHECK_RELEASE + (CLEARED_NOTES.length - 1) * CLEARED_STEP, "sine", 4186, 4186, 0.3f, 0.06f, 0.003f);
    }

    private static boolean render(Synth s, String name, String detail) {
        switch (name) {
            case "complete": tap(s); chime(s); return true;
            case "chime": chime(s); return true;
            case "cleared": tap(s); clearedRun(s); return true;
            case "clearedRun": clearedRun(s); return true;
            case "reopen":
                endStreak();
                s.tone(0, "triangle", 784, 392, 0.26f, 0.2f, 0.3f, 0.008f);
                return true;
            case "addOpen":
                s.tone(0, "sine", 520, 1100, 0.075f, 0.025f, 0.5f, 0.002f);
                s.tone(0, "sine", 1040, 2200, 0.035f, 0.025f, 0.08f, 0.002f);
                s.whoosh(0, 3000, 2400, 0.015f, 0.12f, 1.4f, 0.001f);
                return true;
            case "add": s.tone(0, "sine", 420, 960, 0.07f, 0.55f, 0.004f); return true;
            case "delete": s.whoosh(0, 2600, 600, 0.22f, 0.5f, 1.2f, 0.02f); return true;
            case "undo": endStreak(); s.whoosh(0, 500, 2400, 0.16f, 0.45f, 1.2f); return true;
            case "drop":
                s.tone(0, "sine", 1800, 1200, 0.025f, 0.35f, 0.001f);
                s.whoosh(0, 4000, 3000, 0.02f, 0.5f, 1.5f, 0.001f);
                return true;
            case "listDrop":
                s.tone(0, "sine", 340, 210, 0.08f, 0.05f, 0.55f, 0.002f);
                s.tone(0, "sine", 680, 420, 0.04f, 0.04f, 0.12f, 0.002f);
                s.whoosh(0, 1400, 700, 0.05f, 0.3f, 0.9f, 0.002f);
                return true;
            case "listAdd":
                s.tone(0, "sine", 260, 620, 0.18f, 0.12f, 0.5f, 0.005f);
                s.tone(0, "sine", 520, 1240, 0.14f, 0.12f, 0.14f, 0.005f);
                return true;
            case "listDelete":
                s.tone(0, "sine", 620, 260, 0.18f, 0.16f, 0.45f, 0.005f);
                s.tone(0, "sine", 1240, 520, 0.12f, 0.16f, 0.12f, 0.005f);
                s.whoosh(0, 1800, 400, 0.18f, 0.22f, 1.2f);
                return true;
            case "categoryAdd":
                s.tone(0, "sine", 196, 466, 0.24f, 0.14f, 0.45f, 0.005f);
                s.tone(0, "sine", 294, 698, 0.22f, 0.14f, 0.22f, 0.005f);
                s.tone(0, "sine", 392, 932, 0.16f, 0.14f, 0.1f, 0.005f);
                return true;
            case "categoryDelete":
                s.tone(0, "sine", 466, 196, 0.22f, 0.18f, 0.4f, 0.005f);
                s.tone(0, "sine", 698, 294, 0.2f, 0.18f, 0.2f, 0.005f);
                s.whoosh(0, 1600, 300, 0.2f, 0.22f, 1.2f);
                return true;
            case "image":
                s.whoosh(0, 1400, 3600, 0.07f, 0.28f, 1f, 0.02f);
                s.tone(0.05f, "triangle", 1318, 1318, 0.12f, 0.3f, 0.003f);
                s.tone(0.1f, "triangle", 1976, 1976, 0.22f, 0.26f, 0.003f);
                return true;
            case "imageRemove":
                s.tone(0, "triangle", 1976, 1976, 0.1f, 0.22f, 0.003f);
                s.tone(0.06f, "triangle", 1318, 1318, 0.16f, 0.2f, 0.003f);
                s.whoosh(0.08f, 3200, 1100, 0.09f, 0.22f, 1f, 0.01f);
                return true;
            case "bladeOpen": s.whoosh(0, 600, 1900, 0.2f, 0.26f, 0.9f, 0.025f); return true;
            case "bladeClose": s.whoosh(0, 1900, 600, 0.18f, 0.24f, 0.9f, 0.12f); return true;
            case "completedOpen": clicks(s, true, 0.22f); return true;
            case "completedClose": clicks(s, false, 0.19f); return true;
            case "searchOpen": ticks(s, true, 0.13f); return true;
            case "searchClose": ticks(s, false, 0.14f); return true;
            case "switchOn":
                s.tone(0, "sine", 1700, 1700, 0.008f, 0.16f, 0.001f);
                s.tone(0.018f, "sine", 2700, 2400, 0.022f, 0.22f, 0.001f);
                s.whoosh(0.018f, 5200, 4200, 0.012f, 0.18f, 1.6f, 0.001f);
                return true;
            case "switchOff":
                s.tone(0, "sine", 2400, 2400, 0.008f, 0.14f, 0.001f);
                s.tone(0.018f, "sine", 1500, 1300, 0.022f, 0.18f, 0.001f);
                s.whoosh(0.018f, 3200, 2600, 0.012f, 0.14f, 1.6f, 0.001f);
                return true;
            case "choose":
                s.tone(0, "sine", 2300, 2100, 0.016f, 0.2f, 0.001f);
                s.whoosh(0, 5000, 4400, 0.01f, 0.12f, 1.6f, 0.001f);
                return true;
            case "themeReveal": {
                float from = 900, to = 1400;
                if ("lighter".equals(detail)) { from = 500; to = 2400; }
                else if ("darker".equals(detail)) { from = 2400; to = 500; }
                float length = THEME_REVEAL_MS / 1000f;
                s.sweep(0.4f, 0, 0.2f, 1, length, from, to, 0.055f, 0.8f);
                s.sweep(0.4f, 0, 0.2f, 1, length, from * 2.6f, to * 2.6f, 0.008f, 1.1f);
                return true;
            }
            case "move": s.tone(0, "sine", 1200, 480, 0.13f, 0.4f, 0.006f); return true;
            case "shareInvite": {
                float step = SHARE_INVITE_STEP_MS / 1000f;
                float tail = (SHARE_INVITE_PULSE_MS - SHARE_INVITE_STEP_MS) / 1000f;
                s.tone(0, "sine", 784, 784, 0.28f, 0.34f, 0.006f);
                s.tone(0, "sine", 1568, 1568, 0.14f, 0.07f, 0.004f);
                s.tone(step, "sine", 1046, 1046, tail, 0.4f, 0.006f);
                s.tone(step, "sine", 2093, 2093, 0.28f, 0.08f, 0.004f);
                return true;
            }
            default:
                return false;
        }
    }
}

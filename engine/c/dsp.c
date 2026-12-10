/* DAWG Studio engine spike: dsp.c (MIT)
 *
 * A polyphonic synth voice with its own sample-accurate sequencer. No libc, no
 * allocation after load, plain C ABI: built to run inside an AudioWorklet.
 *
 * It mirrors the Init synth preset of src/js/02-audio.js (playSynth):
 *   osc 1 saw + osc 2 square (+8 cents, level 0.5), mixed at 1/1.5
 *   lowpass, Q 2 dB, cutoff 2400 Hz key-tracked (half an octave per octave),
 *     filter envelope from x4.287 back down to the cutoff, time constant 0.1 s
 *   ADSR: 5 ms linear attack, decay (time constant 75 ms) to 0.7,
 *     release time constant 50 ms, voice freed 0.35 s after note off, level 0.5
 *
 * engine/rust/src/lib.rs is the Rust twin. Every float operation here is written in
 * a fixed order and the Rust code does the same operations in the same order, so
 * both produce bit-identical samples (checked by engine/test/run_bench.py).
 *
 * ABI (what the bench page and a future DAWG worklet call):
 *   init(sampleRate)    reset everything
 *   events_ptr()        where to write events: {u32 start, u32 len, f32 freq, f32 vel}
 *   max_events()        capacity of that array
 *   set_events(n)       use the first n events (sorted by start), rewind to frame 0
 *   process(n)          render n <= 128 mono samples to out_ptr(), returns voices
 *   out_ptr()           the 128-sample output block
 */

#define MAX_VOICES 256
#define MAX_EVENTS 16384
#define BLOCK 128
#define CTRL 16 /* filter coefficients are recomputed every 16 samples */

#if defined(__wasm__)
#define EXPORT(name) __attribute__((export_name(name)))
#else
#define EXPORT(name)
#endif

typedef struct { unsigned start, len; float freq, vel; } Event;

typedef struct {
  int on, stage; /* stage 0 attack, 1 decay/sustain, 2 release */
  unsigned pos, len, end;
  float p1, p2, d1, d2, env, pk, tgt, cut, exc, ic1, ic2, a1, a2, a3;
} Voice;

static Voice V[MAX_VOICES];
static Event EV[MAX_EVENTS];
static float OUT[BLOCK];
static int nev, evi;
static unsigned frame_now, tail;
static float inv_sr, pi_sr, inv_a, c_d, c_r, c_f, fmax;

/* Polynomials instead of libm, identical in C and Rust. */
static float sin_p(float x) {
  float x2 = x * x;
  return x * (1.0f + x2 * (-0.16666667f + x2 * (0.008333334f + x2 * (-0.0001984127f + x2 * (2.7557319e-06f + x2 * -2.5052108e-08f)))));
}
static float cos_p(float x) {
  float x2 = x * x;
  return 1.0f + x2 * (-0.5f + x2 * (0.041666668f + x2 * (-0.0013888889f + x2 * (2.4801587e-05f + x2 * (-2.7557319e-07f + x2 * 2.0876757e-09f)))));
}
static float expneg(float y) { /* e^-y for small y >= 0 */
  return 1.0f + y * (-1.0f + y * (0.5f + y * (-0.16666667f + y * (0.041666668f + y * -0.008333334f))));
}
static float sqrt_n(float x) { /* bit-trick guess + 3 Newton steps; only used at note on */
  union { float f; unsigned u; } c;
  c.f = x; c.u = 0x1fbd1df5u + (c.u >> 1);
  float y = c.f;
  y = 0.5f * (y + x / y);
  y = 0.5f * (y + x / y);
  y = 0.5f * (y + x / y);
  return y;
}
static float blep(float t, float dt) {
  if (t < dt) { float x = t / dt; return x + x - x * x - 1.0f; }
  if (t > 1.0f - dt) { float x = (t - 1.0f) / dt; return x * x + x + x + 1.0f; }
  return 0.0f;
}

static void reset_voices(void) {
  for (int i = 0; i < MAX_VOICES; i++) V[i].on = 0;
}

EXPORT("init") void init(float sr) {
  inv_sr = 1.0f / sr;
  pi_sr = 3.14159265f * inv_sr;
  inv_a = 1.0f / (0.005f * sr);
  c_d = expneg(1.0f / (0.075f * sr));
  c_r = expneg(1.0f / (0.05f * sr));
  c_f = expneg(16.0f / (0.1f * sr));
  fmax = 0.45f * sr;
  tail = (unsigned)(0.35f * sr + 0.5f);
  reset_voices();
  nev = 0; evi = 0; frame_now = 0;
}
EXPORT("events_ptr") Event *events_ptr(void) { return EV; }
EXPORT("max_events") int max_events(void) { return MAX_EVENTS; }
EXPORT("out_ptr") float *out_ptr(void) { return OUT; }
EXPORT("set_events") void set_events(int n) {
  nev = n < 0 ? 0 : (n > MAX_EVENTS ? MAX_EVENTS : n);
  evi = 0; frame_now = 0;
  reset_voices();
}

static void trigger(const Event *e) {
  int k = 0; unsigned oldest = 0;
  for (int i = 0; i < MAX_VOICES; i++) {
    if (!V[i].on) { k = i; break; }
    if (V[i].pos >= oldest) { oldest = V[i].pos; k = i; } /* no free voice: steal the oldest */
  }
  Voice *v = &V[k];
  float f = e->freq;
  v->on = 1; v->stage = 0; v->pos = 0; v->len = e->len; v->end = e->len + tail;
  v->p1 = 0.0f; v->p2 = 0.0f;
  v->d1 = f * inv_sr;
  v->d2 = (f * 1.0046317f) * inv_sr;
  v->env = 0.0f; v->pk = e->vel * 0.5f; v->tgt = v->pk * 0.7f;
  float cut = 2400.0f * sqrt_n(f / 261.62558f);
  if (cut < 30.0f) cut = 30.0f; else if (cut > 18000.0f) cut = 18000.0f;
  float f0 = cut * 4.2870939f;
  if (f0 < 30.0f) f0 = 30.0f; else if (f0 > 19000.0f) f0 = 19000.0f;
  v->cut = cut; v->exc = f0 - cut;
  v->ic1 = 0.0f; v->ic2 = 0.0f; v->a1 = 0.0f; v->a2 = 0.0f; v->a3 = 0.0f;
}

/* Render one voice into OUT[a..b). State lives in locals for the loop. */
static void run(Voice *v, int a, int b) {
  int stage = v->stage;
  unsigned pos = v->pos;
  const unsigned len = v->len, end = v->end;
  float p1 = v->p1, p2 = v->p2, env = v->env, exc = v->exc;
  float ic1 = v->ic1, ic2 = v->ic2, a1 = v->a1, a2 = v->a2, a3 = v->a3;
  const float d1 = v->d1, d2 = v->d2, pk = v->pk, tgt = v->tgt, cut = v->cut;
  for (int i = a; i < b; i++) {
    if (pos == len) stage = 2;
    if (pos == end) { v->on = 0; return; }
    if (stage == 0) {
      float x = (float)pos * inv_a;
      if (x >= 1.0f) { stage = 1; env = pk; } else env = pk * x;
    } else if (stage == 1) {
      env = tgt + (env - tgt) * c_d;
    } else {
      env = env * c_r;
    }
    if ((pos & (CTRL - 1)) == 0) {
      float fc = cut + exc;
      exc = exc * c_f;
      if (fc > fmax) fc = fmax;
      float x = fc * pi_sr;
      float g = sin_p(x) / cos_p(x);
      a1 = 1.0f / (1.0f + g * (g + 0.7943282f));
      a2 = g * a1;
      a3 = g * a2;
    }
    float s1 = 2.0f * p1 - 1.0f - blep(p1, d1);
    float q = p2 < 0.5f ? 1.0f : -1.0f;
    float p3 = p2 + 0.5f;
    if (p3 >= 1.0f) p3 = p3 - 1.0f;
    q = q + blep(p2, d2) - blep(p3, d2);
    float m = (s1 + 0.5f * q) * 0.6666667f;
    p1 = p1 + d1; if (p1 >= 1.0f) p1 = p1 - 1.0f;
    p2 = p2 + d2; if (p2 >= 1.0f) p2 = p2 - 1.0f;
    float v3 = m - ic2;
    float v1 = a1 * ic1 + a2 * v3;
    float v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2.0f * v1 - ic1;
    ic2 = 2.0f * v2 - ic2;
    OUT[i] = OUT[i] + v2 * env;
    pos++;
  }
  v->stage = stage; v->pos = pos; v->p1 = p1; v->p2 = p2; v->env = env; v->exc = exc;
  v->ic1 = ic1; v->ic2 = ic2; v->a1 = a1; v->a2 = a2; v->a3 = a3;
}

EXPORT("process") int process(int n) {
  if (n > BLOCK) n = BLOCK;
  if (n < 0) n = 0;
  for (int i = 0; i < n; i++) OUT[i] = 0.0f;
  int i0 = 0;
  while (i0 < n) {
    while (evi < nev && EV[evi].start <= frame_now + (unsigned)i0) { trigger(&EV[evi]); evi++; }
    int i1 = n;
    if (evi < nev && EV[evi].start < frame_now + (unsigned)n) i1 = (int)(EV[evi].start - frame_now);
    for (int k = 0; k < MAX_VOICES; k++) if (V[k].on) run(&V[k], i0, i1);
    i0 = i1;
  }
  frame_now += (unsigned)n;
  int c = 0;
  for (int k = 0; k < MAX_VOICES; k++) c += V[k].on;
  return c;
}

/* Native harness for dsp.c: render an event file to raw float32 samples.
 * usage: native_c events.bin out.f32
 * events.bin: u32 count, u32 frames, f32 sampleRate, then count x {u32 start, u32 len, f32 freq, f32 vel}
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "dsp.c"

int main(int argc, char **argv) {
  if (argc < 3) { fprintf(stderr, "usage: native_c events.bin out.f32\n"); return 2; }
  FILE *f = fopen(argv[1], "rb");
  if (!f) { perror(argv[1]); return 1; }
  unsigned hdr[3];
  if (fread(hdr, 4, 3, f) != 3) return 1;
  unsigned count = hdr[0], frames = hdr[1];
  float sr; memcpy(&sr, &hdr[2], 4);
  if (count > MAX_EVENTS) count = MAX_EVENTS;
  init(sr);
  if (fread(events_ptr(), 16, count, f) != count) return 1;
  fclose(f);
  set_events((int)count);
  float *all = malloc(sizeof(float) * frames);
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  for (unsigned done = 0; done < frames; done += BLOCK) {
    int n = frames - done < BLOCK ? (int)(frames - done) : BLOCK;
    process(n);
    memcpy(all + done, out_ptr(), sizeof(float) * n);
  }
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double ms = (t1.tv_sec - t0.tv_sec) * 1e3 + (t1.tv_nsec - t0.tv_nsec) / 1e6;
  FILE *o = fopen(argv[2], "wb");
  fwrite(all, sizeof(float), frames, o);
  fclose(o);
  printf("{\"engine\":\"c-native\",\"frames\":%u,\"ms\":%.3f,\"xRealtime\":%.1f}\n", frames, ms, frames / (double)sr / (ms / 1e3));
  return 0;
}

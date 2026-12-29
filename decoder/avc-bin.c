/* SPDX-License-Identifier: LGPL-2.1-or-later */
/* Adapted from FFmpeg's cabac_functions.h.
 * Copyright (c) 2003 Michael Niedermayer */
#include "libavcodec/cabac.h"
#include "libavutil/attributes.h"

/* A normalized range is 256 through 510. Count leading zeros instead
 * of looking up the shift and trailing zeros to find the refill marker.
 * Both are single instructions in WebAssembly. Use the same two-byte
 * reads on FFmpeg's padded input as its H.264 reader. */
static av_always_inline int avc_bin(CABACContext *c, uint8_t *state) {
    const int s = *state;
    const unsigned lps = ff_h264_cabac_tables[H264_LPS_RANGE_OFFSET + 2 * (c->range & 0xc0) + s];
    const unsigned mps = c->range - lps;
    const int mask = (int)((mps << (CABAC_BITS + 1)) - c->low) >> 31;
    const unsigned range = mask ? lps : mps;
    const int shift = __builtin_clz(range) - 23;
    unsigned low = (c->low - ((mps << (CABAC_BITS + 1)) & mask)) << shift;
    *state = ff_h264_cabac_tables[H264_MLPS_STATE_OFFSET + 128 + (s ^ mask)];
    c->range = range << shift;
    if (__builtin_expect(!(low & CABAC_MASK), 0)) {
        const unsigned value = (c->bytestream[0] << 9) + (c->bytestream[1] << 1) - (unsigned)CABAC_MASK;
        low += value << (__builtin_ctz(low) - CABAC_BITS);
        c->bytestream += 2;
    }
    c->low = low;
    return (s ^ mask) & 1;
}

#ifndef CADENCE_TEST_BINS
#define get_cabac_inline avc_bin
#include "libavcodec/h264_cabac.c"
#endif

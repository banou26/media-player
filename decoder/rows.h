/* SPDX-License-Identifier: LGPL-2.1-or-later */
#ifndef CADENCE_ROWS_H
#define CADENCE_ROWS_H

#include <stdint.h>
#include <string.h>
#include <wasm_simd128.h>
#include "libavutil/attributes.h"

/* The final load ends at the last byte. Where two stores overlap,
 * they copy the same source bytes. Keep both inside this row. */
static av_always_inline void copy_edge_row(uint8_t *dst, const uint8_t *src, size_t bytes) {
    if (bytes >= 16) {
        for (size_t x = 0; x < bytes - 16; x += 16)
            wasm_v128_store(dst + x, wasm_v128_load(src + x));
        wasm_v128_store(dst + (bytes - 16), wasm_v128_load(src + (bytes - 16)));
    } else if (bytes >= 8) {
        memcpy(dst, src, 8);
        memcpy(dst + (bytes - 8), src + (bytes - 8), 8);
    } else if (bytes >= 4) {
        memcpy(dst, src, 4);
        memcpy(dst + (bytes - 4), src + (bytes - 4), 4);
    } else if (bytes >= 2) {
        memcpy(dst, src, 2);
        dst[bytes - 1] = src[bytes - 1];
    } else if (bytes) {
        *dst = *src;
    }
}

#endif

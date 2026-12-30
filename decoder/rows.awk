# SPDX-License-Identifier: LGPL-2.1-or-later
BEGIN {
    print "/* Modified by Cadence on 2026-12-30 to copy clipped rows with SIMD. */"
    print "#line 1"
}
/^#include "bit_depth_template.c"$/ {
    print
    print "#include \"rows.h\""
    headers++
    next
}
/^        memcpy\(buf, src, w \* sizeof\(pixel\)\);$/ {
    sub(/memcpy/, "copy_edge_row")
    copies++
}
{ print }
END { if (headers != 1 || copies != 3) exit 1 }

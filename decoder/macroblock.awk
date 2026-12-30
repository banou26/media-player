# SPDX-License-Identifier: LGPL-2.1-or-later
BEGIN {
    print "/* Modified by Cadence on 2026-12-30 to predict complete AVC macroblocks on all three planes. */"
    print "#line 1"
}
# Only the simple eight-bit 4:2:0 instantiation has these plane sizes.
/^#include "h264dec.h"$/ {
    print
    print "#if SIMPLE && BITS == 8 && CHROMA_IDC == 1"
    print "#include \"whole.h\""
    print "#endif"
    headers++
    next
}
/^    if \(\(sl->pwt.use_weight == 2 && list0 && list1 &&$/ {
    print "#if SIMPLE && BITS == 8 && CHROMA_IDC == 1"
    print "    if (square && height == 16 && whole_mb(h, sl, list0, list1, dest_y, dest_cb, dest_cr))"
    print "        return;"
    print "#endif"
    calls++
}
{ print }
END { if (headers != 1 || calls != 1) exit 1 }

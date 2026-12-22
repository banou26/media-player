#include <stdint.h>
#include <string.h>

#include <libavcodec/avcodec.h>
#include <libavutil/log.h>
#include <libavutil/mem.h>

#define EXPORT(name) __attribute__((export_name(name)))

/* A worker instance owns one decoder, one compressed packet and one output. There is no demuxer,
 * file access, playback clock or audio in this module. Timestamps are presentation indices. */
static AVCodecContext *video;
static AVPacket *packet;
static AVFrame *frame;
static uint8_t *image;
static int width, height, bytes_per_sample;

EXPORT("description")
uint8_t *description(int n, int hevc, int depth) {
    if (video || n < (hevc ? 23 : 7) || n > 65536) return NULL;
    if (depth != 8 && !(hevc && depth == 10)) return NULL;
    bytes_per_sample = depth == 10 ? 2 : 1;
    av_log_set_level(AV_LOG_QUIET);
    const AVCodec *codec = avcodec_find_decoder(hevc ? AV_CODEC_ID_HEVC : AV_CODEC_ID_H264);
    if (!codec) return NULL;
    video = avcodec_alloc_context3(codec);
    if (!video) return NULL;
    video->thread_count = 1;
    video->err_recognition = AV_EF_EXPLODE;
    video->extradata_size = n;
    video->extradata = av_mallocz(n + AV_INPUT_BUFFER_PADDING_SIZE);
    return video->extradata;
}

/* The declared picture and the decoder's cropped frame must agree. FFmpeg
 * also checks the padded coding blocks and aligned frame allocations. */
EXPORT("dimensions")
int dimensions(int w, int h) {
    if (!video || image || w < 1 || h < 1 || w > 65535 || h > 65535) return -1;
    int64_t samples = (int64_t)w * h + 2LL * ((w + 1) / 2) * ((h + 1) / 2);
    int64_t bytes = samples * bytes_per_sample;
    if (bytes > 128 * 1024 * 1024) return -1;
    image = av_malloc(bytes);
    if (!image) return -1;
    width = w;
    height = h;
    video->max_pixels = (int64_t)((w + 127) & ~63) * ((h + 127) & ~63);
    return 0;
}

EXPORT("start")
int start(void) {
    if (!video || !video->extradata || frame || packet) return -1;
    if (!image && dimensions(1920, 1080)) return -1;  /* Older hosts. */
    frame = av_frame_alloc();
    packet = av_packet_alloc();
    if (!frame || !packet) return -1;
    return avcodec_open2(video, NULL, NULL);
}

EXPORT("input")
uint8_t *input(int n) {
    if (!packet || n < 1 || n > 16 * 1024 * 1024) return NULL;
    av_packet_unref(packet);
    return av_new_packet(packet, n) < 0 ? NULL : packet->data;
}

EXPORT("send")
int send_frame(int pts, int key) {
    if (pts < 0) return avcodec_send_packet(video, NULL);
    packet->pts = pts;
    if (key) packet->flags |= AV_PKT_FLAG_KEY;
    return avcodec_send_packet(video, packet);
}

/* A nonnegative result names the picture, -1 asks for more input, lower results reject the decode. */
EXPORT("receive")
int receive_frame(void) {
    int r = avcodec_receive_frame(video, frame);
    if (r == AVERROR(EAGAIN) || r == AVERROR_EOF) return -1;
    if (r < 0 || (frame->flags & AV_FRAME_FLAG_CORRUPT) || frame->decode_error_flags) return -2;
    const int expected = bytes_per_sample == 2 ? AV_PIX_FMT_YUV420P10LE : AV_PIX_FMT_YUV420P;
    if (frame->width != width || frame->height != height) return -6;
    if (frame->format != expected ||
        (frame->colorspace != AVCOL_SPC_BT709 && frame->colorspace != AVCOL_SPC_UNSPECIFIED &&
         frame->colorspace != AVCOL_SPC_BT470BG && frame->colorspace != AVCOL_SPC_SMPTE170M) ||
        (frame->color_primaries != AVCOL_PRI_BT709 && frame->color_primaries != AVCOL_PRI_UNSPECIFIED &&
         frame->color_primaries != AVCOL_PRI_BT470BG && frame->color_primaries != AVCOL_PRI_SMPTE170M) ||
        (frame->color_trc != AVCOL_TRC_BT709 && frame->color_trc != AVCOL_TRC_UNSPECIFIED &&
         frame->color_trc != AVCOL_TRC_GAMMA28 && frame->color_trc != AVCOL_TRC_SMPTE170M) ||
        (frame->color_range != AVCOL_RANGE_MPEG && frame->color_range != AVCOL_RANGE_UNSPECIFIED)) return -3;
    if (frame->pts < 0 || frame->pts > INT32_MAX) return -4;
    uint8_t *out = image;
    for (int n = 0; n < 3; n++) {
        int w = bytes_per_sample * (n ? (width + 1) / 2 : width), h = n ? (height + 1) / 2 : height;
        if (!frame->data[n] || frame->linesize[n] < w) return -5;
        for (int y = 0; y < h; y++) {
            memcpy(out, frame->data[n] + y * frame->linesize[n], w);
            out += w;
        }
    }
    return (int)frame->pts;
}

EXPORT("picture")
uint8_t *picture(void) {
    return image;
}

EXPORT("reset")
void reset(void) {
    avcodec_flush_buffers(video);
    av_frame_unref(frame);
    av_packet_unref(packet);
    /* FFmpeg 7.1.3 flushes HEVC references but leaves pictures already
     * queued for output. Discard them before reusing any frame numbers. */
    if (video->codec_id == AV_CODEC_ID_HEVC) {
        while (avcodec_receive_frame(video, frame) == 0)
            av_frame_unref(frame);
    }
}

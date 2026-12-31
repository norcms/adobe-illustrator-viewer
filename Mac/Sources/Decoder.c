#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <zlib.h>

typedef struct { const void *src; size_t size, pos; } Input;
typedef struct { void *dst; size_t size, pos; } Output;
extern void *ZSTD_createDStream(void);
extern size_t ZSTD_initDStream(void *);
extern size_t ZSTD_decompressStream(void *, Output *, Input *);
extern unsigned ZSTD_isError(size_t);
extern size_t ZSTD_freeDStream(void *);

// Decode in bounded chunks. Never pass private artwork to a PostScript interpreter.
size_t IFVDecode(const uint8_t *in, size_t len, int zstd, uint8_t **result) {
    const size_t step=1024*1024, max=384*step;
    uint8_t *dst=NULL;
    size_t cap=0;
    Input src={in, len, 0};
    Output out={NULL, 0, 0};
    void *d=NULL;
    z_stream z={0};
    *result=NULL;
    if(zstd) {
        d=ZSTD_createDStream();
        if(!d) return 0;
        if(ZSTD_isError(ZSTD_initDStream(d))) goto done;
    } else {
        if(inflateInit2(&z, 15+32)!=Z_OK) return 0;
        z.next_in=(Bytef*)in;z.avail_in=(uInt)len;
    }
    for(;;) {
        if (out.pos==cap) {
            if(cap==max) break;
            cap=cap?cap*2:step;
            if(cap>max)cap=max;
            uint8_t *next=realloc(dst,cap);
            if (!next) break;
            out.dst=dst=next; out.size=cap;
        }
        size_t prev=out.pos;
        int complete;
        if(zstd) {
            size_t before=src.pos;
            size_t status=ZSTD_decompressStream(d,&out,&src);
            if(ZSTD_isError(status)) break;
            complete=status==0;
            if (!complete && prev==out.pos && before==src.pos) break;
        } else {
            z.next_out=dst+out.pos;z.avail_out=(uInt)(cap-out.pos);
            int rc=inflate(&z,Z_NO_FLUSH);
            out.pos=z.total_out;
            if (rc!=Z_OK && rc!=Z_STREAM_END) break;
            complete=rc==Z_STREAM_END;
            if(!complete && out.pos==prev)break;
        }
        if(complete){*result=dst;break;}
    }
done:
    if(d)ZSTD_freeDStream(d);else inflateEnd(&z);
    if(!*result){free(dst);return 0;}
    return out.pos;
}

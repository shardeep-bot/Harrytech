package com.harrytech.iptv;

import android.os.Handler;

import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.common.util.Util;
import androidx.media3.decoder.CryptoConfig;
import androidx.media3.decoder.DecoderException;
import androidx.media3.decoder.DecoderInputBuffer;
import androidx.media3.decoder.SimpleDecoder;
import androidx.media3.decoder.SimpleDecoderOutputBuffer;
import androidx.media3.exoplayer.audio.AudioRendererEventListener;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.DecoderAudioRenderer;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/** Plays MP2 sound with the app's own decoder (Mp2). The device's decoder, when it has one, is asked first. */
@UnstableApi
final class Mp2Renderer extends DecoderAudioRenderer<Mp2Renderer.Decoder> {
    Mp2Renderer(Handler handler, AudioRendererEventListener listener, AudioSink sink) { super(handler, listener, sink); }

    @Override
    public String getName() { return "Mp2Renderer"; }

    @Override
    protected int supportsFormatInternal(Format f) {
        if (!MimeTypes.AUDIO_MPEG_L2.equals(f.sampleMimeType)) return C.FORMAT_UNSUPPORTED_TYPE;
        if (!sinkSupportsFormat(pcm(f))) return C.FORMAT_UNSUPPORTED_SUBTYPE;
        return f.cryptoType == C.CRYPTO_TYPE_NONE ? C.FORMAT_HANDLED : C.FORMAT_UNSUPPORTED_DRM;
    }

    @Override
    protected Decoder createDecoder(Format f, CryptoConfig crypto) { return new Decoder(pcm(f)); }

    @Override
    protected Format getOutputFormat(Decoder d) { return d.output; }

    private static Format pcm(Format f) {
        return Util.getPcmFormat(C.ENCODING_PCM_16BIT, f.channelCount == 1 ? 1 : 2, f.sampleRate > 0 ? f.sampleRate : 48000);
    }

    static final class Decoder extends SimpleDecoder<DecoderInputBuffer, SimpleDecoderOutputBuffer, DecoderException> {
        final Format output;
        private final Mp2 mp2 = new Mp2();
        private byte[] data = new byte[0];

        Decoder(Format output) {
            super(new DecoderInputBuffer[8], new SimpleDecoderOutputBuffer[8]);
            this.output = output;
            setInitialInputBufferSize(4096);
        }

        @Override
        public String getName() { return "mp2"; }

        @Override
        protected DecoderInputBuffer createInputBuffer() { return new DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_DIRECT); }

        @Override
        protected SimpleDecoderOutputBuffer createOutputBuffer() { return new SimpleDecoderOutputBuffer(this::releaseOutputBuffer); }

        @Override
        protected DecoderException createUnexpectedDecodeException(Throwable error) { return new DecoderException("mp2", error); }

        @Override
        protected DecoderException decode(DecoderInputBuffer in, SimpleDecoderOutputBuffer out, boolean reset) {
            if (reset) mp2.reset();
            ByteBuffer from = in.data;
            int size = from == null ? 0 : from.remaining();
            if (data.length < size) data = new byte[size];
            if (size > 0) from.get(data, 0, size);
            int frames = 0;
            for (int at = 0; at < size; ) {
                Mp2.Header h = Mp2.Header.read(data, at, size);
                if (h == null || h.rate != output.sampleRate || at + h.bytes > size) break;
                frames++;
                at += h.bytes;
            }
            if (frames == 0) { out.shouldBeSkipped = true; return null; }                  // damaged: the next one goes on
            ByteBuffer to = out.init(in.timeUs, frames * Mp2.SAMPLES * 2 * output.channelCount).order(ByteOrder.nativeOrder());
            for (int at = 0; frames > 0; frames--) {
                Mp2.Header h = Mp2.Header.read(data, at, size);
                mp2.decode(data, at, size, h, to, output.channelCount);
                at += h.bytes;
            }
            to.flip();
            return null;
        }
    }
}

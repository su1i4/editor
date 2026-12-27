import type { AssetError, AssetKind } from '@editor/schema';

/** Как сделать файл и чего от него ждать. cmd: аргументы ffmpeg до имени файла, py: код на Python, raw: готовые байты. */
export type Case = {
  name: string;
  cmd?: string;
  py?: string;
  raw?: string | Buffer;
  /** Сделать из другого файла набора. */
  from?: string;
  cut?: number;
  mangle?: (b: Buffer) => Buffer;
  quick?: boolean;
  expect: {
    error?: AssetError | AssetError[];
    kind?: AssetKind;
    seconds?: number;
    size?: [number, number];
    fps?: number;
    mezzanine?: boolean;
    audio?: boolean;
    meta?: Record<string, unknown>;
  };
};

const v = (size = '320x180', fps = '30', d = 1.2) => `-f lavfi -i testsrc2=s=${size}:r=${fps}:d=${d}`;
const a = (rate = 48000, d = 1.2) => `-f lavfi -i sine=f=440:r=${rate}:d=${d}`;
const X264 = '-c:v libx264 -preset ultrafast -pix_fmt yuv420p';
const AAC = '-c:a aac';
const out: Case[] = [];
const add = (name: string, cmd: string, expect: Case['expect'], quick = false) => out.push({ name, cmd, expect, quick });
const video = { kind: 'video', seconds: 1.2, size: [320, 180], audio: true } satisfies Case['expect'];

// частоты кадров и контейнеры
const RATES: Record<string, string> = {
  '23.976': '24000/1001', '24': '24', '25': '25', '29.97': '30000/1001', '30': '30', '50': '50', '59.94': '60000/1001', '60': '60', '120': '120',
};
for (const ext of ['mp4', 'mov', 'mkv']) {
  for (const [label, rate] of Object.entries(RATES)) {
    add(`h264-${label}.${ext}`, `${v('320x180', rate)} ${a()} ${X264} ${AAC}`, { ...video, fps: Number(label), mezzanine: false }, label === '23.976' && ext === 'mp4');
  }
}
// размеры
for (const [w, h] of [[16, 16], [64, 48], [426, 240], [640, 360], [854, 480], [720, 1280], [1080, 1920], [1080, 1080], [1080, 1350], [2048, 858], [2560, 1440], [3840, 2160], [4096, 2160], [2, 2], [1920, 200], [100, 2000]] as const) {
  add(`size-${w}x${h}.mp4`, `${v(`${w}x${h}`, '25', 0.4)} ${X264}`, { kind: 'video', seconds: 0.4, size: [w, h], audio: false }, w === 100);
}
add('size-7680x4320.mp4', `${v('7680x4320', '25', 0.12)} ${X264}`, { kind: 'video', size: [7680, 4320], audio: false });
add('size-odd-321x181.mp4', `-f lavfi -i testsrc=s=321x181:r=25:d=1.2 -c:v libx264 -preset ultrafast -pix_fmt yuv444p`, { kind: 'video', size: [321, 181], mezzanine: true, audio: false }, true);
// поворот, как у телефонов
for (const ext of ['mp4', 'mov']) {
  for (const r of [90, 180, 270]) {
    out.push({ name: `rotate-${r}.${ext}`, from: `h264-30.${ext}`, cmd: `-c copy`, expect: { ...video, size: r === 180 ? [320, 180] : [180, 320], meta: { rotation: r } }, quick: r === 90 && ext === 'mov' });
  }
}
// кодеки
const codecs: [string, string, boolean][] = [
  ['hevc-8.mp4', '-c:v libx265 -preset ultrafast -x265-params log-level=error -pix_fmt yuv420p -tag:v hvc1', false],
  ['hevc-8.mkv', '-c:v libx265 -preset ultrafast -x265-params log-level=error -pix_fmt yuv420p', false],
  ['hevc-10.mov', '-c:v libx265 -preset ultrafast -x265-params log-level=error -pix_fmt yuv420p10le -tag:v hvc1', false],
  ['hevc-422-10.mov', '-c:v libx265 -preset ultrafast -x265-params log-level=error -pix_fmt yuv422p10le -tag:v hvc1', true],
  ['h264-10.mp4', '-c:v libx264 -preset ultrafast -pix_fmt yuv420p10le', true],
  ['h264-422.mov', '-c:v libx264 -preset ultrafast -pix_fmt yuv422p', true],
  ['h264-full.mp4', '-c:v libx264 -preset ultrafast -pix_fmt yuvj420p -color_range pc', false],
  ['h264-bframes.mp4', '-c:v libx264 -preset fast -bf 4 -pix_fmt yuv420p', false],
  ['h264-open-gop.mp4', '-c:v libx264 -preset fast -x264-params open-gop=1:keyint=12 -pix_fmt yuv420p', false],
  ['h264.avi', X264, true], ['h264.ts', X264, true], ['h264.flv', X264, true], ['h264.m4v', X264, false], ['h264.3gp', X264, false],
  ['mpeg4.mp4', '-c:v mpeg4 -q:v 5', true], ['mpeg4.avi', '-c:v mpeg4 -vtag XVID -q:v 5', true],
  ['mpeg2.mpg', '-c:v mpeg2video -q:v 5', true], ['mpeg2.ts', '-c:v mpeg2video -q:v 5', true], ['mpeg2.mov', '-c:v mpeg2video -q:v 5', true],
  ['mjpeg.avi', '-c:v mjpeg -pix_fmt yuvj420p', true], ['mjpeg.mov', '-c:v mjpeg -pix_fmt yuvj422p', true], ['wmv2.wmv', '-c:v wmv2 -q:v 5', true],
  ['ffv1.mkv', '-c:v ffv1', true], ['rawvideo.avi', '-c:v rawvideo -pix_fmt yuv420p', true], ['qtrle.mov', '-c:v qtrle', true],
  ...['proxy', 'lt', 'standard', 'hq', '4444'].map((p, i): [string, string, boolean] => [`prores-${p}.mov`, `-c:v prores_ks -profile:v ${i} -pix_fmt ${i === 4 ? 'yuva444p10le' : 'yuv422p10le'}`, true]),
];
for (const [name, enc, mezzanine] of codecs) {
  const audio = /\.(avi|wmv|mpg|flv)$/.test(name) ? '-c:a mp2 -ar 44100' : AAC;
  add(name, `${v()} ${a()} ${enc} ${name.endsWith('.flv') ? '-c:a aac' : name.endsWith('.wmv') ? '-c:a wmav2' : audio}`, { ...video, mezzanine }, ['hevc-10.mov', 'prores-4444.mov', 'h264.ts'].includes(name));
}
for (const ext of ['mov', 'mxf']) {
  for (const [p, pix] of [['dnxhr_lb', 'yuv422p'], ['dnxhr_sq', 'yuv422p'], ['dnxhr_hq', 'yuv422p'], ['dnxhr_hqx', 'yuv422p10le'], ['dnxhr_444', 'yuv444p10le']] as const) {
    add(`${p}.${ext}`, `${v('640x360', '25')} ${a()} -c:v dnxhd -profile:v ${p} -pix_fmt ${pix} -c:a pcm_s16le`, { ...video, size: [640, 360], mezzanine: true });
  }
}
for (const [codec, enc] of [['vp8', '-c:v libvpx -deadline realtime -cpu-used 8'], ['vp9', '-c:v libvpx-vp9 -deadline realtime -cpu-used 8'], ['av1', '-c:v libsvtav1 -preset 12 -svtav1-params film-grain=0']] as const) {
  for (const ext of codec === 'vp8' ? ['webm', 'mkv'] : ['webm', 'mkv', 'mp4']) {
    add(`${codec}.${ext}`, `${v()} ${a()} ${enc} -pix_fmt yuv420p ${ext === 'mp4' ? AAC : '-c:a libopus'}`, { ...video, mezzanine: false }, codec === 'av1' && ext === 'webm');
  }
}
add('vp9-alpha.webm', `${v()} -vf format=yuva420p -c:v libvpx-vp9 -deadline realtime -cpu-used 8 -auto-alt-ref 0`, { kind: 'video', audio: false, mezzanine: false, meta: { alpha: true } });
// цвет, чересстрочность, пиксель
add('hdr-hlg.mov', `${v()} ${a()} -c:v libx265 -preset ultrafast -pix_fmt yuv420p10le -tag:v hvc1 -x265-params log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc -color_primaries bt2020 -color_trc arib-std-b67 -colorspace bt2020nc ${AAC}`, { ...video, meta: { hdr: 'hlg', bitDepth: 10 } }, true);
add('hdr-pq.mp4', `${v()} -c:v libx265 -preset ultrafast -pix_fmt yuv420p10le -tag:v hvc1 -x265-params log-level=error:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc -color_primaries bt2020 -color_trc smpte2084 -colorspace bt2020nc`, { kind: 'video', audio: false, meta: { hdr: 'pq' } });
add('sd-bt601.mp4', `${v('720x480', '30000/1001')} ${X264} -colorspace smpte170m -color_primaries smpte170m -color_trc smpte170m`, { kind: 'video', audio: false, size: [720, 480] });
add('interlaced.mp4', `${v('720x576', '50')} -vf interlace -c:v libx264 -preset ultrafast -flags +ildct+ilme -pix_fmt yuv420p`, { kind: 'video', audio: false, meta: { interlaced: true } }, true);
add('anamorphic.mp4', `${v('720x576', '25')} -vf setsar=64/45 ${X264}`, { kind: 'video', audio: false, size: [1024, 576] }, true);
add('variable-fps.mp4', `${v('320x180', '60')} ${a()} -vf select='lt(n,30)+not(mod(n,4))' -fps_mode vfr ${X264} ${AAC}`, { ...video, meta: { variableFps: true } }, true);
add('variable-fps.mkv', `${v('320x180', '60')} ${a()} -vf select='lt(n,30)+not(mod(n,4))' -fps_mode vfr ${X264} ${AAC}`, video);
add('one-frame.mp4', `${v('320x180', '25', 0.04)} ${X264}`, { kind: 'video', audio: false, seconds: 0.04 }, true);
add('two-frames.mov', `${v('320x180', '30', 0.0667)} ${X264}`, { kind: 'video', audio: false });
add('long-2min.mp4', `${v('160x90', '10', 125)} ${a(48000, 125)} ${X264} ${AAC}`, { ...video, size: [160, 90], seconds: 125 }, true);
add('fragmented.mp4', `${v()} ${a()} ${X264} ${AAC} -movflags frag_keyframe+empty_moov`, video);
add('no-duration.webm', `${v()} ${a()} -c:v libvpx -deadline realtime -c:a libopus -live 1 -f webm`, video, true);
add('timecode.mov', `${v('320x180', '25')} ${X264} -timecode 01:02:03:04`, { kind: 'video', audio: false, meta: { timecode: '01:02:03:04' } }, true);
add('camera.mov', `${v()} ${X264} -movflags use_metadata_tags -metadata com.apple.quicktime.make=Apple -metadata com.apple.quicktime.model=iPhone -metadata creation_time=2026-01-02T03:04:05Z`, { kind: 'video', audio: false, meta: { camera: 'Apple iPhone' } }, true);
add('Кыргызча өңү 🎬 (1).mp4', `${v()} ${a()} ${X264} ${AAC}`, video);
// звук внутри видео
for (const [label, enc, mezzanine] of [
  ['mp3', '-c:a libmp3lame', false], ['opus', '-c:a libopus', false], ['flac', '-c:a flac', false], ['ac3', '-c:a ac3', true], ['eac3', '-c:a eac3', true],
] as const) add(`audio-${label}.mp4`, `${v()} ${a()} ${X264} ${enc} -strict -2`, { ...video, mezzanine }, label === 'ac3');
for (const label of ['pcm_s16le', 'pcm_s24le', 'pcm_f32le']) add(`audio-${label}.mov`, `${v()} ${a()} ${X264} -c:a ${label}`, { ...video, mezzanine: false });
for (const rate of [22050, 32000, 44100, 96000]) add(`audio-${rate}.mp4`, `${v()} ${a(rate)} ${X264} ${AAC} -ar ${rate}`, video);
add('audio-51.mp4', `${v()} ${a()} ${X264} ${AAC} -ac 6`, video, true);
add('audio-71.mkv', `${v()} ${a()} ${X264} -c:a flac -ac 8`, video);
add('audio-late.mp4', `${v()} -itsoffset 0.5 ${a(48000, 0.7)} ${X264} ${AAC}`, video, true);
add('audio-short.mp4', `${v()} ${a(48000, 0.3)} ${X264} ${AAC}`, video);
add('audio-long.mp4', `${v()} ${a(48000, 3)} ${X264} ${AAC}`, { ...video, seconds: undefined });
add('audio-two-tracks.mkv', `${v()} ${a()} ${a(44100)} -map 0 -map 1 -map 2 ${X264} ${AAC}`, video);
// только звук
for (const rate of [8000, 16000, 44100, 48000, 96000]) {
  for (const [ext, enc] of [['wav', '-c:a pcm_s16le'], ['flac', '-c:a flac'], ['aiff', '-c:a pcm_s16be'], ['mp3', '-c:a libmp3lame'], ['m4a', '-c:a aac'], ['aac', '-c:a aac'], ['opus', '-c:a libopus']] as const) {
    if ((ext === 'mp3' && rate === 96000) || (ext === 'opus' && ![8000, 16000, 48000].includes(rate))) continue;
    add(`sound-${rate}.${ext}`, `${a(rate)} ${enc} -ar ${rate}`, { kind: 'audio', seconds: rate === 8000 ? undefined : 1.2, audio: true, mezzanine: ext === 'aiff' }, rate === 44100 && ['mp3', 'aiff'].includes(ext));
  }
}
add('sound-24.wav', `${a()} -c:a pcm_s24le`, { kind: 'audio', audio: true, mezzanine: false });
add('sound-32f.wav', `${a()} -c:a pcm_f32le`, { kind: 'audio', audio: true, mezzanine: false });
add('sound.ac3', `${a()} -c:a ac3`, { kind: 'audio', audio: true, mezzanine: true });
add('sound.mka', `${a()} -c:a libopus`, { kind: 'audio', audio: true, mezzanine: false });
add('cover.mp3', `${a()} -f lavfi -i color=red:s=200x200:d=0.04 -map 0 -map 1 -c:a libmp3lame -c:v mjpeg -disposition:v attached_pic`, { kind: 'audio', audio: true, seconds: 1.2 }, true);
// картинки
for (const [name, pix, extra] of [
  ['rgb.png', 'rgb24', ''], ['rgba.png', 'rgba', ''], ['deep.png', 'rgb48be', ''], ['gray.png', 'gray', ''], ['photo.jpg', 'yuvj420p', ''], ['photo444.jpg', 'yuvj444p', ''],
  ['photo.webp', 'yuv420p', '-c:v libwebp'], ['alpha.webp', 'bgra', '-c:v libwebp'], ['scan.tiff', 'rgb24', ''], ['paint.bmp', 'bgr24', ''],
] as const) {
  add(name, `-f lavfi -i testsrc2=s=1600x900:d=0.04 -frames:v 1 -pix_fmt ${pix} ${extra}`, { kind: 'image', size: [1600, 900], mezzanine: /tiff|bmp/.test(name) }, ['rgba.png', 'scan.tiff'].includes(name));
}
out.push({ name: 'exif-rotated.jpg', quick: true, py: `from PIL import Image\ni=Image.new('RGB',(400,200),'red');e=i.getexif();e[274]=6;i.save(OUT,exif=e)`, expect: { kind: 'image', size: [200, 400] } });
out.push({ name: 'iphone.heic', quick: true, py: `import pillow_heif\nfrom PIL import Image\npillow_heif.register_heif_opener()\nImage.new('RGB',(640,480),(10,200,30)).save(OUT)`, expect: { kind: 'image', size: [640, 480], mezzanine: true } });
add('animated.gif', `${v('320x180', '10')}`, { kind: 'video', size: [320, 180], audio: false, mezzanine: true }, true);
add('still.gif', `-f lavfi -i testsrc2=s=320x180:d=0.1:r=10 -frames:v 1`, { kind: 'image', size: [320, 180] }, true);
// повреждённые
out.push(
  { name: 'no-index.mp4', from: 'h264-30.mp4', mangle: (b) => { const at = b.indexOf('moov'); b.fill(0, at + 4, at + 4 + b.readUInt32BE(at - 4) - 8); b.write('skip', at, 'latin1'); return b; }, expect: { error: 'CORRUPT' }, quick: true },
  { name: 'cut.mp4', from: 'h264-60.mp4', cut: 0.7, expect: { kind: 'video' } },
  { name: 'cut.mkv', from: 'h264-30.mkv', cut: 0.6, expect: { kind: 'video' }, quick: true },
  { name: 'cut.wav', from: 'sound-48000.wav', cut: 0.5, expect: { kind: 'audio', seconds: 0.6 }, quick: true },
  { name: 'cut.png', from: 'rgb.png', cut: 0.02, expect: { error: 'CORRUPT' } },
  { name: 'noise-inside.mp4', from: 'h264-25.mp4', mangle: (b) => { const at = b.indexOf('mdat') + 4; for (let i = at; i < b.length - 1; i++) b[i] = (i * 7919) & 255; return b; }, expect: { error: 'CORRUPT' }, quick: true },
  { name: 'few-bad-bytes.mp4', from: 'h264-24.mp4', mangle: (b) => { const at = b.indexOf('mdat') + 9000; b.fill(0xaa, at, at + 200); return b; }, expect: { kind: 'video' } },
  { name: 'header-only.mkv', raw: Buffer.from('1a45dfa3', 'hex'), expect: { error: 'CORRUPT' } },
);
// посторонние и вредные
const BAD: [string, string | Buffer][] = [
  ['text.mp4', 'просто текст\n'.repeat(100)], ['one-byte.mov', 'x'], ['zeros.mp4', Buffer.alloc(100_000)],
  ['noise.mp4', Buffer.from(Array.from({ length: 50_000 }, (_, i) => (i * i * 31 + 7) & 255))],
  ['page.mp4', '<html><script>alert(1)</script></html>'], ['archive.mp4', Buffer.from('504b0304'.repeat(50), 'hex')], ['doc.mov', '%PDF-1.7\n'.repeat(20)],
  ['image.svg', '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="file:///etc/passwd"/></svg>'],
  ['playlist.mp4', '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nfile:///etc/passwd\n#EXT-X-ENDLIST\n'],
  ['playlist-net.m3u8', '#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1:9000/secret\n#EXT-X-ENDLIST\n'],
  ['concat.mp4', "ffconcat version 1.0\nfile '/etc/hostname'\n"],
  ['dash.mp4', '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period><BaseURL>file:///etc/</BaseURL></Period></MPD>'],
  ['subtitles.srt', '1\n00:00:00,000 --> 00:00:01,000\nпривет\n'],
];
for (const [name, raw] of BAD) out.push({ name, raw, expect: { error: ['NOT_MEDIA', 'CORRUPT'] }, quick: name.startsWith('playlist') || name === 'concat.mp4' });
out.push({ name: 'only-subtitles.mkv', from: 'subtitles.srt', cmd: '-c:s srt', expect: { error: 'EMPTY' } });

export const CASES = out;

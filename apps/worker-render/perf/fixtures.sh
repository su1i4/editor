#!/usr/bin/env bash
# Ролики для замера, похожие на съёмку: движение, шум, битрейт камеры. Прокси делаются как в worker-media.
set -euo pipefail
out=${1:?куда складывать}; seconds=${SECONDS_LONG:-24}; big=${BIG:-3840x2160}; mid=${MID:-1920x1080}
mkdir -p "$out"
tags=(-pix_fmt yuv420p -color_range tv -colorspace bt709 -color_primaries bt709 -color_trc bt709)
ff() { ffmpeg -v error -nostdin -y "$@"; }
camera() { # имя, размер, частота звука, битрейт, сдвиг цвета
  ff -f lavfi -i "testsrc2=s=$2:r=30:d=$seconds,hue=h=$5,noise=alls=8:allf=t,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709" -f lavfi -i "sine=f=$3:r=48000:d=$seconds,tremolo=f=3:d=0.7" \
    -c:v libx264 -preset veryfast -profile:v high -b:v "$4" -maxrate "$4" -bufsize "$4" -g 30 -bf 2 "${tags[@]}" -c:a aac -b:a 160k -ac 2 -movflags +faststart "$out/$1.mp4"
}
proxy() {
  ff -i "$out/$1.mp4" -vf "scale=1280:-2:flags=bicubic,setsar=1,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709" -c:v libx264 -preset veryfast -profile:v high -crf 23 -maxrate 6M -bufsize 12M \
    -bf 0 -g 9999 -sc_threshold 0 -force_key_frames 'expr:gte(t,n_forced*0.5)' -video_track_timescale 240000 -fps_mode vfr "${tags[@]}" \
    -c:a aac -b:a 160k -ac 2 -ar 48000 -af aresample=async=1000:first_pts=0 -movflags +faststart "$out/$1.proxy.mp4"
}
camera cam1 "$big" 330 ${BIG_RATE:-45M} 0
camera cam2 "$big" 440 ${BIG_RATE:-45M} 90
camera hd "$mid" 550 ${MID_RATE:-16M} 200
for x in cam1 cam2 hd; do proxy $x; done
# Как у айфона: HEVC, 10 бит. Нужен только для проверки декодера.
ff -t 6 -i "$out/cam1.mp4" -an -c:v libx265 -preset ultrafast -x265-params log-level=error -b:v 30M -pix_fmt yuv420p10le -tag:v hvc1 "$out/hevc.mp4"
